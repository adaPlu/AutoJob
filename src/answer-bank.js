// SPDX-License-Identifier: MIT
// Private, explicit operator answers. Never infer answers from application history.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const manualOnlyQuestion=q=>/\b(?:captcha|password|ssn|social security|date of birth|birth|age|disab\w*|gender|pronouns|race|ethnic\w*|veteran|criminal|conviction|signature|certif\w*|attest\w*|arbitration|terms|consent|agree|background check|security clearance|religio\w*|national origin)\b/i.test(q||'');
const norm=s=>String(s??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
// Required asterisks are display metadata, not a change in the question.
// Keep exact wording and option sets; allow the same approved free-text answer
// to move between a single-line and multiline control.
const questionNorm=s=>norm(s).replace(/\s*[*\u2731\u2733]+\s*$/u,'').trim();
const fingerprint=q=>JSON.stringify([questionNorm(q.question),['text','textarea'].includes(q.type)?'text':q.type||'',(q.options||[]).map(norm).sort()]);
const dir=root=>path.join(root,'data','screening-answers');
export function saveAnswer(root,job,q,answer,scope='posting'){
 if(q.manualOnly||manualOnlyQuestion(q.question)||!q.question||!Array.isArray(q.options))throw Error('Question requires manual review');
 const free=['text','textarea','number','reference'].includes(q.type);
 const values=[].concat(answer);
 if(free){
  if(q.options.length||values.length!==1||typeof values[0]!=='string'||!values[0].trim())throw Error('Enter one nonempty answer');
  if(q.type==='number'&&!/^-?\d+(?:\.\d+)?$/.test(values[0]))throw Error('Enter a numeric answer');
 }else if(!q.options.length||!values.length||values.some(v=>!q.options.includes(v))||(q.type!=='multi-select'&&values.length!==1))throw Error('Answer must match the captured options exactly');
 if(!['posting','reusable'].includes(scope)||!job.url)throw Error('Invalid answer scope');
 const record={question:q.question,type:q.type||'',options:q.options,answer:q.type==='multi-select'?values:values[0],scope,jobUrl:job.url,company:job.company||'',confirmedAt:new Date().toISOString()};
 const id=createHash('sha256').update(JSON.stringify([scope,scope==='posting'?job.url:'',fingerprint(q)])).digest('hex');
 const folder=dir(root);fs.mkdirSync(folder,{recursive:true});
 // Append-only: a later correction never destroys the previous confirmed answer.
 const file=path.join(folder,id+'-'+Date.now()+'-'+process.hrtime.bigint()+'.json');
 fs.writeFileSync(file,JSON.stringify(record,null,2),{flag:'wx'});
 return record;
}
export function readAnswers(root){
 const folder=dir(root);if(!fs.existsSync(folder))return [];
 const out=[];
 for(const name of fs.readdirSync(folder).filter(n=>n.endsWith('.json'))){
  try{const r=JSON.parse(fs.readFileSync(path.join(folder,name),'utf8'));if(r.confirmedAt&&r.question&&Array.isArray(r.options)&&['posting','reusable'].includes(r.scope))out.push(r);}
  catch(error){console.warn('Answer-bank record unreadable: '+name+'; answer will not be reused.');}
 }
 return out.sort((a,b)=>b.confirmedAt.localeCompare(a.confirmedAt));
}
export function matchingAnswer(records,job,q){
 if(q.manualOnly||manualOnlyQuestion(q.question)||q.type==='reference')return null;
 const matches=records.filter(r=>fingerprint(r)===fingerprint(q)&&(r.scope==='reusable'||r.jobUrl===job.url)&&(['text','textarea','number'].includes(q.type)?typeof r.answer==='string'&&!!r.answer.trim():[].concat(r.answer).every(v=>q.options.includes(v))));
 return matches.find(r=>r.scope==='posting')||matches.find(r=>r.scope==='reusable')||null;
}
