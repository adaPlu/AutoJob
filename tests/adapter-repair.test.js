import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {getMeta,clickApplicationEntry,processJob} from '../src/apply.js';import {readLedger} from '../src/submission-ledger.js';
const browserTest=(name,fn)=>test(name,{skip:process.env.RUN_BROWSER_TESTS!=='1',timeout:90000},async()=>{const {chromium}=await import('playwright-core');const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});try{await fn(await b.newContext());}finally{await b.close();}});
browserTest('SmartRecruiters ignores hidden warning and clicks observed interested CTA once',async ctx=>{
 const p=await ctx.newPage();await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<h1 style="display:none">Sorry, Internet Explorer 11 is no longer supported by SmartRecruiters</h1><h1>Full Stack Developer</h1><a id="st-apply" href="/oneclick-ui/company/test/publication/123" onclick="event.preventDefault();window.clicked=(window.clicked||0)+1">I&#39;m interested</a>'}));
 await p.goto('https://jobs.smartrecruiters.com/Test/743999709050458-full-stack-developer');
 assert.equal((await getMeta(p,'',{},'smartrecruiters')).title,'Full Stack Developer');
 const seen=new Set();assert.equal((await clickApplicationEntry(p,[],seen)).clicked,true);assert.equal(await p.evaluate(()=>window.clicked),1);
 assert.equal((await clickApplicationEntry(p,[],seen)).clicked,false);assert.equal(await p.evaluate(()=>window.clicked),1);
});
browserTest('Workday waits for actual job heading and uses unique structured employer',async ctx=>{
 const p=await ctx.newPage();await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<h1>Cookie notice</h1><script>setTimeout(()=>{document.title="DevOps Engineer (Remote)";document.body.innerHTML="<h1>DevOps Engineer (Remote)</h1><p>Remote US</p>";const s=document.createElement("script");s.type="application/ld+json";s.textContent=JSON.stringify({"@type":"JobPosting",title:"DevOps Engineer (Remote)",hiringOrganization:{name:"Fixture Company"}});document.head.append(s)},1200)</script>'}));
 await p.goto('https://fixture.wd5.myworkdayjobs.com/en-US/careers/job/DevOps-Engineer_R123');
 const m=await getMeta(p,'',{},'workday');assert.equal(m.title,'DevOps Engineer (Remote)');assert.equal(m.company,'Fixture Company');
});
browserTest('Jobright delayed native Apply button is found',async ctx=>{
 const p=await ctx.newPage();await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<h1>Software Engineer</h1><script>setTimeout(()=>{const b=document.createElement("button");b.id="apply-now-button-id";b.textContent="APPLY NOW";b.onclick=()=>window.clicked=true;document.body.append(b)},1200)</script>'}));
 await p.goto('https://jobright.ai/jobs/info/fixture');assert.equal((await clickApplicationEntry(p,[])).clicked,true);assert.equal(await p.evaluate(()=>window.clicked),true);
});
browserTest('Ashby submit spinner is not a validation failure; delayed confirmation and unknown outcomes are protected',async ctx=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ashby-submit-'));const resume=path.join(tmp,'resume.pdf');fs.writeFileSync(resume,'%PDF-1.4 fixture');
 try{
 for(const success of [true,false]){
  const url='https://jobs.ashbyhq.com/fixture/'+(success?'11111111-1111-1111-1111-111111111111':'22222222-2222-2222-2222-222222222222')+'/application';
  await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:'<h1>Software Engineer</h1><p>Fully remote United States</p><div id="form"><div class="ashby-application-form-container"><label>Full Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><div class="ashby-application-form-input-file"><label for="_systemfield_resume">Resume</label><input id="_systemfield_resume" type="file" required accept=".pdf"><p class="ashby-application-form-input-file-item-name"></p><button class="ashby-application-form-input-file-dropzone-upload">Replace</button></div></div><button id="submit">Submit Application</button></div><script>const f=document.querySelector("#_systemfield_resume"),item=document.querySelector(".ashby-application-form-input-file-item-name"),replace=document.querySelector(".ashby-application-form-input-file-dropzone-upload");f.onchange=()=>{item.textContent=f.files[0].name;f.value=""};document.querySelector("#submit").onclick=()=>{replace.disabled=true;item.insertAdjacentHTML("beforeend","<span class=loadingSvg></span>");'+(success?'setTimeout(()=>{document.body.innerHTML="<h1>Thank you for applying</h1><p>Your application was successfully submitted.</p>"},1800);':'')+'};</script>'}));
  const ledger=path.join(tmp,success?'success.json':'unknown.json');const result=await processJob({context:ctx,job:{url,source:'ashby'},config:{autoSubmit:true,strictRemote:true,skipLowFit:false,requireResumeUpload:true,submissionVerifyTimeoutMs:4000},profile:{fullName:'Taylor Sample',email:'taylor@example.test'},resumePath:resume,outboxDir:path.join(tmp,'outbox'),ledgerFile:ledger});
  assert.equal(result.status,success?'submitted-pending-receipt':'submit-clicked-unverified',JSON.stringify(result));assert.equal(readLedger(ledger).get(url).state,result.status);
 }
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

browserTest('iCIMS reads the same requisition frame and its Apply link',async ctx=>{
 const p=await ctx.newPage();const url='https://careers-fixture.icims.com/jobs/2117/software-engineer/job';
 await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:r.request().url().includes('in_iframe')?'<h1>Software Engineer</h1><p>Remote US</p><a href="#apply" onclick="event.preventDefault();window.clicked=true">Apply</a>':'<h1>Home | Careers</h1><a href="#contact" onclick="window.outerClicked=true">Apply</a><iframe src="'+url+'?in_iframe=1"></iframe>'}));
 await p.goto(url);const m=await getMeta(p,'',{},'icims');assert.equal(m.title,'Software Engineer');assert.notEqual(m.frame,p.mainFrame());
 assert.equal((await clickApplicationEntry(p,[/^apply$/i])).clicked,true);assert.equal(await m.frame.evaluate(()=>window.clicked),true);assert.equal(await p.evaluate(()=>!!window.outerClicked),false);
});
browserTest('YC Apply to role arrow is recognized without treating authentication as success',async ctx=>{
 const p=await ctx.newPage();await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:r.request().url().includes('authenticate')?'<h1>Sign in</h1><form><input type="password"><button>Sign in</button></form>':'<h1>Software Engineer</h1><a href="https://account.ycombinator.com/authenticate">Apply to role &#8599;</a>'}));
 await p.goto('https://www.ycombinator.com/companies/fixture/jobs/abc-software-engineer');assert.equal((await clickApplicationEntry(p,[])).clicked,true);
 assert.match(p.url(),/authenticate/);assert.equal((await clickApplicationEntry(p,[])).gate,'authentication-required');
});

browserTest('Lever single posting headline h2 is recognized',async ctx=>{
 const p=await ctx.newPage();await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div class="posting-headline"><h2>Software Engineer</h2></div><p>Fully remote United States</p>'}));await p.goto('https://jobs.lever.co/example/11111111-1111-1111-1111-111111111111');assert.equal((await getMeta(p,'',{},'lever')).title,'Software Engineer');
});
browserTest('Jobicy registration gate is not clicked or bypassed',async ctx=>{
 const p=await ctx.newPage();await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<h1>Software Engineer</h1><a href="#job-application">Apply for this job</a><section id="job-application"><button id="jv-open-apply-auth" onclick="window.clicked=true">Apply Now</button></section>'}));await p.goto('https://jobicy.com/jobs/123456-software-engineer');const result=await clickApplicationEntry(p,[/^apply now$/i]);assert.equal(result.gate,'authentication-required');assert.equal(await p.evaluate(()=>!!window.clicked),false);
});


browserTest('Ashby required pressed-button work authorization prevents final click until exact answer supplied',async ctx=>{
 const {getRequiredBlockers}=await import('../src/forms.js');const {collectScreeningReview,ashbyYesNoQuestions}=await import('../src/screening-questions.js');
 const p=await ctx.newPage();const url='https://jobs.ashbyhq.com/fixture/11111111-1111-1111-1111-111111111111/application';
 const question='Are you legally authorized to work in the country for which you are applying?';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<form><div class="ashby-application-form-field-entry"><label class="_required_f7cvd_91 ashby-application-form-question-title">${question}</label><div class="ashby-application-form-input-yesno"><button type="button" class="ashby-application-form-input-yesno-option" data-option="yes" aria-pressed="false">Yes</button><button type="button" class="ashby-application-form-input-yesno-option" data-option="no" aria-pressed="false">No</button><input type="checkbox" style="display:none"></div></div></form><script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{for(const a of document.querySelectorAll('button'))a.setAttribute('aria-pressed',String(a===b))}</script>`}));
 await p.goto(url);const root=p.locator('form');
 assert.ok((await getRequiredBlockers(root)).some(x=>x.includes(question)));
 const captured=await collectScreeningReview(root);assert.ok(captured.some(q=>q.question===question&&q.required&&!q.answered&&q.options.join('|')==='Yes|No'));
 assert.equal((await ashbyYesNoQuestions(root,()=>null))[0].answered,false);
 assert.equal((await ashbyYesNoQuestions(root,()=> 'No'))[0].filled,true);
 assert.equal((await getRequiredBlockers(root)).some(x=>x.includes(question)),false);
 assert.equal((await ashbyYesNoQuestions(root,()=> 'Yes'))[0].answered,true);assert.equal(await p.locator('[data-option=no]').getAttribute('aria-pressed'),'true');
});


browserTest('Jobright closes only observed informational tour and then finds Apply',async ctx=>{
 const {handleSiteAcknowledgements}=await import('../src/acknowledgements.js');const p=await ctx.newPage();const url='https://jobright.ai/jobs/info/fixture';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<title>Full-Stack Web Developer @ Minutehouse | Jobright.ai</title><meta property="og:site_name" content="Jobright AI"><h1>Full-Stack Web Developer</h1><div role="dialog" class="reactour__helper reactour__helper--is-open"><h2>Boost Your Resume Here!</h2><p>Customizing your resume just got easier. Access the tailoring tool directly on the right.</p><button id="index_tour-exit-button-id__NwFNY" onclick="this.parentElement.remove();document.querySelector('#apply-now-button-id').hidden=false">EXIT</button><button onclick="window.tried=true">TRY IT NOW</button></div><button hidden id="apply-now-button-id" onclick="window.applied=true">APPLY NOW</button>`}));
 await p.goto(url);assert.equal((await handleSiteAcknowledgements(p,{})).noticesDismissed,1);assert.equal((await getMeta(p,'',{},'jobright')).company,'Minutehouse');assert.equal((await clickApplicationEntry(p,[])).clicked,true);assert.equal(await p.evaluate(()=>!!window.tried),false);assert.equal(await p.evaluate(()=>!!window.applied),true);
});
browserTest('Wellfound single question dialog recognized as profile based without submission',async ctx=>{
 const {findApplicationScope}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://wellfound.com/jobs/123-junior-software-engineer';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<h1>Junior Software Engineer</h1><div role="dialog" class="ReactModal__Content ReactModal__Content--after-open"><h3>Fixture</h3><h4>Junior Software Engineer</h4><form><label>What interests you?<textarea name="customQuestionAnswers[1][answer]"></textarea></label><button type="submit">Send application</button></form></div>`}));
 await p.goto(url);const scope=await findApplicationScope(p);assert.ok(scope?.profileBased);assert.equal(await scope.root.locator('textarea').count(),1);
});
browserTest('iCIMS corporate contact form never counts as job application; exact requisition iframe wins',async ctx=>{
 const {findApplicationScope}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://careers-fixture.icims.com/jobs/2117/software-engineer/job';
 await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:r.request().url().includes('in_iframe')?'<h1>Software Engineer</h1><a href="#apply">Apply</a>':'<form id="wf-form-Contact-Form"><input name="first_name"><input name="last_name"><input name="email"><textarea name="comment"></textarea><button>Submit</button></form><iframe src="'+url+'?in_iframe=1"></iframe>'}));
 await p.goto(url);assert.equal(await findApplicationScope(p),null);
 const f=p.frames().find(x=>x.url().includes('in_iframe'));await f.locator('body').evaluate(e=>e.innerHTML='<form id="application-form"><input name="first_name"><input name="last_name"><input name="email"><button>Submit Application</button></form>');const scope=await findApplicationScope(p);assert.equal(scope.frame,f);
});


browserTest('Lever upload evidence requires exact filename and visible success, rejects parser failure and working state',async ctx=>{
 const {inspectApplicationResume}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://jobs.lever.co/example/11111111-1111-1111-1111-111111111111/apply';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<form><div class="application-field"><a class="visible-resume-upload has-file"><span class="filename">old.pdf</span><input type="file" id="resume-upload-input" name="resume"></a><span class="resume-upload-failure">Couldn't auto-read resume.</span><span class="resume-upload-working" style="display:none">Analyzing resume...</span><span class="resume-upload-success" style="display:none">Success!</span></div></form>`}));
 await p.goto(url);const form=p.locator('form');const proof=async()=> (await inspectApplicationResume(form,'expected.pdf')).resumeInfo;
 assert.equal((await proof()).verified,false);await p.locator('.filename').evaluate(e=>e.textContent='expected.pdf');assert.equal((await proof()).verified,false);
 await p.locator('.resume-upload-failure').evaluate(e=>e.style.display='none');await p.locator('.resume-upload-working').evaluate(e=>e.style.display='inline');assert.equal((await proof()).verified,false);
 await p.locator('.resume-upload-working').evaluate(e=>e.style.display='none');await p.locator('.resume-upload-success').evaluate(e=>e.style.display='inline');assert.equal((await proof()).verified,true);
 await p.locator('.filename').evaluate(e=>e.textContent='other.pdf');assert.equal((await proof()).verified,false);
});
browserTest('SmartRecruiters custom scope verifies only exact uploaded resume attachment and holds consent even when checked',async ctx=>{
 const {findApplicationScope,inspectApplicationResume,smartConsentBlockers}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://jobs.smartrecruiters.com/oneclick-ui/company/fixture/publication/123';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<h1>Software Engineer</h1><oc-oneclick-form><input type="file" aria-label="Upload profile image" accept="image/*"><oc-resume-upload><spl-dropzone data-test="resume-upload" files='[{"fileName":"other.pdf","attachmentType":"RESUME","fileId":"abc"}]'><div>Resume</div></spl-dropzone></oc-resume-upload><spl-checkbox required value="true"><span slot="label-content">Read and agree to the privacy notice.</span></spl-checkbox><button>Submit</button></oc-oneclick-form>`}));
 await p.goto(url);const scope=await findApplicationScope(p);assert.ok(scope.smartCustom);const proof=async()=> (await inspectApplicationResume(scope.root,'expected.pdf')).resumeInfo;
 assert.equal((await proof()).hasFileInput,true);assert.equal((await proof()).verified,false);const widget=scope.root.locator('spl-dropzone');
 await widget.evaluate(e=>e.setAttribute('files',JSON.stringify([{fileName:'expected.pdf',attachmentType:'RESUME',fileId:''}])));assert.equal((await proof()).verified,false);
 await widget.evaluate(e=>e.setAttribute('files',JSON.stringify([{fileName:'expected.pdf',attachmentType:'RESUME',fileId:'abc'}])));assert.equal((await proof()).verified,true);await widget.evaluate(e=>e.setAttribute('aria-busy','true'));assert.equal((await proof()).verified,false);
 assert.deepEqual(await smartConsentBlockers(scope.root),['Read and agree to the privacy notice.']);
});
browserTest('SmartRecruiters preliminary screen identifies required privacy consent without clicking submit',async ctx=>{
 const {findApplicationScope,smartConsentBlockers}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://jobs.smartrecruiters.com/oneclick-ui/company/fixture/publication/123';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<oc-screening-questions><h2>Preliminary questions</h2><sr-screening-questions-form></sr-screening-questions-form><spl-checkbox required value="false"><span slot="label-content">You declare that you have read and agree to the privacy notice.</span></spl-checkbox><spl-button type="primary" onclick="window.clicked=true">Submit</spl-button></oc-screening-questions>`}));
 await p.goto(url);const scope=await findApplicationScope(p);assert.ok(scope.preliminary);assert.equal((await smartConsentBlockers(scope.root)).length,1);assert.equal(await p.evaluate(()=>!!window.clicked),false);
});


browserTest('Lever card textarea resolves exact adjacent employer question and fills supported role answer',async ctx=>{
 const {collectScreeningReview,fillRoleAnswers}=await import('../src/screening-questions.js');const {getRequiredBlockers}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://jobs.lever.co/supermove/11111111-1111-1111-1111-111111111111/apply';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<form><div><div class="application-label full-width textarea"><div class="text">Why Supermove / this position?<span class="required">&#10033;</span></div></div><div class="application-field full-width required-field"><textarea class="card-field-input" name="cards[abc][field0]" required></textarea></div></div></form>`}));
 await p.goto(url);const root=p.locator('form');assert.ok((await collectScreeningReview(root)).some(q=>q.question==='Why Supermove / this position?'));assert.ok((await getRequiredBlockers(root)).some(x=>x.includes('Why Supermove')));assert.equal(await fillRoleAnswers(root,{company:'Supermove',title:'Software Engineer'},{skills:['JavaScript']},'JavaScript developer'),1);assert.match(await root.locator('textarea').inputValue(),/JavaScript/);
});
browserTest('Wellfound prioritizes unique matching employer link rather than profile button',async ctx=>{
 const p=await ctx.newPage();const url='https://wellfound.com/jobs/4971440-junior-software-engineer';
 await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<h1>Junior Software Engineer at Prachub</h1><button onclick="window.profileClicked=true">Apply</button><a href="https://prachub.com/join-us/junior-software-engineer" onclick="event.preventDefault();window.externalClicked=true">Apply on PracHub</a><a href="https://other.test/junior-software-engineer">Apply on PracHub</a>`}));
 await p.goto(url);const m=await getMeta(p,'',{},'wellfound');assert.equal(m.company,'Prachub');assert.equal(m.title,'Junior Software Engineer');const result=await clickApplicationEntry(p,[/^apply$/i]);assert.equal(result.externalEmployer,'PracHub');assert.equal(await p.evaluate(()=>!!window.profileClicked),false);assert.equal(await p.evaluate(()=>!!window.externalClicked),true);
});


browserTest('dismiss observed Jobright cover letter tour without trying product',async ctx=>{
 const {handleSiteAcknowledgements}=await import('../src/acknowledgements.js');const p=await ctx.newPage();const url='https://jobright.ai/jobs/info/fixture';await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<div role="dialog" class="reactour__helper reactour__helper--is-open"><h2>Stand Out Among Applicants</h2><p>New! Get a personalized cover letter for every job you apply to.</p><button id="index_cover-letter-tour-exit-button-id__fixture" onclick="this.parentElement.remove()">EXIT</button><button onclick="window.tried=true">TRY IT NOW</button></div>`}));await p.goto(url);assert.equal((await handleSiteAcknowledgements(p,{})).noticesDismissed,1);assert.equal(await p.evaluate(()=>!!window.tried),false);
});
browserTest('Betterteam native resume entry is same requisition only',async ctx=>{
 const p=await ctx.newPage();const url='https://example.betterteam.com/remote-python-developer-78/apply';await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<h1>Remote Python Developer</h1><a href="/other-job/apply/standard" onclick="event.preventDefault();window.wrong=true">Apply with My Resume</a><a href="/remote-python-developer-78/apply/standard" onclick="event.preventDefault();window.correct=true">Apply with My Resume</a><a href="https://smartapply.indeed.com/" onclick="event.preventDefault();window.sso=true">Apply with Indeed</a>`}));await p.goto(url);assert.equal((await clickApplicationEntry(p,[])).clicked,true);assert.equal(await p.evaluate(()=>!!window.correct&&!window.wrong&&!window.sso),true);
});
browserTest('searchable city dropdown requires explicit committed exact choice',async ctx=>{
 const {fillApplicationScope,getRequiredBlockers,requiredFieldMetrics}=await import('../src/forms.js');const p=await ctx.newPage();await p.setContent(`<form><label for="city">City</label><input id="city" role="combobox" aria-autocomplete="list" aria-controls="choices" aria-expanded="false" aria-required="true"><div role="listbox" id="choices" hidden><div role="option" onclick="city.value='Merced';city.setAttribute('data-value','Merced');city.setAttribute('aria-expanded','false');choices.hidden=true">Merced</div><div role="option">Merced County</div></div><input required name="other"></form><script>city.oninput=()=>{choices.hidden=!city.value;city.setAttribute('aria-expanded',String(!!city.value));city.removeAttribute('data-value')}</script>`);const root=p.locator('form');assert.ok((await getRequiredBlockers(root)).some(x=>x.includes('Dropdown')));await fillApplicationScope({root,profile:{city:'Merced'},config:{}});assert.equal(await p.locator('#city').getAttribute('data-value'),'Merced');assert.deepEqual(await requiredFieldMetrics(root),{required:2,completed:1,unknown:false});await p.locator('#city').fill('Merced');assert.ok((await getRequiredBlockers(root)).some(x=>x.includes('Dropdown')));
});
browserTest('native resume proof rejects same filename with different contents',async ctx=>{
 const {inspectApplicationResume,fillApplicationScope}=await import('../src/forms.js');const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'resume-byte-proof-'));try{const resume=path.join(tmp,'Resume.pdf');fs.writeFileSync(resume,'actual resume');const p=await ctx.newPage();await p.setContent('<form><label>Resume<input type="file" name="resume" accept=".pdf"></label></form>');const root=p.locator('form');await p.locator('input').setInputFiles({name:'Resume.pdf',mimeType:'application/pdf',buffer:Buffer.from('wrong bytes')});assert.equal((await inspectApplicationResume(root,resume)).resumeInfo.verified,false);await fillApplicationScope({root,profile:{},config:{},resumePath:resume});const r=await inspectApplicationResume(root,resume);assert.equal(r.resumeInfo.verified,true);assert.equal(r.resumeInfo.evidence,'native-file-selection');}finally{fs.rmSync(tmp,{recursive:true,force:true});}
});


browserTest('optional Ashby future contact opt-in stays unchecked; checked or required consent is held',async ctx=>{
 const {getLegalConsentBlockers}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://jobs.ashbyhq.com/runpod/fixture/application';await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<form><fieldset class="ashby-application-form-input-checkbox-group"><label for="_systemfield_data_consent_ack" class="ashby-application-form-question-title"></label><div class="ashby-application-form-question-description">Do you agree to allow Runpod to contact you about job opportunities for up to 2 years?</div><label><input type="checkbox">I agree</label></fieldset></form>`}));await p.goto(url);const root=p.locator('form');assert.deepEqual(await getLegalConsentBlockers(root),[]);assert.equal(await p.locator('input').isChecked(),false);await p.locator('input').check();assert.deepEqual(await getLegalConsentBlockers(root),['I agree']);await p.locator('input').uncheck();await p.locator('input').evaluate(e=>e.required=true);assert.deepEqual(await getLegalConsentBlockers(root),['I agree']);
});
browserTest('verified US residence answers exact Ashby question but not interview history',async ctx=>{
 const {fillApplicationScope,getRequiredBlockers}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://jobs.ashbyhq.com/openrouter/fixture/application';const field=q=>`<div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title _required_fixture">${q}</label><div class="ashby-application-form-input-yesno"><button type="button" class="ashby-application-form-input-yesno-option" data-option="yes" aria-pressed="false" onclick="this.setAttribute('aria-pressed','true')">Yes</button><button type="button" class="ashby-application-form-input-yesno-option" data-option="no" aria-pressed="false">No</button></div></div>`;await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<form>${field('Are you currently based in the United States or Canada?')}${field('Have you interviewed with Stripe in the last year?')}</form>`}));await p.goto(url);const root=p.locator('form');await fillApplicationScope({root,profile:{country:'United States'},config:{}});assert.equal(await p.locator('[data-option=yes]').first().getAttribute('aria-pressed'),'true');assert.equal(await p.locator('[data-option=yes]').last().getAttribute('aria-pressed'),'false');assert.ok((await getRequiredBlockers(root)).some(x=>x.includes('interviewed with Stripe')));
});
browserTest('Kake unmarked custom screening recognized without submitting',async ctx=>{
 const {findApplicationScope}=await import('../src/forms.js');const p=await ctx.newPage();const url='https://kake.co/jobs/senior-ai-engineer';await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<form><input placeholder="Full Name"><input type="file" name="resume"><textarea></textarea><button type="submit" onclick="event.preventDefault();window.clicked=true">Apply Now</button></form>`}));await p.goto(url);assert.equal((await findApplicationScope(p)).customUnmarked,true);assert.equal(await p.evaluate(()=>!!window.clicked),false);
});
browserTest('Wellfound external modal entry opens for inspection only',async ctx=>{
 const p=await ctx.newPage();const url='https://wellfound.com/jobs/5207821-full-stack-engineer';await ctx.route(url,r=>r.fulfill({contentType:'text/html',body:`<div role="dialog" class="ReactModal__Content--after-open"><p>Applications to this job are managed outside of Wellfound.</p><button onclick="window.opened=true">Apply on website</button></div>`}));await p.goto(url);const r=await clickApplicationEntry(p,[]);assert.equal(r.externalInspectionOnly,true);assert.equal(await p.evaluate(()=>!!window.opened),true);
});
