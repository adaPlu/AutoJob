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
const child=spawn(process.execPath,[script,...args],{cwd:root,stdio:['inherit','inherit','pipe'],windowsHide:false});
child.stderr.on('data',chunk=>{
 process.stderr.write(chunk);
 stderr=(stderr+chunk.toString()).slice(-24000);
});
child.on('error',e=>{spawnError=e;});
child.on('close',(code,signal)=>{
 if(code===0&&!spawnError)return;
 let status={};
 try{
  const candidate=JSON.parse(fs.readFileSync(path.join(root,'outbox','current-run-status.json'),'utf8'));
  if(candidate.pid===child.pid)status=candidate;
 }catch{}
 const canceled=['readiness-canceled','login-canceled-or-blocked'].includes(status.stage)&&code===2;
 if(canceled){console.log('Run stopped at operator readiness; no search or submission started.');process.exitCode=2;return;}
 const message=stderr.trim()||status.detail||('Child exited with code '+code+(signal?' / '+signal:'')+' without an error message');
 saveDiagnostic(root,{kind:'launcher-failure',pid:child.pid||process.pid,launcherPid:process.pid,startedAt,build,stage:status.stage||stage,detail:redact(status.detail||''),exitCode:code,signal:signal||null,error:spawnError?errorDetails(spawnError):status.error?{name:redact(status.error.name),message:redact(status.error.message),code:redact(status.error.code),stack:redact(status.error.stack)}:{name:'ProcessExit',message:redact(message),stack:redact(stderr)},originalDiagnostic:status.diagnosticFile||null,failedStage:status.failedStage||status.stage||stage});
 process.exitCode=Number.isInteger(code)&&code!==0?code:1;
});
