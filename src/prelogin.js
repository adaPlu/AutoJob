// SPDX-License-Identifier: MIT
// v1.5.1 - Browser-based login staging with explicit automatic source eligibility.
// No credential collection, password injection, cookie export, CAPTCHA bypass or undocumented APIs.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { SOURCE_DEFS } from './discover.js';
import { handleSiteAcknowledgements } from './acknowledgements.js';

// Canonical site entry points: use home/dashboard URLs rather than guessed authentication endpoints.
export const ACCOUNT_ENTRYPOINTS = Object.freeze({
  simplify: 'https://simplify.jobs/',
  linkedin: 'https://www.linkedin.com/feed/',
  indeed: 'https://www.indeed.com/',
  dice: 'https://www.dice.com/',
  wellfound: 'https://wellfound.com/',
  builtin: 'https://builtin.com/',
  ziprecruiter: 'https://www.ziprecruiter.com/',
  glassdoor: 'https://www.glassdoor.com/',
  monster: 'https://www.monster.com/',
  careerbuilder: 'https://www.careerbuilder.com/',
  handshake: 'https://app.joinhandshake.com/stu/postings',
  usajobs: 'https://www.usajobs.gov/',
  jobright: 'https://jobright.ai/',
  welcometothejungle: 'https://www.welcometothejungle.com/',
  ycombinator: 'https://www.ycombinator.com/jobs'
});
export const PER_EMPLOYER_SOURCES = Object.freeze([
  'greenhouse','lever','ashby','workday','smartrecruiters','icims','companycareers'
]);
export const PUBLIC_SOURCES = Object.freeze([
  'jobicy','remotive','remoteok','weworkremotely','remoteco'
]);

export function loginPlan(config={}) {
  const enabled = [...new Set(config.sources || [])];
  const accounts=enabled.filter(source=>ACCOUNT_ENTRYPOINTS[source])
    .map(source=>({source,label:SOURCE_DEFS[source]?.label||source,url:ACCOUNT_ENTRYPOINTS[source]}));
  const perEmployer=enabled.filter(s=>PER_EMPLOYER_SOURCES.includes(s));
  const publicSites=enabled.filter(s=>PUBLIC_SOURCES.includes(s));
  const unclassified=enabled.filter(s=>!ACCOUNT_ENTRYPOINTS[s] && !PER_EMPLOYER_SOURCES.includes(s) && !PUBLIC_SOURCES.includes(s));
  const seen=new Set(accounts.map(x=>x.url));
  const direct=[];
  for(const raw of (config.jobUrls||[])) {
    const url=typeof raw==='string'?raw:raw?.url;
    try {
      const u=new URL(url);
      if(!['https:','http:'].includes(u.protocol)||seen.has(u.origin))continue;
      seen.add(u.origin);
      direct.push({source:`direct:${u.hostname}`,label:`Direct employer: ${u.hostname}`,url:u.toString(),direct:true});
    }catch{}
  }
  return {accounts:[...accounts,...direct],publicSites,perEmployer,unclassified};
}

export {sessionState,getPageSessionState} from './session.js';
import {getPageSessionEvidence} from './session.js';

function safeSiteUrl(raw) {
  try {const u=new URL(raw);return `${u.origin}${u.pathname}`;}catch{return '';}
}

function buildReporter(status,config,root) {
  const report={version:'1.5.1',createdAt:new Date().toISOString(),
    requiresManualSignIn:true,noPasswordsStored:true,
    sites:status,siteCount:status.length,
    loginRequired:status.filter(x=>x.state==='login-required').map(x=>x.source),
    challenges:status.filter(x=>x.state==='human-verification').map(x=>x.source),
    autoEnabled:status.filter(x=>x.autoSearchEnabled).map(x=>x.source),
    blocked:status.filter(x=>!x.autoSearchEnabled).map(x=>({source:x.source,state:x.state})),
    configuredAccountSources:status.map(x=>x.source),
    likelyAuthenticated:status.filter(x=>x.state==='likely-authenticated').map(x=>x.source),
    operatorConfirmed:status.filter(x=>x.operatorConfirmed).map(x=>x.source),
    unverified:status.filter(x=>x.autoSearchEnabled&&['authentication-unverified','unverified'].includes(x.state)&&!x.operatorConfirmed).map(x=>x.source),
    note:'Logged-in is not guaranteed by this report. A final employer confirmation is separate from session readiness.'};
  const target=path.join(root,'data','prelogin-status.json');
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,JSON.stringify(report,null,2));
  return report;
}

export const isOperatorCancellation=error=>error?.name==='AbortError'&&/Ctrl\+C|aborted/i.test(String(error.message||''));

async function defaultPrompt(message) {
  if(!process.stdin.isTTY){throw new Error('PRELOGIN NEEDS INTERACTIVE TERMINAL: run PRELOGIN_JOB_SITES.bat or RUN_AUTOMATOR.bat by double-clicking it on Windows.');}
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{return await rl.question(message);}finally{rl.close();}
}

export async function runPreLogin({context,config={},root,ask=defaultPrompt,logger=console,onAwaitReady=()=>{}}) {
  const settings=config.preLogin||{};
  const plan=loginPlan(config);
  // Remote OK public discovery can redirect applicants to a worker account.
  if(settings.requireOperatorReadiness&&(config.sources||[]).includes('remoteok')){
    plan.accounts.push({source:'remoteok',label:'Remote OK worker account',url:'https://remoteok.com/'});
    plan.publicSites=plan.publicSites.filter(s=>s!=='remoteok');
  }
  // Jobicy public feed discovery does not mean the application account is
  // usable. The observed Apply redirect requires a completed worker profile.
  if(settings.requireOperatorReadiness&&(config.sources||[]).includes('jobicy')){
    plan.accounts.push({source:'jobicy',label:'Jobicy worker account',url:'https://jobicy.com/jobs'});
    plan.publicSites=plan.publicSites.filter(s=>s!=='jobicy');
  }
  if(settings.enabled===false) return {enabled:false,blockedSources:[],report:null,proceed:true,plan};
  if(ask===defaultPrompt && !process.stdin.isTTY)throw new Error('PRELOGIN NEEDS INTERACTIVE TERMINAL: open START_ALL.bat in a visible console.');
  logger.log(`\n========== JOB-SITE LOGIN CHECK ==========`);
  logger.log(`Opening ${plan.accounts.length} account site(s) in the dedicated Chrome profile BEFORE searching.`);
  logger.log(`${plan.publicSites.length} sites use public listings (no login required).`);
  logger.log(`${plan.perEmployer.length} ATS sources have employer-specific accounts; no global login exists.`);
  if(plan.unclassified.length)logger.warn(`Unclassified sites: ${plan.unclassified.join(', ')}`);
  logger.log('Complete sign-in, SSO, one-time codes, CAPTCHA, and Simplify setup YOURSELF in Chrome.');
  if(plan.accounts.some(x=>x.source==='jobicy'))logger.log('Jobicy: verify your worker profile is complete and employer application links are usable; do not mark it ready if Apply redirects to profile editing.');
  logger.log('Do NOT enter passwords into the terminal or share them with the program.');
  const opened=[];
  const concurrency=Math.min(4,Math.max(1,Number(settings.openConcurrency)||3));
  const openAccount=async(target)=>{
    let page;
    try {
      page=await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(target.url,{waitUntil:'domcontentloaded',timeout:Math.max(5000,Number(settings.navigationTimeoutMs)||12000)});
      await handleSiteAcknowledgements(page,config);
      return {...target,page,opened:true};
    }catch(error){return {...target,page,opened:false,error:String(error?.message||error).slice(0,140)};}
  };
  let cursor=0;
  async function worker(){
    for(;;){
      const index=cursor++;
      if(index>=plan.accounts.length)break;
      opened[index]=await openAccount(plan.accounts[index]);
    }
  }
  await Promise.all(Array.from({length:concurrency},()=>worker()));
  for(const row of opened){
    logger.log(`  ${row.opened?'OPEN':'CHECK'} ${row.label}: ${row.url}${row.error?` (${row.error})`:''}`);
  }
  logger.log('\nLog in to every account site you use. When finished, return to this terminal.');
  let response;
  try{
    onAwaitReady();
    do{
      response=(await ask('Type READY and press Enter to check sessions (or CANCEL to stop): ')).trim().toUpperCase();
      if(!['READY','CANCEL'].includes(response))logger.log('Please enter READY or CANCEL. The run has not started.');
    }while(!['READY','CANCEL'].includes(response));
  }catch(error){
    for(const o of opened) await o.page?.close().catch(()=>{});
    if(isOperatorCancellation(error))return {enabled:true,proceed:false,blockedSources:[],report:null,plan};
    throw error;
  }
  if(response!=='READY'){
    for(const o of opened) await o.page?.close().catch(()=>{});
    logger.warn('Login stage canceled. No job searches or submissions were started.');
    return {enabled:true,proceed:false,blockedSources:[],report:null,plan};
  }
  let status=[];
  let recheck=false,paused=new Set();
  const askLogin=async prompt=>{try{return (await ask(prompt)).trim().toUpperCase();}catch(error){if(isOperatorCancellation(error))return 'CANCEL';throw error;}};
  for(;;){
  const previous=status;
  status=[];
  const evidenceRows=[];
  let checkCursor=0;
  await Promise.all(Array.from({length:concurrency},async()=>{for(;;){
    const i=checkCursor++;if(i>=opened.length)return;
    let item=opened[i];const prior=previous[i];
    // A closed page cannot recover by inspecting it again. Reopen only our own
    // unavailable account tab; never reset a live login, MFA or CAPTCHA page.
    if(recheck&&!paused.has(item.source)&&prior?.state==='page-unavailable'){
      if(item.page&&!item.page.isClosed())await item.page.close({runBeforeUnload:false}).catch(()=>{});
      if(!item.page||item.page.isClosed()){
        logger.log('Reopening unavailable account tab: '+item.label);
        item=opened[i]=await openAccount(plan.accounts[i]);
      }
    }
    if(recheck&&prior&&(paused.has(item.source)||(prior.state==='likely-authenticated'&&item.page&&!item.page.isClosed()))){
      evidenceRows[i]={state:prior.state,signals:prior.evidence};continue;
    }
    if(item.page&&!item.page.isClosed())await handleSiteAcknowledgements(item.page,config);
    evidenceRows[i]=await getPageSessionEvidence(item.page);
  }}));
  for(const [i,item] of opened.entries()){
    const evidence=evidenceRows[i];
    let state=evidence.state;
    // A navigation timeout can recover while the user signs in. A live,
    // readable page is not unavailable just because its initial goto failed.
    if(state==='unverified')state='page-unavailable';
    // Unknown authentication is NOT a reason to disable an account-based job source.
    // The operator already confirmed the sign-in stage by entering READY.
    const autoSearchEnabled=!paused.has(item.source)&&!['login-required','human-verification','page-unavailable'].includes(state);
    const displayState = state==='authentication-unverified' || state==='unverified'
      ? (evidence.signals.signInVisible?'CHECK (public sign-in link visible; verify account manually)':'CHECK (no explicit login failure; automatic sign-in proof unavailable)')
      : state==='likely-authenticated' ? 'AUTO-ENABLED (sign-in likely active)'
      : state==='human-verification' ? 'PAUSED (complete CAPTCHA/security verification)'
      : state==='login-required' ? 'PAUSED (sign-in required)'
      : 'PAUSED (page unavailable)';
    status.push({source:item.source,label:item.label,url:safeSiteUrl(item.page?.url?.()||item.url),state,autoSearchEnabled,manuallyAcknowledged:true,operatorPaused:paused.has(item.source),evidence:evidence.signals});
    logger.log(`  ${displayState}: ${item.label}`);
  }
  const pending=status.filter(s=>!s.autoSearchEnabled&&!paused.has(s.source));
  if(!settings.requireOperatorReadiness)break;
  if(pending.length){
    buildReporter(status,config,root);
    logger.warn('Fix the blocked account tabs before continuing: '+pending.map(x=>x.label).join(', '));
    onAwaitReady('waiting-for-account-recheck',pending.map(x=>x.label+': '+x.state).join('; '));
    let retry;
    do{
      retry=await askLogin('Type RECHECK to retry blocked tabs, PAUSE BLOCKED to exclude the listed sites for this run, or CANCEL: ');
      if(!['RECHECK','PAUSE BLOCKED','CANCEL'].includes(retry))logger.log('Please enter RECHECK, PAUSE BLOCKED or CANCEL. The run has not started.');
    }while(!['RECHECK','PAUSE BLOCKED','CANCEL'].includes(retry));
    if(retry==='RECHECK'){recheck=true;continue;}
    if(retry==='PAUSE BLOCKED'){
      for(const item of pending){paused.add(item.source);item.operatorPaused=true;}
      logger.log('Operator paused for this run: '+pending.map(x=>x.label).join(', ')+'. No searches or applications on those sites.');
      buildReporter(status,config,root);
    }else{
      for(const o of opened)await o.page?.close().catch(()=>{});
      return {enabled:true,proceed:false,blockedSources:pending.map(x=>x.source),report:buildReporter(status,config,root),plan};
    }
  }
  const unknown=status.filter(s=>s.autoSearchEnabled&&s.state!=='likely-authenticated');
  if(unknown.length){
    logger.log('Not automatically verified: '+unknown.map(x=>x.label).join(', '));
    onAwaitReady('waiting-for-session-confirmation',unknown.map(x=>x.label).join(', '));
    buildReporter(status,config,root);
    let confirmation;
    do{
      confirmation=await askLogin('These are NOT failed logins. If you checked the listed sites and they are usable, type READY (or SESSIONS READY). RECHECK checks again; CANCEL stops: ');
      if(!['READY','SESSIONS READY','RECHECK','CANCEL'].includes(confirmation))logger.log('Please enter READY, RECHECK or CANCEL. The run has not started.');
    }while(!['READY','SESSIONS READY','RECHECK','CANCEL'].includes(confirmation));
    if(confirmation==='RECHECK'){recheck=true;continue;}
    if(!['READY','SESSIONS READY'].includes(confirmation)){
      for(const o of opened)await o.page?.close().catch(()=>{});
      return {enabled:true,proceed:false,blockedSources:[],report:buildReporter(status,config,root),plan};
    }
    for(const item of unknown){item.operatorConfirmed=true;item.operatorReadiness='confirmed-by-user';}
  }
  break;
  }
  const blocked=status.filter(s=>!s.autoSearchEnabled).map(s=>s.source);
  const isStrict=settings.requireAllAccountSessions===true;
  const proceed=!isStrict||blocked.every(source=>paused.has(source));
  // Reuse ONE AutoJob-created login tab as the search tab. Chrome sometimes refuses
  // Target.createTarget immediately after closing 15 login tabs, even when CDP is
  // still connected. Navigating an owned, already-open tab avoids that handoff.
  // Only do this when login tabs were going to be closed, and never retain a
  // blocked login/CAPTCHA tab or touch tabs opened by the user.
  const searchable=new Set(status.filter(s=>s.autoSearchEnabled).map(s=>s.source));
  const searchPage=proceed && settings.closeLoginTabs!==false
    ? opened.find(o=>o.page && !o.page.isClosed() && searchable.has(o.source))?.page || null
    : null;
  // Release all other login tabs. The reserved tab is owned by the automator
  // and is closed by the main search workflow on completion.
  let loginTabsReleased=false;
  const releaseLoginTabs=async()=>{
    if(loginTabsReleased)return 0;
    let released=0;
    for(const o of opened){
      if(!o.page || o.page===searchPage || o.page.isClosed())continue;
      try{await o.page.close({runBeforeUnload:false});released++;}catch{}
    }
    loginTabsReleased=true;
    return released;
  };
  if(settings.closeLoginTabs!==false)await releaseLoginTabs();
  if(searchPage)logger.log('Reusing one AutoJob-owned login tab for discovery to avoid creating a new Chrome target.');
  const report=buildReporter(status,config,root);
  logger.log(`AUTOMATIC SEARCH ENABLED: ${status.filter(s=>s.autoSearchEnabled).length}/${status.length} account-based sites. ${blocked.length} require attention.${isStrict&&!proceed?' Strict mode will stop this run.':''}`);
  logger.log('Any site labeled AUTO-ENABLED will be searched and applications attempted automatically, subject to the normal limits and job filters.');
  logger.log('A sign-in marked unverified does not certify that the account is authenticated.');
  logger.log(`Report saved to data/prelogin-status.json.`);
  return {enabled:true,proceed,blockedSources:settings.requireOperatorReadiness||settings.skipUnavailableSources!==false?blocked:[],report,plan,releaseLoginTabs,searchPage};
}
