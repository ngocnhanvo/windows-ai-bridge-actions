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
    {id:10,windowId:1,url:'http://localhost/anco1/MainPage.aspx'},
    {id:20,windowId:2,url:'http://localhost/ancotrading/Default-Security.aspx'},
    {id:30,windowId:3,url:'http://localhost/ANHIEPLUC/MainPage.aspx',active:false},
    {id:31,windowId:3,url:'http://localhost/anhiepluc/MainPage.aspx',active:true},
    {id:32,windowId:3,url:'https://example.org/'}
  ];
  const local={strictPinnedSites:{anhiepluc:true}};
  const session={pinnedSiteTabs:{anhiepluc:30}};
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
    ({getTargetTab,knownTargetTag,pinnableSiteTag})
  `,{chrome,URL,Promise});
  return {api,all,local,session};
}

test('AnhHiepLuc is recognized only by exact localhost path prefix',()=>{
  const f=getSelector();
  assert.equal(f.api.knownTargetTag('http://localhost/anhiepluc/MainPage.aspx'),'anhiepluc');
  assert.equal(f.api.knownTargetTag('http://localhost/ANHIEPLUC/MainPage.aspx'),'anhiepluc');
  for(const bad of [
    'https://localhost/anhiepluc/MainPage.aspx',
    'http://example.com/anhiepluc/MainPage.aspx',
    'http://localhost/anhiepluc-other/MainPage.aspx',
    'http://localhost/anco1/MainPage.aspx'
  ])assert.notEqual(f.api.knownTargetTag(bad),'anhiepluc');
  assert.equal(f.api.pinnableSiteTag('http://localhost/anhiepluc/MainPage.aspx'),'anhiepluc');
});

test('AnhHiepLuc target keeps exact pinned tab when user switches Chrome tabs',async()=>{
  const f=getSelector();
  assert.equal((await f.api.getTargetTab('http://localhost/anhiepluc/')).id,30);
  // Active tab 31 is not adopted in place of the pinned tab 30.
  f.all.splice(f.all.findIndex(t=>t.id===30),1);
  assert.equal(await f.api.getTargetTab('http://localhost/anhiepluc/'),null);
  f.session.pinnedSiteTabs={};
  assert.equal((await f.api.getTargetTab('http://localhost/anhiepluc/')).id,31);
  assert.equal(f.session.pinnedSiteTabs.anhiepluc,31);
});

test('existing one-button popup supports AnhHiepLuc without per-system binding controls',async()=>{
  const html=await readFile(new URL('../extension/popup.html',import.meta.url),'utf8');
  assert.equal(html.split('<button ').length-1,1);
  assert.match(html,/AnhHiepLuc/);
  const fields=new Map();
  const actions={};
  for(const id of ['heading','status','tabAction','currentTab','pinnedSites','childWindows']){
    fields.set(id,{textContent:'',disabled:false,addEventListener(type,handler){actions[id+':'+type]=handler;}});
  }
  let data={connected:true,activeSite:'anhiepluc',activeTabId:30,
    pinnedSites:{anco1:10,ancotrading:20},childWindows:[]};
  const sent=[];
  const scope={document:{getElementById:id=>fields.get(id)},
    chrome:{runtime:{getManifest:()=>({version:'0.9.12'}),
      sendMessage:async m=>{if(m.kind==='bridge.status')return data;sent.push(m.kind);return {ok:true};}}},
    Number};
  runInNewContext(popup,scope);
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Giao tab AnhHiepLuc/);
  await actions['tabAction:click']();
  assert.equal(sent.at(-1),'bridge.pinSite');
  data={...data,pinnedSites:{...data.pinnedSites,anhiepluc:30}};
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Ngừng giao tab AnhHiepLuc/);
  await actions['tabAction:click']();
  assert.equal(sent.at(-1),'bridge.unpinSite');
});

test('relay accepts distinct AnhHiepLuc target, but not lookalike path or other clients',async()=>{
  const config=validateConfig({repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
    authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
    browser:{enabled:false,apps:{}},desktop:{enabled:true,deniedProcesses:[]},
    browserBridge:{enabled:true,port:17761,deniedSites:[]}});
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  try{
    assert.equal(relay.targetTag('http://localhost/anhiepluc/'),'anhiepluc');
    assert.equal(relay.targetTag('http://localhost/anhiepluc/Module.aspx'),'anhiepluc');
    assert.notEqual(relay.targetTag('http://localhost/anhiepluc-extra/'),'anhiepluc');
    const connect=await fetch('http://127.0.0.1:'+relay.port+'/v1/connect',{
      headers:{Origin:EXTENSION_ORIGIN,'X-WAB-Client':'v1'}});
    const {token}=await connect.json();
    const headers={
      Origin:EXTENSION_ORIGIN,'X-WAB-Client':'v1','X-WAB-Token':token,
      'X-WAB-Browser':'chrome','X-WAB-Session':'a'.repeat(32),
      'X-WAB-Features':'target-site-v1,controls-v1,target-tags-v1',
      'X-WAB-Profile':'main','X-WAB-Window':'bound',
      'X-WAB-Targets':'anhiepluc'
    };
    let result=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{headers});
    assert.equal(result.status,200);
    assert.equal(relay.getStatus().result.clients[0].targets[0],'anhiepluc');
    const pending=relay.requestSnapshot('http://localhost/anhiepluc/');
    result=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{headers});
    const {job}=await result.json();
    assert.equal(job.targetSite,'http://localhost/anhiepluc/');
    result=await fetch('http://127.0.0.1:'+relay.port+'/v1/result',{
      method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify({id:job.id,data:{status:'ok',browser:'chrome',
        url:'http://localhost/anhiepluc/MainPage.aspx',elements:{buttons:1,inputs:0,tables:0,links:1},
        ui:{navigation:['Trang chủ'],actions:['Xem']}}})
    });
    assert.equal(result.status,200);
    assert.equal((await pending).result.path,'/anhiepluc/MainPage.aspx');
  }finally{await relay.close();}
});

test('AnhHiepLuc configuration and local opening are permitted without relaxing Anco1-only controls',async()=>{
  const config=JSON.parse(await readFile(new URL('../scripts/Local-Agent.example.json',import.meta.url),'utf8'));
  assert.deepEqual(config.targets.anhiepluc.allowedUrls,['http://localhost/anhiepluc/']);
  const relay=await readFile(new URL('../src/active-tab-relay.mjs',import.meta.url),'utf8');
  assert.match(relay,/new Set\(\['http:\/\/localhost\/anco1\/',\s*'http:\/\/localhost\/ancotrading\/',\s*'http:\/\/localhost\/anhiepluc\/'\]\)/);
  // Unit/grid/transfer actions remain scoped to reviewed Anco1 only.
  const protocol=await readFile(new URL('../src/protocol.mjs',import.meta.url),'utf8');
  assert.match(protocol,/command\.site!=='http:\/\/localhost\/anco1\/'/);
});
