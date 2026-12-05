// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import { hashJob, updateLedger } from './submission-ledger.js';
import { plausibleRoleTitle, postingRemoteStatus, foreignLocationRestriction, usRemoteLocation } from './eligibility.js';
import { isJobUrl, fitScore as computeFitScore } from './discover.js';
import {applicationGate} from './session.js';
import { findApplicationScope, fillApplicationScope, inspectApplicationResume, getRequiredBlockers, getLegalConsentBlockers, smartConsentBlockers, auditApplicantFields, formFingerprint, getAction, isAccountProfilePage, isProfileRedirect } from './forms.js';
import { trySimplifyAutofill, trySimplifyStartApplicationOnPages, simplifySettings } from './simplify-copilot.js';
import { handleSiteAcknowledgements } from './acknowledgements.js';
import {readAnswers} from './answer-bank.js';
import { collectScreeningReview,fillStoredScreening,fillRoleAnswers } from './screening-questions.js';
import { fillCoverLetterFields,verifyCoverLetterFields } from './cover-letter.js';
import { shouldSkipLowFit, tailorResume } from './resume-tailoring.js';
import { possibleDuplicate, employerFromPostingUrl } from './job-identity.js';
import { CONFIRMATION_TEXT, FAILURE_TEXT, CHALLENGE_TEXT,
  matchEvidence, confirmationUrl, classifyEvidence } from './verification.js';

const wait = (ms) => new Promise(resolve=>setTimeout(resolve, ms));
function includesAny(text, words=[]) { return words.some(w => String(text).toLowerCase().includes(String(w).toLowerCase())); }
async function pageText(page) {
  return page && !page.isClosed() ? (await page.locator('body').innerText({timeout:4500}).catch(()=>'')) || '' : '';
}
// ATS URLs carry a more reliable employer identity than unconstrained body
// copy (which may contain misleading phrases such as "at Jobgether will
// process your personal data..." from a privacy-policy notice).
export function companyFromAtsUrl(rawUrl) {
  try {
    const url=new URL(rawUrl);
    const hosts=new Set(['jobs.lever.co','jobs.ashbyhq.com','boards.greenhouse.io',
      'job-boards.greenhouse.io','boards.eu.greenhouse.io',
      'jobs.smartrecruiters.com','apply.workable.com']);
    if(!hosts.has(url.hostname.toLowerCase()))return '';
    const slug=decodeURIComponent(url.pathname.split('/').filter(Boolean)[0]||'');
    if(!/^[a-z0-9][a-z0-9_-]{1,69}$/i.test(slug))return '';
    return slug.replace(/[-_]+/g,' ').replace(/\b[a-z]/g,ch=>ch.toUpperCase());
  }catch{return '';}
}

// iCIMS embeds the actual posting in a same-host, same-requisition iframe.
function postingFrames(page){
 const frames=[page.mainFrame()];
 try{
  const u=new URL(page.url());
  if(/\.icims\.com$/i.test(u.hostname)&&/\/jobs\/\d+\//i.test(u.pathname)){
   for(const f of page.frames().slice(1)){
    try{const v=new URL(f.url());if(v.hostname===u.hostname&&v.pathname===u.pathname)frames.unshift(f);}catch{}
   }
  }
 }catch{}
 return frames.length>1?frames.slice(0,-1):frames;
}
export async function getMeta(page,text='',config={},source=''){
 let best=null;
 const deadline=Date.now()+6500;
 do{
  for(const frame of postingFrames(page)){
   const data=await frame.evaluate(()=>{
    const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
    const postings=[];
    const names=x=>[].concat(x||[]).flatMap(v=>typeof v==='string'?[v]:v&&typeof v==='object'?[v.address?.addressCountry?.name||v.address?.addressCountry||v.addressCountry?.name||v.addressCountry||v.name||''].filter(y=>typeof y==='string'&&y):[]);
    const walk=x=>{if(!x||typeof x!=='object')return;if(Array.isArray(x)){x.forEach(walk);return;}if([].concat(x['@type']||[]).includes('JobPosting'))postings.push({title:x.title,company:x.hiringOrganization?.name,applicantLocations:names(x.applicantLocationRequirements),jobLocations:names(x.jobLocation)});if(x['@graph'])walk(x['@graph']);};
    for(const e of document.querySelectorAll('script[type="application/ld+json"]')){try{walk(JSON.parse(e.textContent));}catch{}}
    return {titleTag:document.title,h1:[...document.querySelectorAll('h1')].filter(visible).map(e=>e.innerText.trim()).filter(Boolean),atsHeadings:[...document.querySelectorAll('.posting-headline h2,.posting-headline h1,.ashby-job-posting-heading,[data-testid=job-title],h1.app-title')].filter(visible).map(e=>e.innerText.trim()).filter(Boolean),postings,bodyText:(document.body?.innerText||'').slice(0,24000),og:document.querySelector('meta[property="og:site_name"]')?.content||''};
   }).catch(()=>null);
   if(!data)continue;
   // Multiple distinct structured postings indicate a listing/related-jobs page;
   // never pick the first one as the applicant's intended role.
   const unique=[...new Map(data.postings.filter(x=>typeof x.title==='string').map(x=>[x.title+'|'+x.company,x])).values()];
   const structured=unique.length===1&&isJobUrl(frame.url(),source)&&[data.bodyText,...data.h1].some(t=>String(t).toLowerCase().includes(unique[0].title.toLowerCase().replace(/^\[remote\]\s*/i,'')))?unique[0]:null;
   const headings=[...new Set([...data.h1,...data.atsHeadings].filter(t=>plausibleRoleTitle(t,config)))];
   const title=(structured&&plausibleRoleTitle(structured.title,config)?structured.title:headings.length===1?headings[0]:'');
   const og=/^(?:lever|greenhouse|ashby|workable|smartrecruiters|job portal)$/i.test(data.og)?'':data.og;
   const jobrightTitle=/^https:\/\/(?:www\.)?jobright\.ai\/jobs\/info\//i.test(frame.url())?data.titleTag.match(/^(.+?) @ (.+?) \| Jobright\.ai$/i):null;
   const jobrightCompany=jobrightTitle&&title&&jobrightTitle[1].trim().toLowerCase()===title.trim().toLowerCase()?jobrightTitle[2].trim():'';
   const wellfound=/^https:\/\/(?:www\.)?wellfound\.com\/jobs\/\d+-/i.test(frame.url())&&title?title.match(/^(.+?) at (.+)$/i):null;
   const company=structured?.company||companyFromAtsUrl(frame.url())||jobrightCompany||wellfound?.[2]||og||text.match(/(?:^|\n)\s*(?:company|organization|employer)\s*:\s*([^\n]{2,80})/im)?.[1]?.trim()||'';
   if(!best)best={title:(data.h1[0]||data.titleTag.split('|')[0].trim()||'Unknown role').slice(0,160),company:String(company).slice(0,120),validated:false};
   if(title&&unique.length<=1)return {title:(wellfound?.[1]||title).slice(0,160),company:String(company).slice(0,120),validated:true,frame,applicantLocations:structured?.applicantLocations||[],jobLocations:structured?.jobLocations||[]};
  }
  // Do not wait on a page already showing an explicit login/challenge.
  if(await applicationGate(page))break;
  await wait(450);
 }while(Date.now()<deadline);
 return best||{title:'Unknown role',company:'',validated:false};
}
function workMode(text) {
  if (/\bremote\b/i.test(text)) return 'remote';
  if (/\bhybrid\b/i.test(text)) return 'hybrid';
  if (/\bon[- ]site|onsite\b/i.test(text)) return 'onsite';
  return 'unknown';
}
function looksRemoteEnough(text) {
  return postingRemoteStatus(text).eligible;
}
function slug(s) { return String(s || 'job').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,55) || 'job'; }
const normalizeEvidence = (s) => String(s || '').replace(/\s+/g,' ').trim().slice(0,400);

export async function clickApplicationEntry(page,patterns,seen=new Set()){
 const deadline=Date.now()+8500;
 do{
  const gate=await applicationGate(page);if(gate)return {clicked:false,label:'',gate};
  for(const frame of postingFrames(page)){
   const url=frame.url();
   const controls=[];
   if(/^https:\/\/(?:www\.)?jobicy\.com\/jobs\//i.test(url)){
    const section=frame.locator('#job-application');
    const gate=section.locator('button#jv-open-apply-auth');
    if(await gate.isVisible().catch(()=>false))return {clicked:false,label:'Jobicy registration required',gate:'authentication-required'};
    controls.push(section.getByRole('link',{name:/^apply now(?:\s*[^\w\s])*$/i}),section.getByRole('button',{name:/^apply now(?:\s*[^\w\s])*$/i}));
   }
   if(/^https:\/\/(?:www\.)?wellfound\.com\/jobs\/\d+-/i.test(url)){
    const modal=frame.locator('[role="dialog"].ReactModal__Content--after-open');
    if(await modal.count()===1&&await modal.isVisible().catch(()=>false)&&/Applications to this job are managed outside of Wellfound/i.test(await modal.innerText().catch(()=>''))){
      const external=modal.getByRole('button',{name:'Apply on website',exact:true});
      if(await external.count()===1&&await external.isVisible().catch(()=>false)&&await external.isEnabled().catch(()=>false)){
       const key=url+'|external-website-modal';if(!seen.has(key)){seen.add(key);try{await external.click({timeout:5000});return {clicked:true,label:'Apply on website',externalInspectionOnly:true};}catch(error){return {clicked:true,label:'Apply on website',externalInspectionOnly:true,clickError:normalizeEvidence(error.message)};}}
      }
    }

    const slug=new URL(url).pathname.replace(/^\/jobs\/\d+-/,'').replace(/\/$/,'');
    const links=frame.getByRole('link',{name:/^Apply on [\w .&'-]{2,70}$/i});const destinations=new Map();
    for(let i=0,n=Math.min(12,await links.count().catch(()=>0));i<n;i++){
     const loc=links.nth(i);if(!await loc.isVisible().catch(()=>false))continue;
     try{const u=new URL(await loc.getAttribute('href'),url);const employer=(await loc.innerText()).replace(/^Apply on /i,'').trim();const name=employer.toLowerCase().replace(/[^a-z0-9]/g,'');const host=u.hostname.replace(/^www\./,'').split('.')[0].replace(/[^a-z0-9]/g,'');
      if(u.protocol==='https:'&&name.length>=3&&host===name&&u.pathname.replace(/\/$/,'').split('/').pop()===slug)destinations.set(u.href,{loc,employer});
     }catch{}
    }
    if(destinations.size===1){const [href,{loc,employer}]=[...destinations][0];const key=url+'|'+href;if(!seen.has(key)){seen.add(key);try{await loc.click({timeout:5000});return {clicked:true,label:'Apply on employer site',externalEmployer:employer,externalUrl:href};}catch(error){return {clicked:true,label:'Apply on employer site',externalEmployer:employer,externalUrl:href,clickError:normalizeEvidence(error.message)};}}}
   }
   if(/^https:\/\/(?:www\.)?jobright\.ai\/jobs\/info\//i.test(url))controls.push(frame.locator('button#apply-now-button-id').filter({hasText:/^\s*apply now\s*$/i}));
   // Betterteam exposes this native entry on the job-specific /apply page.
   // Require a same-host, same-requisition standard route; never choose Indeed SSO.
   if(/^https:\/\/[a-z0-9-]+\.betterteam\.com\/[a-z0-9-]+\/apply\/?$/i.test(url)){
    const u=new URL(url);const expected=u.pathname.replace(/\/$/,'')+'/standard';
    const links=frame.getByRole('link',{name:'Apply with My Resume',exact:true});
    const matches=[];
    for(let i=0,n=Math.min(8,await links.count().catch(()=>0));i<n;i++){
     const loc=links.nth(i);try{const dest=new URL(await loc.getAttribute('href'),url);if(dest.origin===u.origin&&dest.pathname===expected&&await loc.isVisible()&&await loc.isEnabled())matches.push(loc);}catch{}
    }
    if(matches.length===1)controls.push(matches[0]);
   }
   if(/^https:\/\/jobs\.smartrecruiters\.com\//i.test(url))controls.push(frame.locator('a#st-apply[href*="/oneclick-ui/"]').filter({hasText:/^\s*i['?]m interested\s*$/i}));
   const names=[...patterns];
   if(/^https:\/\/www\.ycombinator\.com\/companies\/[^/]+\/jobs\//i.test(url)){
    controls.push(frame.locator('a[href^="https://account.ycombinator.com/authenticate"]').filter({hasText:/^\s*apply to role(?:\s*[^\w\s])*\s*$/i}));
    names.unshift(/^apply to role(?:\s*[^\w\s])*\s*$/i);
   }
   if(/^https:\/\/jobs\.smartrecruiters\.com\//i.test(url))names.unshift(/^i['?]m interested$/i);
   for(const name of names)for(const kind of ['button','link'])controls.push(frame.getByRole(kind,{name}));
   for(const matches of controls){
    for(let i=0,n=Math.min(8,await matches.count().catch(()=>0));i<n;i++){
     const loc=matches.nth(i);
     if(!await loc.isVisible().catch(()=>false)||!await loc.isEnabled().catch(()=>false))continue;
     // A click exception can be a navigation race. Do not click a second
     // control blindly; let the caller inspect the resulting destination.
     const label=normalizeEvidence(await loc.innerText().catch(()=>''));
     const key=frame.url()+'|'+label.toLowerCase();if(seen.has(key))continue;seen.add(key);
     try{await loc.click({timeout:5000});return {clicked:true,label};}
     catch(error){return {clicked:true,label,clickError:normalizeEvidence(error.message)};}
    }
   }
  }
  await wait(450);
 }while(Date.now()<deadline);
 return {clicked:false,label:''};
}
function activePage(all, fallback) { return [...all].reverse().find(p=>!p.isClosed()) || fallback; }
async function fillByLabel(page, labelRe, value) {
  if (value === undefined || value === null || value === '') return false;
  const loc = page.getByLabel(labelRe, {exact:false}).first();
  if (!(await loc.count().catch(()=>0)) || !(await loc.isVisible().catch(()=>false))) return false;
  try {
    const tag = await loc.evaluate(el=>el.tagName.toLowerCase());
    if (!['input','textarea'].includes(tag)) return false;
    if (!await loc.inputValue().catch(()=>'')) await loc.fill(String(value));
    return true;
  } catch { return false; }
}

async function inspectResumeInputs(page, expectedBase='') {
  const files = await page.locator('input[type="file"]').evaluateAll(els => els.map(el=>({
    name:el.getAttribute('name') || '', id:el.id || '', accept:el.getAttribute('accept') || '',
    fileNames:[...(el.files || [])].map(f=>f.name)
  }))).catch(()=>[]);
  const candidates = files.filter(x=>/resume|cv|pdf|doc|\.pdf/i.test(`${x.name} ${x.id} ${x.accept}`));
  const selected = candidates.length ? candidates : files.length === 1 ? files : [];
  const found = selected.flatMap(x=>x.fileNames);
  return {hasFileInput: files.length>0, verified: expectedBase ? found.includes(expectedBase) : found.length>0, filename:found[0] || ''};
}

async function fillCommon(page, profile, config, resumePath) {
  const pairs = [
    [/first name/i, profile.firstName], [/last name/i, profile.lastName], [/full name|your name/i, profile.fullName],
    [/email/i, profile.email], [/phone|mobile/i, profile.phone], [/city/i, profile.city], [/state/i, profile.state],
    [/linkedin/i, profile.linkedin], [/github/i, profile.github], [/portfolio|website/i, profile.portfolio],
    [/salary|compensation/i, profile.salaryExpectation]
  ];
  let fills=0;
  for (const [re,val] of pairs) if (await fillByLabel(page,re,val)) fills++;
  const resumeName = resumePath && fs.existsSync(resumePath) ? path.basename(resumePath) : '';
  let resumeInfo = await inspectResumeInputs(page, resumeName);
  if (resumeName && resumeInfo.hasFileInput && !resumeInfo.verified) {
    const inputs = page.locator('input[type="file"]');
    const n = await inputs.count().catch(()=>0);
    for (let i=0;i<n;i++) {
      const input = inputs.nth(i);
      const attributes = `${await input.getAttribute('name').catch(()=>'')} ${await input.getAttribute('id').catch(()=>'')} ${await input.getAttribute('accept').catch(()=>'')}`;
      if (/resume|cv|pdf|doc|\.pdf/i.test(attributes) || n===1) {
        try { await input.setInputFiles(resumePath); fills++; break; } catch { /* continue */ }
      }
    }
    resumeInfo = await inspectResumeInputs(page, resumeName);
  }
  if (config.coverLetterText && await fillByLabel(page,/cover letter|additional information|why.*interested/i,config.coverLetterText)) fills++;
  return {fills, resumeInfo};
}

async function requiredBlockers(page) {
  const controls = page.locator('input[required],textarea[required],select[required],[aria-required="true"]');
  const n = Math.min(await controls.count().catch(()=>0), 120);
  const blockers = [], checkedGroups=new Set();
  for (let i=0;i<n;i++) {
    const el=controls.nth(i);
    if (!(await el.isVisible().catch(()=>false)) || !(await el.isEnabled().catch(()=>false))) continue;
    const type=(await el.getAttribute('type').catch(()=>'')) || '';
    if (['hidden','file','submit'].includes(type)) continue; // File upload validated independently.
    const group=(await el.getAttribute('name').catch(()=>'')) || '';
    let empty=false;
    if (type === 'radio') {
      if (checkedGroups.has(group)) continue;
      checkedGroups.add(group);
      const groupLoc=group ? page.locator('input[type="radio"]').filter({visible:true}) : null;
      const states = groupLoc ? await groupLoc.evaluateAll((els,name) => els.filter(x=>x.name===name).map(x=>x.checked), group).catch(()=>[]) : [];
      empty=!states.some(Boolean);
    } else if (type === 'checkbox') empty=!(await el.isChecked().catch(()=>false));
    else empty=!(await el.inputValue().catch(()=>'')).trim();
    if (empty) blockers.push(await el.getAttribute('aria-label').catch(()=>null) || group || await el.getAttribute('id').catch(()=>null) || `required ${type || 'field'}`);
  }
  const invalid = await page.locator('[aria-invalid="true"]:visible').count().catch(()=>0);
  if (invalid) blockers.push(`${invalid} invalid form field(s)`);
  return [...new Set(blockers)].slice(0,14);
}
const SUBMIT_PATTERNS = [/^submit(?: my| your)?(?: application)?$/i,/^send (?:my |your )?application$/i,/^finish application$/i,/^complete application$/i,/^apply for (?:this|the) (?:job|position)$/i,/^submit and (?:finish|apply)$/i,/^finalize (?:my |your )?application$/i,/^submit(?: application)?\s*&\s*finish$/i];
const NEXT_PATTERNS = [/^next(?: step)?$/i,/^continue(?: application)?$/i,/^save (?:and|&) continue$/i,/^review(?: application)?$/i,/^continue to review$/i,/^next: /i,/^save and next$/i,/^save & continue$/i,/^proceed$/i,/^go to next step$/i,/^continue to (?:next|the next) step$/i];

// Form controls are scoped to real application UI, never board carousels/search bars.
async function applicationFormRoot(page) { return (await findApplicationScope(page))?.root || null; }
async function findButton(page,patterns) {
  const form=await applicationFormRoot(page);
  return form ? getAction(form,patterns) : null;
}
async function isAlreadyApplied(page) {
  const buttons=page.getByRole('button',{name:/^(applied|already applied|application submitted)$/i});
  if (await buttons.count().catch(()=>0) && await buttons.first().isVisible().catch(()=>false)) return true;
  const txt=await pageText(page);
  // Only trust an explicit status line; not an employer's promotional copy.
  return /(?:^|\n)\s*(?:application status\s*[:\-]\s*(?:submitted|received)|you have already applied|you(?:'|’)ve already applied)\b/im.test(txt);
}

async function verifySubmission(pages, before, timeoutMs=30000) {
  const deadline=Date.now()+Math.max(4000,Number(timeoutMs)||30000);
  let weakConfirmation=null;
  while (Date.now()<deadline) {
    for (const page of [...pages].filter(p=>!p.isClosed()).reverse().slice(0,4)) {
      const text=await pageText(page);
      const currentUrl=page.url();
      const old=before.get(page) || {text:'',url:''};
      const foundText=matchEvidence(text, CONFIRMATION_TEXT);
      const oldText=matchEvidence(old.text, CONFIRMATION_TEXT);
      const failure=matchEvidence(text, FAILURE_TEXT);
      const oldFailure=matchEvidence(old.text, FAILURE_TEXT);
      const challenge=CHALLENGE_TEXT.test(text);
      const evidence = {
        page, url:currentUrl, text:foundText && (!oldText || foundText!==oldText) ? foundText:'',
        successUrl:currentUrl!==old.url && confirmationUrl(currentUrl),
        failure:failure && failure!==oldFailure ? failure :'', challenge
      };
      if (evidence.successUrl) weakConfirmation=evidence;
      // A success-shaped URL can appear before the success page finishes rendering.
      // Wait for a definite message; preserve the URL as weak evidence on timeout.
      if (evidence.text || evidence.failure || challenge) return evidence;
    }
    await wait(800);
  }
  if (weakConfirmation) return weakConfirmation;
  return {page:activePage(pages, pages[0]), url:activePage(pages,pages[0])?.url?.() || '', text:'', successUrl:false,
    failure:'',challenge:false};
}

async function independentAppliedCheck(context, jobUrl) {
  let probe;
  try {
    probe=await context.newPage();
    await probe.goto(jobUrl,{waitUntil:'domcontentloaded',timeout:15000});
    await wait(1500);
    const applied=await isAlreadyApplied(probe);
    return {applied, checkedUrl:probe.url()};
  } catch { return {applied:false, checkedUrl:''}; }
  finally { await probe?.close().catch(()=>{}); }
}

async function saveVerificationArtifact(page, outboxDir, job, result, observation) {
  const dir=path.join(outboxDir,'verification');
  fs.mkdirSync(dir,{recursive:true});
  const stamp=new Date().toISOString().replaceAll(':','-').replaceAll('.','-');
  const base=`${slug(result.company)}-${slug(result.title)}-${hashJob(job.url)}-${stamp}`;
  const relative=path.join('verification',base);
  const artifact={
    createdAt:new Date().toISOString(), jobUrl:job.url, source:job.source, status:result.status,
    confirmationUrl:observation?.url || '', confirmationText:normalizeEvidence(observation?.text),
    changedToConfirmationUrl:!!observation?.successUrl,
    independentAppliedCheck:!!result.independentApplied,
    resumeUploadVerified:result.resume_upload_verified==='yes',
    coverLetterUsed:result.cover_letter_used,coverLetterPath:result.cover_letter_path,applicationQuality:result.applicationQuality||[],resumeAttachmentEvidence:result.resumeAttachmentEvidence||'unverified',
    button:result.submitButton || '', screenshotCaptured:false, htmlCaptured:false
  };
  try { await page.screenshot({path:path.join(dir,`${base}.png`),fullPage:true,timeout:12000}); artifact.screenshotCaptured=true; }
  catch { /* evidence JSON still records the lack of screenshot */ }
  try {
    const html=await page.content();
    if (html) {fs.writeFileSync(path.join(dir,`${base}.html`),html); artifact.htmlCaptured=true;}
  } catch { /* page may have closed */ }
  fs.writeFileSync(path.join(dir,`${base}.json`),JSON.stringify(artifact,null,2));
  return {relative, captured:artifact.screenshotCaptured && artifact.htmlCaptured};
}

export async function processJob({context,job,config,profile,resumePath,outboxDir,fitScore,ledgerFile,signal,registerPage=()=>{},progress=()=>{},onApplicationStarted=()=>{}}) {
  const checkActive=()=>{ if(signal?.aborted) throw signal.reason || new Error('Item aborted by watchdog'); };
  checkActive();
  const basePage=await context.newPage();
  registerPage(basePage);
  checkActive();
  basePage.setDefaultTimeout(10000);
  const pages=[basePage];
  const onNewPage=(newPage)=>{ if (!pages.includes(newPage)) pages.push(newPage); registerPage(newPage); };
  context.on('page',onNewPage);
  const result={
    timestamp:new Date().toISOString(), company:'', title:'', url:job.url, source:job.source,
    work_mode:'unknown',fit_score:fitScore,status:'opened',applicationStarted:false,simplify_autofill:'unknown',resume_used:'',
    resume_upload_verified:'no',cover_letter_used:'no',submission_verified:'no',verification_evidence:'',
    stepsCompleted:0,fieldsFilled:0,requiredBlockers:[],simplifyClicks:0,simplifyStartClicks:0,simplifyStatus:'not-tested',
    blocker:'',artifact_path:'',confirmation_url:'',independentApplied:false,submitButton:'',
    cookie_banners_accepted:0,site_notices_dismissed:0,review_questions_path:'',cover_letter_path:'',applicationQuality:[]
  };
  let writeAhead=false, attemptedClick=false, coverDraft=null;
  const markApplicationStarted=()=>{
    if(result.applicationStarted)return;
    result.applicationStarted=true;
    onApplicationStarted();
  };
  const simp=simplifySettings(config);
  const simplifyStartedLocations=new WeakMap();
  const saveReviewQuestions=async formRoot=>{
    const questions=await collectScreeningReview(formRoot);
    if(!questions.length)return;
    const folder=path.join(outboxDir,'review-questions');
    fs.mkdirSync(folder,{recursive:true});
    const filename=`${hashJob(job.url)}.json`;
    fs.writeFileSync(path.join(folder,filename),JSON.stringify({jobUrl:job.url,createdAt:new Date().toISOString(),
      instruction:'Only put verified answers into profile.applicationAnswers, using exact question text and exact option labels. Never guess.',questions},null,2));
    result.review_questions_path=path.join('review-questions',filename);
  };
  const stopAtProfile=async(page,form=null)=>{
    if(!await isProfileRedirect(page,form))return false;
    result.status='skipped-not-application-form';
    result.blocker='Apply redirected to a job-board profile editor, not an employer application.';
    return true;
  };
  const clearNotices=async page=>{
    checkActive();
    const handled=await handleSiteAcknowledgements(page,config);
    result.cookie_banners_accepted+=handled.cookieBannersAccepted;
    result.site_notices_dismissed+=handled.noticesDismissed;
  };
  const startSimplifyAcrossPages=async()=>{
    if(!simp.enabled || !simp.tryStartApplicationButton)return;
    const targets=pages.filter(page=>!page.isClosed() && simplifyStartedLocations.get(page)!==page.url());
    if(!targets.length)return;
    const attempt=await trySimplifyStartApplicationOnPages(targets,config);
    for(const item of attempt.results) {
      if(!item.clicked)continue;
      result.simplifyStartClicks++;
      // A Simplify UI click is not proof that a genuine employer form exists.
      simplifyStartedLocations.set(item.page,item.page.url());
    }
  };
  try {
    checkActive();
    await basePage.goto(job.url,{waitUntil:'domcontentloaded',timeout:30000});
    checkActive();progress('job-posting-loaded');
    await wait(1200);
    await clearNotices(basePage);
    let original=await pageText(basePage);
    const meta=await getMeta(basePage,original,config,job.source);
    original=meta.frame?await meta.frame.locator('body').innerText({timeout:4500}).catch(()=>original):await pageText(basePage);
    Object.assign(result,{company:String(employerFromPostingUrl(basePage.url())||meta.company||job.company||'').slice(0,120),title:meta.title,work_mode:workMode(original)});
    const postingGate=await applicationGate(basePage);
    if(postingGate){result.status=postingGate;result.blocker=postingGate==='blocked'?'Anti-bot challenge on posting':'Login required on posting';return result;}
    // Reject listing pages, generic headings and unrelated occupations BEFORE clicking Apply.
    if ((!isJobUrl(basePage.url(),job.source) && !await applicationFormRoot(basePage)) || !meta.validated || !plausibleRoleTitle(meta.title,config)) {
      result.status='skipped-not-individual-job';result.blocker='Posting recognition failed: '+(!isJobUrl(basePage.url(),job.source)?'unexpected landing URL':!meta.validated?'no unique visible or structured role title':'excluded role title')+' ('+meta.title+')';return result;
    }
    result.fit_score=computeFitScore(`${meta.title} ${original.slice(0,14000)}`,config);
    if(shouldSkipLowFit(result.fit_score,config)) {result.status='skipped-low-fit';result.blocker=`Actual posting score ${result.fit_score} below minimum ${config.minFitScore}`;return result;}
    if (config.strictRemote && !looksRemoteEnough(original)) {result.status='skipped-not-clearly-remote';return result;}
    if(config.usOnly===true){const geo=usRemoteLocation(result.title,original,{region:job.region,applicantLocations:meta.applicantLocations,jobLocations:meta.jobLocations});if(geo.status!=='eligible'){result.status='skipped-not-clearly-remote';result.blocker=geo.status==='foreign'?'Foreign worker-location restriction: '+geo.reason:'US remote worker eligibility not established; no application attempted.';return result;}}
    const foreign=foreignLocationRestriction(result.title,original,profile);
    if(config.strictRemote&&foreign){result.status='skipped-not-clearly-remote';result.blocker='Explicit foreign location restriction: '+foreign;return result;}
    if (await isAlreadyApplied(basePage)) {result.status='already-applied';result.verification_evidence='Posting already indicated applied before this run';return result;}

    const duplicate=possibleDuplicate({url:job.url,company:result.company,title:result.title},ledgerFile);
    if(duplicate){result.status='needs-review';result.blocker='Possible duplicate of protected application: '+duplicate.url;return result;}
    const resumeVariant=tailorResume({resumePath,config,profile,job:{url:job.url,title:result.title},postingText:original,outboxDir});
    resumePath=resumeVariant.path;
    if(config.tailorResume===true) progress(resumeVariant.tailored?'resume-tailored':'resume-original-fallback');
    fs.mkdirSync(outboxDir,{recursive:true});
    const brief=[`# ${meta.title}${meta.company?` — ${meta.company}`:''}`,'',`Source: ${job.source}`,`URL: ${job.url}`,`Fit score: ${result.fit_score}`,'','## Tailoring brief',
      'Resume: '+(resumeVariant.tailored?'Tailored PDF ('+resumeVariant.matchedSkills.join(', ')+')':'Original ('+resumeVariant.reason+')'),
      `Supported skills appearing in posting: ${(profile.skills||[]).filter(s=>original.toLowerCase().includes(s.toLowerCase())).join(', ')||'No exact profile-skill matches detected.'}`,
      '', '## Job text snapshot', original.slice(0,10000)].join('\n');
    fs.writeFileSync(path.join(outboxDir,`${slug(meta.company)}-${slug(meta.title)}-${hashJob(job.url)}.md`),brief);

    // Simplify can expose its own "Start Application" control on the job
    // page or in a newly opened application window. Check every tracked
    // window, but only click controls scoped to identifiable Simplify UI.
    if(!['jobicy','jobright','wellfound','remotive','ycombinator','smartrecruiters','icims','workday'].includes(job.source)&&!/^https:\/\/(?:www\.)?kake\.co\/jobs\//i.test(basePage.url()))await startSimplifyAcrossPages();
    let landing=activePage(pages,basePage);
    await landing.waitForLoadState('domcontentloaded',{timeout:7000}).catch(()=>{});
    let form=await findApplicationScope(landing);
    if(await stopAtProfile(landing,form))return result;
    // Job boards frequently open a second apply page/ATS before the actual form.
    // Follow up to three recognizable application CTAs; never click arbitrary Next buttons.
    const entryClicks=new Set();
    for(let hop=0;!form && hop<3;hop++){
      checkActive();
      await clearNotices(landing);
      const apply=await clickApplicationEntry(landing,[/^easy apply$/i,/^apply now(?: arr-right)?$/i,/^apply$/i,/^apply for this job$/i,/^start application$/i,/^apply on company (?:site|website)$/i,/^continue to application$/i,/^apply on (?:external|company) site$/i,/^apply for (?:this|the) position$/i,/^apply to (?:this|the) (?:job|position)$/i,/^apply with linkedin$/i,/^apply using (?:resume|profile)$/i,/^start (?:your )?application$/i],entryClicks);
      if(apply.gate){result.status=apply.gate;result.blocker='Application entry requires manual authentication or human verification';return result;}
      if(!apply.clicked){result.status='needs-review';result.blocker=`No application button found at ${landing.url()}`;return result;}
      // An Apply click may redirect to a job-board profile editor instead of an employer application.
      // Count the workflow only once a genuine applicant form is identified.
      result.status='application-opened';
      await wait(1800);
      landing=activePage(pages,basePage);
      await landing.waitForLoadState('domcontentloaded',{timeout:7000}).catch(()=>{});
      await clearNotices(landing);
      if(await stopAtProfile(landing))return result;
      const landingStatus=await applicationGate(landing);
      if(landingStatus){result.status=landingStatus;result.blocker='Site requires manual sign-in or human verification';return result;}
      if(apply.externalInspectionOnly){result.status='needs-review';result.blocker='Wellfound employer website opened for manual identity and remote eligibility validation. No applicant data filled.';return result;}
      if(apply.externalEmployer){
        const dest=await getMeta(landing,await pageText(landing),config,'companycareers');
        const canon=x=>String(x||'').toLowerCase().replace(/[^a-z0-9]/g,'');
        const destText=await pageText(landing);
        const verified=new URL(landing.url()).hostname===new URL(apply.externalUrl).hostname&&dest.validated&&canon(dest.title)===canon(result.title)&&canon(apply.externalEmployer)===canon(result.company)&&(!config.strictRemote||(looksRemoteEnough(destText)&&!foreignLocationRestriction(dest.title,destText,profile)));
        result.status='needs-review';result.blocker=verified?'Direct employer posting verified; employer application navigation requires manual validation. No form filled.':'Direct employer link opened; destination role, employer or remote eligibility requires review. No form filled.';return result;
      }
      form=await findApplicationScope(landing);
      if(await stopAtProfile(landing,form))return result;
    }
    if(!form){result.status='needs-review';result.blocker=`The employer application form was not detected after opening Apply (${landing.url()})`;return result;}
    let resumeEverVerified=false;
    const maxSteps=Math.max(1,Math.min(20,Number(config.maxApplicationSteps)||14));
    for (let step=0; step<maxSteps; step++) {
      checkActive();progress(`application-step-${step+1}`);
      if(form?.customUnmarked){result.status='needs-review';result.blocker='Custom Kake application contains unmarked screening fields and an AI-assistance disclosure; manual validation required. No automated submission.';markApplicationStarted();return result;}
      if(form?.profileBased){result.status='needs-review';result.blocker='Wellfound profile-based application dialog recognized; verify attached profile/resume and answer employer question manually. No submission attempted.';markApplicationStarted();await saveReviewQuestions(form.root);return result;}
      if(form?.preliminary||form?.smartCustom){
        const consent=await smartConsentBlockers(form.root);
        const attachment=form.smartCustom?await inspectApplicationResume(form.root,resumePath):null;
        if(attachment?.resumeInfo.verified){result.resume_upload_verified='yes';result.resume_used=attachment.resumeInfo.filename;}
        result.status='needs-review';result.blocker=consent.length?'Legal acknowledgement needs your review before advancing: '+consent.join('; '):form.preliminary?'SmartRecruiters preliminary screening questions require manual review (custom controls); no further clicks.':'SmartRecruiters custom application needs manual validation of profile, city, consent and resume.';
        if(attachment&&!attachment.resumeInfo.verified)result.blocker+='; Exact configured resume not verified in employer dropzone.';
        markApplicationStarted();return result;
      }
      await startSimplifyAcrossPages();
      const page=activePage(pages,basePage);
      if (!page || page.isClosed()) {result.status='needs-review';result.blocker='Application window closed';return result;}
      await clearNotices(page);
      const text=await pageText(page);
      if(config.usOnly===true){const geo=usRemoteLocation(result.title,text);if(geo.status==='foreign'){result.status='skipped-not-clearly-remote';result.blocker='Employer form restricts worker location: '+geo.reason;return result;}}
      const foreign=foreignLocationRestriction(result.title,text,profile);
      if(config.strictRemote&&foreign){result.status='skipped-not-clearly-remote';result.blocker='Employer form requires location in '+foreign;return result;}
      const gate=await applicationGate(page);
      if (gate) {result.status=gate;result.blocker=gate==='authentication-required'?'Login required in the dedicated Chrome profile':'Human verification required';return result;}
      form=await findApplicationScope(page);
      if(await stopAtProfile(page,form))return result;
      if(!form) {
        result.status='needs-review';
        const preliminary=/smartrecruiters\.com$/i.test(new URL(page.url()).hostname)&&await page.locator('sr-screening-questions-form').isVisible().catch(()=>false);
        result.blocker=preliminary?'SmartRecruiters preliminary screening questions require manual review (custom controls); no further clicks.':'Application form disappeared or moved into unsupported UI';return result;
      }
      if(form.customUnmarked){result.status='needs-review';result.blocker='Custom Kake application contains unmarked screening fields and an AI-assistance disclosure; manual validation required. No automated submission.';markApplicationStarted();return result;}
      if(form.profileBased){result.status='needs-review';result.blocker='Wellfound profile-based application dialog recognized; verify attached profile/resume and answer employer question manually. No submission attempted.';markApplicationStarted();await saveReviewQuestions(form.root);return result;}

      if(form.preliminary||form.smartCustom){const consent=await smartConsentBlockers(form.root);if(consent.length||form.preliminary){result.status='needs-review';result.blocker=consent.length?'Legal acknowledgement needs your review before advancing: '+consent.join('; '):'SmartRecruiters preliminary screening questions require manual review (custom controls); no further clicks.';markApplicationStarted();return result;}
        // Custom one-click controls are not fully validated yet. Do not allow a final click.
        result.status='needs-review';result.blocker='SmartRecruiters custom application needs manual validation of profile, city, consent and resume.';markApplicationStarted();return result;}
      const before=await getRequiredBlockers(form.root,resumePath);
      if(await stopAtProfile(page,form))return result;
      // Ask the installed Simplify Copilot in-page panel to fill FIRST.
      // Its final submit remains under our form validation + evidence checks.
      const alreadyStartedHere=simplifyStartedLocations.get(page)===page.url();
      const simplify=await trySimplifyAutofill(page,config,{tryStartApplication:!alreadyStartedHere});
      if(simplify.startApplicationClicked) {
        result.simplifyStartClicks++;
        simplifyStartedLocations.set(page,page.url());
      }
      result.simplifyStatus=simplify.status;
      if (simplify.clicked) result.simplifyClicks++;
      if (simplify.status==='clicked-autofill') result.simplify_autofill='button-clicked';
      else if (simplify.status==='not-visible' && result.simplifyClicks===0) result.simplify_autofill='extension-not-visible';
      if (!simp.fallbackToBuiltIn && simp.enabled && !simplify.clicked) {
        result.status='needs-review';
        result.blocker='Simplify autofill button unavailable and built-in fallback is disabled. Install or open Simplify in the dedicated Chrome profile.';
        return result;
      }
      // Recheck a late redirect before mutating any fields or uploading files.
      if(await stopAtProfile(page,form))return result;
      // Leave any values Simplify wrote untouched; fill missing fields safely.
      let filled=(simp.enabled && !simp.fallbackToBuiltIn)
        ? await inspectApplicationResume(form.root,resumePath)
        : await fillApplicationScope({root:form.root,profile,config,resumePath});
      result.fieldsFilled += filled.fills;
      result.fieldsFilled += await fillStoredScreening(form.root,{url:job.url},readAnswers(path.dirname(outboxDir)));
      result.fieldsFilled += await fillRoleAnswers(form.root,{title:result.title,company:result.company},profile,original);
      const resumeName=resumePath && fs.existsSync(resumePath) ? path.basename(resumePath):'';
      resumeEverVerified = resumeEverVerified || filled.resumeInfo.verified;
      if (resumeEverVerified) {result.resume_upload_verified='yes';result.resume_used=resumeName || filled.resumeInfo.filename;}
      // Create a fresh letter only when an application actually requests one.
      // A missing verified fact or unsupported required upload format blocks submission.
      const letter=await fillCoverLetterFields({root:form.root,profile,config,
        job:{url:job.url,title:result.title,company:result.company},
        postingText:original,outboxDir,draft:coverDraft,resumePath});
      if(letter.draft?.ok)coverDraft=letter.draft;
      if(letter.used==='generated'){
        result.cover_letter_used='generated';result.cover_letter_path=letter.path;
        result.fieldsFilled+=letter.inserted;
      }else if(letter.used==='existing' && result.cover_letter_used==='no'){
        result.cover_letter_used='existing';
      }
      if(letter.errors.length){
        if(await stopAtProfile(page,form))return result;
        markApplicationStarted();
        result.status='needs-review';
        result.blocker='Required cover letter needs review: '+letter.errors.join('; ');
        return result;
      }
      // Workday/Greenhouse may asynchronously parse a résumé and populate more fields.
      await wait(450);
      await clearNotices(page);
      let blockers=await getRequiredBlockers(form.root,resumePath);
      // Resume parsers and custom ATS widgets may reveal extra fields asynchronously.
      // Give newly appearing fields one more safe fill pass before declaring a blocker.
      if (blockers.length && simp.fallbackToBuiltIn && (filled.fills>0 || simplify.clicked)) {
        await wait(900);
        const second=await fillApplicationScope({root:form.root,profile,config,resumePath});
        result.fieldsFilled += second.fills;
        result.fieldsFilled += await fillStoredScreening(form.root,{url:job.url},readAnswers(path.dirname(outboxDir)));
        result.fieldsFilled += await fillRoleAnswers(form.root,{title:result.title,company:result.company},profile,original);
        resumeEverVerified=resumeEverVerified || second.resumeInfo.verified;
        if(resumeEverVerified){result.resume_upload_verified='yes';result.resume_used=resumeName||second.resumeInfo.filename;}
        const refreshedLetter=await fillCoverLetterFields({root:form.root,profile,config,job:{url:job.url,title:result.title,company:result.company},postingText:original,outboxDir,draft:coverDraft,resumePath});
        if(refreshedLetter.draft?.ok)coverDraft=refreshedLetter.draft;
        if(refreshedLetter.used==='generated'){result.cover_letter_used='generated';result.cover_letter_path=refreshedLetter.path;result.fieldsFilled+=refreshedLetter.inserted;}
        if(refreshedLetter.errors.length){markApplicationStarted();result.status='needs-review';result.blocker='Required cover letter needs review: '+refreshedLetter.errors.join('; ');return result;}
        blockers=await getRequiredBlockers(form.root,resumePath);
      }
      // The original Jobicy/Quora failure navigated to /my-profile while
      // the application loop was running. Verify the final destination before
      // consuming an application slot or trusting any form blockers.
      if(await stopAtProfile(page,form))return result;
      markApplicationStarted();
      result.requiredBlockers=blockers;
      if (simplify.clicked) {
        result.simplify_autofill=filled.fills ? 'copilot-triggered-plus-fallback' : 'copilot-triggered';
      } else if (filled.fills && !result.simplifyClicks) {
        result.simplify_autofill='built-in-only';
      }
      // Never equate a visible button click with successful field completion.
      // The next phase validates required fields and the resume upload.

      // Simplify or the site itself may pre-check an attestation. A checked
      // box is not authorization to make a legally meaningful declaration.
      const legalConsents=await getLegalConsentBlockers(form.root);
      if (legalConsents.length) {
        result.status='needs-review';
        result.blocker=`Legal acknowledgement needs your review before advancing: ${legalConsents.join('; ')}`;
        return result;
      }
      if (blockers.length) {result.status='needs-review';result.blocker=`Required fields need truthful answers: ${blockers.join('; ')}`;await saveReviewQuestions(form.root);return result;}

      if(config.coverLetter?.resumeGrounded===true){const proof=await verifyCoverLetterFields({root:form.root,config,draft:coverDraft,outboxDir,job:{url:job.url,title:result.title,company:result.company}});if(proof.errors.length){result.status='needs-review';result.blocker=proof.errors.join('; ');return result;}}
      if(config.applicationQualityAudit===true){const audit=await auditApplicantFields(form.root,profile);result.applicationQuality.push({step:step+1,...audit,resumeVerifiedEarlier:resumeEverVerified,coverLetterStatus:result.cover_letter_used});if(audit.blockers.length){result.status='needs-review';result.blocker='Applicant field audit: '+audit.blockers.join('; ');return result;}}
      const submit=await getAction(form.root,SUBMIT_PATTERNS);
      if (submit) {
        if (!config.autoSubmit) {result.status='ready-for-submit';return result;}
        if ((config.requireResumeUpload ?? true) && !resumeEverVerified) {
          result.status='needs-review';result.blocker='Resume upload not verified; no final submit attempted.';return result;
        }
        if (!resumePath || !fs.existsSync(resumePath)) {
          if (config.requireResumeUpload ?? true) {result.status='needs-review';result.blocker='Configured resume file is missing.';return result;}
        }
        await clearNotices(page);
        const preSubmitText=await pageText(page);
        if (CHALLENGE_TEXT.test(preSubmitText)) {result.status='blocked';result.blocker='Human verification required';return result;}
        // Never submit when HTML5 validation or unresolved required items remain.
        const finalResume=await inspectApplicationResume(form.root,resumePath,{waitForUpload:true});
        result.resumeAttachmentEvidence=finalResume.resumeInfo.evidence||'unverified';
        if((config.requireResumeUpload??true)&&finalResume.resumeInfo.hasFileInput&&!finalResume.resumeInfo.verified){result.status='needs-review';result.blocker='Resume attachment no longer verified immediately before submit; no final click.';result.resume_upload_verified='no';return result;}
        if(config.coverLetter?.resumeGrounded===true){const proof=await verifyCoverLetterFields({root:form.root,config,draft:coverDraft,outboxDir,job:{url:job.url,title:result.title,company:result.company}});if(proof.errors.length){result.status='needs-review';result.blocker='Before submit: '+proof.errors.join('; ');return result;}}
        if(config.applicationQualityAudit===true){const audit=await auditApplicantFields(form.root,profile);result.applicationQuality.push({step:step+1,final:true,...audit,resumeAttachmentEvidence:result.resumeAttachmentEvidence,coverLetterStatus:result.cover_letter_used});const consent=await getLegalConsentBlockers(form.root);if(audit.blockers.length||consent.length){result.status='needs-review';result.blocker='Before submit: '+[...audit.blockers,...consent].join('; ');return result;}}
        const finalBlockers=await getRequiredBlockers(form.root,resumePath);
        if(finalBlockers.length){result.status='needs-review';result.blocker=`Before submit: ${finalBlockers.join('; ')}`;await saveReviewQuestions(form.root);return result;}
        const beforeSubmit=new Map();
        for (const openPage of pages.filter(p=>!p.isClosed())) beforeSubmit.set(openPage,{
          url:openPage.url(),text:openPage===page?preSubmitText:await pageText(openPage)
        });
        const submitLabel=await submit.innerText().catch(()=>'Submit');
        result.submitButton=normalizeEvidence(submitLabel);
        // Abort and redirect checks must precede the irreversible Submit action.
        checkActive();
        if(await stopAtProfile(page,form))return result;
        // Write-ahead record survives a crash between clicking Submit and CSV append.
        const lateDuplicate=possibleDuplicate({url:job.url,company:result.company,title:result.title},ledgerFile);
        if(lateDuplicate){result.status='needs-review';result.blocker='Possible duplicate before submit: '+lateDuplicate.url;return result;}
        updateLedger(ledgerFile,job.url,'submit-attempted',{company:result.company,title:result.title,submitButton:result.submitButton});
        writeAhead=true;
        checkActive();
        try {await submit.click({timeout:10000});attemptedClick=true;}
        catch (error) {
          // A navigation race may mean the browser delivered the click before raising an error.
          attemptedClick=true;result.blocker=`Submit click/navigation outcome uncertain: ${normalizeEvidence(error.message)}`;
        }
        // React ATS forms can clear/disable file widgets while a submission is
        // in flight. Wait for authoritative outcome before interpreting fields.
        const obs=await verifySubmission(pages,beforeSubmit,Math.max(4000,Number(config.submissionVerifyTimeoutMs)||30000));
        if(!obs.text&&!obs.successUrl){
          const remaining=await findApplicationScope(activePage(pages,page));
          const clickBlockers=remaining?await getRequiredBlockers(remaining.root,resumePath):[];
          if(clickBlockers.length){
            result.requiredBlockers=clickBlockers;
            result.blocker='Final submit clicked; outcome unverified. Post-click fields: '+clickBlockers.join('; ');
          }
        }
        result.confirmation_url=obs.url || '';
        result.verification_evidence=normalizeEvidence([
          obs.text&&`Post-submit confirmation: ${obs.text}`,
          obs.successUrl&&`Confirmation URL: ${obs.url}`,
          obs.failure&&`Failure: ${obs.failure}`,
          obs.challenge&&'Human verification challenge'
        ].filter(Boolean).join('; ') || 'No new authoritative submission confirmation detected');
        if (obs.text) {
          const check=await independentAppliedCheck(context,job.url);
          result.independentApplied=check.applied;
          if (check.applied) result.verification_evidence += '; Independent revisit shows applied status';
        }
        result.status=classifyEvidence({submittedClick:attemptedClick,confirmationText:!!obs.text,
          confirmationUrlChanged:obs.successUrl,independentApplied:result.independentApplied,
          artifactSaved:false,failure:!!obs.failure,challenge:obs.challenge});
        const evidencePage=obs.page && !obs.page.isClosed() ? obs.page : activePage(pages,page);
        const artifact=await saveVerificationArtifact(evidencePage,outboxDir,job,result,obs);
        result.artifact_path=artifact.relative;
        result.browserSuccessObserved=!!obs.text&&artifact.captured&&!obs.failure&&!obs.challenge;
        // Require evidence files as well as two confirmations before promoting to confirmed.
        result.status=classifyEvidence({submittedClick:attemptedClick,confirmationText:!!obs.text,
          confirmationUrlChanged:obs.successUrl,independentApplied:result.independentApplied,
          artifactSaved:artifact.captured,failure:!!obs.failure,challenge:obs.challenge});
        if(result.status==='blocked')result.status='submit-clicked-unverified';
        try {
          const metadataPath=path.join(outboxDir,`${artifact.relative}.json`);
          const metadata=JSON.parse(fs.readFileSync(metadataPath,'utf8'));
          metadata.status=result.status;
          fs.writeFileSync(metadataPath,JSON.stringify(metadata,null,2));
        } catch {}
        if (result.status==='submitted-confirmed') result.submission_verified='yes';
        else result.blocker = result.blocker || (result.status==='submitted-pending-receipt'
          ? 'Browser confirmation found, but a second independent confirmation or evidence artifact is missing.'
          : result.status==='submit-clicked-unverified' ? 'Final submit attempted; confirmation not detected. Check manually before retrying.'
          : result.verification_evidence);
        updateLedger(ledgerFile,job.url,result.status,{artifact_path:artifact.relative,confirmation_url:result.confirmation_url,browserSuccessObserved:result.browserSuccessObserved});
        writeAhead=false;
        return result;
      }
      const next=await getAction(form.root,NEXT_PATTERNS);
      if (!next) {result.status='ready-no-submit-button';result.blocker=`No final submit or next-step button after step ${step+1}`;return result;}
      await clearNotices(page);
      const beforeUrl=page.url(), beforeFingerprint=await formFingerprint(form.root), beforeFrameCount=page.frames().length, beforePageCount=pages.length;
      checkActive();
      try {await next.click({timeout:7500});}
      catch(error) {result.status='needs-review';result.blocker=`Could not advance application: ${normalizeEvidence(error.message)}`;return result;}
      let advanced=false;
      for(let n=0;n<9;n++) {
        await wait(400);
        const current=activePage(pages,page);
        const nextForm=await findApplicationScope(current);
        const nextFingerprint=nextForm ? await formFingerprint(nextForm.root) : '';
        if(pages.length!==beforePageCount || current.url()!==beforeUrl || current.frames().length!==beforeFrameCount ||
          (nextFingerprint && nextFingerprint!==beforeFingerprint)) {advanced=true;break;}
      }
      if(!advanced){
        const root=(await findApplicationScope(activePage(pages,page)))?.root;
        const errors=root ? await getRequiredBlockers(root,resumePath) : [];
        result.status='needs-review';
        result.blocker=errors.length ? `Next step blocked by validation: ${errors.join('; ')}` : `Application did not advance at step ${step+1}`;
        return result;
      }
      result.stepsCompleted++; 
    }
    result.status='needs-review';result.blocker='Application exceeded configured step limit';return result;
  } catch (error) {
    result.status=writeAhead?'submit-clicked-unverified':'error';
    result.blocker=normalizeEvidence(error?.message || error);
    if (writeAhead) {
      try {updateLedger(ledgerFile,job.url,'submit-clicked-unverified',{error:result.blocker});} catch {}
    }
    return result;
  } finally {
    // Retain a screenshot and HTML for every non-skipped result, not only submit attempts.
    // This lets a human inspect exactly where a workflow stalled.
    if (!signal?.aborted && !result.artifact_path && !result.status.startsWith('skipped-')) {
      const page=activePage(pages,basePage);
      if(page && !page.isClosed()) {
        try {
          const artifact=await saveVerificationArtifact(page,outboxDir,job,result,{url:page.url(),text:''});
          result.artifact_path=artifact.relative;
        } catch {}
      }
    }
    context.off('page',onNewPage);
    // Keep human-only steps available in the dedicated Chrome profile.
    // Do not auto-resume/submit after MFA, CAPTCHA, or legal confirmation.
    const leaveForHuman=!signal?.aborted && (
      ['blocked','authentication-required'].includes(result.status) ||
      /^Legal acknowledgement needs your review/.test(result.blocker)
    );
    if(leaveForHuman){
      result.blocker=[result.blocker,'Application tab left open for manual completion; AutoJob did not submit it.'].filter(Boolean).join(' ');
    } else {
      for (const page of pages.slice().reverse()) await page.close().catch(()=>{});
    }
  }
}
