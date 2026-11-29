// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

// Do not persist browser HTML, profile contents, OAuth responses or terminal input.
export function redact(value){
 return String(value??'')
  .replace(/https?:\/\/[^\s"'<>]+/gi,m=>{try{const u=new URL(m);return u.origin+u.pathname.replace(/\/(?:token|secret|session|auth)\/[^/]+/gi,'/[redacted]');}catch{return '[url redacted]';}})
  .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/gi,'[authorization redacted]')
  .replace(/((?:access_token|refresh_token|client_secret|authorization|password|api[_-]?key|code_verifier|id_token|cookie|set-cookie|authorization_code)\s*["']?\s*[:=]\s*)["']?[^"'\s,;}\]]+/gi,'$1[redacted]')
  .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,'[email redacted]')
  .replace(/\b(?:ya29\.[\w.-]+|1\/\/[\w.-]+|eyJ[\w.-]{20,})\b/g,'[token redacted]')
  .slice(0,16000);
}
export function buildId(root){
 try{return execFileSync('git',['rev-parse','--short','HEAD'],{cwd:root,encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']}).trim();}catch{return 'unknown';}
}
export function errorDetails(error){
 return {name:redact(error?.name||'Error'),message:redact(error?.message||error),code:redact(error?.code||''),stack:redact(error?.stack||'')};
}
export function saveDiagnostic(root,record,{logger=console}={}){
 const safe={timestamp:new Date().toISOString(),...record};
 const dir=path.join(root,'outbox','diagnostics');
 const filename=safe.timestamp.replace(/[:.]/g,'-')+'-'+(safe.pid||process.pid)+'-'+process.hrtime.bigint()+'.json';
 const file=path.join(dir,filename);
 try{
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,JSON.stringify(safe,null,2));
  // The uniquely named record is authoritative if Windows locks the pointer.
  try{fs.writeFileSync(path.join(root,'outbox','last-error.json'),JSON.stringify({...safe,diagnosticFile:file},null,2));}catch{}
  logger.error('ERROR ['+safe.stage+'] '+(safe.error?.name||'Error')+': '+(safe.error?.message||'Unknown error'));
  logger.error('Diagnostic: '+file);
  return file;
 }catch(e){logger.error('Could not save diagnostic: '+redact(e.message));logger.error(JSON.stringify(safe));return null;}
}
