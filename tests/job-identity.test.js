import test from 'node:test';
import assert from 'node:assert/strict';
import {matchProtectedJob,employerFromPostingUrl} from '../src/job-identity.js';
import {awaitingReceiptJobs,matchGmailReceipts} from '../src/gmail-verification.js';
test('same employer and title with distinct URLs is held for review, not assumed submitted',()=>{
 const old={url:'https://jobs.lever.co/jobgether/old',company:'Jobgether',title:'Jobgether - Lead Python Full-Stack Developer',state:'submit-clicked-unverified'};
 const next={...old,url:'https://jobs.lever.co/jobgether/new',title:'Lead Python Full Stack Developer'};
 assert.equal(matchProtectedJob(next,[old]),old);
 assert.equal(matchProtectedJob({...next,company:'Different company'},[old]),null);
 assert.equal(matchProtectedJob(next,[{...old,state:'needs-review'}]),null);
});
test('employer identity and explicit resume receipt on aggregator posting',()=>{
 const url='https://www.remoterocketship.com/us/company/exampleco/jobs/senior-full-stack-typescript-developer/';
 assert.equal(employerFromPostingUrl(url),'exampleco');
 const ts='2026-11-27T00:40:28Z';
 const jobs=awaitingReceiptJobs([{url,company:'Remote Rocketship',title:'Senior Full-Stack TypeScript Developer - Node.js, APIs, React',timestamp:ts,status:'submitted-pending-receipt'}]);
 const mail={id:'fixture',from:'Recruiter <candidate@exampleco.breezy-mail.com>',subject:'Re: Exampleco opportunity',bodySnippet:'We have successfully received your resume in reply to the Senior Full-Stack TypeScript Developer (Node.js/APIs/React) job opening.',receivedAt:'2026-11-27T15:00:13Z'};
 assert.equal(matchGmailReceipts(jobs,[mail],{now:Date.parse('2026-11-28T00:00:00Z')}).accepted.length,1);
 assert.equal(matchGmailReceipts(jobs,[{...mail,bodySnippet:'We received your resume for a different role.'}],{now:Date.parse('2026-11-28T00:00:00Z')}).accepted.length,0);
});

test('known corporate alias plus identical requisition is held, unrelated employer is not',()=>{
 const old={url:'https://example.test/jobs/IRC308813',company:'GlobalLogic',title:'Backend Developer IRC308813',state:'submit-clicked-unverified'};
 const next={url:'https://other.test/jobs/IRC308813',company:'Hitachi',title:'Software Engineer IRC308813'};
 assert.equal(matchProtectedJob(next,[old]),old);
 assert.equal(matchProtectedJob({...next,company:'Unrelated'},[old]),null);
});
