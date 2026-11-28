// SPDX-License-Identifier: MIT
import path from 'node:path';
import {readLedger} from './submission-ledger.js';
import {readLog,UNCERTAIN_STATUSES} from './log.js';
import {normalizeUrl} from './discover.js';
const protectedStatuses=new Set([...UNCERTAIN_STATUSES,'submitted-confirmed','submitted-verified','submitted-email-confirmed','already-applied']);
const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
export function employerFromPostingUrl(url){
  try{const u=new URL(url);const p=u.pathname.split('/').filter(Boolean);
    if(/^(www\.)?remoterocketship\.com$/.test(u.hostname)&&p[1]==='company'&&p[2]&&p[3]==='jobs'&&/^[a-z0-9-]+$/.test(p[2]))return p[2].replaceAll('-',' ');
  }catch{}return '';
}
function requisition(job){
  const company=norm(employerFromPostingUrl(job.url)||job.company);
  const group=/^(?:hitachi(?: digital services)?|global ?logic)$/.test(company)?'hitachi-globallogic':company;
  const id=String(job.title+' '+job.url).match(/\bIRC[0-9]{5,}\b/i)?.[0]?.toUpperCase();
  return group&&id?group+'|'+id:'';
}
function identity(job){
  const company=norm(employerFromPostingUrl(job.url)||job.company).replace(/ (?:inc|llc|ltd|corp|corporation)$/,'');
  let title=norm(job.title);
  if(company&&title.startsWith(company+' '))title=title.slice(company.length+1);
  return company.length>=3&&title.length>=8?company+'|'+title:'';
}
export function matchProtectedJob(job,records){
  const key=identity(job),req=requisition(job);if(!key&&!req)return null;
  const url=normalizeUrl(job.url,job.url)||job.url;
  return records.find(r=>r.url&&(normalizeUrl(r.url,r.url)||r.url)!==url&&protectedStatuses.has(r.state||r.status)&&((key&&identity(r)===key)||(req&&requisition(r)===req)))||null;
}
export function possibleDuplicate(job,ledgerFile){
  if(!ledgerFile)return null;
  const ledger=readLedger(ledgerFile);
  const records=[...ledger.values()];
  // Use historical positive/uncertain rows, respecting explicit manual resolutions.
  const byUrl=new Map();
  for(const r of readLog(path.join(path.dirname(ledgerFile),'application-log.csv'))){
    if(r.status==='manual-confirmed-not-submitted')byUrl.delete(r.url);
    else if(protectedStatuses.has(r.status))byUrl.set(r.url,r);
  }
  return matchProtectedJob(job,[...records,...byUrl.values()]);
}
