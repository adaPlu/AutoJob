// SPDX-License-Identifier: MIT
// Select only evidence belonging to the current invocation; never guess from stale files.
import fs from 'node:fs';
import path from 'node:path';
export function readJson(file){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}}
const validTime=x=>Number.isFinite(Date.parse(x));
const sameRun=(a,b)=>!!a&&!!b&&Number.isInteger(a.pid)&&a.pid===b.pid&&validTime(a.startedAt)&&a.startedAt===b.startedAt&&a.build===b.build;
export function reportContext(root,{launcher=false}={}){
 const dir=path.join(root,'outbox');
 const status=readJson(path.join(dir,'current-run-status.json'));
 const outcome=readJson(path.join(dir,'launcher-live-run-result.json'));
 const last=readJson(path.join(dir,'last-run-summary.json'));
 // Direct CLI reports can follow newer direct invocations; launcher reports follow their stage receipt.
 const useLauncher=!!outcome&&validTime(outcome.startedAt)&&(!status||!validTime(status.startedAt)||Date.parse(outcome.startedAt)>=Date.parse(status.startedAt)||sameRun(outcome.runStatus,status)||(launcher&&status.pid===outcome.pid&&Date.parse(status.startedAt)>=Date.parse(outcome.startedAt)&&(!outcome.finishedAt||Date.parse(status.startedAt)<=Date.parse(outcome.finishedAt))));
 let current=useLauncher?(outcome.runStatus??null):null;
 if(useLauncher&&!current&&status?.pid===outcome.pid&&validTime(status.startedAt)&&Date.parse(status.startedAt)>=Date.parse(outcome.startedAt)&&(!outcome.finishedAt||Date.parse(status.startedAt)<=Date.parse(outcome.finishedAt)))current=status;
 if(!useLauncher)current=status;
 const failed=current?.stage==='crashed'?readJson(path.join(dir,'failed-run-summary-'+current.pid+'.json')):null;
 const summary=[last,failed].find(x=>sameRun(x,current)&&validTime(x.createdAt)&&Date.parse(x.createdAt)>=Date.parse(current.startedAt))||null;
 const canceled=useLauncher?outcome.outcome==='canceled':['login-canceled-or-blocked','readiness-canceled'].includes(current?.stage);
 const diagnostic=useLauncher?outcome.diagnosticFile||current?.diagnosticFile:current?.diagnosticFile;
 return {current,summary,previous:last&&!sameRun(last,current)?last:null,outcome:useLauncher?outcome:null,canceled,diagnostic:!canceled?diagnostic:null};
}
