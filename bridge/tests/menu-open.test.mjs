import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { validateConfig } from '../src/config.mjs';
import { parseCommand, formatCommand } from '../src/protocol.mjs';
import { sanitizeBrowserControlResult } from '../src/browser-control-policy.mjs';
import { ActiveTabRelay, EXTENSION_ORIGIN } from '../src/active-tab-relay.mjs';
import { execute } from '../src/engine.mjs';

const config=validateConfig({
  repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
  authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
  browser:{enabled:false,apps:{}},
  desktop:{enabled:true,deniedProcesses:[]},
  browserBridge:{enabled:true,port:17761,deniedSites:[]}
});
const site='http://localhost/anco1/';
const fresh=()=>new Date(Date.now()+120000).toISOString();
const command=()=>({
  id:'menu-open-12345',action:'browser.menu.open',sessionId:'menu-open-test',
  site,menuLabel:'Đơn bán hàng hóa/vật tư',expiresAt:fresh()
});
const headers=(secret)=>({
  'Origin':EXTENSION_ORIGIN,'X-WAB-Client':'v1','X-WAB-Token':secret,
  'X-WAB-Browser':'chrome','X-WAB-Session':'b'.repeat(32),
  'X-WAB-Features':'target-site-v1,controls-v1,target-tags-v1',
  'X-WAB-Targets':'anco1'
});

test('menu open protocol is label-only and accepts any valid project site',()=>{
  const cmd=command();
  assert.deepEqual(parseCommand(formatCommand(cmd)),cmd);
  const generic={...cmd,site:'https://example.com/project/'};
  assert.deepEqual(parseCommand(formatCommand(generic)),generic);
  assert.throws(()=>parseCommand(formatCommand({...cmd,site:'https://example.com/project/?x=1'})),/BAD_SITE_PATTERN|BAD_TARGET_SITE/);
  assert.throws(()=>parseCommand(formatCommand({...cmd,menuLabel:'  '})),/BAD_MENU_LABEL/);
  assert.throws(()=>parseCommand(formatCommand({...cmd,menuLabel:'A\nB'})),/BAD_MENU_LABEL/);
  assert.throws(()=>parseCommand(formatCommand({...cmd,pageToken:'a'.repeat(24)})),/CONTROL_NOT_APPLICABLE/);
});

test('menu open result exports only verified label and bounded grid ids',()=>{
  const cmd=command();
  const result=sanitizeBrowserControlResult({
    browser:'chrome',status:'ok',url:site+'MainPage.aspx',code:'MENU_OPENED',
    menuLabel:cmd.menuLabel,gridIds:['gridMD_00_DonMuaHang','gridMD_01_Dongmuahang'],
    private:'never-export'
  },config,cmd);
  assert.equal(result.status,'ok');
  assert.equal(result.result.code,'MENU_OPENED');
  assert.deepEqual(result.result.gridIds,['gridMD_00_DonMuaHang','gridMD_01_Dongmuahang']);
  assert.ok(!JSON.stringify(result).includes('never-export'));
  assert.equal(sanitizeBrowserControlResult({
    browser:'chrome',status:'ok',url:site+'MainPage.aspx',code:'MENU_OPENED',
    menuLabel:'other',gridIds:[]
  },config,cmd).status,'error');
});

test('relay carries menuLabel and sanitizes the verified extension response',async t=>{
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  t.after(()=>relay.close());
  let response=await fetch('http://127.0.0.1:'+relay.port+'/v1/connect',{
    headers:{'Origin':EXTENSION_ORIGIN,'X-WAB-Client':'v1'}
  });
  const {token:secret}=await response.json();
  response=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{headers:headers(secret)});
  assert.equal((await response.json()).job,null);
  const wait=execute(command(),config,{activeTabRelay:relay});
  response=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{headers:headers(secret)});
  const {job}=await response.json();
  assert.equal(job.kind,'menu.open');
  assert.equal(job.menuLabel,'Đơn bán hàng hóa/vật tư');
  assert.equal(Object.hasOwn(job,'pageToken'),false);
  response=await fetch('http://127.0.0.1:'+relay.port+'/v1/result',{
    method:'POST',headers:{...headers(secret),'Content-Type':'application/json'},
    body:JSON.stringify({id:job.id,data:{
      browser:'chrome',status:'ok',url:site+'MainPage.aspx',code:'MENU_OPENED',
      menuLabel:job.menuLabel,gridIds:['gridMD_00_DonMuaHang']
    }})
  });
  assert.equal(response.status,200);
  const final=await wait;
  assert.equal(final.status,'ok');
  assert.equal(final.result.code,'MENU_OPENED');
});

test('extension implements menu-only lookup, role preference and DOM verification',async()=>{
  const js=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  assert.doesNotThrow(()=>new Script(js));
  assert.match(js,/task\.kind==='menu\.open'/);
  assert.match(js,/leaf:3,nested:2,group:1/);
  assert.match(js,/MENU_VERIFY_TIMEOUT/);
  assert.match(js,/\['controls','menu\.open','click'/);
  assert.match(js,/autoReloadTargetVersion/);
  assert.match(js,/state\.autoReloadTargetVersion!==extensionVersion/);
  assert.doesNotMatch(js,/eval\(|new Function\(/);
});

test('Chrome reload helper recognizes the current Windows AI Bridge extension name',async()=>{
  const ps=await readFile(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url),'utf8');
  assert.match(ps,/Windows AI Bridge/);
  assert.match(ps,/Chrome Target/);
  assert.match(ps,/IsTargetExtensionName/);
  assert.match(ps,/namkommocdlkehnjnmfdncklmnojeokd/);
});
