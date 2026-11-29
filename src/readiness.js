// SPDX-License-Identifier: MIT
// Live-run readiness: read-only account probes, operator review, no application clicks.
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline/promises';
import {readLog,applicationHistory,shouldSkipJob} from './log.js';
import {hashJob,ledgerPath,readLedger} from './submission-ledger.js';
import {normalizeUrl} from './discover.js';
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
 const jobs=[],technical=[];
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
   .map(q=>({...q,manualOnly:protectedQuestion.test(q.question),hasSavedAnswer:Object.entries(profile.applicationAnswers||{}).some(([p,a])=>norm(p)===norm(q.question)&&[].concat(a).every(v=>q.options.some(o=>norm(o)===norm(v))))}));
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
async function collectJobAnswers(job,ask,logger){
 const answers={};
 for(const q of job.questions.filter(x=>!x.manualOnly&&!x.hasSavedAnswer)){
  logger.log(q.question);
  q.options.forEach((option,i)=>logger.log('  '+(i+1)+'. '+option));
  for(;;){
   const response=(await ask('Choose exact option number(s), SKIP if unknown/not applicable, or CANCEL: ')).trim();
   if(response.toUpperCase()==='CANCEL')return null;
   if(response.toUpperCase()==='SKIP')break;
   const value=selectedOptions(q,response);
   if(value!==null){answers[q.question]=value;break;}
   logger.log('Invalid option. No answer saved.');
  }
 }
 return answers;
}
export async function runReadiness({root,config,profile,ask=defaultAsk,logger=console,probe=probeGmail,queue=buildReadinessQueue,onStage=()=>{}}){
 const report={createdAt:new Date().toISOString(),proceed:false,heldUrls:[],decisions:[]};
 const jobAnswers=new Map();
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
  logger.log('Resolve the issue in Chrome or EDIT_PROFILE.bat. If you submitted or are unsure, HOLD it. Never retry a possible submission.');
  let answer;
  for(;;){
   answer=(await ask('Type ANSWER to enter captured screening choices, PREPARED if resolved and definitely NOT submitted, HOLD to exclude, REVIEWED if handled manually (also excludes), or CANCEL: ')).trim().toUpperCase();
   if(answer!=='ANSWER')break;
   const choices=await collectJobAnswers(job,ask,logger);
   if(choices===null)return finish();
   jobAnswers.set(job.url,{...jobAnswers.get(job.url),...choices});
   logger.log('Answers are scoped to this exact posting for this run only. Resolve any remaining fields in Chrome or the profile editor.');
  }
  if(!['HOLD','REVIEWED','PREPARED'].includes(answer))return finish();
  if(answer==='PREPARED'){
   if(/legal acknowledgement|consent/i.test(job.blocker)||job.questions.some(q=>q.manualOnly)){
    logger.log('Legal/demographic choices must be handled on the employer form; this posting remains held.');
    report.heldUrls.push(job.url);
   }else{
    logger.log('Operator marked prepared. Normal application safety checks still apply.');
   }
  }else report.heldUrls.push(job.url);
  report.decisions.push({url:job.url,decision:answer});
 }
 if(config.simplifyCopilot?.enabled===true){
  onStage('waiting-for-simplify','Confirm extension readiness');
  logger.log('In dedicated Chrome, check chrome://extensions and confirm Simplify Copilot is enabled and signed in. This is operator confirmation, not an automated extension test.');
  if((await ask('Type SIMPLIFY READY after checking, or CANCEL: ')).trim().toUpperCase()!=='SIMPLIFY READY')return finish();
  report.simplify='operator-confirmed';
 }
 onStage('waiting-for-start','Explicit START authorization required');
 logger.log('Known operator issues have been explicitly reviewed; held postings will not be attempted. New employer-specific blockers will still require review.');
 if((await ask('Type START to authorize this live search/application run, or CANCEL: ')).trim().toUpperCase()!=='START')return finish();
 report.proceed=true;return finish();
}
