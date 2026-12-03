import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {ActiveTabRelay,EXTENSION_ORIGIN} from '../src/active-tab-relay.mjs';
import {validateConfig} from '../src/config.mjs';

const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
const popup=await readFile(new URL('../extension/popup.js',import.meta.url),'utf8');

function getSelector(){
  const all=[
    {id:30,windowId:3,url:'http://localhost/ANHIEPLUC/MainPage.aspx',active:false},
    {id:31,windowId:3,url:'http://localhost/anhiepluc/MainPage.aspx',active:true},
    {id:32,windowId:3,url:'http://localhost/new-project/Home.aspx',active:false},
    {id:33,windowId:3,url:'https://example.org/',active:false}
  ];
  const local={pinnedSitePrefixes:{'http://localhost/anhiepluc/':true}};
  const session={pinnedTabs:[30],pinnedSiteTabs:{}};
  const chrome={
    tabs:{get:async id=>{const t=all.find(t=>t.id===id);if(!t)throw Error('TAB_CLOSED');return t;},
      query:async()=>all},
    storage:{local:{get:async()=>local,set:async x=>Object.assign(local,x),remove:async()=>{}},
      session:{get:async()=>session,set:async x=>Object.assign(session,x)}}
  };
  const helpers=source.slice(source.indexOf('function assistantTab('),source.indexOf('\nasync function refreshBinding('));
  const tabGetter=source.slice(source.indexOf('async function getTargetTab('),source.indexOf('\nfunction isSiteDenied('));
  const api=runInNewContext(`
    const BAD_SCHEMES=['chrome:','edge:','chrome-extension:','about:','file:','data:','javascript:'];
    const ASSISTANT_DOMAINS=new Set(['chatgpt.com','chat.openai.com']);
    let boundWindowId=3;
    ${helpers}
    ${tabGetter}
    ({getTargetTab,siteHint,knownTargetTag})
  `,{chrome,URL,Promise});
  return {api,all,local,session};
}

test('generic pinned-tab resolver uses project site prefix instead of project whitelist',async()=>{
  const f=getSelector();
  assert.equal((await f.api.getTargetTab('http://localhost/anhiepluc/')).id,30);
  assert.equal(f.api.siteHint('http://localhost/new-project/Home.aspx'),'http://localhost/new-project/');
  assert.equal(await f.api.getTargetTab('http://localhost/new-project/'),null,
    'an unpinned project is never adopted just because its tab is open');

  // Extension reload/session loss may recover only a previously authorized
  // prefix when exactly one matching tab remains in the bound window.
  f.all.splice(f.all.findIndex(t=>t.id===30),1);
  f.session.pinnedTabs=[];
  assert.equal((await f.api.getTargetTab('http://localhost/anhiepluc/')).id,31);
  assert.deepEqual(Array.from(f.session.pinnedTabs),[31]);
});

test('legacy target tags are optional metadata, not a project allowlist',()=>{
  const f=getSelector();
  assert.equal(f.api.knownTargetTag('http://localhost/anhiepluc/MainPage.aspx'),'anhiepluc');
  assert.equal(f.api.knownTargetTag('http://localhost/new-project/Home.aspx'),null);
});

test('one popup button pins any HTTP project tab',async()=>{
  const html=await readFile(new URL('../extension/popup.html',import.meta.url),'utf8');
  assert.equal(html.split('<button ').length-1,1);
  const fields=new Map();
  const actions={};
  for(const id of ['heading','status','tabAction','currentTab','pinnedSites','childWindows']){
    fields.set(id,{textContent:'',disabled:false,addEventListener(type,handler){actions[id+':'+type]=handler;}});
  }
  let data={connected:true,activeSite:'http://localhost/new-project/',activeTabId:32,
    pinnedTabs:[],pinnedSitePrefixes:{},childWindows:[]};
  const sent=[];
  const scope={document:{getElementById:id=>fields.get(id)},
    chrome:{runtime:{getManifest:()=>({version:'0.10.0'}),
      sendMessage:async m=>{if(m.kind==='bridge.status')return data;sent.push(m.kind);return {ok:true};}}},
    Number,URL};
  runInNewContext(popup,scope);
  await scope.render();
  assert.match(fields.get('currentTab').textContent,/new-project/);
  assert.match(fields.get('tabAction').textContent,/Giao tab này/);
  await actions['tabAction:click']();
  assert.equal(sent.at(-1),'bridge.pinSite');
  data={...data,pinnedTabs:[32],pinnedSitePrefixes:{'http://localhost/new-project/':true}};
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Ngừng giao tab này/);
  await actions['tabAction:click']();
  assert.equal(sent.at(-1),'bridge.unpinSite');
});

test('relay dispatches a generic project site without target-tag routing',async()=>{
  const config=validateConfig({repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
    authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
    browser:{enabled:false,apps:{}},desktop:{enabled:true,deniedProcesses:[]},
    browserBridge:{enabled:true,port:17761,deniedSites:[]}});
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  try{
    assert.equal(relay.targetTag('http://localhost/anhiepluc/'),null);
    assert.equal(relay.targetTag('http://localhost/new-project/'),null);
    const connect=await fetch('http://127.0.0.1:'+relay.port+'/v1/connect',{
      headers:{Origin:EXTENSION_ORIGIN,'X-WAB-Client':'v1'}});
    const {token}=await connect.json();
    const headers={
      Origin:EXTENSION_ORIGIN,'X-WAB-Client':'v1','X-WAB-Token':token,
      'X-WAB-Browser':'chrome','X-WAB-Session':'a'.repeat(32),
      'X-WAB-Features':'target-site-v1,controls-v1,target-tags-v1',
      'X-WAB-Profile':'main','X-WAB-Window':'bound','X-WAB-Targets':'legacy'
    };
    let result=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{headers});
    assert.equal(result.status,200);
    const pending=relay.requestSnapshot('http://localhost/new-project/');
    result=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{headers});
    const {job}=await result.json();
    assert.equal(job.targetSite,'http://localhost/new-project/');
    result=await fetch('http://127.0.0.1:'+relay.port+'/v1/result',{
      method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify({id:job.id,data:{status:'ok',browser:'chrome',
        url:'http://localhost/new-project/Home.aspx',elements:{buttons:1,inputs:0,tables:0,links:1},
        ui:{navigation:['Trang chủ'],actions:['Xem']}}})
    });
    assert.equal(result.status,200);
    assert.equal((await pending).result.path,'/new-project/Home.aspx');
  }finally{await relay.close();}
});

test('generic opening is URL-scoped while business-specific actions keep their own guard',async()=>{
  const relaySource=await readFile(new URL('../src/active-tab-relay.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(relaySource,/new Set\(\['http:\/\/localhost\/anco1\/'/);
  assert.match(relaySource,/u\.pathname\.endsWith\('\/'\)/);
  const protocol=await readFile(new URL('../src/protocol.mjs',import.meta.url),'utf8');
  assert.match(protocol,/browser\.unit\.read.*command\.site!=='http:\/\/localhost\/anco1\/'/s);
  assert.match(protocol,/TRANSFER_ACTIONS/);
});
