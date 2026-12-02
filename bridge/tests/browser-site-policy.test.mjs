import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateConfig} from '../src/config.mjs';
import {parseCommand,formatCommand} from '../src/protocol.mjs';
import {updateDeniedSite} from '../src/browser-site-policy.mjs';
import {isSiteDenied} from '../src/active-tab-policy.mjs';
import {openExtensionSetup} from '../src/extension-setup.mjs';

const raw=()=>({
  repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
  authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
  browser:{enabled:false,apps:{}},
  desktop:{enabled:true,deniedProcesses:[]},
  browserBridge:{enabled:true,port:17761,deniedSites:[]},
  customLocalSecret:'keep-it'
});
const command=(action,site)=>({
  id:'site-20261202-0001',sessionId:'site-smoke',action,site,
  expiresAt:new Date(Date.now()+120000).toISOString()
});

test('site commands cannot specify scripts, other config or arbitrary private paths',()=>{
  const valid=command('browser.site.block','http://localhost/anco1/');
  assert.deepEqual(parseCommand(formatCommand(valid)),valid);
  assert.throws(()=>parseCommand(formatCommand({...valid,site:'https://example.com/?password=secret'})),/BAD_SITE_PATTERN/);
  assert.throws(()=>parseCommand(formatCommand({...valid,command:'whoami'})),/UNKNOWN_FIELD/);
  assert.throws(()=>parseCommand(formatCommand({...valid,site:'C:\\Private\\'})),/BAD_SITE_PATTERN/);
});

test('site block/unblock updates local config without losing unrelated values',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'wab-denied-site-'));
  const path=join(dir,'agent.local.json');
  const data=raw();
  const config=validateConfig(data);
  try{
    await writeFile(path,JSON.stringify(data));
    let result=await updateDeniedSite(command('browser.site.block','http://localhost/anco1/'),config,path);
    assert.equal(result.status,'ok');
    assert.equal(result.result.code,'SITE_BLOCKED');
    assert.equal(isSiteDenied('http://localhost/anco1/Default.aspx',config.browserBridge.deniedSites),true);
    let persisted=JSON.parse(await readFile(path,'utf8'));
    assert.equal(persisted.customLocalSecret,'keep-it');
    assert.equal(persisted.repo,data.repo);
    assert.equal(persisted.browserBridge.port,17761);
    result=await updateDeniedSite(command('browser.site.unblock','http://localhost/anco1/'),config,path);
    assert.equal(result.status,'ok');
    assert.equal(config.browserBridge.deniedSites.length,0);
    persisted=JSON.parse(await readFile(path,'utf8'));
    assert.deepEqual(persisted.browserBridge.deniedSites,[]);
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('browser setup is fixed-purpose Windows Explorer only',async()=>{
  const noWindows=await openExtensionSetup(undefined,'linux');
  assert.equal(noWindows.result.code,'WINDOWS_ONLY');
  const event={};
  const simulated=await openExtensionSetup((_program,args,options)=>{
    assert.equal(_program,'explorer.exe');
    assert.equal(options.shell,false);
    assert.ok(args[0].endsWith('extension/')||args[0].endsWith('extension\\'));
    const listeners=new Map();
    const fake={
      on(name,cb){listeners.set(name,cb); if(name==='spawn')queueMicrotask(()=>cb());return fake;},
      unref(){event.called=true}
    };
    return fake;
  },'win32');
  assert.equal(simulated.status,'ok');
  assert.equal(simulated.result.code,'EXTENSION_FOLDER_OPENED');
  assert.equal(event.called,true);
});
