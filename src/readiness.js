// SPDX-License-Identifier: MIT
// Live-run readiness: read-only account probes, operator review, no application clicks.
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline/promises';
import {readLog,applicationHistory,shouldSkipJob} from './log.js';
import {hashJob,ledgerPath,readLedger} from './submission-ledger.js';
import {normalizeUrl} from './discover.js';
import {readAnswers,saveAnswer,matchingAnswer,manualOnlyQuestion} from './answer-bank.js';
import {loadGmailOAuthClient,listGmailAccounts,authorizedToken,apiGet} from './gmail-client.js';

const json=(file,fallback)=>{if(!fs.existsSync(file))return fallback;return JSON.parse(fs.readFileSync(file,'utf8'));};
const key=url=>normalizeUrl(url,url)||url;
const norm=s=>String(s??'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const manual=/required fields|before submit:|legal acknowledgement|consent|unanswered|truthful answers|authentication-required|login required|human verification|captcha|resume upload not verified/i;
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
  const item={url,company:r.company,title:r.title,source:r.source,blocker:r.blocker,status:r.status};
  // Technical failures are not operator questions. Registration redirects are.
  const registration=/\/(?:sign-up|signup|register|login|sign-in)(?:[/?#]|$)/i.test(r.blocker);
  // The Ashby mixed-media upload defect was repaired in main; do not ask
  // the operator to fix the old technical error. Fresh failures still fail closed.
  const repairedAshby=r.source==='ashby'&&/resume upload not verified|Upload: Resume/i.test(r.blocker)&&Date.parse(r.timestamp)<Date.parse('2026-11-28T22:48:00Z');
  if(repairedAshby||!manual.test(r.blocker)&&!registration&&!['blocked','authentication-required'].includes(r.status)){technical.push(item);continue;}
  const saved=json(path.join(root,'outbox','review-questions',hashJob(r.url)+'.json'),{questions:[]});
  item.questions=(saved.questions||[]).filter(q=>!q.answered && q.question && Array.isArray(q.options) && q.options.length>1)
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
async function collectJobAnswers(root,job,ask,logger,records){
 const answers={};
 for(const q of job.questions.filter(x=>!x.manualOnly&&!manualOnlyQuestion(x.question))){
  const existing=matchingAnswer(records,job,q);
  if(existing){logger.log(q.question+' [saved: '+[].concat(existing.answer).join(', ')+']');answers[q.question]=existing.answer;continue;}
  if(q.hasSavedAnswer)continue;
  logger.log(q.question);
  q.options.forEach((option,i)=>logger.log('  '+(i+1)+'. '+option));
  for(;;){
   const raw=await ask('Choose exact option number(s), SKIP if unknown/not applicable, or CANCEL: ');
   if(typeof raw!=='string')throw Error('Screening input closed; previously saved answers retained.');
   const response=raw.trim();
   if(response.toUpperCase()==='CANCEL')return null;
   if(response.toUpperCase()==='SKIP')break;
   const value=selectedOptions(q,response);
   if(value!==null){
    // Save immediately, before any later prompt or cancellation.
    const record=saveAnswer(root,job,q,value);records.unshift(record);answers[q.question]=value;
    logger.log('Saved question and answer for this posting.');
    const scope=await choose(ask,logger,'Type REUSE if this answer is valid for future employers with the exact same question and choices, JOB to keep posting-only, or CANCEL: ',['REUSE','JOB','CANCEL']);
    if(scope==='CANCEL')return null;
    if(scope==='REUSE'){records.unshift(saveAnswer(root,job,q,value,'reusable'));logger.log('Saved reusable answer.');}
    break;
   }
   logger.log('Invalid option. No answer saved.');
  }
 }
 return answers;
}
export async function runReadiness({root,config,profile,ask=defaultAsk,logger=console,probe=probeGmail,queue=buildReadinessQueue,onStage=()=>{}}){
 const report={createdAt:new Date().toISOString(),proceed:false,heldUrls:[],decisions:[]};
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
 for(const [i,job] of q.jobs.entries()){
  onStage('waiting-for-screening-review','Posting '+(i+1)+' of '+q.jobs.length+' ('+job.source+')');
  logger.log('\n'+job.company+' | '+job.title+'\n'+job.url+'\n'+job.blocker);
  for(const question of job.questions){
   logger.log('  '+question.question+' | '+question.options.join(' / ')+(question.manualOnly?' [manual only]':question.hasSavedAnswer?' [saved answer exists]':''));
  }
  if(!job.questions.length)logger.log('No exact answer choices were captured for this posting. Review the actual form in Chrome; do not guess.');
  logger.log('Resolve remaining issues in Chrome or EDIT_PROFILE.bat. If you submitted or are unsure, HOLD it. Never retry a possible submission.');
  if(job.questions.some(q=>!q.manualOnly&&!q.hasSavedAnswer)){
   const choices=await collectJobAnswers(root,job,ask,logger,records);
   if(choices===null)return finish();
   jobAnswers.set(job.url,choices);
  }
  const answer=await choose(ask,logger,'Type PREPARED if resolved and definitely NOT submitted, HOLD to exclude, REVIEWED if handled manually (also excludes), or CANCEL: ',['PREPARED','HOLD','REVIEWED','CANCEL']);
  if(answer==='CANCEL')return finish();
  if(answer==='PREPARED'){
   if(/legal acknowledgement|consent/i.test(job.blocker)||job.questions.some(q=>q.manualOnly)){
    logger.log('Legal/demographic choices must be handled on the employer form; this posting remains held.');
    report.heldUrls.push(job.url);
   }else{
    logger.log('Operator marked prepared. Normal application safety checks still apply.');
   }
  }else report.heldUrls.push(job.url);
  report.decisions.push({url:job.url,decision:answer});
  writeReadinessReport(root,report);
 }
 if(config.simplifyCopilot?.enabled===true){
  onStage('waiting-for-simplify','Confirm extension readiness');
  logger.log('In dedicated Chrome, check chrome://extensions and confirm Simplify Copilot is enabled and signed in. This is operator confirmation, not an automated extension test.');
  if(await choose(ask,logger,'Type SIMPLIFY READY after checking, or CANCEL: ',['SIMPLIFY READY','CANCEL'])==='CANCEL')return finish();
  report.simplify='operator-confirmed';
 }
 onStage('waiting-for-start','Explicit START authorization required');
 logger.log('Known operator issues have been explicitly reviewed; held postings will not be attempted. New employer-specific blockers will still require review.');
 if(await choose(ask,logger,'Type START to authorize this live search/application run, or CANCEL: ',['START','CANCEL'])==='CANCEL')return finish();
 report.proceed=true;return finish();
}
