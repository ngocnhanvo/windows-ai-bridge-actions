import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCommand, formatCommand } from '../src/protocol.mjs';
import { validateConfig } from '../src/config.mjs';
import { changeDeniedProcesses, updateDesktopDenylist } from '../src/desktop-policy.mjs';

const raw = () => ({
  repo:'ngocnhanvo/windows-ai-bridge', issueNumber:1,
  authorizedAuthors:['ngocnhanvo'], pollIntervalMs:20000,
  browser:{enabled:false,apps:{ancotrading:{
    startUrl:'http://localhost/ancotrading/',
    allowedOrigins:['http://localhost'],
    pages:{home:'http://localhost/ancotrading/'}, exposeUiLabels:false
  }}},
  desktop:{enabled:true,deniedProcesses:['1password']},
  customLocalSetting:'must-remain'
});
const command = (action,processName) => ({
  id:'policy-20261202-01', action, processName,
  sessionId:'policy-smoke',expiresAt:new Date(Date.now()+120000).toISOString()
});

test('desktop policy command permits only lowercase process name, never command or file path', () => {
  const block = command('desktop.block','chrome');
  assert.deepEqual(parseCommand(formatCommand(block)),block);
  assert.deepEqual(parseCommand(formatCommand(command('desktop.unblock','1password'))).processName,'1password');
  assert.throws(()=>parseCommand(formatCommand(command('desktop.block','C:\\Users\\Private'))),/BAD_PROCESS_NAME/);
  assert.throws(()=>parseCommand(formatCommand(command('desktop.block','Chrome.exe'))),/BAD_PROCESS_NAME/);
  assert.throws(()=>parseCommand(formatCommand({...block,file:'C:\\config'})),/UNKNOWN_FIELD/);
  assert.throws(()=>parseCommand(formatCommand({...block,appId:'ancotrading'})),/APP_NOT_APPLICABLE/);
});

test('denied processes are idempotent, sorted and bounded', () => {
  assert.deepEqual(changeDeniedProcesses(['chrome'],'chrome',true),['chrome']);
  assert.deepEqual(changeDeniedProcesses(['chrome'],'excel',true),['chrome','excel']);
  assert.deepEqual(changeDeniedProcesses(['chrome','excel'],'chrome',false),['excel']);
  assert.throws(()=>changeDeniedProcesses([], '../bad', true),/INVALID_DESKTOP_POLICY_CHANGE/);
  assert.throws(()=>changeDeniedProcesses(Array.from({length:100},(_,i)=>'app'+i),'overflow',true),/DENYLIST_LIMIT_REACHED/);
});

test('local denylist can be blocked/unblocked from a fixed file without losing other settings', async () => {
  const dir=await mkdtemp(join(tmpdir(),'wab-policy-'));
  const path=join(dir,'agent.local.json');
  const initial=raw();
  await writeFile(path,JSON.stringify(initial));
  const config=validateConfig(initial);
  try {
    const blocked=await updateDesktopDenylist(command('desktop.block','chrome'),config,path);
    assert.equal(blocked.status,'ok');
    assert.equal(blocked.result.code,'APP_BLOCKED');
    let saved=JSON.parse(await readFile(path,'utf8'));
    assert.equal(saved.browser.apps.ancotrading.startUrl,'http://localhost/ancotrading/');
    assert.equal(saved.customLocalSetting,'must-remain');
    assert.deepEqual(config.desktop.deniedProcesses,['1password','chrome']);
    const unblocked=await updateDesktopDenylist(command('desktop.unblock','1password'),config,path);
    assert.equal(unblocked.status,'ok');
    assert.equal(unblocked.result.code,'APP_UNBLOCKED');
    saved=JSON.parse(await readFile(path,'utf8'));
    assert.deepEqual(saved.desktop.deniedProcesses,['chrome']);
  } finally {await rm(dir,{recursive:true,force:true})}
});
