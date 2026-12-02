import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { validateConfig } from '../src/config.mjs';
import { parseCommand, formatCommand } from '../src/protocol.mjs';
import { EXTENSION_ID, EXTENSION_ORIGIN, ActiveTabRelay } from '../src/active-tab-relay.mjs';
import { sanitizeActiveTabResult, isSiteDenied } from '../src/active-tab-policy.mjs';
import { execute } from '../src/engine.mjs';

const config=validateConfig({
  repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
  authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
  browser:{enabled:false,apps:{}},
  desktop:{enabled:true,deniedProcesses:['keepass']},
  browserBridge:{enabled:true,port:17761,deniedSites:['https://bank.example/','http://localhost/anco1/']}
});
const cmd=()=>({
  id:'active-20261202-0001',action:'browser.active',sessionId:'session-bridge-v05',
  expiresAt:new Date(Date.now()+120000).toISOString()
});
const CLIENT_ID='a'.repeat(32);
function clientHeaders(token,browser='chrome',origin=EXTENSION_ORIGIN){
  return {'Origin':origin,'X-WAB-Client':'v1','X-WAB-Token':token,'X-WAB-Browser':browser,'X-WAB-Session':CLIENT_ID,'X-WAB-Features':'target-site-v1'};
}
function fetchLocal(port,path,headers,extra={}){
  return fetch('http://127.0.0.1:'+port+path,{headers, ...extra});
}

test('extension stable public key matches pinned extension ID without private key',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../extension/manifest.json',import.meta.url),'utf8'));
  const digest=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest().subarray(0,16);
  const id=[...digest].map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');
  assert.equal(id,EXTENSION_ID);
  assert.equal(manifest.manifest_version,3);
  assert.equal(manifest.background.service_worker,'background.js');
  assert.ok(!manifest.permissions.includes('cookies'));
  assert.ok(!manifest.permissions.includes('debugger'));
});

test('browser.active command is no-argument; opt-out policies are validated',async()=>{
  const x=cmd();
  assert.deepEqual(parseCommand(formatCommand(x)),x);
  const targeted={...x,site:'http://localhost/ancotrading/'};
  assert.deepEqual(parseCommand(formatCommand(targeted)),targeted);
  assert.throws(()=>parseCommand(formatCommand({...x,site:'https://bank.example/?cookie=1'})),/BAD_SITE_PATTERN/);
  assert.throws(()=>parseCommand(formatCommand({...x,site:'chrome:\/\/extensions\/'})),/BAD_TARGET_SITE/);

  for(const extra of ['url','appId','pageId','processName','selector']){
    assert.throws(()=>parseCommand(formatCommand({...x,[extra]:'private'})),/UNKNOWN_FIELD|APP_NOT_APPLICABLE|PROCESS_NOT_APPLICABLE/);
  }
  assert.equal((await execute(x,config)).result.code,'BROWSER_RELAY_OFFLINE');
  assert.equal(validateConfig({...config,browserBridge:undefined}).browserBridge.enabled,true);
  assert.throws(()=>validateConfig({...config,browserBridge:{enabled:true,port:80}}),/BAD_BROWSER_BRIDGE/);
  assert.throws(()=>validateConfig({...config,browserBridge:{enabled:true,deniedSites:['https:\/\/bank.example\/?secret=yes']}}),/BAD_DENIED_SITE/);
});

test('denied site matching is precise on localhost paths and supports hosts',()=>{
  assert.equal(isSiteDenied('http://localhost/anco1/Default.aspx',config.browserBridge.deniedSites),true);
  assert.equal(isSiteDenied('http://localhost/ancotrading/Default.aspx',config.browserBridge.deniedSites),false);
  assert.equal(isSiteDenied('https://bank.example/private',config.browserBridge.deniedSites),true);
  assert.equal(isSiteDenied('chrome://settings',config.browserBridge.deniedSites),true);
});

test('relay accepts only pinned extension Origin and loopback Host; active tab on demand',async(t)=>{
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  t.after(()=>relay.close());
  const port=relay.port;
  let res=await fetchLocal(port,'/v1/connect',{'X-WAB-Client':'v1','Origin':'https://malicious.example'});
  assert.equal(res.status,403);
  // undici/fetch rewrites Host; use raw HTTP to test the DNS-rebinding guard.
  const spoofedHostStatus=await new Promise((resolve,reject)=>{
    const req=httpRequest({hostname:'127.0.0.1',port,path:'/v1/connect',headers:{
      Host:'evil.test',Origin:EXTENSION_ORIGIN,'X-WAB-Client':'v1'
    }},response=>{
      response.resume();response.on('end',()=>resolve(response.statusCode));
    });
    req.on('error',reject);req.end();
  });
  assert.equal(spoofedHostStatus,403);
  // Modern Chrome MV3 worker with host permission may legitimately omit Origin.
  // It must still send the custom client header, which webpages cannot set
  // cross-origin without a preflight (rejected above).
  res=await fetchLocal(port,'/v1/connect',{'X-WAB-Client':'v1'});
  assert.equal(res.status,200);
  const originless=await res.json();
  assert.match(originless.token,/^[0-9a-f]{64}$/);
  res=await fetchLocal(port,'/v1/connect',{'Origin':EXTENSION_ORIGIN});
  assert.equal(res.status,403);
  res=await fetchLocal(port,'/v1/connect',{'X-WAB-Client':'v1','Origin':'null'});
  assert.equal(res.status,403);
  res=await fetchLocal(port,'/v1/connect',{'X-WAB-Client':'v1','Origin':EXTENSION_ORIGIN});
  assert.equal(res.status,200);
  const {token}=await res.json();
  assert.match(token,/^[0-9a-f]{64}$/);
  const status=relay.getStatus();
  assert.equal(status.status,'ok');
  assert.ok(status.result.connectionAttempts>=2);
  assert.equal(status.result.lastRejection,'ORIGIN');
  assert.ok(status.result.rejectedRequests>=4);

  res=await fetchLocal(port,'/v1/poll',clientHeaders(token+'f'));
  assert.equal(res.status,403);
  res=await fetchLocal(port,'/v1/poll',clientHeaders(token));
  assert.equal(res.status,200);
  const idlePoll=await res.json();
  assert.equal(idlePoll.job,null);
  assert.match(idlePoll.extensionVersion,/^\d+\.\d+\.\d+$/);
  assert.equal(relay.getStatus().result.targetedTabSupported,true);

  const future=relay.requestSnapshot('http://localhost/ancotrading/');
  res=await fetchLocal(port,'/v1/poll',clientHeaders(token));
  const {job}=await res.json();
  assert.match(job.id,/^[a-f0-9]{32}$/);
  assert.deepEqual(job.deniedSites,config.browserBridge.deniedSites);
  assert.equal(job.targetSite,'http://localhost/ancotrading/');
  const sample={
    status:'ok',browser:'chrome',url:'http://localhost/ancotrading/Default.aspx?auth=not-exported',
    elements:{buttons:2,inputs:4,tables:1,links:3},
    ui:{navigation:['Phát triển sản phẩm','user@example.com'],actions:['Lưu','Đăng Nhập']},
    cookies:'SECRET-COOKIE',password:'secret',inputValues:['hidden']
  };
  const resultBody={id:job.id,data:sample};
  res=await fetchLocal(port,'/v1/result',clientHeaders(token),{
    method:'POST',headers:{...clientHeaders(token),'Content-Type':'application/json'},
    body:JSON.stringify(resultBody)
  });
  assert.equal(res.status,200);
  const outcome=await future;
  assert.equal(outcome.status,'ok');
  assert.equal(outcome.result.browser,'chrome');
  assert.equal(outcome.result.path,'/ancotrading/Default.aspx');
  assert.deepEqual(outcome.result.ui.navigation,['Phát triển sản phẩm','[email]']);
  assert.ok(!JSON.stringify(outcome).includes('SECRET-COOKIE'));
  assert.ok(!JSON.stringify(outcome).includes('not-exported'));
  assert.ok(!JSON.stringify(outcome).includes('hidden'));
});

test('denylisted website and browser process are blocked with no UI disclosure',()=>{
  const raw={status:'ok',browser:'chrome',url:'http://localhost/anco1/',ui:{actions:['Private']},elements:{}};
  const result=sanitizeActiveTabResult(raw,config);
  assert.deepEqual(result,{status:'denied',result:{code:'SITE_BLOCKED'}});
  const blocked=validateConfig({...config,desktop:{enabled:true,deniedProcesses:['chrome']}});
  assert.deepEqual(sanitizeActiveTabResult({...raw,url:'http://localhost/ancotrading/'},blocked),
    {status:'denied',result:{code:'BROWSER_BLOCKED'}});
  assert.equal(sanitizeActiveTabResult({status:'error',code:'UNTRUSTED_SECRET'},config).result.code,
    'BROWSER_TAB_UNAVAILABLE');
});

test('older extension cannot cause a targeted request to inspect an unrelated tab',async()=>{
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  try {
    const connect=await fetchLocal(relay.port,'/v1/connect',
      {'X-WAB-Client':'v1','Origin':EXTENSION_ORIGIN});
    const {token}=await connect.json();
    const legacyHeaders={...clientHeaders(token)};
    delete legacyHeaders['X-WAB-Features'];
    const heartbeat=await fetchLocal(relay.port,'/v1/poll',legacyHeaders);
    assert.equal(heartbeat.status,200);
    assert.equal(relay.getStatus().result.targetedTabSupported,false);
    const outcome=await relay.requestSnapshot('http://localhost/ancotrading/');
    assert.equal(outcome.status,'unavailable');
    assert.equal(outcome.result.code,'BROWSER_EXTENSION_RELOAD_REQUIRED');
  } finally {await relay.close();}
});

test('relay reports disconnected extension immediately rather than hanging',async()=>{
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  try{
    const result=await relay.requestSnapshot();
    assert.deepEqual(result,{status:'unavailable',result:{code:'BROWSER_EXTENSION_OFFLINE'}});
  }finally{await relay.close()}
});
