// SPDX-License-Identifier: MIT
// Application form recognition, truthful autofill and verification helpers.
// Unanswered screening questions, legal attestations, EEO and CAPTCHA are NOT guessed.
import fs from 'node:fs';
import path from 'node:path';
import { fillExplicitScreeningChoices,ashbyYesNoQuestions,exactScreeningChoices } from './screening-questions.js';
import { isCoverLetterLabel, isResumeLabel } from './cover-letter.js';

const compact = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const norm = s => compact(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const FIELD_QUERY = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]),textarea,select,[role="combobox"],[role="radiogroup"],[aria-haspopup="listbox"]';
const SCOPES = 'form,[role="dialog"],[data-testid*="application" i],[id*="application" i],[class*="application-form" i],[data-automation-id="applicationForm"]';
const relevant = /resume|curriculum vitae|\bcv\b|first.?name|last.?name|full.?name|email|phone|apply for|application|linkedin/i;
// A report-issue modal and a job-board profile editor are not employer applications.
const applicantSignal = /resume|curriculum vitae|\bcv\b|first.?name|last.?name|full.?name|phone|linkedin|github|portfolio|sponsorship|work.authorization|cover.letter|candidate/i;
const nonApplicationForm = /(?:^|[^a-z])(?:dead.link.report|report.type|error.type|edit.user|jobicy.account.nonce|profile.sections.present)(?:$|[^a-z])/i;
export function isAccountProfilePage(url='') {
  try {const u=new URL(url);return /(?:^|\/)my-(?:profile|account)(?:\/|$)/i.test(u.pathname) ||
    (/jobicy\.com$/i.test(u.hostname) && /(?:^|\/)edit-profile(?:\/|$)/i.test(u.pathname));}
  catch{return false;}
}
// Recheck the page, frame and form after asynchronous Apply redirects. An early
// application form must never authorize editing a later job-board account page.
export async function isProfileRedirect(page,form=null) {
  if(isAccountProfilePage(page?.url?.()) || isAccountProfilePage(form?.frame?.url?.()))return true;
  if(!form?.root)return false;
  return form.root.evaluate(e=>e.id==='edit_user' || !!e.closest('form#edit_user') ||
    !!e.querySelector('form#edit_user')).catch(()=>false);
}
const noise = /search job|search here|sign in|log in|password|register|newsletter|subscribe|job alert/i;
const SENSITIVE = /\b(?:captcha|password|ssn|social security|birth(?:day|date)?|date of birth|disab(?:ility|led)?|gender|pronouns|sex assigned|race|ethnic|veteran|criminal|arrest|conviction|signature|terms|consent|agree(?:ment)?|background check|security clearance|references?|marital|religio|national origin)\b/i;
const DO_NOT_INFER = /\b(?:current employer|company name|job title|current title|education|school|university|graduat|degree|start date|end date|years? of experience|salary history|notice period|referral|referred by|available to start)\b/i;

async function scopeScore(root) {
  try {
    if (!await root.isVisible()) return -1;
    const rootMeta=await root.evaluate(e=>({id:e.id||'',tag:e.tagName.toLowerCase(),
      fields:[...e.querySelectorAll('input,textarea,select')].slice(0,100).map(x=>`${x.name||''} ${x.id||''}`).join(' '),
      profileEdit:!!e.querySelector('form#edit_user'),
      contactForm:!!e.querySelector('form[id*="contact" i]'),
      formCount:e.querySelectorAll('form').length}));
    if(/(?:^|[-_])(?:contact[-_]?form|contact[-_]?us)(?:$|[-_])/i.test(rootMeta.id) || nonApplicationForm.test(rootMeta.id) ||
      (rootMeta.tag==='body' && rootMeta.profileEdit)||rootMeta.contactForm)return -1;
    const fields = await root.locator(FIELD_QUERY).count();
    if (fields < 2) return -1;
    const details = await root.locator(FIELD_QUERY).evaluateAll(els => els.slice(0,65).map(e => {
      const labels=[...(e.labels || [])].map(x=>x.textContent||'').join(' ');
      return `${e.id||''} ${e.name||''} ${e.placeholder||''} ${e.getAttribute('aria-label')||''} ${labels}`;
    }).join(' '));
    if (noise.test(details) && !relevant.test(details)) return -1;
    // Email plus a 'report broken link' dropdown is not an applicant workflow.
    if (!applicantSignal.test(details)) return -1;
    if(nonApplicationForm.test(rootMeta.fields) && !/resume|first.?name|last.?name|phone|linkedin/i.test(details))return -1;
    let score = fields;
    if (relevant.test(details)) score += 15;
    if (/resume|curriculum vitae|\bcv\b/i.test(details)) score += 20;
    if (/password/i.test(details) && !/resume/i.test(details)) score -= 35;
    if (fields >= 3) score += 4;
    return score >= 17 ? score : -1;
  } catch {return -1;}
}

export async function findApplicationScope(page) {
  if(isAccountProfilePage(page.url?.()))return null;
  let best = null;
  const frames=page.frames();
  // iCIMS embeds the requisition. Do not score the corporate wrapper's
  // marketing/contact form, or any unrelated embedded frame as a job form.
  let allowed=frames;
  try{const u=new URL(page.url());if(/\.icims\.com$/i.test(u.hostname)&&/\/jobs\/\d+\//i.test(u.pathname)){
    const req=u.pathname.match(/\/jobs\/(\d+)\//i)?.[1];
    const embedded=frames.filter(f=>{try{const v=new URL(f.url());return f!==page.mainFrame()&&v.hostname===u.hostname&&v.pathname.match(/\/jobs\/(\d+)\//i)?.[1]===req;}catch{return false;}});
    if(embedded.length)allowed=embedded;
  }}catch{}
  for (const frame of allowed) {
    if(isAccountProfilePage(frame.url()))continue;
    // Ashby's React form has its final button beside, not inside, the field container.
    // The captured ATS markup has both under div#form; require that exact host and structure.
    if(/^https:\/\/jobs\.ashbyhq\.com\//i.test(frame.url())){
      const root=frame.locator('div#form').filter({has:frame.locator('.ashby-application-form-container')});
      if(await root.count()===1 && await scopeScore(root)>=0)return {root,frame,score:1000};
    }
    // Wellfound's observed one-question application modal uses an existing
    // account profile. Identify it precisely, but never infer resume proof.
    if(/^https:\/\/(?:www\.)?wellfound\.com\/jobs\/\d+-/i.test(frame.url())){
      const modal=frame.locator('[role="dialog"].ReactModal__Content--after-open').filter({has:frame.getByRole('button',{name:'Send application',exact:true})});
      if(await modal.count()===1&&await modal.isVisible().catch(()=>false)&&await modal.locator('h3').count()===1&&await modal.locator('h4').count()>=1&&await modal.locator('textarea[name="userNote"],textarea[name^="customQuestionAnswers["]').count()>=1)return {root:modal,frame,score:1000,profileBased:true};
    }
    if(/^https:\/\/(?:[\w-]+\.)?smartrecruiters\.com\/oneclick-ui\//i.test(frame.url())){
      const preliminary=frame.locator('oc-screening-questions');
      if(await preliminary.count()===1&&await preliminary.isVisible().catch(()=>false)&&await preliminary.locator('sr-screening-questions-form').count()===1)return {root:preliminary,frame,score:1000,preliminary:true};
      const root=frame.locator('oc-oneclick-form');
      if(await root.count()===1&&await root.isVisible().catch(()=>false)&&await root.locator('oc-resume-upload spl-dropzone[data-test="resume-upload"]').count()===1)return {root,frame,score:1000,smartCustom:true};
    }
    if(/^https:\/\/(?:www\.)?kake\.co\/jobs\//i.test(frame.url())){
      const root=frame.locator('form').filter({has:frame.locator('input[type="file"][name="resume"]')}).filter({has:frame.getByRole('button',{name:'Apply Now',exact:true})});
      if(await root.count()===1&&await root.isVisible().catch(()=>false))return {root,frame,score:1000,customUnmarked:true};
    }
    const candidates=frame.locator(SCOPES);
    const n=Math.min(40,await candidates.count().catch(()=>0));
    for(let i=0;i<n;i++) {
      const root=candidates.nth(i);
      const score=await scopeScore(root);
      if (score > (best?.score ?? 0)) best={root,frame,score};
    }
    // Workday and some React ATS render fields directly in the body.
    const body=frame.locator('body');
    const bodyScore=await scopeScore(body);
    if (!best && bodyScore>=0 && !await body.locator('form[id*="contact" i]').count().catch(()=>0) && !/^https:\/\/(?:www\.)?jobright\.ai\//i.test(frame.url())) best={root:body,frame,score:bodyScore};
  }
  return best;
}

const FIELD_MAP = [
  [/\b(first|given)[\s_-]*name\b/i,'firstName'],
  [/\b(last|family|sur)[\s_-]*name\b/i,'lastName'],
  [/\b(full|legal|your)[\s_-]*name\b|^name$/i,'fullName'],
  [/\bprofessional[\s_-]*headline\b|\bprofile[\s_-]*headline\b/i,'headline'],
  [/\babout[\s_-]*me\b|\bprofessional[\s_-]*summary\b|\bprofile[\s_-]*(?:summary|bio)\b/i,'summary'],
  [/\b(e[- ]?mail)(?: address)?\b/i,'email'],
  [/\b(phone|mobile|telephone|cell)(?: number)?\b/i,'phone'],
  [/\blinked[ -]?in\b/i,'linkedin'],
  [/\bgithub\b/i,'github'],
  [/\b(portfolio|personal website|website url|personal url)\b/i,'portfolio'],
  [/\b(city|town)\b/i,'city'],
  [/\b(state|province|region)\b/i,'state'],
  [/\b(country)\b/i,'country'],
  [/\b(zip|postal)(?: code)?\b/i,'postalCode'],
  [/\b(salary|compensation|desired pay|expected pay)\b/i,'salaryExpectation'],
];

// Only use screening answers explicitly established by the user. Never guess experience,
// credentials, compensation, protected-class answers, or acceptance of legal agreements.
// Exact residence question, not a work authorization or citizenship inference.
export function knownResidenceAnswer(question,profile={}){
 const q=norm(question);
 if(!['are you currently based in the united states or canada','are you currently based in the united states'].includes(q))return '';
 return /^(?:united states(?: of america)?|us|usa|u\.s\.a?\.?)$/i.test(compact(profile.country))?'Yes':'';
}
export function answerForQuestion(description, type, profile={}, config={}) {
  const text=compact(description);
  if (!text || SENSITIVE.test(text)) return '';
  const residence=knownResidenceAnswer(text,profile);if(residence)return residence;
  const userAnswers = profile.applicationAnswers || {};
  for (const [prompt, answer] of Object.entries(userAnswers)) {
    if (norm(prompt).length >= 8 && norm(text).includes(norm(prompt)) && answer != null && !Array.isArray(answer) && String(answer).trim()) return String(answer);
  }
  if (/\b(?:now|future|ever|require|need)\b.*\b(?:visa\s*)?sponsor(?:ship)?\b|\bsponsor(?:ship)?\b.*\b(?:now|future|need|require)\b/i.test(text)) return /^(no|false)$/i.test(String(profile.requiresSponsorship || '')) ? 'No' : '';
  if (/\b(?:legally )?authorized\b.*\bwork\b.*\b(?:us|u s|united states)\b|\bwork authorization\b.*\b(?:us|u s|united states)\b|\blegally eligible to work\b.*\b(?:us|u s|united states)\b/i.test(text)) return /^yes\b/i.test(profile.workAuthorization || '') ? 'Yes' : '';
  if (/\b(?:us|u s|united states)\b.*\bcitizen(?:ship)?\b|\bcitizen(?:ship)?\b.*\b(?:us|u s|united states)\b/i.test(text)) return /citizen/i.test(profile.workAuthorization || '') ? 'Yes' : '';
  if (/\b(?:willing|able) to relocate\b|\brelocation\b.*\b(?:required|willing)\b/i.test(text)) return config.strictRemote === true ? 'No' : '';
  if (DO_NOT_INFER.test(text)) return '';
  if (/cover letter/i.test(text)) return '';
  if (/additional information|why .*interested/i.test(text)) return config.coverLetterText || '';
  if (/first.?name/i.test(text) && /last.?name/i.test(text)) return profile.fullName || `${profile.firstName||''} ${profile.lastName||''}`.trim();
  // A single full-name input commonly appears as "Name Name name" because
  // label, name and id are all collected. Match *only* repetitions of that
  // exact contact label, not employer names, references or other questions.
  if (/^(?:name(?: name){0,4}|full name(?: (?:name|full name)){0,3}|applicant name(?: (?:name|applicant name)){0,3}|candidate name(?: (?:name|candidate name)){0,3})$/.test(norm(text)))
    return profile.fullName || `${profile.firstName||''} ${profile.lastName||''}`.trim();
  for (const [regex,key] of FIELD_MAP) if(regex.test(text)) return profile[key] || '';
  if (type === 'email') return profile.email || '';
  if (type === 'tel') return profile.phone || '';
  return '';
}

async function detailsOf(el) {
  return el.evaluate(e=>{
    const named=id=>e.ownerDocument.getElementById(id)?.textContent||'';
    const parent=e.closest('fieldset,[role="group"],[role="radiogroup"],.form-group,.field,.field-container,.application-question,[data-automation-id="formField"]');
    const legend=parent?.querySelector('legend,.application-label,[class*="question-label"],[data-automation-id*="label"],h2,h3,h4,label')?.textContent || '';
    const labels=[...(e.labels||[])].map(x=>x.textContent).join(' ');
    const aria=(e.getAttribute('aria-labelledby')||'').split(/\s+/).map(named).join(' ');
    const descriptions=(e.getAttribute('aria-describedby')||'').split(/\s+/).map(named).join(' ');
    const preceding=e.previousElementSibling?.matches('label,[class*="label"],[class*="question"]')?e.previousElementSibling.textContent:'';
    const htmlType=(e.getAttribute('type')||'').toLowerCase();
    const directDesc=[labels,aria,e.getAttribute('aria-label'),preceding,e.placeholder,e.name,e.id].filter(Boolean).join(' ').slice(0,400);
    return {directDesc,desc:[labels,aria,e.getAttribute('aria-label'),legend,preceding,e.placeholder,e.getAttribute('autocomplete'),e.getAttribute('data-automation-id'),e.name,e.id,descriptions].filter(Boolean).join(' ').slice(0,700),
      type:(e.type||htmlType).toLowerCase(),tag:e.tagName.toLowerCase(),value:e.value||'',readOnly:!!e.readOnly,
      checked:!!e.checked,role:e.getAttribute('role')||'',hasPopup:e.getAttribute('aria-haspopup')||''};
  }).catch(()=>null);
}

const optionTokens = value => {
  const token=norm(value);
  if (token==='yes') return ['yes','yes i am','authorized','eligible','true'];
  if (token==='no') return ['no','no i do not','not required','false'];
  if (token==='united states' || token==='us' || token==='usa') return ['united states','united states of america','usa','us'];
  if (token==='ca' || token==='california') return ['ca','california'];
  return [token];
};
const matchesOption=(label,value,want)=>optionTokens(want).includes(norm(label)) || optionTokens(want).includes(norm(value));

async function selectSemantic(el, target) {
  const want=norm(target);
  if(!want) return false;
  const options=await el.evaluate(e=>[...e.options].map(x=>({label:x.textContent.trim(),value:x.value,disabled:x.disabled,selected:x.selected}))).catch(()=>[]);
  const matches=options.filter(o=>!o.disabled && matchesOption(o.label,o.value,target));
  if(matches.length!==1) return false;
  const match=matches[0];
  if(match.selected)return false;
  try {await el.selectOption(match.value,{timeout:2500});return true;}catch{return false;}
}

// Many ATS sites portal dropdown choices to the document body instead of the form.
// Search in the owning frame and only choose an exact, visible option.
async function chooseCustomCombobox(el, value, root) {
  if(!norm(value) || !await el.isVisible().catch(()=>false)) return false;
  const doc=root.locator('xpath=ancestor::html');
  const popups=doc.locator('[role="listbox"],[role="menu"]').filter({visible:true});
  // When no ARIA relation exists, require a single popup newly opened by this field.
  if(await popups.count().catch(()=>0))return false;
  let typed=false,committed=false;
  const searchable=await el.evaluate(e=>e.tagName==='INPUT'&&!e.readOnly&&['text','search'].includes(e.type)&&e.getAttribute('aria-autocomplete')==='list'&&!String(e.value||'').trim()).catch(()=>false);
  try {
    await el.click({timeout:2500});
    if(searchable){
      // Only search an explicitly linked listbox. No typing into arbitrary controls.
      const ids=String(await el.getAttribute('aria-controls').catch(()=>null)||await el.getAttribute('aria-owns').catch(()=>null)||'').split(/\s+/).filter(Boolean);
      if(ids.length!==1)return false;
      await el.fill(String(value),{timeout:2200});typed=true;
    }
    for(let i=0;i<25;i++){
      const ids=String(await el.getAttribute('aria-controls').catch(()=>null)||await el.getAttribute('aria-owns').catch(()=>null)||'').split(/\s+/).filter(Boolean);
      const count=await popups.count().catch(()=>0);
      if(count===1){
        const popup=popups.first();
        if(ids.length&&!(ids.length===1&&await popup.getAttribute('id').catch(()=>null)===ids[0]))return false;
        const options=popup.locator('[role="option"],[role="menuitem"]');
        const matches=[];
        for(let j=0,n=Math.min(100,await options.count().catch(()=>0));j<n;j++){
          const opt=options.nth(j);if(!await opt.isVisible().catch(()=>false)||!await opt.isEnabled().catch(()=>false))continue;
          if(matchesOption(await opt.innerText().catch(()=>''),'',value))matches.push(opt);
        }
        if(matches.length===1){
            await matches[0].click({timeout:2200});
            if(!searchable)return true;
            // A typed string is not selection evidence. Require a collapsed
            // popup plus the exact displayed choice and explicit selected state.
            for(let k=0;k<10;k++){
              const state=await el.evaluate(e=>({value:e.value||'',selected:e.getAttribute('data-value')||e.getAttribute('aria-valuetext')||'',expanded:e.getAttribute('aria-expanded')})).catch(()=>null);
              if(state&&state.expanded==='false'&&state.selected&&matchesOption(state.value,'',value)&&matchesOption(state.selected,'',value)){committed=true;return true;}
              await new Promise(r=>setTimeout(r,100));
            }
            return false;
          }
        if(matches.length>1)return false;
      }else if(count>1)return false;
      await new Promise(r=>setTimeout(r,100));
    }
  }catch{}finally{if(typed&&!committed)await el.fill('',{timeout:1000}).catch(()=>{});await el.press('Escape',{timeout:750}).catch(()=>{});}
  return false;
}

async function fillChoices(root, profile, config) {
  let fills=0;
  // Radio groups: prefer associated fieldset/legend or accessible radiogroup label.
  const radios=root.locator('input[type="radio"]');
  const radioCount=Math.min(90,await radios.count().catch(()=>0));
  const seen=new Set();
  for(let i=0;i<radioCount;i++) {
    const radio=radios.nth(i);
    if(!await radio.isVisible().catch(()=>false)) continue;
    const group=await radio.evaluate(e=>{
      const container=e.closest('fieldset,[role="radiogroup"],.application-question,.form-group')||e.parentElement?.parentElement;
      return {key:e.name||e.id,description:[container?.querySelector('legend,.application-label,[class*="question-label"],h2,h3,h4,label')?.textContent,container?.getAttribute('aria-label'),e.name].filter(Boolean).join(' ')};
    }).catch(()=>null);
    if(!group || seen.has(group.key)) continue;
    seen.add(group.key);
    const answer=answerForQuestion(group.description,'radio',profile,config);
    if(!answer) continue;
    // Only select a radio with an explicit option label matching our factual answer.
    for(let j=0;j<radioCount;j++) {
      const option=radios.nth(j);
      const info=await option.evaluate(e=>({name:e.name, label:[...(e.labels||[])].map(x=>x.textContent.trim()).join(' '),value:e.value,checked:e.checked})).catch(()=>null);
      if(!info || info.name!==group.key || info.checked) continue;
      if([info.label,info.value].some(t=>norm(t)===norm(answer))) {
        try {await option.check({timeout:2200});fills++;}catch{}
        break;
      }
    }
  }
  // Workday / React / Greenhouse custom radio controls without input[type=radio].
  const customGroups=root.locator('[role="radiogroup"]');
  for(let i=0,n=Math.min(40,await customGroups.count().catch(()=>0));i<n;i++){
    const group=customGroups.nth(i);
    if(!await group.isVisible().catch(()=>false))continue;
    const info=await detailsOf(group);
    const groupLabel=await group.evaluate(e=>{
      const el=e.ownerDocument.getElementById(e.getAttribute('aria-labelledby')||'');
      return [e.getAttribute('aria-label'),el?.textContent,e.closest('fieldset')?.querySelector('legend')?.textContent].filter(Boolean).join(' ');
    }).catch(()=>'');
    const answer=answerForQuestion(groupLabel||info?.desc,'radio',profile,config);
    if(!answer)continue;
    const buttons=group.locator('[role="radio"]');
    for(let j=0,m=Math.min(15,await buttons.count().catch(()=>0));j<m;j++){
      const option=buttons.nth(j);
      if(!await option.isVisible().catch(()=>false) || !await option.isEnabled().catch(()=>false))continue;
      if(await option.getAttribute('aria-checked').catch(()=>'')==='true')break;
      if(matchesOption(await option.innerText().catch(()=>''),await option.getAttribute('data-value').catch(()=>''),answer)){
        try{await option.click({timeout:2200});fills++;}catch{}break;
      }
    }
  }
  return fills;
}


// Describe upload controls without guessing that unrelated file inputs are resumes.
// Covers hidden ATS file inputs whose visible "Upload Resume" label is on a wrapper.
async function resumeInputs(root) {
  const uploads=root.locator('input[type="file"]');
  const fields=await uploads.evaluateAll(els=>els.slice(0,25).map((e,index)=>{
    const labels=[...(e.labels||[])].map(x=>x.textContent||'').join(' ');
    const labelled=(e.getAttribute('aria-labelledby')||'').split(/\s+/)
      .map(id=>e.ownerDocument.getElementById(id)?.textContent||'').join(' ');
    const group=e.closest('fieldset,.form-row,.form-group,.field-container,.application-question,[data-automation-id="formField"],[class*="upload" i]');
    const wrapper=[e.parentElement,e.parentElement?.parentElement].filter(Boolean)
      .map(x=>String(x.className||'')).join(' ');
    const heading=group?.querySelector('legend,label,[class*="label" i]')?.textContent||'';
    const direct=[e.name,e.id,e.getAttribute('aria-label'),e.getAttribute('data-testid'),
      e.getAttribute('data-automation-id'),labels,labelled].filter(Boolean).join(' ');
    const description=[direct,heading,group?.className,wrapper].filter(Boolean).join(' ').slice(0,700);
    return {index,direct,description,accept:(e.getAttribute('accept')||'').toLowerCase(),
      files:[...(e.files||[])].map(f=>f.name)};
  })).catch(()=>[]);
  const negative=/(?:avatar|profile photo|headshot|cover image|banner|logo|picture|portfolio image|cover[\s_-]*letter)/i;
  const suitable=fields.filter(x=>{
    // A label directly associated with a file input overrides unrelated text
    // in a shared wrapper containing both Resume and Cover Letter controls.
    if(isCoverLetterLabel(x.direct) || negative.test(x.direct))return false;
    // Mixed document/media accept lists are normal on Ashby. Exclude only
    // media-only controls; explicit resume labels still take precedence.
    const documentAccepted=/(?:\.pdf|application\/pdf|\.docx?\b|application\/msword|officedocument|\.rtf|\.txt|\*\/\*)/i.test(x.accept);
    if(!documentAccepted && /image\/|video\/|audio\/|(?:^|[,\s])\.png|\.jpe?g|\.webp/i.test(x.accept))return false;
    if(isResumeLabel(x.direct))return true;
    return !negative.test(x.description) && (isResumeLabel(x.description) || fields.length===1);
  });
  const explicit=suitable.filter(x=>isResumeLabel(x.direct));
  return {uploads,fields,suitable:explicit.length?explicit:suitable};
}

// Ashby consumes the native File and renders its own attachment state.
// A filename alone is insufficient while its upload spinner/error is present.
async function ashbyResumeAttached(el,filename){
  if(!filename)return false;
  return el.evaluate((e,name)=>{
    if(e.ownerDocument.location.hostname!=='jobs.ashbyhq.com'||e.id!=='_systemfield_resume')return false;
    const box=e.closest('.ashby-application-form-input-file');
    if(!box||box.querySelector('.loadingSvg,[aria-busy="true"],[role="alert"],[class*="error" i]'))return false;
    const replace=box.querySelector('.ashby-application-form-input-file-dropzone-upload');
    if(!replace||replace.disabled)return false;
    const item=box.querySelector('.ashby-application-form-input-file-item-name');
    return !!item && item.getClientRects().length>0 && item.textContent.trim()===name;
  },filename).catch(()=>false);
}
// Lever's observed upload control has independent success/failure/working
// indicators. A filename or a native File by itself is not a successful upload.
async function leverResumeAttached(el,filename){
 return el.evaluate((e,name)=>{
  if(e.ownerDocument.location.hostname!=='jobs.lever.co'||e.id!=='resume-upload-input')return false;
  const field=e.closest('.application-field'),link=e.closest('a.visible-resume-upload');
  if(!field||!link||!link.classList.contains('has-file'))return false;
  const visible=x=>!!x&&x.getClientRects().length>0&&getComputedStyle(x).visibility!=='hidden'&&getComputedStyle(x).display!=='none';
  const label=link.querySelector('.filename');
  return visible(label)&&label.textContent.trim()===name&&visible(field.querySelector('.resume-upload-success'))&&!visible(field.querySelector('.resume-upload-working'))&&!visible(field.querySelector('.resume-upload-failure'));
 },filename).catch(()=>false);
}

// SmartRecruiters uses a custom resume dropzone, distinct from profile photo.
// Inspect only the employer's named resume widget and completed attachment list.
async function smartResumeWidget(root){
 const widget=root.locator('oc-resume-upload spl-dropzone[data-test="resume-upload"]');
 if(await widget.count().catch(()=>0)!==1||!await widget.isVisible().catch(()=>false))return null;
 const correct=await widget.evaluate(e=>/(^|\.)smartrecruiters\.com$/i.test(e.ownerDocument.location.hostname)&&/\/oneclick-ui\//i.test(e.ownerDocument.location.pathname)).catch(()=>false);
 return correct?widget:null;
}
async function smartResumeAttached(widget,filename){
 if(!widget||!filename)return false;
 return widget.evaluate((e,name)=>{
  if(e.getAttribute('aria-busy')==='true'||e.hasAttribute('uploading')||e.classList.contains('ng-pending'))return false;
  let files;try{files=JSON.parse(e.getAttribute('files')||'[]');}catch{return false;}
  return Array.isArray(files)&&files.length===1&&files[0].fileName===name&&files[0].attachmentType==='RESUME'&&typeof files[0].fileId==='string'&&files[0].fileId.trim().length>0;
 },filename).catch(()=>false);
}
async function waitSmartResume(widget,filename,waitForUpload=false){
 const until=Date.now()+(waitForUpload?12000:0);
 do{if(await smartResumeAttached(widget,filename))return true;if(Date.now()>=until)return false;await new Promise(r=>setTimeout(r,350));}while(true);
}

async function verifyResumeInput(el,filename,{waitForUpload=false,localPath=''}={}){
  const ashby=await el.evaluate(e=>e.ownerDocument.location.hostname==='jobs.ashbyhq.com'&&e.id==='_systemfield_resume').catch(()=>false);
  const lever=await el.evaluate(e=>e.ownerDocument.location.hostname==='jobs.lever.co'&&e.id==='resume-upload-input'&&!!e.closest('a.visible-resume-upload')).catch(()=>false);
  if(!ashby&&!lever){
    // Native file selection is local evidence, not a server receipt. Verify
    // actual bytes when the configured file is available, not just its name.
    if(localPath&&fs.existsSync(localPath)){
      try{const expected=fs.readFileSync(localPath);if(expected.length>10*1024*1024)return false;
        const bytes=await el.evaluate(async(e,name)=>{const f=e.files?.[0];if(e.files?.length!==1||f.name!==name||f.size>10*1024*1024)return null;return Array.from(new Uint8Array(await f.arrayBuffer()));},filename);
        return !!bytes&&Buffer.from(bytes).equals(expected);
      }catch{return false;}
    }
    return el.evaluate((e,name)=>e.files?.length===1&&e.files[0].name===name,filename).catch(()=>false);
  }
  const until=Date.now()+(waitForUpload?12000:0);
  do{
    if(await (ashby?ashbyResumeAttached(el,filename):leverResumeAttached(el,filename)))return true;
    if(Date.now()>=until)break;
    await new Promise(resolve=>setTimeout(resolve,350));
  }while(true);
  return false;
}

export async function fillApplicationScope({root,profile,config,resumePath}) {
  let fills=0,selectedResume=false;
  const fields=root.locator('input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"]),textarea');
  for (let i=0,n=Math.min(140,await fields.count().catch(()=>0));i<n;i++) {
    const el=fields.nth(i);
    if(!await el.isVisible().catch(()=>false) || !await el.isEnabled().catch(()=>false)) continue;
    const info=await detailsOf(el);
    if(!info || info.readOnly || compact(info.value) || info.role==='combobox' || info.hasPopup==='listbox' || isCoverLetterLabel(info.desc) || ['password','search','checkbox','radio'].includes(info.type)) continue;
    const answer=answerForQuestion(info.directDesc||info.desc,info.type,profile,config);
    if(!String(answer).trim()) continue;
    if(info.type==='number' && !/^-?\d+(?:\.\d+)?$/.test(String(answer))) continue;
    if(['date','datetime-local'].includes(info.type) && !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(String(answer))) continue;
    try {await el.fill(String(answer),{timeout:2500});fills++;}catch{}
  }
  const selects=root.locator('select');
  for (let i=0,n=Math.min(55,await selects.count().catch(()=>0));i<n;i++) {
    const el=selects.nth(i);
    if(!await el.isVisible().catch(()=>false) || !await el.isEnabled().catch(()=>false)) continue;
    const info=await detailsOf(el);
    if(!info) continue;
    const hasSelection=await el.evaluate(e=>{
      const opt=e.options?.[e.selectedIndex];
      if(!opt)return false;
      const placeholder=/^(?:select|choose|please|--|not selected)/i.test(opt.textContent?.trim()||'');
      return !placeholder && !!String(e.value||'').trim();
    }).catch(()=>!!info.value);
    if(hasSelection)continue;
    const value=answerForQuestion(info.desc,'select',profile,config);
    if(value && await selectSemantic(el,value)) fills++;
  }
  // Only select group answers explicitly supplied for this exact question.
  // No guessing employer size, industry, tenure, referrals or consent.
  fills+=await fillExplicitScreeningChoices(root,profile.applicationAnswers||{});
  fills+=(await ashbyYesNoQuestions(root,q=>{const choices=exactScreeningChoices(q.question,profile.applicationAnswers||{});return choices.length===1?choices[0]:knownResidenceAnswer(q.question,profile)||null;})).filter(q=>q.filled).length;
  fills+=await fillChoices(root,profile,config);
  // React/ARIA dropdowns seen on Workday and custom ATS forms.
  const combos=root.locator('[role="combobox"]:not(select),button[aria-haspopup="listbox"]:not([role="combobox"])');
  for (let i=0,n=Math.min(35,await combos.count().catch(()=>0));i<n;i++) {
    const el=combos.nth(i);
    const info=await detailsOf(el);
    if(!info)continue;
    const alreadySelected=await el.evaluate(e=>{
      const value=e.value||e.getAttribute('data-value')||e.getAttribute('aria-valuetext')||'';
      const visible=(e.innerText||e.textContent||'').trim();
      return !!String(value).trim() || (!!visible && !/^(?:select|choose|please|--)/i.test(visible));
    }).catch(()=>!!compact(info.value));
    if(alreadySelected)continue;
    const value=answerForQuestion(info.desc,'combobox',profile,config);
    if(value && await chooseCustomCombobox(el,value,root)) fills++;
  }
  const smart=await smartResumeWidget(root);
  if(smart){
    const basename=resumePath?path.basename(resumePath):'';
    let verified=await waitSmartResume(smart,basename,false);
    if(!verified&&resumePath&&fs.existsSync(resumePath)){
      const input=smart.locator('input[type="file"]');
      const empty=await smart.evaluate(e=>{try{return JSON.parse(e.getAttribute('files')||'[]').length===0;}catch{return false;}}).catch(()=>false);
      if(empty&&await input.count().catch(()=>0)===1){
        try{await input.setInputFiles(resumePath,{timeout:6500});verified=await waitSmartResume(smart,basename,true);if(verified)fills++;}catch{}
      }
    }
    return {fills,resumeInfo:{hasFileInput:true,verified,filename:verified?basename:''}};
  }
  const resumeFields=await resumeInputs(root);
  if(resumePath && fs.existsSync(resumePath)) {
    for(const item of resumeFields.suitable) {
      const el=resumeFields.uploads.nth(item.index);
      const basename=path.basename(resumePath);
      const ext=path.extname(resumePath).toLowerCase();
      const accepts=item.accept.replace(/\s/g,'');
      if(accepts && accepts!=='*/*' && !accepts.includes(ext) &&
          !(ext==='.pdf' && accepts.includes('application/pdf')) &&
          !(ext==='.docx' && accepts.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document')))continue;
      try{
        const existing=await el.evaluate(e=>[...(e.files||[])].map(f=>f.name));
        const custom=await el.evaluate(e=>e.ownerDocument.location.hostname==='jobs.ashbyhq.com'||e.ownerDocument.location.hostname==='jobs.lever.co').catch(()=>false);
        const uploadedNow=!(custom&&existing.includes(basename))&&!await verifyResumeInput(el,basename,{localPath:resumePath});
        if(uploadedNow)await el.setInputFiles(resumePath,{timeout:6500});
        const verified=await verifyResumeInput(el,basename,{waitForUpload:true,localPath:resumePath});
        if(verified){selectedResume=true;if(uploadedNow)fills++;break;}
      }catch{}
    }
  }
  return {fills,resumeInfo:{hasFileInput:resumeFields.suitable.length>0,verified:selectedResume,filename:selectedResume?path.basename(resumePath):''}};
}


// Explicit attestations must remain human decisions, even if Simplify has
// pre-checked them. This is not limited to HTML required fields.
export const LEGAL_CONSENT_LABEL = /\b(?:certif(?:y|ication)|attest(?:ation)?|under penalty of perjury|arbitration|background check|electronic signature|e[- ]?sign(?:ature)?|terms (?:and conditions|of (?:use|service))|i (?:have read and )?agree|give (?:my )?consent|consent to)\b/i;
export async function getLegalConsentBlockers(root) {
  const controls=root.locator('input[type="checkbox"]:visible,input[type="radio"]:visible,[role="checkbox"]:visible,[role="radio"]:visible');
  const labels=await controls.evaluateAll(els=>els.slice(0,150).filter(el=>!el.disabled).map(el=>{
    // Observed optional Ashby future recruiting opt-in. Leave it unchecked;
    // this is not consent to the current application or a required agreement.
    const group=el.closest('fieldset.ashby-application-form-input-checkbox-group');
    const heading=group?.querySelector('.ashby-application-form-question-title');
    const description=group?.querySelector('.ashby-application-form-question-description')?.textContent?.trim()||'';
    if(el.ownerDocument.location.hostname==='jobs.ashbyhq.com'&&el.type==='checkbox'&&!el.checked&&!el.required&&el.getAttribute('aria-required')!=='true'&&group?.querySelectorAll('input[type="checkbox"]').length===1&&heading?.getAttribute('for')==='_systemfield_data_consent_ack'&&!heading.className.match(/(?:^|\s)_required_/)&&heading.getAttribute('aria-required')!=='true'&&group.getAttribute('aria-required')!=='true'&&/^Do you agree to allow .{1,100} to contact you about job opportunities for up to \d+ years?\?$/i.test(description))return '';
    const label=[...(el.labels||[])].map(x=>x.textContent||'').join(' ') ||
      el.getAttribute('aria-label') || el.closest('label')?.textContent ||
      el.closest('fieldset')?.querySelector('legend')?.textContent || '';
    return String(label).replace(/\s+/g,' ').trim().slice(0,180);
  })).catch(()=>[]);
  return [...new Set(labels.filter(label=>LEGAL_CONSENT_LABEL.test(label)))].slice(0,8);
}

export async function smartConsentBlockers(root){
 return root.locator('spl-checkbox[required]').evaluateAll(els=>els.filter(e=>/(^|\.)smartrecruiters\.com$/i.test(e.ownerDocument.location.hostname)&&e.getClientRects().length>0).map(e=>{
  const label=e.querySelector('[slot="label-content"]')?.textContent||e.textContent||'';
  return label.replace(/\s+/g,' ').trim().slice(0,200)||'Required SmartRecruiters checkbox (manual review)';
 })).catch(()=>[]);
}

// Respect native validity, explicit required indicators and server-returned errors.
// A missing answer is a review item, not a reason to lie or click Submit blindly.
export async function getRequiredBlockers(root,resumePath='') {
  const missing=[];
  for(const q of await ashbyYesNoQuestions(root))if(!q.answered)missing.push('Required Yes/No: '+q.question);
  const controls=root.locator('input[required],textarea[required],select[required],[aria-required="true"]');
  const seenRadio=new Set();
  for(let i=0,n=Math.min(150,await controls.count().catch(()=>0));i<n;i++) {
    const el=controls.nth(i);
    if(!await el.isVisible().catch(()=>false) || !await el.isEnabled().catch(()=>false)) continue;
    const item=await el.evaluate(e=>({tag:e.tagName.toLowerCase(),type:(e.type||'').toLowerCase(),role:e.getAttribute('role')||'',name:e.name||'',value:e.value||'',checked:!!e.checked,
      valid:e.checkValidity?.()??true,validationMessage:e.validationMessage||'',
      label:[...(e.labels||[])].map(x=>x.textContent.trim()).join(' ')||e.getAttribute('aria-label')||(e.ownerDocument.location.hostname==='jobs.lever.co'&&e.matches('textarea.card-field-input[name^="cards["]')&&e.closest('.application-field')?.previousElementSibling?.matches('.application-label')?e.closest('.application-field').previousElementSibling.querySelector('.text')?.textContent.trim():'')||e.name||e.id||'required field',
      files:e.files?.length||0,selected:e.getAttribute('aria-selected'),
      groupQuestion:(e.closest('fieldset,.application-question,[role="group"],.form-group')?.querySelector('legend,.application-label,.question-title,.question-label')?.textContent||'').replace(/\s+/g,' ').trim().slice(0,150)})).catch(()=>null);
    if(!item || ['hidden','submit','button'].includes(item.type) || ['radiogroup','combobox'].includes(item.role)) continue;
    if(item.type==='radio') {
      if(seenRadio.has(item.name)) continue;
      seenRadio.add(item.name);
      const checked=await root.locator('input[type="radio"]').evaluateAll((els,name)=>els.some(x=>x.name===name && x.checked),item.name).catch(()=>false);
      if(!checked) missing.push(`Radio: ${item.groupQuestion||item.label}`);
    } else if(item.type==='checkbox' && !item.checked) missing.push(item.groupQuestion?`Unanswered checkbox group: ${item.groupQuestion}`:`Agreement/checkbox: ${item.label}`);
    else if(item.type==='file') {
      const ashby=await el.evaluate(e=>e.ownerDocument.location.hostname==='jobs.ashbyhq.com'&&e.id==='_systemfield_resume').catch(()=>false);
      if(ashby ? !await ashbyResumeAttached(el,resumePath?path.basename(resumePath):'') : !item.files)missing.push(`Upload: ${item.label}`);
    }
    else if(item.type!=='checkbox' && item.type!=='radio' && (!compact(item.value)||!item.valid)) missing.push(`${item.label}${item.validationMessage?`: ${item.validationMessage}`:''}`);
  }
  const ashbyRadios=await root.locator('fieldset.ashby-application-form-input-radio-group:visible').evaluateAll(groups=>groups.filter(g=>g.ownerDocument.location.hostname==='jobs.ashbyhq.com').flatMap(g=>{
    const label=g.querySelector('.ashby-application-form-question-title');
    if(!label||![...label.classList].some(c=>/^_required_/.test(c))||g.querySelector('input[type="radio"]:checked'))return [];
    return ['Radio: '+label.textContent.replace(/\s+/g,' ').trim()];
  })).catch(()=>[]);
  missing.push(...ashbyRadios);
  const ariaGroups=root.locator('[role="radiogroup"][aria-required="true"]');
  for(let i=0,n=Math.min(50,await ariaGroups.count().catch(()=>0));i<n;i++){
    const group=ariaGroups.nth(i);
    if(!await group.isVisible().catch(()=>false))continue;
    const checked=await group.locator('[role="radio"][aria-checked="true"],input[type="radio"]:checked').count().catch(()=>0);
    if(!checked)missing.push(`Radio selection: ${await group.getAttribute('aria-label').catch(()=>null)||await group.getAttribute('aria-labelledby').catch(()=>null)||'required question'}`);
  }
  const invalid=await root.locator('[aria-invalid="true"]:visible').count().catch(()=>0);
  if(invalid)missing.push(`${invalid} invalid form field(s)`);
  // Visible form validation errors (site dependent) after Next or Submit.
  // ARIA form components sometimes omit native required attributes.
  const customRequired=root.locator('[role="combobox"][aria-required="true"],button[aria-haspopup="listbox"][aria-required="true"]');
  for(let i=0,n=Math.min(60,await customRequired.count().catch(()=>0));i<n;i++){
    const el=customRequired.nth(i);
    if(!await el.isVisible().catch(()=>false))continue;
    const blank=await el.evaluate(e=>{
      const val=e.value||e.getAttribute('data-value')||e.getAttribute('aria-valuetext')||'';
      const text=(e.innerText||e.textContent||'').trim();
      if(e.tagName==='INPUT'&&e.getAttribute('aria-autocomplete')==='list')return !String(e.getAttribute('data-value')||e.getAttribute('aria-valuetext')||'').trim()||!String(e.value||'').trim()||e.getAttribute('aria-expanded')==='true';
      return !String(val).trim() && (!text || /^(select|choose|please|--)/i.test(text));
    }).catch(()=>false);
    if(blank){const d=await detailsOf(el);missing.push(`Dropdown: ${compact(d?.desc).slice(0,90)||'required option'}`);}
  }
  const errors=await root.locator('[role="alert"],.field-error,.validation-error,[data-testid*="error" i]').allInnerTexts().catch(()=>[]);
  for(const error of errors) if(compact(error) && compact(error).length<240) missing.push(`Validation: ${compact(error).slice(0,140)}`);
  return [...new Set(missing)].slice(0,20);
}

// Verify unambiguous identity/contact controls, including prefilled values.
// Never rewrite a user's existing answer on the basis of a fuzzy field label.
export async function requiredFieldMetrics(root){
 const values=await root.locator('input[required],textarea[required],select[required],[aria-required="true"]').evaluateAll(els=>els.filter(e=>!e.disabled&&e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden').map(e=>{
  const type=e.type||e.getAttribute('role')||e.tagName.toLowerCase();
  const placeholder=e.tagName==='SELECT'&&/^(?:select|choose|please|--|not selected)\b/i.test(e.options[e.selectedIndex]?.textContent?.trim()||'');
  let complete=(e.checkValidity?.()??true)&&!!String(e.value||'').trim()&&!placeholder;
  if(type==='radio'||type==='checkbox')complete=e.checked===true||e.getAttribute('aria-checked')==='true';
  if(type==='radiogroup')complete=!!e.querySelector('[aria-checked="true"],input:checked');
  if(type==='combobox'||e.getAttribute('role')==='combobox')complete=!!String(e.getAttribute('data-value')||e.getAttribute('aria-valuetext')||(e.getAttribute('aria-autocomplete')!=='list'?e.value:'' )||'').trim()&&e.getAttribute('aria-expanded')!=='true';
  if(type==='file')complete=!!e.files?.length;
  return {type,group:type==='radio'?e.name||e.id:'',complete:complete&&e.getAttribute('aria-invalid')!=='true'};
 })).catch(()=>null);
 if(!values)return {required:0,completed:0,unknown:true};
 const groups=new Map();let required=0,completed=0;
 for(const v of values){if(['hidden','submit','button'].includes(v.type))continue;if(v.group){groups.set(v.group,!!groups.get(v.group)||v.complete);continue;}required++;if(v.complete)completed++;}
 for(const complete of groups.values()){required++;if(complete)completed++;}
 return {required,completed,unknown:false};
}
export async function auditApplicantFields(root,profile){
 const fields=await root.locator('input:not([type="hidden"]):not([type="file"]),textarea,select').evaluateAll(els=>els.filter(e=>!e.disabled&&e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden').map(e=>{
  const label=[...(e.labels||[])].map(x=>{const copy=x.cloneNode(true);copy.querySelectorAll('input,textarea,select,button').forEach(y=>y.remove());return copy.textContent;}).join(' ')||e.getAttribute('aria-label')||String(e.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>e.ownerDocument.getElementById(id)?.textContent||'').join(' ')||e.getAttribute('autocomplete')||e.name||e.id||'';
  return {label,kind:e.type||e.tagName.toLowerCase(),value:e.value||'',selected:e.tagName==='SELECT'?e.options[e.selectedIndex]?.textContent||'':'',required:!!e.required||e.getAttribute('aria-required')==='true',valid:e.checkValidity?.()??true};
 })).catch(()=>null);
 if(!fields)return {checked:0,required:0,blockers:['Application field audit could not read the form.']};
 const blockers=[];let checked=0,required=0;
 const labels=new Map([['first name','firstName'],['given name','firstName'],['last name','lastName'],['family name','lastName'],['surname','lastName'],['full name','fullName'],['name','fullName'],['legal name','fullName'],['email','email'],['email address','email'],['e mail','email'],['phone','phone'],['phone number','phone'],['mobile number','phone'],['telephone','phone'],['city','city'],['state','state'],['province','state'],['country','country'],['postal code','postalCode'],['zip code','postalCode'],['linkedin','linkedin'],['linkedin url','linkedin'],['linkedin profile','linkedin'],['github','github'],['github url','github'],['portfolio','portfolio'],['portfolio url','portfolio']]);
 for(const f of fields){
  if(f.required)required++;
  if(!f.valid&&!['file','radio','checkbox'].includes(f.kind))blockers.push('Native validation: '+compact(f.label).slice(0,120));
  const label=norm(f.label.replace(/\b(?:required|optional)\b/gi,'').replace(/[*\u2731\u2733]+/g,''));
  const key=labels.get(label);if(!key||['radio','checkbox','submit','button','password'].includes(f.kind))continue;
  const expected=key==='fullName'?(profile.fullName||[profile.firstName,profile.lastName].filter(Boolean).join(' ')):profile[key];
  if(!compact(expected))continue;
  checked++;
  const value=compact(f.selected||f.value);
  const phone=v=>String(v).replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
  const link=v=>String(v).trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/,'').replace(/\/$/,'');
  const equal=key==='phone'?phone(value)===phone(expected):['linkedin','github','portfolio'].includes(key)?link(value)===link(expected):key==='email'?value.toLowerCase()===String(expected).trim().toLowerCase():matchesOption(value,f.value,expected);
  if(!value||!equal)blockers.push('Applicant '+key+' missing or inconsistent with verified profile');
 }
 const metrics=await requiredFieldMetrics(root);return {checked,required:metrics.required,completed:metrics.completed,completionUnknown:metrics.unknown,blockers:[...new Set(blockers)]};
}

export async function formFingerprint(root) {
  try {return await root.locator('input,textarea,select,button,[role="combobox"]').evaluateAll(els =>
    els.slice(0,120).map(e=>[e.tagName,e.id,e.name,e.getAttribute('aria-label'),e.getAttribute('data-automation-id'),e.getAttribute('type'),e.textContent?.slice(0,90),e.value].join(':')).join('|'));
  }catch{return '';}
}

export async function getAction(root, patterns) {
  for(const regex of patterns) {
    for(const role of ['button','link']) {
      const matches=root.getByRole(role,{name:regex});
      for(let i=0,n=Math.min(12,await matches.count().catch(()=>0));i<n;i++) {
        const el=matches.nth(i);
        if(await el.isVisible().catch(()=>false) && await el.isEnabled().catch(()=>false)) return el;
      }
    }
  }
  return null;
}

// Read-only inspection for users who explicitly disable native autofill fallback.
export async function inspectApplicationResume(root,resumePath,{waitForUpload=false}={}) {
  const base=resumePath?path.basename(resumePath):'';
  const smart=await smartResumeWidget(root);
  if(smart){const verified=await waitSmartResume(smart,base,waitForUpload);return {fills:0,resumeInfo:{hasFileInput:true,verified,filename:verified?base:'',evidence:verified?'ats-attachment-id':'unverified'}};}
  const inputs=await resumeInputs(root);
  let verified=false,evidence='unverified';
  if(base)for(const item of inputs.suitable){
    if(await verifyResumeInput(inputs.uploads.nth(item.index),base,{waitForUpload,localPath:resumePath})){verified=true;evidence=await inputs.uploads.nth(item.index).evaluate(e=>e.ownerDocument.location.hostname==='jobs.ashbyhq.com'&&e.id==='_systemfield_resume'?'ats-upload-widget':e.ownerDocument.location.hostname==='jobs.lever.co'&&e.id==='resume-upload-input'?'ats-upload-widget':'native-file-selection').catch(()=> 'unverified');break;}
  }
  return {fills:0,resumeInfo:{hasFileInput:inputs.suitable.length>0,verified,filename:verified?base:'',evidence}};
}
