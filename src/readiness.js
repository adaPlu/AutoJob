// SPDX-License-Identifier: MIT
// Live-run readiness: read-only account probes, operator review, no application clicks.
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline/promises';
import {readLog,applicationHistory,shouldSkipJob} from './log.js';
import {hashJob,ledgerPath,readLedger} from './submission-ledger.js';
import {normalizeUrl} from './discover.js';
import {readAnswers,saveAnswer,matchingAnswer,manualOnlyQuestion} from './answer-bank.js';
import {findApplicationScope,answerForQuestion} from './forms.js';
import {collectScreeningReview} from './screening-questions.js';
import {foreignLocationRestriction,usRemoteLocation} from './eligibility.js';
import {loadGmailOAuthClient,listGmailAccounts,authorizedToken,apiGet} from './gmail-client.js';

const json=(file,fallback)=>{if(!fs.existsSync(file))return fallback;return JSON.parse(fs.readFileSync(file,'utf8'));};
const key=url=>normalizeUrl(url,url)||url;
const norm=s=>String(s??'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const manual=/custom application needs manual validation|profile-based application dialog|preliminary screening questions|required fields|before submit:|legal acknowledgement|consent|unanswered|truthful answers|authentication-required|login required|human verification|captcha|resume upload not verified/i;
const protectedQuestion=/consent|agree|attest|certif|signature|gender|race|ethnic|veteran|disab|religio|age range|birth|criminal|security clearance|background check/i;
export function buildReadinessQueue(root,config,profile){
 const log=path.join(root,'data','application-log.csv');
 const rows=readLog(log);
 const latest=new Map();
 for(const r of rows)if(r.url)latest.set(key(r.url),r);
 const history=applicationHistory(log),ledger=readLedger(ledgerPath(root));
 const summary=json(path.join(root,'outbox','last-run-summary.json'),{});
 const cutoff=Math.max(Date.now(),Date.parse(summary.createdAt)||0)-7*86400000;
 const jobs=[],technical=[],records=readAnswers(root);
 for(const [url,r] of latest){
  if(!Number.isFinite(Date.parse(r.timestamp))||Date.parse(r.timestamp)<cutoff)continue;
  if(!(config.sources||[]).includes(r.source))continue;
  if(!['needs-review','blocked','authentication-required','ready-no-submit-button'].includes(r.status))continue;
  if(shouldSkipJob(url,history,ledger,config.maxJobAttempts||3))continue;
  if(/possible duplicate/i.test(r.blocker))continue;
  const item={url,company:r.company,title:r.title,source:r.source,blocker:r.blocker,status:r.status,lastInspectedAt:r.timestamp};
  // Technical failures are not operator questions. Registration redirects are.
  const registration=/\/(?:sign-up|signup|register|login|sign-in)(?:[/?#]|$)/i.test(r.blocker);
  // The Ashby mixed-media upload defect was repaired in main; do not ask
  // the operator to fix the old technical error. Fresh failures still fail closed.
  const repairedAshby=r.source==='ashby'&&/resume upload not verified|Upload: Resume/i.test(r.blocker)&&Date.parse(r.timestamp)<Date.parse('2026-11-28T22:48:00Z');
  if(repairedAshby||!manual.test(r.blocker)&&!registration&&!['blocked','authentication-required'].includes(r.status)){technical.push(item);continue;}
  const saved=json(path.join(root,'outbox','review-questions',hashJob(r.url)+'.json'),{questions:[]});
  item.questions=(saved.questions||[]).filter(q=>!q.answered && q.question && Array.isArray(q.options) && (q.options.length>1||['text','textarea','number'].includes(q.type)))
   .map(q=>({...q,manualOnly:protectedQuestion.test(q.question)||manualOnlyQuestion(q.question),hasSavedAnswer:!!matchingAnswer(records,item,q)||Object.entries(profile.applicationAnswers||{}).some(([p,a])=>norm(p)===norm(q.question)&&[].concat(a).every(v=>q.options.some(o=>norm(o)===norm(v))))}));
  jobs.push(item);
 }
 return {jobs,technical,windowDays:7};
}

export async function probeGmail(root,config,{load=loadGmailOAuthClient,list=listGmailAccounts,authorize=authorizedToken,get=apiGet}={}){
 if(config.gmailVerification?.enabled===false)return {ok:true,disabled:true,accounts:[]};
 const expected=(config.gmailVerification?.requiredAccounts||[]).map(x=>String(x).toLowerCase());
 const client=load(root),accounts=list(root);
 const results=[];
 if(!client)return {ok:false,accounts:[],reason:'Gmail OAuth Desktop credentials missing'};
 for(const account of accounts){
  try{
   const signal=AbortSignal.timeout(20000);
   const token=await authorize(client,account,{signal});
   const info=await get(token,'https://gmail.googleapis.com/gmail/v1/users/me/profile',{signal});
   if(String(info.emailAddress||'').toLowerCase()!==account.email.toLowerCase())throw new Error('account mismatch');
   results.push({email:account.email,state:'verified'});
  }catch{results.push({email:account.email,state:'reauthorize-or-check-connection'});}
 }
 for(const email of expected)if(!results.some(r=>r.email.toLowerCase()===email))results.push({email,state:'not-connected'});
 return {ok:results.length>0&&results.every(x=>x.state==='verified'),accounts:results};
}

export function writeReadinessReport(root,report){
 const dir=path.join(root,'outbox');fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'readiness-report.json'),JSON.stringify(report,null,2));
}
async function defaultAsk(message){
 if(!process.stdin.isTTY)throw new Error('Readiness requires an interactive console. Open START_ALL.bat.');
 const rl=createInterface({input:process.stdin,output:process.stdout});
 try{return await rl.question(message);}finally{rl.close();}
}
export function selectedOptions(question,input){
 const parts=String(input).trim().split(',').map(x=>x.trim());
 if(!parts.length||parts.some(x=>!/^[1-9]\d*$/.test(x)))return null;
 const indices=[...new Set(parts.map(Number))];
 if(indices.some(n=>n>question.options.length)||question.type!=='multi-select'&&indices.length!==1)return null;
 const values=indices.map(n=>question.options[n-1]);
 return question.type==='multi-select'?values:values[0];
}
async function choose(ask,logger,message,allowed){
 for(;;){
  const raw=await ask(message);
  if(typeof raw!=='string')throw Error('Readiness input closed unexpectedly; saved answers retained.');
  const answer=raw.trim().toUpperCase();
  if(allowed.includes(answer))return answer;
  logger.log('Invalid response. Enter '+allowed.join(', ')+'.');
 }
}
async function input(ask,message){
 const raw=await ask(message);
 if(typeof raw!=='string')throw Error('Screening input closed; previously saved answers retained.');
 return raw.trim();
}
// Old captures lacked required metadata. Accept only explicit required marks or
// an exact required-blocker label; never turn an opaque/truncated label into a question.
function isRequired(q,job){
 if(q.required===true)return true;
 if(q.required===false)return false;
 if(/[*??]\s*$/.test(q.question))return true;
 const prompt=norm(q.question);
 return prompt.length>=8&&String(job.blocker||'').split(';').some(b=>{
  const label=norm(b.replace(/^(?:Required fields need truthful answers:|Before submit:)\s*/i,'').replace(/^(?:Radio:|Unanswered checkbox group:)\s*/i,'').replace(/:\s*Please (?:fill out this field|select an item in the list)\.?$/i,''));
  return label===prompt;
 });
}
function supported(q){
 return q.question&&q.question.length!==280&&Array.isArray(q.options)&&
  (['text','textarea','number'].includes(q.type)||(['dropdown','single-select','multi-select'].includes(q.type)&&q.options.length>1));
}
function knownAnswer(records,job,q,profile,config){
 if(matchingAnswer(records,job,q))return true;
 const exact=s=>String(s??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
 const matches=Object.entries(profile.applicationAnswers||{}).filter(([p])=>exact(p)===exact(q.question));
 if(matches.length!==1){
  const label=exact(q.question).replace(/[*\u2731\u2733]\s*$/,'').trim();
  const field=({'first name':'firstName','last name':'lastName','full name':'fullName','email':'email','email address':'email','phone':'phone','phone number':'phone','city':'city','state':'state','country':'country','postal code':'postalCode','zip code':'postalCode','linkedin':'linkedin','linkedin url':'linkedin','github':'github','github url':'github','portfolio':'portfolio'})[label];
  if(!field||!String(profile[field]||'').trim()){
   const factual=answerForQuestion(q.question,q.type==='dropdown'?'combobox':q.type,profile,config);
   return !!factual&&(['text','textarea','number'].includes(q.type)?q.type!=='number'||/^-?\d+(?:\.\d+)?$/.test(String(factual)):q.options.some(o=>exact(o)===exact(factual)));
  }
  return ['text','textarea','number'].includes(q.type)||q.options.some(o=>exact(o)===exact(profile[field]));
 }
 const values=[].concat(matches[0][1]);
 return ['text','textarea','number'].includes(q.type)?values.length===1&&typeof values[0]==='string'&&!!values[0].trim():values.length>0&&values.every(v=>q.options.some(o=>exact(o)===exact(v)));
}
export async function inspectMissingQuestions(context,job,profile){
 // Only known direct ATS routes, in an owned tab. No Apply/Next/Submit clicks,
 // no form filling, and no navigation of user-owned tabs.
 let url;
 try{url=new URL(job.url);}catch{return null;}
 if(!['https:','http:'].includes(url.protocol))return null;
 const host=url.hostname.toLowerCase();
 if(!['jobs.lever.co','jobs.ashbyhq.com','boards.greenhouse.io','job-boards.greenhouse.io'].includes(host))return null;
 if(host==='jobs.lever.co'||host==='jobs.ashbyhq.com'){
  if(!/^\/[^/]+\/[a-f0-9-]{36}\/?(?:(?:apply|application)\/?)?$/i.test(url.pathname))return null;
  url.pathname=url.pathname.replace(/\/(?:apply|application)\/?$/,'').replace(/\/$/,'')+(host==='jobs.ashbyhq.com'?'/application':'/apply');
 }else if(!/^\/[^/]+\/jobs\/\d+\/?$/.test(url.pathname))return null;
 url.protocol='https:';url.search='';url.hash='';
 let page;
 try{
  page=await context.newPage();page.setDefaultTimeout(4000);
  await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:15000});
  if(new URL(page.url()).hostname!==host)return null;
  await page.waitForTimeout(750);
  const text=await page.locator('body').innerText({timeout:4000});
  if(foreignLocationRestriction(job.title,text,profile))return {ineligible:true,questions:[]};
  const form=await findApplicationScope(page);
  if(!form)return null;
  return {questions:await collectScreeningReview(form.root)};
 }catch(error){return {questions:[],inspectionError:String(error?.name||'Error')};}
 finally{if(page)await page.close().catch(()=>{});}
}
async function collectOne(root,job,q,ask,logger,records){
 logger.log('\n'+job.company+' | '+job.title+'\n'+q.question);
 const free=['text','textarea','number'].includes(q.type);
 q.options.forEach((option,i)=>logger.log('  '+(i+1)+'. '+option));
 for(;;){
  const response=await input(ask,free?'Answer (REUSE: answer for future exact matches; SKIP or CANCEL): ':'Option number(s) (REUSE: number for future exact matches; SKIP or CANCEL): ');
  if(response.toUpperCase()==='CANCEL')return {cancel:true};
  if(response.toUpperCase()==='SKIP')return {};
  const reusable=/^REUSE:\s*/i.test(response);
  const raw=response.replace(/^REUSE:\s*/i,'').trim();
  let value=free?(raw&&(q.type!=='number'||/^-?\d+(?:\.\d+)?$/.test(raw))?raw:null):selectedOptions(q,raw);
  if(!free&&value===null&&q.type!=='multi-select')value=q.options.find(o=>o.toLowerCase()===raw.toLowerCase())||null;
  if(value===null){logger.log('Invalid answer. Nothing saved.');continue;}
  // Entering the answer is explicit confirmation. Employer-specific is default;
  // REUSE: is explicit authorization to use the exact match at other employers.
  const record=saveAnswer(root,job,q,value,reusable?'reusable':'posting');
  records.unshift(record);
  logger.log('Saved '+(reusable?'reusable':'posting-specific')+' answer.');
  return {value};
 }
}
export async function runReadiness({root,config,profile,ask=defaultAsk,logger=console,probe=probeGmail,queue=buildReadinessQueue,onStage=()=>{},inspect=null}){
 const report={createdAt:new Date().toISOString(),proceed:false,heldUrls:[],retryUrls:[],decisions:[]};
 const jobAnswers=new Map(),records=readAnswers(root);
 const finish=()=>{writeReadinessReport(root,report);return {...report,jobAnswers};};
 onStage('readiness-building-queue','Reading recent operator blockers');
 const q=queue(root,config,profile);
 report.jobs=q.jobs;report.technical=q.technical;
 onStage('readiness-gmail-check','Checking required Gmail accounts');
 report.gmail=await probe(root,config);
 writeReadinessReport(root,report);
 while(!report.gmail.ok){
  logger.log('GMAIL NOT READY: '+JSON.stringify(report.gmail));
  logger.log('Open a second terminal in this folder and run npm run gmail:connect. Select the listed account in Google. No passwords here.');
  onStage('waiting-for-gmail','Authorize the listed account, then RECHECK');
  let choice;
  do{
   choice=(await ask('Type RECHECK after fixing Gmail, or CANCEL: ')).trim().toUpperCase();
   if(!['RECHECK','CANCEL'].includes(choice))logger.log('Please enter RECHECK or CANCEL.');
  }while(!['RECHECK','CANCEL'].includes(choice));
  if(choice==='CANCEL')return finish();
  onStage('readiness-gmail-check','Rechecking required Gmail accounts');
  report.gmail=await probe(root,config);
  writeReadinessReport(root,report);
 }
 writeReadinessReport(root,report);
 logger.log('Readiness report: outbox/readiness-report.json. '+q.jobs.length+' recent unresolved operator-review jobs; '+q.technical.length+' technical issues (not questions).');
 report.questionsAsked=0;report.answersSaved=0;report.questionsReused=0;
 for(const [i,job] of q.jobs.entries()){
  if(config.usOnly===true&&usRemoteLocation(job.title,'').status==='foreign'){report.heldUrls.push(job.url);report.decisions.push({url:job.url,decision:'AUTO-HOLD',reason:'foreign-location-title'});writeReadinessReport(root,report);continue;}
  let questions=job.questions||[];
  const legal=/legal acknowledgement|consent/i.test(job.blocker||'');
  const fieldBlocker=/required fields|before submit:|unanswered|truthful answers/i.test(job.blocker||'');
  let inspection=null;
  if(!legal&&fieldBlocker&&inspect&&(config.skipPreviouslyInspected===false||!questions.length)){
   onStage('inspecting-missing-questions','Posting '+(i+1)+' of '+q.jobs.length+' ('+job.source+')');
   inspection=await inspect(job);
   if(inspection&&Array.isArray(inspection.questions)&&!inspection.inspectionError){
    if(inspection.questions.length||!questions.length)questions=inspection.questions;
   }
   job.questions=questions;
  }
  const required=questions.filter(q=>!q.answered&&isRequired(q,job));
  const eligible=required.filter(q=>supported(q)&&!q.manualOnly&&!manualOnlyQuestion(q.question)&&!protectedQuestion.test(q.question));
  let held=legal||!fieldBlocker||!!inspection?.ineligible||!eligible.length||required.some(q=>!eligible.includes(q));
  let reason=inspection?.ineligible?'ineligible-location':legal?'manual-consent':!fieldBlocker?'non-question-blocker':!eligible.length?'no-reliably-captured-required-question':held?'unsupported-or-manual-question':'answers-ready-for-validation';
  const answers={};let newlyResolved=false;
  if(!legal&&fieldBlocker&&!inspection?.ineligible){
   for(const question of eligible){
    if(knownAnswer(records,job,question,profile,config)){report.questionsReused++;const saved=matchingAnswer(records,job,question);if(saved&&Date.parse(saved.confirmedAt)>Date.parse(job.lastInspectedAt))newlyResolved=true;continue;}
    onStage('waiting-for-screening-answer','Posting '+(i+1)+' of '+q.jobs.length+' ('+job.source+')');
    report.questionsAsked++;
    const result=await collectOne(root,job,question,ask,logger,records);
    if(result.cancel)return finish();
    if(result.value===undefined){held=true;reason='question-skipped';}
    else{answers[question.question]=result.value;report.answersSaved++;newlyResolved=true;}
    writeReadinessReport(root,report);
   }
  }
  jobAnswers.set(job.url,answers);
  if(held)report.heldUrls.push(job.url);
  else if(newlyResolved)report.retryUrls.push(job.url);
  report.decisions.push({url:job.url,decision:held?'AUTO-HOLD':'ANSWERS-READY',reason,inspectionError:inspection?.inspectionError||undefined});
  writeReadinessReport(root,report);
 }
 logger.log('Question review complete: '+report.questionsAsked+' asked, '+report.answersSaved+' saved, '+report.questionsReused+' already known; '+report.heldUrls.length+' postings held automatically. See outbox/readiness-report.json.');
 if(config.simplifyCopilot?.enabled===true){
  onStage('waiting-for-simplify','Confirm extension readiness');
  logger.log('In dedicated Chrome, check chrome://extensions and confirm Simplify Copilot is enabled and signed in. This is operator confirmation, not an automated extension test.');
  if(await choose(ask,logger,'Type SIMPLIFY READY after checking, or CANCEL: ',['SIMPLIFY READY','CANCEL'])==='CANCEL')return finish();
  report.simplify='operator-confirmed';
 }
 onStage('waiting-for-start','Explicit START authorization required');
 logger.log('Known screening questions have been reviewed; held postings will not be attempted. New employer-specific blockers will still require review.');
 if(await choose(ask,logger,'Type START to authorize this live search/application run, or CANCEL: ',['START','CANCEL'])==='CANCEL')return finish();
 report.proceed=true;return finish();
}
