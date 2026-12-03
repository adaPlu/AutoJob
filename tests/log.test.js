// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCsv, readLog, appendLog, ensureLog, applicationHistory, shouldSkipJob, inspectionRepeatReason, buildInspectionIndex, HEADER } from '../src/log.js';
import { readLedger, updateLedger } from '../src/submission-ledger.js';
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(),'jobauto-test-')); }
test('CSV handles quoted commas and linebreaks, old schema migration preserves data',()=>{
  const dir=tmp();try {
    const file=path.join(dir,'application-log.csv');
    fs.writeFileSync(file,'timestamp,company,title,url,status,blocker\n2026-01-01,"Nile, Inc.","Engineer, ML",https://jobs.example.com/x,submission-unverified,"Line 1\nLine 2"\n');
    ensureLog(file);
    const rows=readLog(file);
    assert.equal(rows.length,1);
    assert.equal(rows[0].company,'Nile, Inc.');
    assert.equal(rows[0].blocker,'Line 1\nLine 2');
    assert.equal(rows[0].status,'submission-unverified');
    assert.equal(parseCsv(fs.readFileSync(file,'utf8'))[0].length,HEADER.length);
    assert.ok(fs.existsSync(file+'.pre-v1.3-backup'));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('confirmed and uncertain statuses are skipped, definite failure is retryable',()=>{
  const dir=tmp();try {
    const file=path.join(dir,'log.csv');
    appendLog(file,{url:'https://jobs.example.com/a?utm_source=abc',status:'submitted-confirmed'});
    appendLog(file,{url:'https://jobs.example.com/b',status:'submit-clicked-unverified'});
    appendLog(file,{url:'https://jobs.example.com/c',status:'submission-failed'});
    appendLog(file,{url:'https://jobs.example.com/d',status:'error'});
    let history=applicationHistory(file);
    assert.ok(shouldSkipJob('https://jobs.example.com/a',history,new Map()));
    assert.ok(shouldSkipJob('https://jobs.example.com/b',history,new Map()));
    assert.equal(shouldSkipJob('https://jobs.example.com/c',history,new Map()),'');
    assert.equal(shouldSkipJob('https://jobs.example.com/d',history,new Map()),'');
    appendLog(file,{url:'https://jobs.example.com/b',status:'manual-confirmed-not-submitted'});
    history=applicationHistory(file);
    assert.equal(shouldSkipJob('https://jobs.example.com/b',history,new Map()),'');
    for (let i=0;i<2;i++) appendLog(file,{url:'https://jobs.example.com/d',status:'error'});
    assert.equal(shouldSkipJob('https://jobs.example.com/d',applicationHistory(file),new Map(),3),'retry-limit-reached');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('write-ahead ledger blocks interrupted, uncertain and pending submissions',()=>{
  const dir=tmp();try {
    const file=path.join(dir,'submit-ledger.json');
    const url='https://jobs.example.com/position/abc';
    updateLedger(file,url,'submit-attempted',{button:'Submit application'});
    assert.equal(shouldSkipJob(url,new Map(),readLedger(file)),'submit-ledger-submit-attempted');
    updateLedger(file,url,'submitted-pending-receipt');
    assert.equal(shouldSkipJob(url,new Map(),readLedger(file)),'submit-ledger-submitted-pending-receipt');
    updateLedger(file,url,'manual-confirmed-not-submitted');
    assert.equal(shouldSkipJob(url,new Map(),readLedger(file)),'');
    updateLedger(file,url,'submission-failed');
    assert.equal(shouldSkipJob(url,new Map(),readLedger(file)),'');
    fs.writeFileSync(file,'corrupt');
    assert.throws(()=>readLedger(file),/Cannot safely read/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('resolvable form review does not permanently lock the submission ledger', () => {
 const hist=new Map(), ledger=new Map([['https://example.org/job/123',{state:'needs-review'}]]);
 assert.equal(shouldSkipJob('https://example.org/job/123',hist,ledger,3),'');
 ledger.set('https://example.org/job/123',{state:'submit-attempted'});
 assert.match(shouldSkipJob('https://example.org/job/123',hist,ledger,3),/submit-ledger/);
});

test('saved application history blocks a second run for tracked versions of one job',()=>{
  const dir=tmp();
  try {
    const file=path.join(dir,'application-log.csv');
    const base='https://www.linkedin.com/jobs/view/4488434259/';
    appendLog(file,{url:base+'?alternateChannel=search&isJobSearch=false',status:'submit-clicked-unverified'});
    // Emulate a new process: recreate the history from disk, not an in-memory set.
    const reloaded=applicationHistory(file);
    assert.equal(shouldSkipJob(base,reloaded,new Map()),'previous-unverified-submit-requires-review');
    assert.equal(shouldSkipJob(base+'?searchId=another',reloaded,new Map()),'previous-unverified-submit-requires-review');
    assert.equal(shouldSkipJob('https://www.linkedin.com/jobs/view/4488434260/',reloaded,new Map()),'');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('legacy ledger tracking aliases survive upgrade and avoid duplicate submit after restart',()=>{
  const dir=tmp();
  try {
    const file=path.join(dir,'submit-ledger.json');
    const base='https://www.linkedin.com/jobs/view/4488434259/';
    const alias=base+'?alternateChannel=search&isJobSearch=false';
    // Simulate a crash after recording intent but before appending the CSV log.
    fs.writeFileSync(file,JSON.stringify({[alias]:{state:'submit-attempted',url:alias,updatedAt:'2026-11-01T00:00:00Z'}}));
    assert.equal(shouldSkipJob(base,new Map(),readLedger(file)),'submit-ledger-submit-attempted');
    assert.equal(readLedger(file).size,1);
    // If alias records conflict, prefer the protective state until a deliberate
    // manual resolution, instead of accidentally permitting a second submit.
    fs.writeFileSync(file,JSON.stringify({
      [alias]:{state:'submit-attempted',url:alias,updatedAt:'2026-11-01T00:00:00Z'},
      [base]:{state:'needs-review',url:base,updatedAt:'2026-11-02T00:00:00Z'}
    }));
    assert.equal(shouldSkipJob(base,new Map(),readLedger(file)),'submit-ledger-submit-attempted');
    updateLedger(file,base,'submit-clicked-unverified');
    assert.equal(readLedger(file).size,1,'subsequent writes must consolidate aliases into a single job entry');
    assert.equal(shouldSkipJob(alias,new Map(),readLedger(file)),'submit-ledger-submit-clicked-unverified');
    assert.equal(shouldSkipJob('https://www.linkedin.com/jobs/view/4488434260/',new Map(),readLedger(file)),'');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test('previous invalid and review postings are held before discovery, with deliberate retry only',()=>{
 const dir=tmp();try{const file=path.join(dir,'log.csv');const a='https://jobs.example.com/a',b='https://jobs.example.com/b',c='https://jobs.example.com/c';for(let i=0;i<22;i++)appendLog(file,{url:a,status:'needs-review'});appendLog(file,{url:b,status:'skipped-not-individual-job'});appendLog(file,{url:c,status:'submit-clicked-unverified'});const hist=applicationHistory(file);assert.equal(hist.get(a).inspections,22);assert.equal(inspectionRepeatReason(a,hist),'previously-inspected-held');assert.equal(inspectionRepeatReason(b,hist),'previously-inspected-held');assert.equal(inspectionRepeatReason(a,hist,{approvedRetries:new Set([a])}),'');assert.ok(shouldSkipJob(c,hist,new Map()));assert.equal(inspectionRepeatReason('https://jobs.example.com/new',hist),'');}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('stable ATS requisition aliases are held without merging distinct IDs',()=>{
 const a='https://jobs.ashbyhq.com/acme/11111111-1111-1111-1111-111111111111';const b='https://careers-acme.icims.com/jobs/123/software-engineer/job?width=900';const hist=new Map([[a,{uncertain:true}],[b,{last:'needs-review'}]]);const inspectionIndex=buildInspectionIndex(hist);assert.equal(inspectionRepeatReason(a+'/application?visit=2',hist,{inspectionIndex,approvedRetries:new Set([a+'/application?visit=2'])}),'protected-requisition-alias');assert.equal(inspectionRepeatReason(b.replace('900','1200'),hist,{inspectionIndex}),'previously-inspected-held');assert.equal(inspectionRepeatReason(b.replace('/123/','/124/'),hist,{inspectionIndex}),'');
});


test('an old unprotected alias cannot override a protected requisition record',()=>{const a='https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111',b=a+'/apply';const hist=new Map([[a,{uncertain:true}],[b,{last:'needs-review'}]]);assert.equal(inspectionRepeatReason(b,hist,{inspectionIndex:buildInspectionIndex(hist),approvedRetries:new Set([b]),skipPreviouslyInspected:false}),'protected-requisition-alias');});
