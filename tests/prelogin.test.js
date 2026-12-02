// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loginPlan,sessionState,runPreLogin} from '../src/prelogin.js';

test('prelogin plan distinguishes shared account sites, employer-specific ATS, and public feed sites',()=>{
  const plan=loginPlan({sources:['simplify','linkedin','handshake','workday','lever','greenhouse','jobicy','remotive','remoteok'],jobUrls:['https://demo.myworkdayjobs.com/job/123','https://demo.myworkdayjobs.com/job/456']});
  assert.deepEqual(plan.accounts.map(t=>t.source),['simplify','linkedin','handshake','direct:demo.myworkdayjobs.com']);
  assert.deepEqual(plan.perEmployer,['workday','lever','greenhouse']);
  assert.deepEqual(plan.publicSites,['jobicy','remotive','remoteok']);
});
test('visible sign-in and challenge remain non-authenticated, logout suggests likely authenticated',()=>{
  assert.equal(sessionState('https://www.linkedin.com/login',{passwordVisible:true}),'login-required');
  assert.equal(sessionState('https://www.linkedin.com/auth/login',{}),'login-required');
  assert.equal(sessionState('https://linkedin.com/feed/',{signOutVisible:true}),'likely-authenticated');
  assert.equal(sessionState('https://simplify.jobs/',{}),'authentication-unverified');
  assert.equal(sessionState('https://simplify.jobs/',{challenge:true}),'human-verification');
});
function contextWithStates(states){
  let i=0;
  return {
    newPage:async()=>{
      const state=states[i++];
      return { setDefaultTimeout:()=>{},goto:async()=>{},url:()=>state.url,
        evaluate:async()=>state.signals, isClosed:()=>false,close:async()=>{state.closed=true;} };
    }
  };
}
test('prelogin requires READY and does not start searching when canceled',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-test-'));
  const s={url:'https://www.linkedin.com/feed/',signals:{signOutVisible:true}};
  const stage=await runPreLogin({context:contextWithStates([s]),root,config:{sources:['linkedin']},ask:async()=> 'CANCEL',logger:{log:()=>{},warn:()=>{}}});
  assert.equal(stage.proceed,false);
  assert.equal(s.closed,true);
  assert.equal(fs.existsSync(path.join(root,'data','prelogin-status.json')),false);
  fs.rmSync(root,{recursive:true,force:true});
});
test('prelogin checks account status, saves no credentials and blocks logged-out site',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-test-'));
  const entries=[{url:'https://www.linkedin.com/login',signals:{passwordVisible:true,signInVisible:true}},{url:'https://simplify.jobs/',signals:{signOutVisible:true}}];
  const config={sources:['linkedin','simplify','remotive','workday'],preLogin:{requireAllAccountSessions:false}};
  const stage=await runPreLogin({context:contextWithStates(entries),root,config,ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}});
  assert.equal(stage.proceed,true);
  assert.deepEqual(stage.blockedSources,['linkedin']);
  assert.equal(entries[0].closed,true);
  const content=fs.readFileSync(path.join(root,'data','prelogin-status.json'),'utf8');
  assert.equal(JSON.parse(content).sites.length,2);
  assert.ok(!/password\s*:/i.test(content));
  fs.rmSync(root,{recursive:true,force:true});
});
test('strict account stage stops if login was not completed',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-test-'));
  const stage=await runPreLogin({context:contextWithStates([{url:'https://app.joinhandshake.com/login',signals:{passwordVisible:true}}]),root,config:{sources:['handshake'],preLogin:{requireAllAccountSessions:true}},ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}});
  assert.equal(stage.proceed,false);
  fs.rmSync(root,{recursive:true,force:true});
});

test('unknown sign-in is auto-enabled after READY, while actual login and CAPTCHA still block',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-auto-login-'));
 const sites=[
  {url:'https://www.linkedin.com/feed/',signals:{}},
  {url:'https://simplify.jobs/',signals:{}},
  {url:'https://www.dice.com/',signals:{challenge:true}},
  {url:'https://www.monster.com/',signals:{signOutVisible:true}}
 ];
 const stage=await runPreLogin({context:contextWithStates(sites),root,config:{sources:['linkedin','simplify','dice','monster']},ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}});
 assert.equal(stage.proceed,true);
 assert.deepEqual(stage.blockedSources,['dice']);
 assert.deepEqual(stage.report.autoEnabled,['linkedin','simplify','monster']);
 assert.equal(stage.report.sites.find(x=>x.source==='linkedin').autoSearchEnabled,true);
 assert.equal(stage.report.sites.find(x=>x.source==='dice').autoSearchEnabled,false);
 fs.rmSync(root,{recursive:true,force:true});
});

test('pending login tabs may be released on Chrome resource failure without touching other tabs',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-resource-test-'));
 const state={url:'https://www.linkedin.com/feed/',signals:{signOutVisible:true},closed:false};
 try{
   const stage=await runPreLogin({
     context:contextWithStates([state]),
     root,
     config:{sources:['linkedin'],preLogin:{closeLoginTabs:false}},
     ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}
   });
   assert.equal(state.closed,false,'user requested to keep login tabs open initially');
   assert.equal(typeof stage.releaseLoginTabs,'function');
   assert.equal(await stage.releaseLoginTabs(),1);
   assert.equal(state.closed,true);
   assert.equal(await stage.releaseLoginTabs(),0,'resource recovery must be idempotent');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('discovery reuses a verified AutoJob login tab without creating a new Chrome target',async()=>{
 const {acquireSearchTab}=await import('../src/browser.js');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-reuse-'));
 const states=[
   {url:'https://www.linkedin.com/login',signals:{passwordVisible:true,signInVisible:true},closed:false},
   {url:'https://simplify.jobs/',signals:{signOutVisible:true},closed:false}
 ];
 const ctx=contextWithStates(states);
 const original=ctx.newPage.bind(ctx);
 let created=0;
 ctx.newPage=async()=>{
   if(++created>2)throw new Error('Protocol error (Target.createTarget): no new tabs available');
   return original();
 };
 try {
   const stage=await runPreLogin({context:ctx,root,config:{sources:['linkedin','simplify'],preLogin:{closeLoginTabs:true}},
     ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}});
   assert.equal(stage.proceed,true);
   assert.equal(states[0].closed,true,'blocked login tab should be closed');
   assert.equal(states[1].closed,false,'one AutoJob-owned eligible tab is reserved');
   assert.ok(stage.searchPage,'eligible page must be available for discovery');
   const page=await acquireSearchTab(ctx,stage);
   assert.strictEqual(page,stage.searchPage);
   assert.equal(created,2,'no new Chrome target should be needed at handoff');
   assert.equal(await stage.releaseLoginTabs(),0,'resource cleanup is idempotent');
   assert.equal(states[1].closed,false,'retained search page is owned by search workflow');
   await page.close();
   assert.equal(states[1].closed,true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('prelogin does not repurpose user-retained account tabs when closeLoginTabs=false',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-preserve-'));
 const state={url:'https://www.linkedin.com/feed/',signals:{signOutVisible:true},closed:false};
 try{
   const stage=await runPreLogin({context:contextWithStates([state]),root,
     config:{sources:['linkedin'],preLogin:{closeLoginTabs:false}},
     ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}});
   assert.equal(stage.searchPage,null);
   assert.equal(state.closed,false);
   assert.equal(await stage.releaseLoginTabs(),1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('prelogin never reserves blocked sign-in or CAPTCHA pages for search',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-blocked-'));
 const state={url:'https://www.dice.com/login',signals:{challenge:true},closed:false};
 try{
   const stage=await runPreLogin({context:contextWithStates([state]),root,
     config:{sources:['dice'],preLogin:{closeLoginTabs:true}},
     ask:async()=> 'READY',logger:{log:()=>{},warn:()=>{}}});
   assert.equal(stage.searchPage,null);
   assert.equal(state.closed,true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('prelogin exposes waiting stage before manual READY and preserves cancellation',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-waiting-'));
 const events=[];
 try{
  const stage=await runPreLogin({context:contextWithStates([{url:'https://www.linkedin.com/feed/',signals:{}}]),root,config:{sources:['linkedin']},onAwaitReady:()=>events.push('waiting'),ask:async()=>{events.push('prompt');return 'CANCEL';},logger:{log:()=>{},warn:()=>{}}});
  assert.deepEqual(events,['waiting','prompt']);
  assert.equal(stage.proceed,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('mandatory readiness rechecks blocked session and requires confirmation of unknown sessions',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-ready-session-'));
 const state={url:'https://www.linkedin.com/login',signals:{passwordVisible:true}};
 const prompts=[];
 try{
  const stage=await runPreLogin({context:contextWithStates([state]),root,config:{sources:['linkedin'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},logger:{log(){},warn(){}},ask:async prompt=>{
   prompts.push(prompt);
   if(prompts.length===1)return 'READY';
   if(prompts.length===2){state.url='https://www.linkedin.com/feed/';state.signals={};return 'RECHECK';}
   return 'SESSIONS READY';
  }});
  assert.equal(stage.proceed,true);assert.equal(stage.report.sites[0].operatorConfirmed,true);assert.equal(prompts.length,3);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('unknown sessions accept READY confirmation and typo does not cancel',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-ready-confirm-'));
 try{
  const replies=['READY','typo','READY'];
  const stage=await runPreLogin({context:contextWithStates([{url:'https://www.linkedin.com/feed/',signals:{}}]),root,config:{sources:['linkedin'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},ask:async()=>replies.shift(),logger:{log(){},warn(){}}});
  assert.equal(stage.proceed,true);assert.deepEqual(stage.report.operatorConfirmed,['linkedin']);assert.deepEqual(stage.report.unverified,[]);
  assert.equal(stage.report.sites[0].state,'authentication-unverified');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('a timed-out navigation that recovered is not blocked',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-ready-recovered-'));
 try{
  const ctx=contextWithStates([{url:'https://www.linkedin.com/feed/',signals:{}}]);
  const newPage=ctx.newPage.bind(ctx);
  ctx.newPage=async()=>{const p=await newPage();p.goto=async()=>{throw Error('navigation timeout');};return p;};
  const stage=await runPreLogin({context:ctx,root,config:{sources:['linkedin'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},ask:async()=> 'READY',logger:{log(){},warn(){}}});
  assert.equal(stage.proceed,true);assert.deepEqual(stage.report.blocked,[]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('RECHECK reopens closed Indeed tab without rechecking healthy site',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-reopen-'));
 const states=[{url:'https://secure.indeed.com/auth',closed:false,signals:{}},{url:'https://www.linkedin.com/feed/',closed:false,signals:{signOutVisible:true}},{url:'https://www.indeed.com/',closed:false,signals:{signOutVisible:true}}];
 let created=0,checks=[0,0,0];const context={newPage:async()=>{const i=created++,state=states[i];return {setDefaultTimeout(){},goto:async()=>{},url:()=>state.url,isClosed:()=>state.closed,evaluate:async()=>{checks[i]++;return state.signals;},close:async()=>{state.closed=true;}};}};
 let calls=0;
 try{
 const stage=await runPreLogin({context,root,config:{sources:['indeed','linkedin'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},logger:{log(){},warn(){}},ask:async()=>{if(++calls===1){states[0].closed=true;return 'READY';}if(calls===2)return 'RECHECK';throw Error('Unexpected extra prompt');}});
 assert.equal(created,3);assert.deepEqual(checks,[0,1,1]);assert.equal(stage.proceed,true);assert.deepEqual(stage.blockedSources,[]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('PAUSE BLOCKED explicitly excludes unavailable and challenge sources but still requires unknown session approval',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-pause-'));
 const entries=[{url:'about:blank',signals:{}},{url:'https://www.dice.com/login',signals:{challenge:true}},{url:'https://www.linkedin.com/feed/',signals:{}}];
 const replies=['READY','PAUSE BLOCKED','SESSIONS READY'];
 try{const stage=await runPreLogin({context:contextWithStates(entries),root,config:{sources:['indeed','dice','linkedin'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true,skipUnavailableSources:false}},logger:{log(){},warn(){}},ask:async()=>replies.shift()});
 assert.equal(stage.proceed,true);assert.deepEqual(stage.blockedSources,['indeed','dice']);assert.deepEqual(stage.report.autoEnabled,['linkedin']);assert.deepEqual(stage.report.operatorConfirmed,['linkedin']);assert.equal(stage.report.sites[0].operatorPaused,true);assert.equal(stage.report.sites[1].operatorPaused,true);assert.equal(replies.length,0);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('Ctrl+C at recheck is normal cancellation, not crash',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-cancel-'));
 const state={url:'https://secure.indeed.com/auth',signals:{passwordVisible:true}};let calls=0;
 try{const stage=await runPreLogin({context:contextWithStates([state]),root,config:{sources:['indeed'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},logger:{log(){},warn(){}},ask:async()=>{if(++calls===1)return 'READY';throw Object.assign(new Error('Aborted with Ctrl+C'),{name:'AbortError'});}});
 assert.equal(stage.proceed,false);assert.equal(state.closed,true);assert.deepEqual(stage.blockedSources,['indeed']);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('RECHECK never resets active login or challenge tab',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-login-keep-gate-'));
 const state={url:'https://secure.indeed.com/auth',signals:{challenge:true}};const context=contextWithStates([state]);let created=0,original=context.newPage.bind(context),calls=0;context.newPage=async()=>{created++;return original();};
 try{const stage=await runPreLogin({context,root,config:{sources:['indeed'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},logger:{log(){},warn(){}},ask:async()=>{if(++calls===1)return 'READY';if(calls===2)return 'RECHECK';return 'CANCEL';}});assert.equal(created,1);assert.equal(stage.proceed,false);assert.deepEqual(stage.blockedSources,['indeed']);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('initial READY typo or empty entry does not silently cancel',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'job-ready-typo-'));
 const replies=['','reday','READY'];
 try{const stage=await runPreLogin({context:contextWithStates([{url:'https://www.linkedin.com/feed/',signals:{signOutVisible:true}}]),root,config:{sources:['linkedin']},ask:async()=>replies.shift(),logger:{log(){},warn(){}}});assert.equal(stage.proceed,true);assert.equal(replies.length,0);}
 finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('Jobicy worker account is included in strict readiness and may be explicitly paused',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jobicy-ready-'));const replies=['READY','PAUSE BLOCKED'];
 try{const stage=await runPreLogin({context:contextWithStates([{url:'https://jobicy.com/login',signals:{passwordVisible:true}}]),root,config:{sources:['jobicy'],preLogin:{requireOperatorReadiness:true,requireAllAccountSessions:true}},ask:async()=>replies.shift(),logger:{log(){},warn(){}}});assert.equal(stage.proceed,true);assert.deepEqual(stage.blockedSources,['jobicy']);assert.equal(stage.plan.publicSites.includes('jobicy'),false);}
 finally{fs.rmSync(root,{recursive:true,force:true});}
});
