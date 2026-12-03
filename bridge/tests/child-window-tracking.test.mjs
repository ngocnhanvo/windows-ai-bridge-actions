import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
function fixture(){
  const tabs=[
    {id:101,windowId:7,url:'http://localhost/anco1/MainPage.aspx'},
    {id:201,windowId:9,openerTabId:101,url:'http://localhost/anco1/ViewPDFPublic/index.aspx?url_pdf=/anco1/FileUpload/example.pdf'},
    {id:202,windowId:10,openerTabId:999,url:'http://localhost/anco1/ViewPDFPublic/index.aspx?url_pdf=/anco1/another.pdf'},
    {id:203,windowId:11,openerTabId:101,url:'https://example.com/other.pdf'},
    {id:204,windowId:7,openerTabId:101,url:'http://localhost/anco1/ViewPDFPublic/index.aspx'},
    {id:205,windowId:12,openerTabId:101,url:'http://localhost/ancotrading/Print.aspx'},
    {id:206,windowId:13,openerTabId:101,url:'http://localhost/anco1/ViewPDFPublic-evil/index.aspx'}
  ];
  const session={pinnedSiteTabs:{anco1:101}};
  const chrome={
    tabs:{query:async()=>tabs},
    storage:{session:{
      get:async()=>({pinnedSiteTabs:session.pinnedSiteTabs}),
      set:async value=>Object.assign(session,value)
    }}
  };
  const helpers=source.slice(source.indexOf('function assistantTab('),source.indexOf('\nasync function refreshBinding('));
  const api=runInNewContext(`
    const BAD_SCHEMES=['chrome:','edge:','chrome-extension:','about:','file:','data:','javascript:'];
    const ASSISTANT_DOMAINS=new Set(['chatgpt.com','chat.openai.com']);
    ${helpers}
    ({syncChildWindows,queueChildWindowSync,pinnableSiteTag,isAncoPdfChild})
  `,{chrome,URL,Promise});
  return {api,tabs,session};
}
test('follow only direct Anco1 PDF popup from pinned parent; never another popup or tab',async()=>{
  const f=fixture();
  const items=await f.api.queueChildWindowSync();
  assert.deepEqual(JSON.parse(JSON.stringify(items)),[
    {site:'anco1',kind:'pdf',parentTabId:101,tabId:201,windowId:9}
  ]);
  assert.ok(!JSON.stringify(f.session).includes('url_pdf'),'PDF file URLs are not persisted');
  assert.equal(f.api.pinnableSiteTag(f.tabs[1].url),null,'PDF cannot be pinned as a main work tab');
});
test('child open/close and navigation update tracking without changing the pinned parent',async()=>{
  const f=fixture();
  await f.api.queueChildWindowSync();
  f.tabs[1].url='about:blank';
  assert.equal((await f.api.queueChildWindowSync()).length,0);
  f.tabs[1].url='http://localhost/anco1/ViewPDFPublic/index.aspx?url_pdf=/anco1/one.pdf';
  assert.equal((await f.api.queueChildWindowSync()).length,1);
  f.tabs.splice(1,1);
  assert.equal((await f.api.queueChildWindowSync()).length,0);
  assert.equal(f.session.pinnedSiteTabs.anco1,101);
  f.session.pinnedSiteTabs={};
  assert.equal((await f.api.queueChildWindowSync()).length,0);
});
test('tracking is passive and popup shows a child-window counter',async()=>{
  const section=source.slice(source.indexOf('function isAncoPdfUrl('),source.indexOf('\nasync function refreshBinding('));
  assert.doesNotMatch(section,/chrome\.tabs\.update|chrome\.tabs\.create|chrome\.windows\.update|chrome\.scripting/);
  assert.match(source,/chrome\.tabs\.onCreated\.addListener/);
  assert.match(source,/queueChildWindowSync\(\)/);
  const popup=await readFile(new URL('../extension/popup.js',import.meta.url),'utf8');
  const html=await readFile(new URL('../extension/popup.html',import.meta.url),'utf8');
  assert.match(html,/id="childWindows"/);
  assert.match(popup,/info\.childWindows/);
});
