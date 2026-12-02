// SPDX-License-Identifier: MIT
// Conservative autofill for complex employer screening controls.
// An answer must explicitly match the QUESTION and an available OPTION.
import {matchingAnswer,manualOnlyQuestion} from './answer-bank.js';
const norm=s=>String(s??'').replace(/\s+/g,' ').trim().toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const restricted=/\b(?:captcha|password|ssn|social security|date of birth|disab(?:ility|led)?|gender|pronouns|race|ethnic|veteran|criminal|conviction|signature|certif(?:y|ication)|attest|arbitration|terms|consent|agree|background check|security clearance|religio|national origin)\b/i;

export function exactScreeningChoices(question, applicationAnswers={}) {
  if (!question || restricted.test(question)) return [];
  const matches=Object.entries(applicationAnswers).filter(([prompt])=>norm(prompt).length>=8 && norm(prompt)===norm(question));
  if(matches.length!==1)return [];
  const value=matches[0][1];
  const choices=Array.isArray(value)?value:typeof value==='string'?value.split(';'):[];
  return [...new Set(choices.map(v=>String(v).trim()).filter(Boolean))];
}

function screeningQuestion(e) {
  const group=e.closest('fieldset,[role="radiogroup"],[role="group"],.application-question,.form-group,[data-automation-id="formField"],[data-testid*="question" i]');
  if(!group)return {question:'',group:null};
  const byId=id=>e.ownerDocument.getElementById(id)?.textContent||'';
  const aria=group.getAttribute('aria-label')||String(group?.getAttribute('aria-labelledby')||'').split(/\s+/).map(byId).join(' ');
  const heading=group.querySelector('legend,[data-automation-id*="label"],[data-testid*="question-label" i],.application-label,.question-title,.question-label,.ashby-application-form-question-title,h2,h3,h4');
  const question=String(aria||heading?.textContent||'').replace(/\s+/g,' ').trim().slice(0,280);
  return {question,group};
}

function optionLabel(e) {
  const label=[...(e.labels||[])].map(x=>x.textContent||'').join(' ')||
    e.closest('label')?.textContent||e.getAttribute('aria-label')||e.getAttribute('data-value')||'';
  return String(label).replace(/\s+/g,' ').trim().slice(0,180);
}

export async function fillExplicitScreeningChoices(root, applicationAnswers={},storedContext=null) {
  let filled=0;
  const controls=root.locator('input[type="radio"],input[type="checkbox"],[role="radio"],[role="checkbox"]');
  const count=Math.min(180,await controls.count().catch(()=>0));
  for(let i=0;i<count;i++){
    const el=controls.nth(i);
    if(!await el.isVisible().catch(()=>false)||!await el.isEnabled().catch(()=>false))continue;
    const info=await el.evaluate(e=>{
      const find=e.closest('fieldset,[role="radiogroup"],[role="group"],.application-question,.form-group,[data-automation-id="formField"],[data-testid*="question" i]');
      const ctx=(find?{
        aria:find.getAttribute('aria-label')||'',
        labelledby:find.getAttribute('aria-labelledby')||'',
        heading:find.querySelector('legend,[data-automation-id*="label"],[data-testid*="question-label" i],.application-label,.question-title,.question-label,.ashby-application-form-question-title,h2,h3,h4')?.textContent||''
      }:{});
      const linked=ctx.labelledby?.split(/\s+/).map(id=>e.ownerDocument.getElementById(id)?.textContent||'').join(' ');
      const labels=[...(e.labels||[])].map(x=>x.textContent||'').join(' ')||e.closest('label')?.textContent||e.getAttribute('aria-label')||e.getAttribute('data-value')||'';
      return {question:String(ctx.aria||linked||ctx.heading||'').replace(/\s+/g,' ').trim().slice(0,280),
        label:String(labels).replace(/\s+/g,' ').trim().slice(0,180),
        value:e.getAttribute('data-value')||e.value||'',
        kind:e.getAttribute('role')||(e.getAttribute('type')||'').toLowerCase(),
        checked:e.getAttribute('aria-checked')==='true'||e.checked===true,
        groupAlreadySelected:!!find?.querySelector('input[type="radio"]:checked,[role="radio"][aria-checked="true"]'),
        groupOptions:find?[...new Set([...find.querySelectorAll('input[type="radio"],input[type="checkbox"],[role="radio"],[role="checkbox"]')].filter(c=>!c.disabled).map(c=>([...(c.labels||[])].map(x=>x.textContent||'').join(' ')||c.closest('label')?.textContent||c.getAttribute('aria-label')||c.getAttribute('data-value')||'').replace(/\s+/g,' ').trim().slice(0,180)).filter(Boolean))]:[]};
    }).catch(()=>null);
    if(!info||info.checked||restricted.test(info.label))continue;
    if(storedContext&&!matchingAnswer(storedContext.records,storedContext.job,{question:info.question,type:info.kind==='checkbox'?'multi-select':'single-select',options:info.groupOptions}))continue;
    const answers=exactScreeningChoices(info.question,applicationAnswers);
    if(!answers.length)continue;
    if(info.kind==='radio'&&(answers.length!==1||info.groupAlreadySelected))continue;
    // Match options exactly: no best-guess, fuzzy selection, or first-item fallback.
    if(!answers.some(a=>norm(a)===norm(info.label)||norm(a)===norm(info.value)))continue;
    try{
      if(info.kind==='radio'&&await el.getAttribute('role').catch(()=>null)==='radio')await el.click({timeout:2200});
      else if(info.kind==='checkbox'&&await el.getAttribute('role').catch(()=>null)==='checkbox')await el.click({timeout:2200});
      else await el.check({timeout:2200});
      filled++;
    }catch{}
  }
  return filled;
}

// Ashby's required Yes/No widget is a pair of pressed buttons and a hidden
// checkbox, not a native required radio group. Only inspect the actual ATS DOM.
export async function ashbyYesNoQuestions(root,choose=null){
 const result=[];
 const fields=root.locator('.ashby-application-form-field-entry:has(.ashby-application-form-input-yesno)');
 for(let i=0,n=Math.min(80,await fields.count().catch(()=>0));i<n;i++){
  const field=fields.nth(i);if(!await field.isVisible().catch(()=>false))continue;
  const q=await field.evaluate(e=>{
   if(e.ownerDocument.location.hostname!=='jobs.ashbyhq.com')return null;
   const label=e.querySelector(':scope > .ashby-application-form-question-title');
   const widget=e.querySelector('.ashby-application-form-input-yesno');
   if(!label||!widget)return null;
   const question=label.textContent.replace(/\s+/g,' ').trim();
   const required=label.getAttribute('aria-required')==='true'||[...label.classList].some(c=>/^_required_/.test(c))||/[*\u2731\u2733]\s*$/.test(question);
   const buttons=[...widget.querySelectorAll('button.ashby-application-form-input-yesno-option[data-option][aria-pressed]')];
   const options=buttons.map(b=>b.textContent.trim());
   if(!required||!question||question.length>=280||buttons.length!==2||options.join('|')!=='Yes|No'||buttons.map(b=>b.getAttribute('data-option')).join('|')!=='yes|no')return null;
   return {question,type:'single-select',options,required:true,answered:buttons.filter(b=>b.getAttribute('aria-pressed')==='true').length===1};
  }).catch(()=>null);
  if(!q)continue;
  result.push(q);
  if(q.answered||!choose||manualOnlyQuestion(q.question)||restricted.test(q.question))continue;
  const answer=choose(q);if(!q.options.includes(answer))continue;
  const loc=field.locator('button.ashby-application-form-input-yesno-option[data-option="'+answer.toLowerCase()+'"]');
  if(await loc.count().catch(()=>0)!==1||!await loc.isVisible().catch(()=>false)||!await loc.isEnabled().catch(()=>false))continue;
  try{await loc.click({timeout:2200});q.filled=await loc.getAttribute('aria-pressed')==='true';q.answered=q.filled;}catch{}
 }
 return result;
}

// Only open the identified required widget; bind to its own ARIA popup.
// No option guessing, global option clicks, or selection during inspection.
const customFields='[role="combobox"]:not(select),button[aria-haspopup="listbox"]:not([role="combobox"])';
async function comboInfo(el){
 return el.evaluate(e=>{
  const doc=e.ownerDocument, clean=x=>String(x||'').replace(/\s+/g,' ').trim();
  const label=clean([...(e.labels||[])].map(l=>l.textContent).join(' ')||e.getAttribute('aria-label')||String(e.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>doc.getElementById(id)?.textContent||'').join(' ')||e.closest('.form-group,.field,.application-question')?.querySelector('label,legend')?.textContent);
  const v=clean(e.value||e.getAttribute('aria-valuetext')||e.getAttribute('data-value')||e.innerText);
  const answered=!!v&&!/^(?:select|choose|please|--|search)\b/i.test(v);
  return {question:label,type:'dropdown',options:[],required:e.required||e.getAttribute('aria-required')==='true'||/[*\u2731\u2733]\s*$/.test(label),answered,expanded:e.getAttribute('aria-expanded')==='true',input:e.tagName==='INPUT'};
 }).catch(()=>null);
}
async function comboPopup(el,root){
 const ids=await el.evaluate(e=>String(e.getAttribute('aria-controls')||e.getAttribute('aria-owns')||'').split(/\s+/).filter(Boolean)).catch(()=>[]);
 if(ids.length!==1)return null;
 const popup=root.locator('xpath=ancestor::html').locator('[role="listbox"]').filter({visible:true});
 for(let t=0;t<12;t++){
  const matched=[];
  for(let i=0,n=await popup.count().catch(()=>0);i<n;i++)if(await popup.nth(i).getAttribute('id').catch(()=>null)===ids[0])matched.push(popup.nth(i));
  if(matched.length===1)return matched[0];
  await new Promise(r=>setTimeout(r,100));
 }
 return null;
}
async function inspectCombo(el,root,choose=null){
 const info=await comboInfo(el);
 if(!info?.required||!info.question||info.question.length>=280||info.answered||info.expanded||manualOnlyQuestion(info.question)||restricted.test(info.question))return null;
 try{
  await el.click({timeout:1800});
  const popup=await comboPopup(el,root);if(!popup)return info;
  const controls=popup.getByRole('option');
  const n=await controls.count().catch(()=>0);if(n<2||n>80)return info;
  const entries=[];
  for(let i=0;i<n;i++){
   const option=controls.nth(i);if(!await option.isVisible().catch(()=>false)||!await option.isEnabled().catch(()=>false))continue;
   const label=(await option.innerText().catch(()=> '')).replace(/\s+/g,' ').trim();
   if(!label||label.length>=180)return info;
   entries.push({label,option});
  }
  const options=entries.map(x=>x.label);if(new Set(options).size!==options.length||options.length<2)return info;
  const q={...info,options};
  const answer=choose?.(q);if(typeof answer==='string'){
   const exact=entries.filter(x=>x.label===answer);
   if(exact.length===1){await exact[0].option.click({timeout:2200});const after=await comboInfo(el);return {...q,filled:!!after?.answered};}
  }
  return q;
 }catch{return info;}
 finally{if(await el.getAttribute('aria-expanded').catch(()=>null)==='true')await el.press('Escape',{timeout:750}).catch(()=>{});}
}
export async function collectCustomDropdowns(root,choose=null){
 const result=[],controls=root.locator(customFields);
 for(let i=0,n=Math.min(35,await controls.count().catch(()=>0));i<n;i++){
  const el=controls.nth(i);if(!await el.isVisible().catch(()=>false)||!await el.isEnabled().catch(()=>false))continue;
  const info=await inspectCombo(el,root,choose);if(info)result.push(info);
 }
 return result;
}

// Capture only prompts and options (not entered answers, resume, contact details).
// This file is stored beneath gitignored outbox/ for manual review.
const textFields='input[required]:not([type]):not([role="combobox"]),input[required][type="text"]:not([role="combobox"]),input[required][type="number"],textarea[required],input[aria-required="true"][type="text"]:not([role="combobox"]),input[aria-required="true"][type="number"],textarea[aria-required="true"]';
async function textFieldInfo(el){
 return el.evaluate(e=>{
  const label=[...(e.labels||[])].map(l=>l.textContent||'').join(' ')||e.getAttribute('aria-label')||String(e.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>e.ownerDocument.getElementById(id)?.textContent||'').join(' ');
  const wrapper=e.ownerDocument.location.hostname==='jobs.lever.co'&&e.matches('textarea.card-field-input[name^="cards["]')?e.closest('.application-field'):null;
   const preceding=wrapper?.previousElementSibling;
   const exactLabel=preceding?.matches('.application-label')&&wrapper.querySelectorAll('textarea.card-field-input').length===1?preceding.querySelector('.text')?.textContent||'':'';
   return {question:(label||exactLabel).replace(/\s+/g,' ').trim().replace(/[\u2731\u2733*]+\s*$/,'').trim(),type:e.tagName==='TEXTAREA'?'textarea':e.type==='number'?'number':'text',options:[],required:true,answered:!!String(e.value||'').trim(),readOnly:e.readOnly};
 }).catch(()=>null);
}
export async function collectScreeningReview(root){
  const captured=await root.locator('input[type="radio"],input[type="checkbox"],[role="radio"],[role="checkbox"],select[required],[role="combobox"][aria-required="true"]').evaluateAll(els=>{
    const out=new Map();
    for(const e of els.slice(0,180)){
      if(e.disabled || e.getAttribute('type')==='hidden'||(!e.getClientRects().length&&![...(e.labels||[])].some(l=>l.getClientRects().length))||getComputedStyle(e).visibility==='hidden')continue;
      const group=e.closest('fieldset,[role="radiogroup"],[role="group"],.application-question,.form-group,[data-automation-id="formField"],[data-testid*="question" i]');
      if(!group&&e.tagName!=='SELECT'&&e.getAttribute('role')!=='combobox')continue;
      const aria=group?.getAttribute('aria-label')||'';
      const linked=String(group?.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>e.ownerDocument.getElementById(id)?.textContent||'').join(' ');
      const head=group?.querySelector('legend,[data-automation-id*="label"],[data-testid*="question-label" i],.application-label,.question-title,.question-label,.ashby-application-form-question-title,h2,h3,h4')?.textContent||'';
      const direct=([...e.labels||[]].map(x=>x.textContent||'').join(' ')||e.getAttribute('aria-label')||'');
      const question=String((e.tagName==='SELECT'||e.getAttribute('role')==='combobox')?(direct||aria||linked||head||''):(aria||linked||head||'')).replace(/\s+/g,' ').trim().slice(0,280);
      if(!question)continue;
      const kind=(e.getAttribute('role')||e.getAttribute('type')||e.tagName).toLowerCase();
      const selected=e.checked===true||e.getAttribute('aria-checked')==='true';
      const label=([...(e.labels||[])].map(x=>x.textContent||'').join(' ')||e.closest('label')?.textContent||e.getAttribute('aria-label')||e.getAttribute('data-value')||'').replace(/\s+/g,' ').trim().slice(0,180);
      const entry=out.get(question)||{question,type:kind==='checkbox'?'multi-select':kind==='radio'?'single-select':'dropdown',options:[],answered:false,required:false};
      entry.required=entry.required||e.required===true||e.getAttribute('aria-required')==='true'||group?.getAttribute('aria-required')==='true'||/[*\u2731\u2733]\s*$/.test(question)||!!(group?.ownerDocument.location.hostname==='jobs.ashbyhq.com'&&[...group.querySelectorAll('.ashby-application-form-question-title')].some(l=>[...l.classList].some(c=>/^_required_/.test(c))));
      if(e.tagName==='SELECT'){
        for(const opt of [...e.options].slice(0,80)){
          const choice=String(opt.textContent||'').replace(/\s+/g,' ').trim().slice(0,180);
          if(choice&&!/^(select|choose|please|--)\b/i.test(choice)&&!entry.options.includes(choice))entry.options.push(choice);
        }
        const selectedOption=e.options[e.selectedIndex];
        if(e.value&&selectedOption&&!/^(select|choose|please|--)\b/i.test(selectedOption.textContent.trim()))entry.answered=true;
      }else if(['radio','checkbox'].includes(kind)&&label&&!entry.options.includes(label))entry.options.push(label);
      if(selected)entry.answered=true;
      out.set(question,entry);
    }
    return [...out.values()].slice(0,50);
  }).catch(()=>[]);
  const fields=root.locator(textFields);
  for(let i=0,n=Math.min(80,await fields.count().catch(()=>0));i<n;i++){
   const el=fields.nth(i);
   if(!await el.isVisible().catch(()=>false)||!await el.isEnabled().catch(()=>false))continue;
   const info=await textFieldInfo(el);
   if(!info?.question||info.readOnly||info.answered||restricted.test(info.question))continue;
   // Contact details and resume/cover letter fields belong to the profile workflow.
   if(/^(?:first name|last name|full name|name|email(?: address)?|phone(?: number)?|address|city|state|zip(?: code)?|postal code|linkedin(?: url)?|github(?: url)?|portfolio|website)\s*\*?$/i.test(info.question)||/cover letter|resume|r[?e]sum[?e]/i.test(info.question))continue;
   captured.push(info);
  }
  captured.push(...await ashbyYesNoQuestions(root));
  const custom=await collectCustomDropdowns(root);
  for(const q of custom){const i=captured.findIndex(x=>x.question===q.question&&x.type==='dropdown'&&!x.options.length);if(i>=0)captured[i]=q;else captured.push(q);}
  return captured;
}

// Apply stored answers only after matching live question, type and full option set.
export async function fillStoredScreening(root,job,records){
 const questions=await collectScreeningReview(root);
 let filled=0;
 const choices={};
 for(const q of questions.filter(q=>!q.answered)){
  const saved=matchingAnswer(records,job,q);
  if(!saved)continue;
  if(['text','textarea','number'].includes(q.type)){
   const fields=root.locator(textFields);
   for(let i=0,n=Math.min(80,await fields.count().catch(()=>0));i<n;i++){
    const el=fields.nth(i);
    if(!await el.isVisible().catch(()=>false)||!await el.isEnabled().catch(()=>false))continue;
    const info=await textFieldInfo(el);
    if(!info||info.readOnly||info.answered||info.question!==q.question||info.type!==q.type||!matchingAnswer(records,job,info))continue;
    if(info.type==='number'&&!/^-?\d+(?:\.\d+)?$/.test(saved.answer))continue;
    try{await el.fill(saved.answer,{timeout:2500});filled++;}catch{}
   }
  }else if(q.type==='dropdown'){
   const selects=root.locator('select[required]');
   for(let i=0,n=await selects.count();i<n;i++){
    const el=selects.nth(i);
    if(!await el.isVisible().catch(()=>false)||!await el.isEnabled().catch(()=>false))continue;
    const info=await el.evaluate(e=>{
     const group=e.closest('fieldset,[role="radiogroup"],[role="group"],.application-question,.form-group,[data-automation-id="formField"],[data-testid*="question" i]');
     const direct=[...(e.labels||[])].map(x=>x.textContent||'').join(' ')||e.getAttribute('aria-label')||'';
     const linked=String(group?.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>e.ownerDocument.getElementById(id)?.textContent||'').join(' ');
     const question=String(direct||group?.getAttribute('aria-label')||linked||group?.querySelector('legend,[data-automation-id*="label"],[data-testid*="question-label" i],.application-label,.question-title,.question-label,.ashby-application-form-question-title,h2,h3,h4')?.textContent||'').replace(/\s+/g,' ').trim().slice(0,280);
     const options=[...e.options].map(o=>o.textContent.replace(/\s+/g,' ').trim().slice(0,180)).filter(x=>x&&!/^(select|choose|please|--)\b/i.test(x));
     return {question,type:'dropdown',options,answered:!!e.value&&!/^(select|choose|please|--)\b/i.test(e.options[e.selectedIndex]?.textContent.trim()||'')};
    }).catch(()=>null);
    if(!info||info.answered||info.question!==q.question||!matchingAnswer(records,job,info))continue;
    try{await el.selectOption({label:saved.answer},{timeout:2500});filled++;}catch{}
   }
  }else choices[q.question]=saved.answer;
 }
 const custom=await collectCustomDropdowns(root,q=>matchingAnswer(records,job,q)?.answer);
 const ashby=await ashbyYesNoQuestions(root,q=>matchingAnswer(records,job,q)?.answer);
 return filled+custom.filter(q=>q.filled).length+ashby.filter(q=>q.filled).length+await fillExplicitScreeningChoices(root,choices,{job,records});
}

export function draftRoleAnswer(question,job,profile,postingText){
 if(manualOnlyQuestion(question)||restricted.test(question)||/\b(?:years|salary|compensation|experience with|authorization|visa|sponsor|relocat|availability|start date|security|real applicant|backward|word count|characters|specific example|describe a time)\b/i.test(question))return '';
 const cleanQuestion=question.trim().replace(/[?*]+$/,'').trim();
 const whyEmployer=!!job.company&&[norm('Why '+job.company),norm('Why '+job.company+' / this position'),norm('Why '+job.company+' / this role')].includes(norm(cleanQuestion));
 if(!whyEmployer&&!/^(?:what makes you (?:a )?(?:good|great|strong) fit|why (?:are you interested|do you want to (?:work|join)|this (?:role|position|company))|what excites you (?:most )?about (?:this |the )?(?:role|opportunity|position))/i.test(cleanQuestion))return '';
 const skills=(Array.isArray(profile.skills)?profile.skills:[]).filter(x=>typeof x==='string'&&x.trim().length>=2&&x.length<=60);
 const text=String(postingText||'').toLowerCase();
 const matched=[...new Set(skills)].filter(x=>text.includes(x.toLowerCase())).slice(0,5);
 if(!matched.length||!job.title||!job.company)return '';
 return `I am interested in the ${job.title} opportunity at ${job.company} because it involves technologies listed in my background: ${matched.join(', ')}. I would welcome the opportunity to apply these skills and contribute to the team's work.`;
}
export async function fillRoleAnswers(root,job,profile,postingText){
 let filled=0;const controls=root.locator(textFields);
 for(let i=0,n=Math.min(80,await controls.count().catch(()=>0));i<n;i++){
  const el=controls.nth(i);if(!await el.isVisible().catch(()=>false)||!await el.isEnabled().catch(()=>false))continue;
  const q=await textFieldInfo(el);if(!q||q.answered||q.readOnly||!['text','textarea'].includes(q.type))continue;
  const answer=draftRoleAnswer(q.question,job,profile,postingText);if(!answer)continue;
  const max=await el.getAttribute('maxlength').catch(()=>null);if(max&&Number(max)>0&&answer.length>Number(max))continue;
  try{await el.fill(answer,{timeout:2200});if(await el.inputValue()===answer)filled++;}catch{}
 }
 return filled;
}
