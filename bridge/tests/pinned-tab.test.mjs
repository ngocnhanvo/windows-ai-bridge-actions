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
  assert.match(html,/id="pinSite"/);
  assert.match(html,/id="unpinSite"/);
  assert.match(script,/bridge\.pinSite/);
  assert.match(script,/bridge\.unpinSite/);
  assert.match(script,/storage\.session\.get\('pinnedSiteTabs'\)/);
});
