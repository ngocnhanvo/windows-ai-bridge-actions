import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const script=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');

function selectorFixture(){
  const tabs=[
    {id:101,windowId:7,url:'http://localhost/anco1/MainPage.aspx',active:false,lastAccessed:12},
    {id:102,windowId:7,url:'http://localhost/anco1/MainPage.aspx',active:true,lastAccessed:42},
    {id:103,windowId:7,url:'http://localhost/new-project/Home.aspx',active:false,lastAccessed:2}
  ];
  const local={pinnedSitePrefixes:{'http://localhost/anco1/':true}};
  const session={pinnedTabs:[101],pinnedSiteTabs:{}};
  const chrome={
    tabs:{
      get:async id=>{const found=tabs.find(t=>t.id===id);if(!found)throw Error('closed');return found;},
      query:async arg=>arg?.active?tabs.filter(t=>t.active):tabs
    },
    storage:{
      local:{get:async()=>local,set:async patch=>Object.assign(local,patch),remove:async()=>{}},
      session:{get:async()=>session,set:async patch=>Object.assign(session,patch)}
    }
  };
  const helpers=script.slice(script.indexOf('function assistantTab('),script.indexOf('\nasync function refreshBinding('));
  const getTarget=script.slice(script.indexOf('async function getTargetTab('),script.indexOf('\nfunction isSiteDenied('));
  const select=runInNewContext(`
    const BAD_SCHEMES=['chrome:','edge:','chrome-extension:','about:','file:','data:','javascript:'];
    const ASSISTANT_DOMAINS=new Set(['chatgpt.com','chat.openai.com']);
    let boundWindowId=7;
    ${helpers}
    ${getTarget}
    getTargetTab
  `,{chrome,URL});
  return {select,local,session,tabs};
}

test('pinned project always targets its exact tabId, not another matching active tab',async()=>{
  const f=selectorFixture();
  assert.equal((await f.select('http://localhost/anco1/')).id,101);
  f.tabs[0].url='https://example.com/';
  assert.equal((await f.select('http://localhost/anco1/')).id,102,
    'authorized prefix may recover only the sole matching tab after pin becomes stale');
  assert.deepEqual(Array.from(f.session.pinnedTabs),[101,102]);
});

test('an unpinned project is never selected only because its tab is open',async()=>{
  const f=selectorFixture();
  assert.equal(await f.select('http://localhost/new-project/'),null);
  f.local.pinnedSitePrefixes['http://localhost/new-project/']=true;
  assert.equal((await f.select('http://localhost/new-project/')).id,103);
});

test('ambiguous matching pinned tabs fail closed',async()=>{
  const f=selectorFixture();
  f.session.pinnedTabs=[101,102];
  assert.equal(await f.select('http://localhost/anco1/'),null);
});

test('UI commands do not activate any tab or focus any window',()=>{
  const start=script.indexOf('async function readControlJob(job)');
  const end=script.indexOf('\nasync function readSnapshot(job)',start);
  const section=script.slice(start,end);
  assert.doesNotMatch(section,/chrome\.tabs\.update|chrome\.windows\.update/);
  const open=script.slice(script.indexOf('async function openTargetJob(job)'),script.indexOf('\nasync function poll()'));
  assert.doesNotMatch(open,/active:true|chrome\.windows\.update/);
  assert.match(open,/active:false/);
});

test('popup exposes one generic pin action, not per-system controls',async()=>{
  const html=await readFile(new URL('../extension/popup.html',import.meta.url),'utf8');
  assert.match(html,/id="tabAction"/);
  assert.doesNotMatch(html,/id="bind"|id="unbind"|id="profile"|id="pinSite"|id="unpinSite"/);
  assert.match(script,/bridge\.pinSite/);
  assert.match(script,/bridge\.unpinSite/);
  assert.match(script,/pinnedTabs/);
});

test('one popup button pins and unpins arbitrary project tabs',async()=>{
  const popup=await readFile(new URL('../extension/popup.js',import.meta.url),'utf8');
  const html=await readFile(new URL('../extension/popup.html',import.meta.url),'utf8');
  assert.equal(html.split('<button ').length-1,1);
  assert.equal(popup.includes("'bridge.bindWindow'"),false);
  assert.equal(popup.includes("'bridge.unbindWindow'"),false);
  const fields=new Map();
  const actions={};
  for(const id of ['status','heading','tabAction','currentTab','pinnedSites','childWindows']){
    fields.set(id,{textContent:'',disabled:false,addEventListener(type,handler){actions[id+':'+type]=handler;}});
  }
  let info={connected:true,activeSite:'http://localhost/new-project/',activeTabId:103,
    pinnedTabs:[],pinnedSitePrefixes:{},childWindows:[]};
  const events=[];
  const scope={
    document:{getElementById:id=>fields.get(id)},
    chrome:{runtime:{
      getManifest:()=>({version:'0.10.0'}),
      sendMessage:async message=>{
        if(message.kind==='bridge.status')return info;
        events.push(message.kind);
        return {ok:true};
      }
    }},
    Number,URL
  };
  runInNewContext(popup,scope);
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Giao tab này/);
  await actions['tabAction:click']();
  assert.equal(events.at(-1),'bridge.pinSite');

  info={...info,pinnedTabs:[103],pinnedSitePrefixes:{'http://localhost/new-project/':true}};
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Ngừng giao/);
  await actions['tabAction:click']();
  assert.equal(events.at(-1),'bridge.unpinSite');

  info={...info,activeSite:null,activeTabId:null};
  await scope.render();
  assert.equal(fields.get('tabAction').disabled,true);
});

test('previously pinned generic tab restores the bound Chrome window after extension restart',async()=>{
  const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  const head=source.slice(source.indexOf('function assistantTab('),source.indexOf('\nasync function refreshBinding('));
  const bound=source.slice(source.indexOf('async function refreshBinding('),source.indexOf('\nasync function getTargetTab('));
  const tabs=[
    {id:101,windowId:7,url:'http://localhost/anco1/MainPage.aspx'},
    {id:300,windowId:11,url:'http://localhost/new-project/Home.aspx'}
  ];
  const local={profileAlias:'main',profileInstanceId:'a'.repeat(32),boundWindowId:null};
  const session={pinnedTabs:[300],pinnedSiteTabs:{}};
  const chrome={
    tabs:{get:async id=>tabs.find(t=>t.id===id)??null,query:async()=>tabs},
    storage:{
      local:{get:async()=>local,set:async patch=>Object.assign(local,patch)},
      session:{get:async()=>session}
    }
  };
  const check=runInNewContext(`
    const BAD_SCHEMES=['chrome:','edge:','chrome-extension:','about:','file:','data:','javascript:'];
    const ASSISTANT_DOMAINS=new Set(['chatgpt.com','chat.openai.com']);
    let profileAlias='',profileInstanceId='',boundWindowId=null,targetTags=[];
    ${head}
    ${bound}
    async function check(){await refreshBinding();return {boundWindowId,profileAlias,targetTags};}
    check
  `,{chrome,URL});
  const result=await check();
  assert.equal(result.boundWindowId,11);
  assert.equal(local.boundWindowId,11);
});
