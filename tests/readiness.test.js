import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {probeGmail,runReadiness,buildReadinessQueue,selectedOptions} from '../src/readiness.js';
import {appendLog} from '../src/log.js';
import {hashJob} from '../src/submission-ledger.js';
const quiet={log(){},warn(){}};
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'autojob-ready-'));
test('Gmail probe requires every expected account, no token values in report',async()=>{
 const r=await probeGmail('',{gmailVerification:{requiredAccounts:['a@example.test','b@example.test','c@example.test']}},{
 load:()=>({}),list:()=>[{email:'a@example.test'},{email:'b@example.test'}],
 authorize:async(_,a)=>{if(a.email.startsWith('b'))throw Error('secret');return 'secret-token';},
 get:async()=>({emailAddress:'a@example.test'})});
 assert.equal(r.ok,false);
 assert.deepEqual(r.accounts.map(a=>a.state),['verified','reauthorize-or-check-connection','not-connected']);
 assert.ok(!JSON.stringify(r).includes('secret'));
});
test('Gmail failure cancels before job review or start',async()=>{
 const root=temp();try{
 const r=await runReadiness({root,config:{},profile:{},logger:quiet,probe:async()=>({ok:false}),queue:()=>({jobs:[{url:'https://example.test/1'}],technical:[]}),ask:async()=> 'CANCEL'});
 assert.equal(r.proceed,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('readiness auto-holds uncaptured postings, requires extension check and final START',async()=>{
 const root=temp();try{
 const job={url:'https://jobs.lever.co/example/123',company:'Example',questions:[],blocker:'Required fields'};
 const answers=['SIMPLIFY READY','START'];
 const r=await runReadiness({root,config:{simplifyCopilot:{enabled:true}},profile:{},logger:quiet,probe:async()=>({ok:true}),queue:()=>({jobs:[job],technical:[]}),ask:async()=>answers.shift()});
 assert.equal(r.proceed,true);assert.deepEqual(r.heldUrls,[job.url]);assert.equal(answers.length,0);
 const canceled=await runReadiness({root,config:{},profile:{},logger:quiet,probe:async()=>({ok:true}),queue:()=>({jobs:[],technical:[]}),ask:async()=> 'CANCEL'});
 assert.equal(canceled.proceed,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('unidentified and legal blockers are automatically held without questions',async()=>{
 const root=temp();try{
 const jobs=[{url:'https://example.test/1',questions:[],blocker:'Required fields'},{url:'https://example.test/2',questions:[],blocker:'Legal acknowledgement'}];
 const answers=['START'];
 const r=await runReadiness({root,config:{},profile:{},logger:quiet,probe:async()=>({ok:true}),queue:()=>({jobs,technical:[]}),ask:async()=>answers.shift()});
 assert.equal(r.proceed,true);assert.deepEqual(r.heldUrls,jobs.map(j=>j.url));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('queue ignores protected, superseded and technical cases; captures actual unanswered options',()=>{
 const root=temp();try{
 const log=path.join(root,'data','application-log.csv'),timestamp=new Date().toISOString();
 const a='https://jobs.lever.co/example/a',b='https://jobs.lever.co/example/b',c='https://jobs.lever.co/example/c';
 for(const [url,status,blocker] of [[a,'needs-review','Required fields need truthful answers'],[b,'submit-clicked-unverified',''],[b,'needs-review','Required fields'],[c,'needs-review','No application button found']])appendLog(log,{timestamp,url,status,blocker,source:'lever'});
 const folder=path.join(root,'outbox','review-questions');fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(folder,hashJob(a)+'.json'),JSON.stringify({questions:[{question:'Work setup preference?',options:['Remote','Hybrid'],answered:false},{question:'Optional answered',options:['Yes','No'],answered:true}]}));
 const q=buildReadinessQueue(root,{sources:['lever']},{applicationAnswers:{'Work setup preference?':'Remote'}});
 assert.equal(q.jobs.length,1);assert.equal(q.jobs[0].questions[0].hasSavedAnswer,true);assert.equal(q.technical.length,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('exact screening choices are job scoped and never written into readiness report',async()=>{
 const root=temp();try{
 const job={url:'https://example.test/1',blocker:'Required fields',questions:[{question:'Work preference?',required:true,type:'single-select',options:['Remote','Hybrid']},{question:'Consent?',required:true,type:'single-select',options:['Yes','No'],manualOnly:true}]};
 const answers=['invalid','1','START'];
 const r=await runReadiness({root,config:{},profile:{},logger:quiet,probe:async()=>({ok:true}),queue:()=>({jobs:[job],technical:[]}),ask:async()=>answers.shift()});
 assert.deepEqual(r.jobAnswers.get(job.url),{'Work preference?':'Remote'});
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'outbox','readiness-report.json'))).jobAnswers,undefined);
 assert.equal(fs.readdirSync(path.join(root,'data','screening-answers')).length,1);
 assert.equal(selectedOptions(job.questions[0],'1,2'),null);
 assert.equal(selectedOptions(job.questions[0],'3'),null);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
