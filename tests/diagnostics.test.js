import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {redact,errorDetails,saveDiagnostic} from '../src/diagnostics.js';
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'autojob-diagnostics-'));
test('diagnostic preserves useful stack and redacts common credential patterns',()=>{
 const err=new Error('OAuth refresh_token="secret-value" https://example.test/callback?code=secret-code user@example.test');
 const d=errorDetails(err);
 assert.equal(d.name,'Error');assert.match(d.stack,/diagnostics.test.js/);
 for(const value of ['secret-value','secret-code','user@example.test'])assert.ok(!JSON.stringify(d).includes(value));
 assert.equal(redact('Bearer abc123'),'[authorization redacted]');
 const root=temp();
 try{
  const file=saveDiagnostic(root,{stage:'waiting-for-readiness',pid:42,build:'abc123',exitCode:2,error:d},{logger:{error(){}}});
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(saved.stage,'waiting-for-readiness');assert.equal(saved.exitCode,2);assert.equal(saved.error.message,d.message);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'outbox','last-error.json'))).diagnosticFile,file);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('launcher records real child crash and exit code, not operator cancellation',()=>{
 const root=temp();
 try{
  fs.mkdirSync(path.join(root,'scripts'));fs.mkdirSync(path.join(root,'src'));
  fs.writeFileSync(path.join(root,'package.json'),'{"type":"module"}');
  fs.copyFileSync(new URL('../scripts/run-logged.js',import.meta.url),path.join(root,'scripts','run-logged.js'));
  fs.copyFileSync(new URL('../src/diagnostics.js',import.meta.url),path.join(root,'src','diagnostics.js'));
  const child=path.join(root,'child.js');
  fs.writeFileSync(child,'throw new Error("fixture failure");');
  const run=()=>spawnSync(process.execPath,['scripts/run-logged.js','fixture','child.js'],{cwd:root,encoding:'utf8',timeout:10000});
  const failed=run();assert.equal(failed.status,1,failed.stderr);
  const file=path.join(root,'outbox','last-error.json');
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(saved.stage,'fixture');assert.equal(saved.exitCode,1);assert.match(saved.error.message,/fixture failure/);assert.match(saved.error.stack,/child.js/);
  fs.writeFileSync(child,'import fs from "node:fs";fs.writeFileSync("outbox/current-run-status.json",JSON.stringify({pid:process.pid,startedAt:new Date().toISOString(),stage:"readiness-canceled"}));process.exit(2);');
  const canceled=run();assert.equal(canceled.status,2);assert.match(canceled.stdout,/Run canceled at operator readiness/);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),saved);
  const outcome=JSON.parse(fs.readFileSync(path.join(root,'outbox','launcher-fixture-result.json'),'utf8'));assert.equal(outcome.outcome,'canceled');assert.equal(outcome.diagnosticFile,undefined);
  fs.writeFileSync(child,'process.exit(2);');
  const unknown=spawnSync(process.execPath,['scripts/run-logged.js','live-run','child.js'],{cwd:root,encoding:'utf8',timeout:10000});
  assert.equal(unknown.status,1);assert.equal(JSON.parse(fs.readFileSync(path.join(root,'outbox','launcher-live-run-result.json'),'utf8')).outcome,'failed');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
