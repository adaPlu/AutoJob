// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {shouldSkipLowFit,tailorResume} from '../src/resume-tailoring.js';

test('low fit is informational when explicitly configured, including negative scores',()=>{
  for(const score of [-100,-8,0,1,2,10])assert.equal(shouldSkipLowFit(score,{minFitScore:2,skipLowFit:false}),false);
  assert.equal(shouldSkipLowFit(1,{minFitScore:2}),true);
  assert.equal(shouldSkipLowFit(2,{minFitScore:2}),false);
});
test('missing resume or disabled tailoring falls back without inventing a resume',()=>{
  const args={resumePath:'missing-original.pdf',outboxDir:'unused'};
  assert.deepEqual(tailorResume({...args,config:{tailorResume:true}}),{path:args.resumePath,tailored:false,reason:'original PDF unavailable'});
  assert.equal(tailorResume(args).reason,'disabled');
});
