// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverFromSource, normalizeUrl, SOURCE_DEFS } from './discover.js';
import { discoverFromFeed } from './feeds.js';
import { buildDiscoveryPlan,firstPassQuota } from './discovery-plan.js';
import { processJob } from './apply.js';
import { appendLog, ensureLog, applicationHistory, shouldSkipJob, inspectionRepeatReason, buildInspectionIndex, inspectionIdentity } from './log.js';
import { ledgerPath, readLedger, updateLedger } from './submission-ledger.js';
import { runWithWatchdog, watchdogTimeoutMs, settleWithin } from './watchdog.js';
import { loadJson, resolveFromRoot } from './profile.js';
import { inspectConfiguration, requirePreflight } from './preflight.js';
import { runPreLogin,isOperatorCancellation } from './prelogin.js';
import { verifyGmailReceipts } from './gmail-verification.js';
import { createRunBudget } from './run-budget.js';
import { runReadiness,buildReadinessQueue,probeGmail,writeReadinessReport,inspectMissingQuestions } from './readiness.js';
import { buildId,redact,errorDetails,saveDiagnostic } from './diagnostics.js';

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'..');
const BUNDLE_VERSION=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
const flags=new Set(process.argv.slice(2).filter(x=>x.startsWith('--')));
const dryRun=flags.has('--dry-run');
const onlyPreflight=flags.has('--preflight');
const onlyPlan=flags.has('--plan');
const onlyPlanSummary=flags.has('--plan-summary');
const onlyPreLogin=flags.has('--prelogin-only');
const onlyReadiness=flags.has('--readiness-report');
const configArg=process.argv.slice(2).find(x=>!x.startsWith('--'));
const configPath=configArg?path.resolve(configArg):path.join(root,'config.json');
if(!fs.existsSync(configPath)){console.error('Missing config.json. Copy config.example.json and complete required settings.');process.exit(1);}
console.log(`\nJob Application Automator v${BUNDLE_VERSION}`);
console.log(`Program directory: ${root}`);
console.log(`Configuration file: ${configPath}`);
const config=loadJson(configPath);
const expandedPilot=flags.has('--monitored');
const pilot=flags.has('--pilot')||expandedPilot;
if(pilot){
 const cap=(value,limit)=>Math.min(limit,Math.max(1,Number(value)||limit));
 config.maxJobsPerRun=cap(config.maxJobsPerRun,expandedPilot?10:5);
 config.maxPostingsInspectedPerRun=cap(config.maxPostingsInspectedPerRun,expandedPilot?50:30);
 config.maxDiscoverySearchesPerRun=cap(config.maxDiscoverySearchesPerRun,expandedPilot?25:12);
 config.maxJobsPerSource=cap(config.maxJobsPerSource,4);
 const priority=['ashby','greenhouse','lever','smartrecruiters','workday','icims','jobright','wellfound','ycombinator','linkedin','remotive','jobicy'];
 const sources=config.sources||[];config.sources=[...priority.filter(x=>sources.includes(x)),...sources.filter(x=>!priority.includes(x))];
 console.log(`MONITORED PILOT: at most ${config.maxJobsPerRun} workflows, ${config.maxPostingsInspectedPerRun} postings, ${config.maxDiscoverySearchesPerRun} searches; normal readiness and duplicate safeguards remain active.`);
}
if (config._bundleVersion !== BUNDLE_VERSION) {
  console.error(`WRONG CONFIGURATION: Expected v${BUNDLE_VERSION}, found ${config._bundleVersion || 'an older version'}.`);
  console.error('Use the config.json included in the new extracted folder. Do not overwrite it with an older file.');
  process.exit(1);
}
const profilePath=resolveFromRoot(root,config.profileFile||'profile.json');
if(!fs.existsSync(profilePath)){console.error(`Missing applicant profile: ${profilePath}`);process.exit(1);}
let profile=loadJson(profilePath);
const resumePath=config.resumePath?resolveFromRoot(root,config.resumePath):'';
console.log(`Applicant profile: ${profilePath}`);
console.log(`Resume file: ${resumePath || '(not configured)'}`);
try{requirePreflight(inspectConfiguration(config,profile,resumePath,{dryRun}));}
catch(error){console.error(error.message);process.exit(1);}
// --preflight only validates setup; do not require Chrome to be running for this command.
if (onlyPreflight) { console.log('PRE-FLIGHT PASSED. Use START_ALL.bat to run the full workflow.'); process.exit(0); }
if (onlyPlan || onlyPlanSummary) {
  const plan=buildDiscoveryPlan(config);
  if (onlyPlanSummary) {
    const distribution=Object.fromEntries([...new Set(plan.browserTasks.map(x=>x.source))].map(source=>[source,plan.browserTasks.filter(x=>x.source===source).length]));
    console.log(JSON.stringify({requestedSearchBudget:plan.searchBudget,plannedBrowserSearches:plan.browserTasks.length,configuredSources:plan.sourceCount,feedSources:plan.feeds.map(x=>x.source),browserSearchesBySource:distribution,maxApplicationAttempts:config.maxJobsPerRun,searchesAreMaximumNotGuaranteed:true},null,2));
  } else console.log(JSON.stringify(plan,null,2));
  process.exit(0);
}

if(onlyReadiness){
 const report={createdAt:new Date().toISOString(),gmail:await probeGmail(root,config),...buildReadinessQueue(root,config,profile),proceed:false};
 writeReadinessReport(root,report);
 console.log(JSON.stringify({gmail:report.gmail,operatorReviewJobs:report.jobs.length,technicalIssues:report.technical.length,report:'outbox/readiness-report.json'},null,2));
 process.exit(0);
}

// Keep the last completed summary intact, but expose this invocation's state
// even when Chrome/prelogin fails before discovery starts.
const statusFile=path.join(root,'outbox','current-run-status.json');
const startedAt=new Date().toISOString();
let runStage='starting',runDetail='',runFinished=false,runFailure=null;
const build=buildId(root);
function reportFailure(error,exitCode=1){
  const failedStage=runStage;
  const details=errorDetails(error);
  const diagnosticFile=saveDiagnostic(root,{kind:'run-error',pid:process.pid,startedAt,build,stage:failedStage,detail:redact(runDetail),exitCode,error:details});
  runFailure={failedStage,error:details,diagnosticFile,exitCode};
  return runFailure;
}
process.on('uncaughtExceptionMonitor',error=>{
  if(!runFailure)reportFailure(error,1);
  finishStatus('crashed',runFailure.error.message,runFailure);
});
function runStatus(stage,detail='',metrics={}){
  if(onlyPreLogin)return;
  runStage=stage;runDetail=detail;
  // Windows readers/antivirus may temporarily lock the destination. Telemetry
  // must never abort an application or prevent the manual READY prompt.
  const tmp=statusFile+'.'+process.pid+'.tmp';
  try{
    fs.mkdirSync(path.dirname(statusFile),{recursive:true});
    fs.writeFileSync(tmp,JSON.stringify({pid:process.pid,startedAt,build,updatedAt:new Date().toISOString(),stage,detail:redact(detail),...metrics},null,2));
    for(let n=0;n<5;n++){
      try{fs.renameSync(tmp,statusFile);return;}
      catch(error){
        if(!['EPERM','EACCES','EBUSY'].includes(error.code)||n===4)throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50*(n+1));
      }
    }
  }catch(error){
    console.warn('Run-status telemetry unavailable: '+String(error.code||error.message));
    try{fs.unlinkSync(tmp);}catch{}
  }
}
function finishStatus(stage,detail='',metrics={}){
  runStatus(stage,detail,metrics);runFinished=true;
}
runStatus('connecting-chrome');
process.on('exit',code=>{
  if(!runFinished&&!onlyPreLogin){
    try{finishStatus('interrupted',runStage+': '+runDetail+' (exit '+code+')');}catch{}
  }
});
let browser,context;
try{const { connectChrome } = await import('./browser.js'); ({browser,context}=await connectChrome(config.chromeCdpUrl||'http://127.0.0.1:9222'));}
catch(error){console.error('Cannot connect to Chrome. Run START_CHROME.bat first:',error?.message||error);reportFailure(error,1);finishStatus('startup-failed',runFailure.error.message,runFailure);process.exit(1);}

let loginStage;
try {
  runStatus('opening-login-sites');
  loginStage=await runPreLogin({context,config:!dryRun?{...config,preLogin:{...config.preLogin,enabled:true,requireAllAccountSessions:true,requireOperatorReadiness:true}}:config,root,onAwaitReady:(stage='waiting-for-ready',detail='Complete sign-ins in Chrome and type READY in the AutoJob window.')=>runStatus(stage,detail)});
  if(!loginStage.proceed){finishStatus('login-canceled-or-blocked','Login stage did not authorize discovery.',{jobsProcessed:0,applicationAttempts:0,searches:0});await browser.close().catch(()=>{});process.exit(2);}
} catch(error) {
  if(isOperatorCancellation(error)){finishStatus('login-canceled-or-blocked','Operator canceled login stage. No searches or submissions started.');await browser.close().catch(()=>{});process.exit(2);}
  console.error(`PRE-LOGIN FAILED: ${error.message||error}`);
  reportFailure(error,2);finishStatus('startup-failed',runFailure.error.message,runFailure);
  await browser.close().catch(()=>{});
  process.exit(2);
}
if(onlyPreLogin){
  console.log('PRE-LOGIN CHECK COMPLETE. Your Chrome login profile is saved locally.');
  await browser.close().catch(()=>{});
  process.exit(0);
}
const blockedSources=new Set(loginStage.blockedSources||[]);
let heldUrls=new Set();
let approvedRetries=new Set((Array.isArray(config.retryPreviouslyInspectedUrls)?config.retryPreviouslyInspectedUrls:[]).filter(x=>typeof x==='string').map(x=>normalizeUrl(x,x)||x));
if(!dryRun){
 try{
  runStatus('waiting-for-readiness','Complete Gmail, screening and extension review; explicit START required.');
  const readiness=await runReadiness({root,config:{...config,sources:(config.sources||[]).filter(s=>!blockedSources.has(s))},profile,inspect:job=>inspectMissingQuestions(context,job,profile),onStage:(stage,detail)=>runStatus(stage,detail)});
  if(!readiness.proceed){finishStatus('readiness-canceled','No search or submission started.',{jobsProcessed:0,applicationAttempts:0,searches:0});await loginStage.releaseLoginTabs?.();await loginStage.searchPage?.close().catch(()=>{});await browser.close().catch(()=>{});process.exit(2);}
  heldUrls=new Set(readiness.heldUrls.map(url=>normalizeUrl(url,url)||url));
  for(const url of readiness.retryUrls||[])approvedRetries.add(normalizeUrl(url,url)||url);
  profile=loadJson(profilePath);
  requirePreflight(inspectConfiguration(config,profile,resumePath,{dryRun}));
 }catch(error){
  if(isOperatorCancellation(error)){finishStatus('readiness-canceled','Operator canceled readiness. No searches or submissions started.');await loginStage.releaseLoginTabs?.();await loginStage.searchPage?.close().catch(()=>{});await browser.close().catch(()=>{});process.exit(2);}
  console.error('READINESS FAILED: '+String(error.message||error));reportFailure(error,2);finishStatus('readiness-failed',runFailure.error.message,runFailure);await browser.close().catch(()=>{});process.exit(2);
 }
}
const runConfig=dryRun?{...config,autoSubmit:false}:config;
const logPath=path.join(root,'data','application-log.csv');
const outboxDir=path.join(root,'outbox');
const ledgerFile=ledgerPath(root);
ensureLog(logPath);
let processed=0, discovered=0, searches=0, feedsLoaded=0, feedLinks=0, browserLinks=0, simplifyClicks=0, simplifyStartClicks=0, simplifyUsed=0, coverLettersGenerated=0, timeouts=0;
const skippedReasons={};
const counts={confirmed:0,browserSuccessObserved:0,pendingReceipt:0,unverified:0,failed:0,blocked:0,readyNoSubmit:0,ready:0,needsReview:0,timedOut:0,errors:0,alreadyApplied:0,invalidJob:0,loginRequired:0,other:0};
const recordSkip=r=>{skippedReasons[r]=(skippedReasons[r]||0)+1;};
const budget=createRunBudget(config.maxJobsPerRun,config.maxPostingsInspectedPerRun);
const maxJobs=budget.applicationLimit;
const watchdogMs=watchdogTimeoutMs(config);
console.log(`Per-item inactivity watchdog: ${Math.floor(watchdogMs / 60000)} minute(s).`);
const discoveryPlan=buildDiscoveryPlan(config);
const maxSearches=discoveryPlan.searchBudget;
console.log(`Discovery plan: ${discoveryPlan.browserTasks.length} planned browser searches across ${discoveryPlan.sourceCount} configured sources; stop after ${maxJobs} application workflows or ${budget.inspectionLimit} postings inspected.`);
const maxSourceJobs=Math.max(1,Number(config.maxJobsPerSource)||12);
const sourceCounts=new Map();
const assistanceQueue=[];
const profileBlockedSources=new Set();
const maxSourceInspections=Math.max(maxSourceJobs,Math.min(budget.inspectionLimit,Number(config.maxPostingsInspectedPerSource)||maxSourceJobs*3));
const perSearchCandidates=expandedPilot?Math.min(4,maxSourceInspections):maxSourceInspections;
const sourceFull=source=>(applicationAttemptsBySource[source]||0)>=maxSourceJobs||(sourceCounts.get(source)||0)>=maxSourceInspections;
const browserSearchesBySource={};
const applicationAttemptsBySource={};
const candidatesBySource={};
const seen=new Set(),seenRequisitions=new Set();
const history=applicationHistory(logPath);
const ledger=readLedger(ledgerFile);
const maxAttempts=Math.max(1,Number(config.maxJobAttempts)||3);
let inspectionIndex=buildInspectionIndex(history,ledger);
const historicalSkip=url=>shouldSkipJob(url,history,ledger,maxAttempts)||inspectionRepeatReason(url,history,{skipPreviouslyInspected:config.skipPreviouslyInspected!==false,approvedRetries,inspectionIndex});
// Filter history before the discovery candidate limit, so a page full of old
// results doesn't consume the available candidate slots.
function acceptDiscoveryCandidate(url){
 if(seen.has(url)||seenRequisitions.has(inspectionIdentity(url)))return false;
 const reason=heldUrls.has(url)?'operator-readiness-hold':historicalSkip(url);
 if(reason){seen.add(url);recordSkip(reason);return false;}
 return true;
}
let searchPage;
try {
  const { acquireSearchTab }=await import('./browser.js');
  // The AutoJob-owned prelogin tab avoids an unnecessary Chrome Target.createTarget
  // at precisely the stage that previously exhausted the browser.
  runStatus('opening-search-tab');
  searchPage=await acquireSearchTab(context,loginStage);
  runStatus('searching');
} catch(error) {
  const message=String(error?.message||error);
  console.error(`CHROME STARTUP FAILED: ${message}`);
  reportFailure(error,1);finishStatus('startup-failed',runFailure.error.message,runFailure);
  console.error('No job pages were inspected and no application was submitted in this run. Last completed summary preserved.');
  await browser.close().catch(()=>{});
  process.exit(1);
}

async function attempt(job){
  const url=normalizeUrl(job.url,job.url);
  if(!url || seen.has(url) || seenRequisitions.has(inspectionIdentity(url)) || budget.exhausted) return false;
  if(heldUrls.has(url)){recordSkip('operator-readiness-hold');return false;}
  if(profileBlockedSources.has(job.source)){recordSkip('source-profile-completion-required');return false;}
  const urlSource=sourceFor(url),directSource='direct:'+new URL(url).hostname;
  if(blockedSources.has(job.source)||blockedSources.has(urlSource)||blockedSources.has(directSource)){recordSkip(`prelogin-${job.source}-needs-signin`);return false;}
  seen.add(url);
  const previous=historicalSkip(url);
  if(previous){recordSkip(previous);return false;}
  // No title-only keyword score gate: candidates often have only "Software Engineer" as link text.
  // Evaluate actual skills and remote eligibility after opening the complete posting.
  seenRequisitions.add(inspectionIdentity(url));
  discovered++;
  console.log(`\n[posting ${processed+1}/${budget.inspectionLimit}; applications ${budget.applicationAttempts}/${maxJobs}] Inspecting: ${url}`);
  let result,applicationStarted=false;
  try {
    const openedPages = new Set();
    const outcome=await runWithWatchdog({
      label:`application ${url}`, timeoutMs:watchdogMs,
      task:({signal,progress})=>processJob({context,job:{...job,url},config:runConfig,profile,resumePath,outboxDir,fitScore:0,ledgerFile,signal,progress,onApplicationStarted:()=>{applicationStarted=true;},registerPage:p=>{openedPages.add(p);if(signal.aborted)p.close({runBeforeUnload:false}).catch(()=>{});}}),
      onTimeout:()=>Promise.allSettled([...openedPages].map(p=>p.close({runBeforeUnload:false})))
    });
    if (outcome.timedOut) {
      timeouts++;
      // If Submit was already clicked, do not treat it as an ordinary retryable timeout.
      const entry=readLedger(ledgerFile).get(url);
      const uncertain=['submit-attempted','submit-clicked-unverified','submitted-pending-receipt'].includes(entry?.state);
      if (uncertain) updateLedger(ledgerFile,url,'submit-clicked-unverified',{error:'Watchdog timeout after submission began; verify manually before retrying'});
      result={timestamp:new Date().toISOString(),url,source:job.source||'',status:uncertain?'submit-clicked-unverified':'timed-out',
        blocker:uncertain?'Watchdog: 5 minutes without progress after a possible submission; do not retry without verification.':'Watchdog: 5 minutes without progress; page closed and run continued.',
        title:job.anchorText||'',company:'',fit_score:0,watchdogTimeout:true};
    } else if (outcome.error) throw outcome.error;
    else result=outcome.value;
  }
  catch(error){
    result={timestamp:new Date().toISOString(),url,source:job.source||'',status:'error',blocker:String(error?.message||error),title:job.anchorText||'',company:'',fit_score:0};
  }
  appendLog(logPath,result);
  if(job.source==='jobicy'&&result.status==='skipped-not-application-form'&&/profile editor/i.test(result.blocker||''))profileBlockedSources.add(job.source);
  if((['needs-review','authentication-required','blocked','submit-clicked-unverified'].includes(result.status)||/profile editor/i.test(result.blocker||'')))assistanceQueue.push({url:result.url,source:result.source,company:result.company,title:result.title,status:result.status,blocker:result.blocker,artifact:result.artifact_path,action:result.status==='submit-clicked-unverified'?'Read-only confirmation check; never resubmit':result.status==='blocked'||result.status==='authentication-required'?'Operator must resolve authentication/human verification':'Inspect captured form; only fill explicit facts, leave agreements and final submit to normal validation'});
  if(result.cover_letter_used==='generated')coverLettersGenerated++;
  simplifyClicks += Number(result.simplifyClicks || 0);
  simplifyStartClicks += Number(result.simplifyStartClicks || 0);
  if (Number(result.simplifyClicks || 0)>0 || Number(result.simplifyStartClicks || 0)>0) simplifyUsed++;
  // Keep per-run dedup + uncertainty in sync without reparsing the CSV per job.
  const previousRecord=history.get(url)||{};
  history.set(url,{...previousRecord,last:result.status,inspections:(previousRecord.inspections||0)+1,lastInspectedAt:result.timestamp||new Date().toISOString(),permanent:previousRecord.permanent||['submitted-confirmed','submitted-verified','submitted-email-confirmed','already-applied','skipped-title','skipped-not-clearly-remote'].includes(result.status),uncertain:previousRecord.uncertain||['submitted-pending-receipt','submit-clicked-unverified','submission-unverified','submit-attempted'].includes(result.status)});
  inspectionIndex=buildInspectionIndex(history,readLedger(ledgerFile));
  // Count genuine application workflows, not candidate pages rejected by fit/remote gates.
  const started=applicationStarted || result.applicationStarted===true ||
    ['submitted-confirmed','submitted-pending-receipt','submit-clicked-unverified','submission-failed'].includes(result.status);
  budget.record({applicationStarted:started});
  processed=budget.inspected;
  runStatus('searching','',{jobsProcessed:processed,applicationAttempts:budget.applicationAttempts,searches});
  if(started) applicationAttemptsBySource[job.source||'unknown']=(applicationAttemptsBySource[job.source||'unknown']||0)+1;
  if(result.browserSuccessObserved)counts.browserSuccessObserved++;
  switch(result.status){
    case 'submitted-confirmed':counts.confirmed++;break;
    case 'submitted-pending-receipt':counts.pendingReceipt++;break;
    case 'submit-clicked-unverified':counts.unverified++;break;
    case 'submission-failed':counts.failed++;break;
    case 'blocked':counts.blocked++;break;
    case 'ready-no-submit-button':counts.readyNoSubmit++;break;
    case 'ready-for-submit':counts.ready++;break;
    case 'needs-review':counts.needsReview++;break;
    case 'already-applied':counts.alreadyApplied++;break;
    case 'skipped-not-individual-job':counts.invalidJob++;break;
    case 'authentication-required':counts.loginRequired++;break;
    case 'timed-out':counts.timedOut++;break;
    case 'error':counts.errors++;break;
    default:counts.other++;break;
  }
  console.log(`RESULT ${result.status}: ${result.title||job.anchorText||url}`);
  if(result.blocker) console.log(`  Reason: ${result.blocker}`);
  if(result.artifact_path) console.log(`  Screenshot/HTML: outbox/${result.artifact_path}`);
  return true;
}

function sourceFor(url){
  try{
    const host=new URL(url).hostname;
    for(const [name,def] of Object.entries(SOURCE_DEFS)){
      if((def.hosts||[]).some(h=>host===h||host.endsWith(`.${h}`))) return name;
    }
  }catch{}
  return 'companycareers';
}

try {
  // Newly resolved answers and explicit retries must actually be revisited,
  // rather than waiting for a search engine to rediscover the same link.
  for(const raw of [...approvedRetries,...(config.jobUrls||[])]){
    if(budget.exhausted)break;
    const url=typeof raw==='string'?raw:raw.url;
    if(!url) continue;
    await attempt({url,source:typeof raw==='object' && raw.source?raw.source:sourceFor(url),query:'direct link',anchorText:typeof raw==='object'?raw.title||'':''});
  }
  // Public, structured feeds are first: fewer brittle search result pages.
  // Search engines/site-specific pages remain useful fallback sources.
  for(const jobBatch of discoveryPlan.feeds){
    if(budget.exhausted)break;
    if(blockedSources.has(jobBatch.source)){recordSkip(`prelogin-${jobBatch.source}-needs-signin`);continue;}
    try{
      console.log(`\nFetching ${jobBatch.source} remote listings (public API)...`);
      const outcome=await runWithWatchdog({label:`feed ${jobBatch.source}`,timeoutMs:watchdogMs,
        task:({signal})=>discoverFromFeed(jobBatch.source,config,Number(config.maxFeedCandidates)||100,{signal})});
      if(outcome.timedOut){timeouts++;recordSkip(`feed-${jobBatch.source}-timeout`);continue;}
      if(outcome.error)throw outcome.error;
      const found=outcome.value;
      feedsLoaded++;feedLinks+=found.length;
      candidatesBySource[jobBatch.source]=(candidatesBySource[jobBatch.source]||0)+found.length;
      console.log(`  ${found.length} filtered listings in feed`);
      let sourceCount=0;
      for(const job of found){
        if(budget.exhausted || sourceFull(jobBatch.source) || profileBlockedSources.has(jobBatch.source) || (pilot&&sourceCount>=3)) break;
        if(await attempt(job)){sourceCount++;sourceCounts.set(jobBatch.source,sourceCount);}
      }
      sourceCounts.set(jobBatch.source,sourceCount);
    }catch(error){
      console.warn(`  Feed unavailable: ${String(error.message||error).slice(0,200)}. Other sources will continue.`);
    }
  }
  // Fair round-robin: every enabled site gets a turn before any site consumes a second query.
  const deferred=[];
  for(const [taskIndex,task] of discoveryPlan.browserTasks.entries()){
    if(budget.exhausted)break;
    const source=task.source,query=task.query;
    if(blockedSources.has(source)){recordSkip(`prelogin-${source}-needs-signin`);continue;}
    let sourceCount=sourceCounts.get(source)||0;
    if(sourceFull(source))continue;
    searches++;
    runStatus('searching',source,{jobsProcessed:processed,applicationAttempts:budget.applicationAttempts,searches});
    browserSearchesBySource[source]=(browserSearchesBySource[source]||0)+1;
    console.log(`\nSearching ${source}: ${query} (${searches}/${maxSearches})`);
    let found=[];
    try {
      const pageForSearch=searchPage;
      const outcome=await runWithWatchdog({label:`search ${source}: ${query}`,timeoutMs:watchdogMs,
        task:({signal,progress})=>discoverFromSource(pageForSearch,source,query,Math.min(30,perSearchCandidates,maxSourceInspections-sourceCount),Math.max(1,Number(config.maxPagesPerSearch)||2),config,{signal,progress,acceptCandidate:acceptDiscoveryCandidate}),
        onTimeout:()=>pageForSearch.close({runBeforeUnload:false})});
      if(outcome.timedOut){
        timeouts++;recordSkip(`search-${source}-timeout`);
        const reset=await runWithWatchdog({label:'restore browser search tab',timeoutMs:watchdogMs,
          task:({signal})=>context.newPage().then(page=>{if(signal.aborted){page.close().catch(()=>{});throw signal.reason;}return page;})});
        if(reset.timedOut || reset.error){
          throw reset.error||new Error('Browser stopped responding while restoring the search tab');
        }
        searchPage=reset.value;searchPage.setDefaultTimeout(8500);
        console.warn(`  Search stalled; moved to the next configured search/site.`);
        continue;
      }
      if(outcome.error)throw outcome.error;
      found=outcome.value;
    } catch(error){if(searchPage.isClosed())throw error;console.warn(`  Search failed: ${String(error.message||error).slice(0,180)}`);}
    browserLinks+=found.length;
    candidatesBySource[source]=(candidatesBySource[source]||0)+found.length;
    console.log(`  ${found.length} candidate link(s) found.`);
    const quota=expandedPilot?firstPassQuota(budget.inspectionLimit-budget.inspected,discoveryPlan.browserTasks.length-taskIndex):Infinity;
    let inspectedHere=0;const extras=[];
    for(const job of found){
      if(budget.exhausted||sourceFull(source))break;
      if(inspectedHere>=quota){extras.push(job);continue;}
      const attempted=await attempt(job);
      if(attempted)inspectedHere++;
      if(attempted){sourceCount++;sourceCounts.set(source,sourceCount);}
    }
    sourceCounts.set(source,sourceCount);
    if(extras.length)deferred.push({source,jobs:extras});
  }
  while(deferred.length&&!budget.exhausted){
    const group=deferred.shift();if(sourceFull(group.source))continue;
    const job=group.jobs.shift();if(await attempt(job))sourceCounts.set(group.source,(sourceCounts.get(group.source)||0)+1);
    if(group.jobs.length)deferred.push(group);
  }
} catch(error) {
  reportFailure(error,1);
  throw error;
} finally {
  runStatus('reconciling-receipts','',{jobsProcessed:processed,applicationAttempts:budget.applicationAttempts,searches});
  await settleWithin(searchPage.close().catch(()=>{}),5000);
  await settleWithin(browser.close().catch(()=>{}),5000);
  let gmailSummary={status:'disabled',totalEmailConfirmed:0,newlyEmailConfirmed:0};
  if(config.gmailVerification?.enabled!==false && !dryRun){
    try{
      const check=await runWithWatchdog({label:'Gmail receipt check',timeoutMs:watchdogMs,
        task:({signal})=>verifyGmailReceipts({root,signal,maxMessages:Math.max(1,Math.min(500,Number(config.gmailVerification?.maxMessagesPerAccount)||400))})});
      gmailSummary=check.timedOut?{status:'check-timeout',errors:['Gmail check exceeded the five-minute timeout']}:
        check.error?{status:'check-error',errors:[check.error.message||String(check.error)]}:check.value;
    }catch(error){gmailSummary={status:'check-error',errors:[String(error.message||error)]};}
  }
  fs.mkdirSync(outboxDir,{recursive:true});
  fs.writeFileSync(path.join(outboxDir,'gmail-verification-summary.json'),JSON.stringify(gmailSummary,null,2));
  fs.writeFileSync(path.join(outboxDir,'desktop-assistance-queue.json'),JSON.stringify({createdAt:new Date().toISOString(),pid:process.pid,items:assistanceQueue},null,2));
  const summary={pid:process.pid,startedAt,build,watchdogTimeoutMs:watchdogMs,watchdogTimeoutCount:timeouts,createdAt:new Date().toISOString(),kind:dryRun?'dry-run':expandedPilot?'live-monitored':pilot?'live-pilot':'live-attempt',jobsProcessed:processed,applicationAttempts:budget.applicationAttempts,postingsInspectionLimit:budget.inspectionLimit,candidatesOpened:discovered,searches,searchBudget:maxSearches,plannedBrowserSearches:discoveryPlan.browserTasks.length,feedsLoaded,feedLinks,browserLinks,simplifyClicks,simplifyStartClicks,simplifyUsed,coverLettersGenerated,loginStage:{enabled:loginStage.enabled!==false,manualAcknowledgment:loginStage.enabled!==false,sitesOpened:loginStage.report?.siteCount||0,blockedSources:[...blockedSources],autoEnabledSources:loginStage.report?.autoEnabled||[],reportFile:loginStage.report?path.join(root,'data','prelogin-status.json'):null},discoverySources:discoveryPlan.sourceCount,browserSearchesBySource,applicationAttemptsBySource,postingsInspectedBySource:Object.fromEntries(sourceCounts),candidatesBySource,profileBlockedSources:[...profileBlockedSources],...counts,skippedReasons,
    statusDefinitions:{confirmed:'Browser evidence only; NOT included in successful email-confirmed count',browserSuccessObserved:'New positive employer-page text with saved evidence; not an independent email receipt',pendingReceipt:'Browser message or success URL; independent receipt pending',unverified:'Submit was clicked; status uncertain—do not retry automatically',emailConfirmed:'Unique job and employer matched to an affirmative Gmail acknowledgement'},
    gmailVerification:gmailSummary,
    actualEmployerEmailConfirmations:gmailSummary.totalEmailConfirmed??null,
    actualEmployerEmailConfirmationsExplanation:'Only unique positive Gmail-confirmed job receipts count as successful submissions; missing receipts remain unconfirmed.',
    logPath,ledgerFile,evidenceDirectory:path.join(outboxDir,'verification')};
  fs.mkdirSync(outboxDir,{recursive:true});
  if(runFailure){
    fs.writeFileSync(path.join(outboxDir,'failed-run-summary-'+process.pid+'.json'),JSON.stringify({...summary,kind:'failed-run',failure:runFailure},null,2));
    finishStatus('crashed',runFailure.error.message,{...runFailure,jobsProcessed:processed,applicationAttempts:budget.applicationAttempts,searches});
  }else{
    fs.writeFileSync(path.join(outboxDir,'last-run-summary.json'),JSON.stringify(summary,null,2));
    finishStatus('summary-saved','',{jobsProcessed:processed,applicationAttempts:budget.applicationAttempts,searches});
  }
  console.log(`\n============= RUN RESULTS =============\nPostings inspected: ${processed}/${budget.inspectionLimit}\nApplication workflows started: ${budget.applicationAttempts}/${maxJobs}\nNew email-confirmed receipts (including older jobs): ${gmailSummary.newlyEmailConfirmed??'Not checked'}\nCumulative email-confirmed receipts: ${gmailSummary.totalEmailConfirmed??'Not checked'}\nGmail verification: ${gmailSummary.status}\nEmployer-page success with saved evidence: ${counts.browserSuccessObserved}\nIndependently browser-verified (not employer email): ${counts.confirmed}\nSubmitted, awaiting second proof: ${counts.pendingReceipt}\nSubmit attempted, outcome unknown: ${counts.unverified}\nReview/blockers: ${counts.needsReview+counts.blocked+counts.loginRequired}\nTimed-out items: ${timeouts} (skipped)\nOther outcomes: ${counts.other+counts.failed+counts.errors+counts.invalidJob+counts.alreadyApplied}\nFeeds loaded: ${feedsLoaded}; feed candidates: ${feedLinks}\nBrowser searches: ${searches}; browser candidates: ${browserLinks}\nAccount sites enabled: ${(loginStage.report?.autoEnabled||[]).join(', ')||'(prelogin disabled)'}\nSites paused for sign-in/security challenge: ${[...blockedSources].join(', ')||'none'}\nJob-specific cover letters generated: ${coverLettersGenerated}\nSimplify Start Application clicks: ${simplifyStartClicks}; autofill clicks: ${simplifyClicks}; jobs using Simplify: ${simplifyUsed} (not verified submissions)\nLog: ${logPath}\nProof: ${path.join(outboxDir,'verification')}\n=======================================`);
  if(!processed) console.warn('No applications were opened. Check sign-in, search source results, strict filters, or put direct links in config.jobUrls.');
}
