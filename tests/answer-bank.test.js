import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {saveAnswer,readAnswers,matchingAnswer} from '../src/answer-bank.js';
import {runReadiness,inspectMissingQuestions} from '../src/readiness.js';
import {collectScreeningReview,fillStoredScreening} from '../src/screening-questions.js';
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'autojob-answers-'));
const job={url:'https://example.test/job/1',company:'Example'};
const q={question:'What kind of work setup do you prefer?',required:true,type:'single-select',options:['Remote','Hybrid','Onsite']};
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
 const r=await run(['bad start','START']);assert.equal(r.proceed,true);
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
 assert.equal(captured.required,true);assert.equal(captured.question,q.question);assert.equal(captured.answered,false);
 saveAnswer(root,job,captured,'Remote','reusable');
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),1);
 assert.equal(await page.locator('#pref').inputValue(),'Remote');
 await page.setContent(form(['Remote','Hybrid']));
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),0);
 assert.equal(await page.locator('#pref').inputValue(),'');
 const radios=options=>'<form><fieldset><legend>'+q.question+'</legend>'+options.map(x=>'<label><input type="radio" name="pref" value="'+x+'">'+x+'</label>').join('')+'</fieldset></form>';
 await page.setContent(radios(q.options));
 assert.equal((await collectScreeningReview(scope))[0].required,false);
 saveAnswer(root,job,q,'Remote','reusable');
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),1);
 assert.equal(await page.locator('input[value="Remote"]').isChecked(),true);
 await page.setContent(radios(['Remote','Hybrid']));
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),0);
 assert.equal(await page.locator('input[value="Remote"]').isChecked(),false);
 await page.setContent('<form><label for="notice">What is your notice period?</label><input id="notice" required></form>');
 const [text]=await collectScreeningReview(scope);
 assert.equal(text.type,'text');assert.equal(text.question,'What is your notice period?');
 saveAnswer(root,job,text,'Two weeks','reusable');
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),1);
 assert.equal(await page.locator('#notice').inputValue(),'Two weeks');
 await page.setContent('<form><label for="notice">What is your minimum salary?</label><input id="notice" required></form>');
 assert.equal(await fillStoredScreening(scope,job,readAnswers(root)),0);
 }finally{await browser.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('only new required questions are asked; saved, optional and answered questions are skipped',async()=>{
 const root=temp();try{
 const known={question:'What is your notice period?',type:'text',options:[],required:true};
 const fresh={question:'What is your preferred work setup?',type:'text',options:[],required:true};
 saveAnswer(root,job,known,'Two weeks','reusable');
 const j={...job,blocker:'Required fields',questions:[known,fresh,{...fresh,question:'Optional note',required:false},{...fresh,question:'Already filled',answered:true}]};
 const inputs=['REUSE: Remote','START'];
 const r=await runReadiness({root,config:{},profile:{},logger:{log(){},warn(){}},probe:async()=>({ok:true}),queue:()=>({jobs:[j],technical:[]}),ask:async()=>inputs.shift()});
 assert.equal(r.proceed,true);assert.equal(inputs.length,0);assert.equal(r.questionsAsked,1);assert.equal(r.questionsReused,1);
 assert.equal(matchingAnswer(readAnswers(root),{url:'https://example.test/other'},fresh).answer,'Remote');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('manual reference is saved but never automatically filled',()=>{
 const root=temp();try{
 const q={question:'What is your notice period?',type:'reference',options:[]};
 saveAnswer(root,job,q,'Example answer');
 assert.equal(readAnswers(root)[0].answer,'Example answer');assert.equal(matchingAnswer(readAnswers(root),job,q),null);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('inspection captures missing question; reuse avoids asking again on another posting',async()=>{
 const root=temp();try{
 const j={...job,blocker:'Required fields',questions:[]};
 const j2={...j,url:'https://example.test/2'};
 const captured={question:'What is your preferred work setup?',required:true,type:'dropdown',options:['Remote','Hybrid','Onsite']};
 const inputs=['REUSE: 1','START'];
 const r=await runReadiness({root,config:{},profile:{},logger:{log(){},warn(){}},probe:async()=>({ok:true}),queue:()=>({jobs:[j,j2],technical:[]}),inspect:async()=>({questions:[captured]}),ask:async()=>inputs.shift()});
 assert.equal(r.proceed,true);assert.deepEqual(r.heldUrls,[]);assert.equal(r.questionsAsked,1);assert.equal(r.questionsReused,1);
 assert.equal(matchingAnswer(readAnswers(root),j2,captured).answer,'Remote');
 assert.equal(matchingAnswer(readAnswers(root),job,{...captured,options:['Remote','Hybrid']}),null);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('SKIP holds posting and does not save an answer',async()=>{
 const root=temp();try{
 const j={...job,blocker:'Required fields',questions:[q]};
 const inputs=['SKIP','START'];
 const r=await runReadiness({root,config:{},profile:{},logger:{log(){},warn(){}},probe:async()=>({ok:true}),queue:()=>({jobs:[j],technical:[]}),ask:async()=>inputs.shift()});
 assert.equal(r.proceed,true);assert.deepEqual(r.heldUrls,[job.url]);assert.equal(readAnswers(root).length,0);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('read-only direct ATS inspection captures required questions without submitting or touching existing tabs',{skip:process.env.RUN_BROWSER_TESTS!=='1'},async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{
 const ctx=await browser.newContext();
 const existing=await ctx.newPage();await existing.setContent('<p>Existing tab</p>');
 const url='https://jobs.lever.co/example/11111111-1111-1111-1111-111111111111';
 let navigations=0;
 await ctx.route('https://jobs.lever.co/**',route=>{
  navigations++;
  assert.equal(route.request().method(),'GET');
  assert.equal(route.request().url(),url+'/apply');
  return route.fulfill({contentType:'text/html',body:'<form><label for="name">Full name</label><input id="name" required><label for="email">Email</label><input id="email" type="email" required><label for="resume">Resume</label><input id="resume" type="file"><label for="notice">What is your notice period?</label><input id="notice" required><label for="optional">Optional note</label><input id="optional"><button type="submit">Submit application</button></form>'});
 });
 const result=await inspectMissingQuestions(ctx,{url,title:'Software Engineer'},{country:'United States'});
 assert.equal(navigations,1);assert.ok(result?.questions?.some(q=>q.question==='What is your notice period?'&&q.required));
 assert.ok(!result.questions.some(q=>q.question==='Optional note'));
 assert.equal(ctx.pages().length,1);assert.equal(await existing.locator('p').innerText(),'Existing tab');
 assert.equal(await inspectMissingQuestions(ctx,{url:'https://example.test/job'},{country:'United States'}),null);
 }finally{await browser.close();}
});


test('approved free text reuses exact question across required markers and text widgets',()=>{const root=temp();try{const q={question:'What is your notice period?',type:'text',options:[]};saveAnswer(root,job,q,'Two weeks','reusable');assert.equal(matchingAnswer(readAnswers(root),{url:'https://example.test/other'},{...q,question:q.question+' *',type:'textarea'}).answer,'Two weeks');assert.equal(matchingAnswer(readAnswers(root),job,{...q,type:'number'}),null);assert.equal(matchingAnswer(readAnswers(root),job,{...q,question:'What is your minimum notice period?'}),null);}finally{fs.rmSync(root,{recursive:true,force:true});}});


test('readiness approves a repeat only when a required answer is newly resolved',async()=>{
 const root=temp();try{const q={question:'What is your notice period?',type:'text',required:true,options:[]};const j={...job,blocker:'Required fields',questions:[q],lastInspectedAt:'2026-11-01T00:00:00Z'};let inputs=['Two weeks','START'];let r=await runReadiness({root,config:{},profile:{},logger:{log(){},warn(){}},probe:async()=>({ok:true}),queue:()=>({jobs:[j],technical:[]}),ask:async()=>inputs.shift()});assert.deepEqual(r.retryUrls,[job.url]);inputs=['START'];r=await runReadiness({root,config:{},profile:{},logger:{log(){},warn(){}},probe:async()=>({ok:true}),queue:()=>({jobs:[{...j,lastInspectedAt:'2099-01-01T00:00:00Z'}],technical:[]}),ask:async()=>inputs.shift()});assert.deepEqual(r.retryUrls,[]);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
