import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {saveAnswer,readAnswers,matchingAnswer} from '../src/answer-bank.js';
import {runReadiness} from '../src/readiness.js';
import {collectScreeningReview,fillStoredScreening} from '../src/screening-questions.js';
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'autojob-answers-'));
const job={url:'https://example.test/job/1',company:'Example'};
const q={question:'What kind of work setup do you prefer?',type:'single-select',options:['Remote','Hybrid','Onsite']};
test('persist exact questions and answers, default posting scope and explicit reusable scope',()=>{
 const root=temp();try{
 saveAnswer(root,job,q,'Remote');
 let records=readAnswers(root);
 assert.equal(records[0].answer,'Remote');assert.deepEqual(records[0].options,q.options);
 assert.equal(matchingAnswer(records,job,q).answer,'Remote');
 assert.equal(matchingAnswer(records,{url:'https://example.test/job/2'},q),null);
 saveAnswer(root,job,q,'Remote','reusable');records=readAnswers(root);
 assert.equal(matchingAnswer(records,{url:'https://example.test/job/2'},q).answer,'Remote');
 assert.equal(matchingAnswer(records,job,{...q,options:['Remote','Hybrid']}),null);
 assert.equal(matchingAnswer(records,job,{...q,question:'What kind of work setup do you NOT prefer?'}),null);
 assert.throws(()=>saveAnswer(root,job,{...q,question:'I agree to the terms'},'Remote'));
 assert.throws(()=>saveAnswer(root,job,q,'Not an option'));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('answer survives cancel, subsequent run recognizes it, invalid command reprompts',async()=>{
 const root=temp();try{
 const j={...job,blocker:'Required fields',questions:[q]};
 const run=answers=>runReadiness({root,config:{},profile:{},logger:{log(){},warn(){}},probe:async()=>({ok:true}),queue:()=>({jobs:[j],technical:[]}),ask:async()=>answers.shift()});
 const canceled=await run(['1','CANCEL']);assert.equal(canceled.proceed,false);assert.equal(readAnswers(root)[0].answer,'Remote');
 const r=await run(['bad command','PREPARED','bad start','START']);assert.equal(r.proceed,true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('live native dropdown captures and reuses exact choices; changed options remain unanswered',{skip:process.env.RUN_BROWSER_TESTS!=='1'},async()=>{
 const root=temp(),browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{
 const page=await browser.newPage();
 const form=options=>'<form><label for="pref">What kind of work setup do you prefer?</label><select id="pref" required><option value="">Select</option>'+options.map(x=>'<option>'+x+'</option>').join('')+'</select></form>';
 await page.setContent(form(q.options));
 const scope=page.locator('form');
 const [captured]=await collectScreeningReview(scope);
 assert.equal(captured.question,q.question);assert.equal(captured.answered,false);
 saveAnswer(root,job,captured,'Remote','reusable');
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),1);
 assert.equal(await page.locator('#pref').inputValue(),'Remote');
 await page.setContent(form(['Remote','Hybrid']));
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),0);
 assert.equal(await page.locator('#pref').inputValue(),'');
 const radios=options=>'<form><fieldset><legend>'+q.question+'</legend>'+options.map(x=>'<label><input type="radio" name="pref" value="'+x+'">'+x+'</label>').join('')+'</fieldset></form>';
 await page.setContent(radios(q.options));
 saveAnswer(root,job,q,'Remote','reusable');
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),1);
 assert.equal(await page.locator('input[value="Remote"]').isChecked(),true);
 await page.setContent(radios(['Remote','Hybrid']));
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),0);
 assert.equal(await page.locator('input[value="Remote"]').isChecked(),false);
 }finally{await browser.close();fs.rmSync(root,{recursive:true,force:true});}
});
