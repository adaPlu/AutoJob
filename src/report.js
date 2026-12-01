// SPDX-License-Identifier: MIT
// Local report: never conflates opened listings, clicked buttons, and employer receipts.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readLog} from './log.js';
import {reportContext} from './report-context.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const log=path.join(root,'data','application-log.csv');
const rows=readLog(log);
const verifiedUrls=new Set(rows.filter(r=>r.status==='submitted-email-confirmed').map(r=>r.url));
const {current,summary:parsed,previous,outcome,canceled,diagnostic}=reportContext(root,{launcher:process.argv.includes('--launcher')});
const statuses={};for(const r of rows)statuses[r.status]=(statuses[r.status]||0)+1;
console.log('\n=========== APPLICATION EVIDENCE ===========');
console.log(`Total historical log rows: ${rows.length}`);
console.log(`Current run: ${current?.startedAt||outcome?.startedAt||'No current invocation recorded'}`);
console.log(`Current state: ${current?.stage||outcome?.outcome||'unknown'}`);
if(canceled)console.log('Operator readiness canceled. No searches or submissions started.');
else if(current?.detail)console.log(`Current detail: ${current.detail}`);
if(diagnostic)console.log(`Current diagnostic: ${diagnostic}`);
if(!parsed)console.log('No matching completed/partial summary for this invocation. Do not treat previous-run totals as current results.');
if(previous)console.log(`Previous completed run (historical): ${previous.createdAt||'unknown date'}`);
if(parsed){console.log(`Postings inspected: ${parsed.jobsProcessed||0}${parsed.postingsInspectionLimit?` / ${parsed.postingsInspectionLimit}`:''}`);console.log(`Application workflows started: ${parsed.applicationAttempts??'not tracked in older runs'}`);console.log(`Job-specific cover letters generated: ${parsed.coverLettersGenerated??'not tracked in older runs'}`);console.log(`Simplify Autofill clicks: ${parsed.simplifyClicks||0} across ${parsed.simplifyUsed||0} jobs (not submission receipts)`);console.log(`Candidate links found (not applications): ${Number(parsed.feedLinks||0)+Number(parsed.browserLinks||0)}`);console.log(`Employer-page success with saved evidence: ${parsed.browserSuccessObserved??'not tracked'}`);console.log(`Independently browser-confirmed submissions: ${parsed.confirmed||0}`);console.log(`Browser success but needs independent proof: ${parsed.pendingReceipt||0}`);console.log(`Submit clicked, unverified: ${parsed.unverified||0}`);console.log(`Gmail receipt check for this run: ${parsed.gmailVerification?.status||'not tracked'}`);console.log(`New matched Gmail receipts (may include older applications): ${parsed.gmailVerification?.newlyEmailConfirmed??'not tracked'}`);console.log(`Stalled items skipped by watchdog: ${parsed.watchdogTimeoutCount||0}`);}
if(parsed){
  console.log('\n----- PER-SITE AUTOMATION -----');
  const enabled=parsed.loginStage?.autoEnabledSources||[];
  const blocked=parsed.loginStage?.blockedSources||[];
  console.log(`Automatic search permitted on: ${enabled.join(', ')||'(login stage disabled or no saved information)'}`);
  console.log(`Paused pending sign-in or challenge: ${blocked.join(', ')||'none'}`);
  const counts=parsed.browserSearchesBySource||{};
  const attempts=parsed.applicationAttemptsBySource||{};
  const sites=new Set([...enabled,...Object.keys(counts),...Object.keys(attempts),...blocked]);
  for(const site of sites){
    console.log(`  ${site}: ${counts[site]||0} searches; ${attempts[site]||0} application attempts${blocked.includes(site)?' [PAUSED]':''}`);
  }
  console.log('Note: 0 attempts can mean no matching eligible job links, not necessarily that a site was disabled.');
}
console.log(`\nCumulative email-confirmed submissions (all runs): ${verifiedUrls.size}`);
console.log('Historical status rows (not unique submissions):',JSON.stringify(statuses,null,2));
console.log('\nOnly positive Gmail employer/ATS receipts uniquely matched to logged applications are counted as email-confirmed successes. No receipt does not prove a submission failed.');
console.log('============================================\n');
