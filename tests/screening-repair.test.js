import test from 'node:test';import assert from 'node:assert/strict';
import {collectScreeningReview,fillStoredScreening,draftRoleAnswer} from '../src/screening-questions.js';
import {chromium} from 'playwright-core';
test('role draft uses only matched documented skills and rejects personal/security prompts',()=>{
 const job={title:'Software Engineer',company:'Example'};const profile={skills:['Java','Python']};
 assert.match(draftRoleAnswer('Why Example?',job,profile,'Seeking Java developers'),/Java/);
 assert.doesNotMatch(draftRoleAnswer('Why Example?',job,profile,'Seeking Java developers'),/Python/);
 for(const q of ['How many years of Java experience?','Why did you leave your previous job?','Type I am a real applicant backward','What is your desired salary?'])assert.equal(draftRoleAnswer(q,job,profile,'Seeking Java developers'),'');
});
test('scoped ARIA dropdown capture and exact reuse; changed choices never selected',{skip:process.env.RUN_BROWSER_TESTS!=='1',timeout:30000},async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{const page=await b.newPage();const html=choices=>`<form><label for="degree">Degree level*</label><button type="button" role="combobox" aria-required="true" aria-expanded="false" aria-controls="degree-options" id="degree">Select degree</button><button type="submit" onclick="window.submitted=true">Submit</button></form><div role="listbox" id="degree-options" hidden>${choices.map(x=>`<div role="option">${x}</div>`).join('')}</div><script>const c=document.querySelector('#degree'),p=document.querySelector('#degree-options');c.onclick=()=>{p.hidden=false;c.setAttribute('aria-expanded','true')};c.onkeydown=e=>{if(e.key==='Escape'){p.hidden=true;c.setAttribute('aria-expanded','false')}};p.onclick=e=>{if(e.target.getAttribute('role')==='option'){c.textContent=e.target.textContent;c.setAttribute('data-value',e.target.textContent);p.hidden=true;c.setAttribute('aria-expanded','false')}}</script>`;
 const root=page.locator('form'),job={url:'https://example.test/job'};await page.setContent(html(['Bachelor','Master']));const q=(await collectScreeningReview(root)).find(x=>x.options.length);assert.deepEqual(q.options,['Bachelor','Master']);assert.equal(await page.locator('#degree').innerText(),'Select degree');assert.equal(await page.locator('#degree-options').isVisible(),false);
 const record={...q,answer:'Bachelor',scope:'posting',jobUrl:job.url};assert.equal(await fillStoredScreening(root,job,[record]),1);assert.equal(await page.locator('#degree').innerText(),'Bachelor');assert.equal(await page.evaluate(()=>!!window.submitted),false);
 await page.setContent(html(['Bachelor','Doctorate']));assert.equal(await fillStoredScreening(root,job,[record]),0);assert.equal(await page.locator('#degree').innerText(),'Select degree');
 }finally{await b.close()}
});
