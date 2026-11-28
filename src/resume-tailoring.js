// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {hashJob} from './submission-ledger.js';

export function shouldSkipLowFit(score,config={}) {
  return config.skipLowFit!==false && score < (config.minFitScore??0);
}

export function tailorResume({resumePath,config={},profile={},job={},postingText='',outboxDir}) {
  const fallback=reason=>({path:resumePath,tailored:false,reason});
  if(config.tailorResume!==true)return fallback('disabled');
  if(!resumePath || !fs.existsSync(resumePath) || path.extname(resumePath).toLowerCase()!=='.pdf')return fallback('original PDF unavailable');
  const target=path.resolve(outboxDir,'tailored-resumes',hashJob(job.url||job.title||'job'),path.basename(resumePath));
  // A unique filename lets upload verification distinguish this version from the original.
  const output=path.join(path.dirname(target),path.basename(target,'.pdf')+'-tailored-'+hashJob(job.url||job.title||'job').slice(0,8)+'.pdf');
  const script=fileURLToPath(new URL('../scripts/tailor-resume.py',import.meta.url));
  try {
    const r=spawnSync(config.resumeTailoringPython||'python',[script],{
      input:JSON.stringify({source:path.resolve(resumePath),target:output,posting:String(postingText).slice(0,25000),skills:profile.skills||[]}),
      encoding:'utf8',timeout:20000,windowsHide:true,maxBuffer:1024*1024
    });
    if(r.error || r.status!==0)return fallback('tailoring runtime unavailable');
    const result=JSON.parse(r.stdout.trim());
    if(!result.ok || !fs.existsSync(output))return fallback(result.reason||'tailoring failed');
    return {path:output,tailored:true,matchedSkills:result.matchedSkills};
  }catch{return fallback('tailoring could not be verified');}
}
