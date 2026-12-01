// SPDX-License-Identifier: MIT
// Keep the child's stdin/stdout attached to the visible Windows console.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildId,redact,errorDetails,saveDiagnostic} from '../src/diagnostics.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const [stage,script,...args]=process.argv.slice(2);
if(!stage||!script){console.error('Usage: run-logged.js STAGE SCRIPT [ARGS]');process.exit(1);}
const startedAt=new Date().toISOString(),build=buildId(root);
let stderr='',spawnError;
// Keep per-stage outcomes separate from the historical last-error pointer.
const resultPath=path.join(root,'outbox','launcher-'+stage.replace(/[^a-z0-9-]/gi,'-')+'-result.json');
function saveResult(result){
 const tmp=resultPath+'.'+process.pid+'.tmp';
 try{fs.mkdirSync(path.dirname(resultPath),{recursive:true});fs.writeFileSync(tmp,JSON.stringify({stage,startedAt,build,launcherPid:process.pid,...result},null,2));fs.renameSync(tmp,resultPath);}
 catch(error){console.warn('Launcher outcome could not be saved: '+String(error.code||error.message));try{fs.unlinkSync(tmp);}catch{}}
}

const child=spawn(process.execPath,[script,...args],{cwd:root,stdio:['inherit','inherit','pipe'],windowsHide:false});
saveResult({pid:child.pid||null,outcome:'running'});
child.stderr.on('data',chunk=>{
 process.stderr.write(chunk);
 stderr=(stderr+chunk.toString()).slice(-24000);
});
child.on('error',e=>{spawnError=e;});
child.on('close',(code,signal)=>{
 let status={};
 try{
  const candidate=JSON.parse(fs.readFileSync(path.join(root,'outbox','current-run-status.json'),'utf8'));
  if(candidate.pid===child.pid&&Date.parse(candidate.startedAt)>=Date.parse(startedAt))status=candidate;
 }catch{}
 const finishedAt=new Date().toISOString();
 const base={pid:child.pid||null,finishedAt,exitCode:code,signal:signal||null,runStatus:status.stage?status:null};
 if(code===0&&!spawnError){saveResult({...base,outcome:'completed'});return;}
 const canceled=['readiness-canceled','login-canceled-or-blocked'].includes(status.stage)&&code===2&&!spawnError;
 if(canceled){saveResult({...base,outcome:'canceled'});console.log('Run canceled at operator readiness; no search or submission started.');process.exitCode=2;return;}
 const message=stderr.trim()||status.detail||('Child exited with code '+code+(signal?' / '+signal:'')+' without an error message');
 const diagnosticFile=saveDiagnostic(root,{kind:'launcher-failure',pid:child.pid||process.pid,launcherPid:process.pid,startedAt,build,stage:status.stage||stage,detail:redact(status.detail||''),exitCode:code,signal:signal||null,error:spawnError?errorDetails(spawnError):status.error?{name:redact(status.error.name),message:redact(status.error.message),code:redact(status.error.code),stack:redact(status.error.stack)}:{name:'ProcessExit',message:redact(message),stack:redact(stderr)},originalDiagnostic:status.diagnosticFile||null,failedStage:status.failedStage||status.stage||stage});
 saveResult({...base,outcome:'failed',diagnosticFile});
 // Reserve exit code 2 for verified operator cancellation in the live launcher.
 process.exitCode=Number.isInteger(code)&&code!==0&&!(stage==='live-run'&&code===2)?code:1;
});
