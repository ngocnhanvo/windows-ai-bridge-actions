import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const script=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
function selectorFixture(){
  const tabs=[
    {id:101,windowId:7,url:'http://localhost/anco1/MainPage.aspx',active:false,lastAccessed:12},
    {id:102,windowId:7,url:'http://localhost/anco1/MainPage.aspx',active:true,lastAccessed:42},
    {id:103,windowId:7,url:'https://example.com/',active:false,lastAccessed:2}
  ];
  const local={strictPinnedSites:{anco1:true}};
  const session={pinnedSiteTabs:{anco1:101}};
  const chrome={
    tabs:{
      get:async id=>{const found=tabs.find(t=>t.id===id);if(!found)throw Error('closed');return found;},
      query:async arg=>arg.active?tabs.filter(t=>t.active):tabs
    },
    storage:{
      local:{get:async()=>local,set:async patch=>Object.assign(local,patch),remove:async()=>{}},
      session:{get:async()=>session}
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
test('pinned site always targets its exact tabId, not the active tab',async()=>{
  const f=selectorFixture();
  assert.equal((await f.select('http://localhost/anco1/')).id,101);
  assert.equal(await f.select(null),null,'generic active-tab should never read unrelated tabs with a strict pin');
  f.tabs[0].url='https://example.com/';
  assert.equal(await f.select('http://localhost/anco1/'),null,'do not reuse pinned id after URL changes');
  f.tabs.splice(0,1);
  assert.equal(await f.select('http://localhost/anco1/'),null,'do not silently choose another matching Anco1 tab');
});
test('session reset requires an explicit re-pin and never falls back',async()=>{
  const f=selectorFixture();
  f.session.pinnedSiteTabs={};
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
test('popup exposes explicit per-site pinning controls',async()=>{
  const html=await readFile(new URL('../extension/popup.html',import.meta.url),'utf8');
  assert.match(html,/id="tabAction"/);
  assert.doesNotMatch(html,/id="bind"|id="unbind"|id="profile"|id="pinSite"|id="unpinSite"/);
  assert.match(script,/bridge\.pinSite/);
  assert.match(script,/bridge\.unpinSite/);
  assert.match(script,/storage\.session\.get\('pinnedSiteTabs'\)/);
});

test('one popup button handles pin, unpin and replacement without separate window controls',async()=>{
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
  let info={connected:true,activeSite:'anco1',activeTabId:101,pinnedSites:{},childWindows:[]};
  const events=[];
  const scope={
    document:{getElementById:id=>fields.get(id)},
    chrome:{runtime:{
      getManifest:()=>({version:'0.9.11'}),
      sendMessage:async message=>{
        if(message.kind==='bridge.status')return info;
        events.push(message.kind);
        return {ok:true};
      }
    }},
    Number
  };
  runInNewContext(popup,scope);
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Giao tab Anco1/);
  await actions['tabAction:click']();
  assert.equal(events.at(-1),'bridge.pinSite');

  info={...info,pinnedSites:{anco1:101}};
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Ngừng giao/);
  await actions['tabAction:click']();
  assert.equal(events.at(-1),'bridge.unpinSite');

  info={...info,pinnedSites:{anco1:102}};
  await scope.render();
  assert.match(fields.get('tabAction').textContent,/Chuyển Agent sang tab/);
  await actions['tabAction:click']();
  assert.equal(events.at(-1),'bridge.pinSite');

  info={...info,activeSite:null,activeTabId:null};
  await scope.render();
  assert.equal(fields.get('tabAction').disabled,true);
});

test('previously pinned tab restores the bound Chrome window after an extension restart',async()=>{
  const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  const head=source.slice(source.indexOf('function assistantTab('),source.indexOf('\nasync function refreshBinding('));
  const bound=source.slice(source.indexOf('async function refreshBinding('),source.indexOf('\nasync function getTargetTab('));
  const tabs=[
    {id:101,windowId:7,url:'http://localhost/anco1/MainPage.aspx'},
    {id:201,windowId:9,openerTabId:101,url:'http://localhost/anco1/ViewPDFPublic/index.aspx?url_pdf=/anco1/file.pdf'},
    {id:300,windowId:11,url:'http://localhost/ancotrading/Default-Security.aspx'}
  ];
  const local={profileAlias:'main',profileInstanceId:'a'.repeat(32),boundWindowId:null};
  const session={pinnedSiteTabs:{anco1:101}};
  const chrome={
    tabs:{
      get:async id=>tabs.find(t=>t.id===id)??null,
      query:async()=>tabs
    },
    storage:{
      local:{get:async()=>local,set:async patch=>Object.assign(local,patch)},
      session:{get:async()=>session}
    }
  };
  const scope={chrome,URL};
  const check=runInNewContext(`
    const BAD_SCHEMES=['chrome:','edge:','chrome-extension:','about:','file:','data:','javascript:'];
    const ASSISTANT_DOMAINS=new Set(['chatgpt.com','chat.openai.com']);
    let profileAlias='',profileInstanceId='',boundWindowId=null,targetTags=[];
    ${head}
    ${bound}
    async function check(){await refreshBinding();return {boundWindowId,profileAlias,targetTags};}
    check
  `,scope);
  let result=await check();
  assert.equal(result.boundWindowId,7,'exact pinned parent takes precedence over PDF or other app windows');
  assert.equal(local.boundWindowId,7);
  assert.deepEqual(Array.from(result.targetTags),['anco1']);
  // Stale window ID from Chrome restart must also be healed by the same pin.
  local.boundWindowId=999;
  result=await check();
  assert.equal(result.boundWindowId,7);
});
