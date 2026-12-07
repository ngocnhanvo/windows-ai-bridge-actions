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
  browserBridge:{enabled:true,port:17761,deniedSites:['http://localhost/anco1/']}
});
const site='http://localhost/ancotrading/';
const token='a'.repeat(24);
const fresh=()=>new Date(Date.now()+120000).toISOString();
const command=(action)=>({
  id:'controls-check-12345',action,sessionId:'control-test-sess',site,
  expiresAt:fresh()
});
const headers=(secret)=>({
  'Origin':EXTENSION_ORIGIN,'X-WAB-Client':'v1','X-WAB-Token':secret,
  'X-WAB-Browser':'chrome','X-WAB-Session':'b'.repeat(32),
  'X-WAB-Features':'target-site-v1,controls-v1,target-tags-v1','X-WAB-Targets':'ancotrading'
});

test('control commands require precise site, page digest and bounded control IDs',()=>{
  for(const action of ['browser.controls','browser.click','browser.fill']){
    const cmd=command(action);
    if(action!=='browser.controls'){
      cmd.controlId='c4';cmd.pageToken=token;
      if(action==='browser.fill')cmd.value='test value';
    }
    assert.deepEqual(parseCommand(formatCommand(cmd)),cmd);
    assert.throws(()=>parseCommand(formatCommand({...cmd,site:undefined})));
    assert.throws(()=>parseCommand(formatCommand({...cmd,site:'https://example.com/?a=1'})));
    assert.throws(()=>parseCommand(formatCommand({...cmd,selector:'.delete-all'})),/UNKNOWN_FIELD/);
    if(action==='browser.fill'){
      assert.throws(()=>parseCommand(formatCommand({...cmd,value:'a'.repeat(161)})),/BAD_FILL_VALUE/);
    }
    if(action==='browser.click'){
      assert.throws(()=>parseCommand(formatCommand({...cmd,controlId:'c50'})),/BAD_CONTROL_ID/);
      assert.throws(()=>parseCommand(formatCommand({...cmd,pageToken:'forged'})),/BAD_PAGE_TOKEN/);
      assert.throws(()=>parseCommand(formatCommand({...cmd,value:'secret'})),/VALUE_NOT_APPLICABLE/);
    }
  }
});

test('browser control sanitization returns only brief labels and no form values',()=>{
  const result=sanitizeBrowserControlResult({
    browser:'chrome',status:'ok',url:site+'Default-Security.aspx?secret=abc',
    pageToken:token,controls:[
      {id:'c0',kind:'link',label:'Phát triển sản phẩm'},
      {id:'c1',kind:'field',label:'Nhập email test@example.com'},
      {id:'c2',kind:'gridinfo',label:'Grid grid_ds_yeucaucapnhat: 10 rows, 0 selected, multiselect no'},
      {id:'c3',kind:'gridrow',label:'Grid grid_ds_yeucaucapnhat row 1'},
      {id:'c4',kind:'gridcheck',label:'Grid grid_ds_hosochungtu checkbox row 1 [unchecked]'},
      {id:'c52',kind:'field',label:'Unsafe'},
    ],
    cookie:'TOKEN',values:['PRIVATE']
  },config,command('browser.controls'));
  assert.equal(result.status,'ok');
  assert.equal(result.result.controls.length,5);
  assert.equal(result.result.controls[2].kind,'gridinfo');
  assert.equal(result.result.controls[3].kind,'gridrow');
  assert.equal(result.result.controls[4].kind,'gridcheck');
  assert.equal(result.result.path,'/ancotrading/Default-Security.aspx');
  assert.equal(result.result.controls[1].label,'Nhập email [email]');
  assert.ok(!JSON.stringify(result).includes('TOKEN'));
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.ok(!JSON.stringify(result).includes('secret=abc'));
  const blocked=sanitizeBrowserControlResult({
    status:'ok',browser:'chrome',url:'http://localhost/anco1/',pageToken:token,controls:[]
  },config,command('browser.controls'));
  assert.equal(blocked.status,'denied');
  const filled=sanitizeBrowserControlResult({
    status:'ok',code:'FIELD_FILLED',browser:'chrome',url:site+'index.aspx',
    controlId:'c1',value:'private string'
  },config,{...command('browser.fill'),controlId:'c1',pageToken:token,value:'private string'});
  assert.equal(filled.status,'ok');
  assert.ok(!JSON.stringify(filled).includes('private string'));
});

test('AncoTrading print menu and print choices survive sanitizer only in the scoped local site',()=>{
  const raw={
    browser:'chrome',status:'ok',url:site+'Default-Security.aspx',
    pageToken:token,controls:[
      {id:'c0',kind:'printmenu',label:'Trích Xuất Dữ Liệu (grid_ds_ctxkNV)'},
      {id:'c1',kind:'printchoice',label:'In Danh Mục Khai Hải Quan (Mẫu 2)'},
      {id:'c2',kind:'printmenu',label:'Trích Xuất Dữ Liệu (grid_private)'},
      {id:'c3',kind:'printchoice',label:'Private'}
    ]
  };
  const result=sanitizeBrowserControlResult(raw,config,command('browser.controls'));
  assert.equal(result.status,'ok');
  assert.deepEqual(result.result.controls.map(x=>[x.id,x.kind,x.label]),[
    ['c0','printmenu','Trích Xuất Dữ Liệu (grid_ds_ctxkNV)'],
    ['c1','printchoice','In Danh Mục Khai Hải Quan (Mẫu 2)']
  ]);
  const cfg={...config,browserBridge:{...config.browserBridge,deniedSites:[]}};
  const other=sanitizeBrowserControlResult({...raw,url:'http://localhost/other/'},cfg,{...command('browser.controls'),site:'http://localhost/other/'});
  assert.equal(other.result.controls.length,0);
});

test('relay rejects older extensions and runs one verified control job without arbitrary scripts',async t=>{
  const relay=new ActiveTabRelay(config,{port:0});
  await relay.start();
  t.after(()=>relay.close());
  let response=await fetch('http://127.0.0.1:'+relay.port+'/v1/connect',{
    headers:{'Origin':EXTENSION_ORIGIN,'X-WAB-Client':'v1'}
  });
  const {token:secret}=await response.json();
  const cmd=command('browser.controls');
  assert.equal((await execute(cmd,config,{activeTabRelay:relay})).result.code,
    'BROWSER_EXTENSION_RELOAD_REQUIRED');
  response=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{
    headers:headers(secret)
  });
  const idle=await response.json();
  assert.equal(idle.job,null);
  assert.equal(relay.getStatus().result.browserControlsSupported,true);
  const wait=execute(cmd,config,{activeTabRelay:relay});
  response=await fetch('http://127.0.0.1:'+relay.port+'/v1/poll',{
    headers:headers(secret)
  });
  const {job}=await response.json();
  assert.equal(job.kind,'controls');
  assert.equal(job.targetSite,site);
  assert.ok(!Object.hasOwn(job,'value'));
  response=await fetch('http://127.0.0.1:'+relay.port+'/v1/result',{
    method:'POST',
    headers:{...headers(secret),'Content-Type':'application/json'},
    body:JSON.stringify({id:job.id,data:{
      browser:'chrome',status:'ok',url:site+'Default-Security.aspx',
      pageToken:token,controls:[{id:'c0',kind:'link',label:'Trang chủ'}]
    }})
  });
  assert.equal(response.status,200);
  assert.equal((await wait).result.controls[0].label,'Trang chủ');
});

test('extension operates only on stable snapshot control IDs, never arbitrary JS',async()=>{
  const js=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  assert.doesNotThrow(()=>new Script(js));
  assert.match(js,/async function operateControls/);
  assert.match(js,/PAGE_CHANGED/);
  assert.match(js,/SENSITIVE_FIELD/);
  assert.match(js,/ACTION_BLOCKED/);
  assert.match(js,/pageToken/);
  assert.match(js,/controlId/);
  assert.match(js,/matchesTarget/);
  assert.match(js,/table\.ui-jqgrid-btable/);
  assert.match(js,/tr\.jqgrow/);
  assert.match(js,/world:'ISOLATED'/);
  assert.doesNotMatch(js,/eval\(|new Function\(|executeScript\(\{[^}]*code:/);
});

test('pager metadata is restricted to reviewed Anco1 grids and numeric labels',()=>{
  const local='http://localhost/anco1/';
  const cfg={...config,browserBridge:{...config.browserBridge,deniedSites:[]}};
  const raw={browser:'chrome',status:'ok',url:local+'MainPage.aspx',pageToken:token,controls:[
    {id:'c0',kind:'gridpage',label:'gridMD_00_DVTJQGS page 1/2'},
    {id:'c1',kind:'gridpager',label:'gridMD_00_DVTJQGS next 1/2'},
    {id:'c2',kind:'gridpager',label:'gridMD_00_OTHER next 1/2'},
    {id:'c3',kind:'gridpage',label:'gridMD_00_DVTJQGS page PRIVATE/2'},
    {id:'c4',kind:'gridpager',label:'gridMD_00_DVTJQGS delete 1/2'}
  ]};
  const r=sanitizeBrowserControlResult(raw,cfg,{...command('browser.controls'),site:local});
  assert.equal(r.status,'ok');
  assert.deepEqual(r.result.controls.map(x=>x.id),['c0','c1']);
  const other=sanitizeBrowserControlResult({...raw,url:site+'Default-Security.aspx'},cfg,command('browser.controls'));
  assert.equal(other.result.controls.length,0);
});

test('unit read is explicit, scoped to localhost Anco1, and exports only validated dictionary fields',()=>{
  const local='http://localhost/anco1/';
  const cmd={...command('browser.unit.read'),site:local,controlId:'c1',pageToken:token};
  assert.deepEqual(parseCommand(formatCommand(cmd)),cmd);
  assert.throws(()=>parseCommand(formatCommand({...cmd,site})),/BAD_TARGET_SITE/);
  assert.throws(()=>parseCommand(formatCommand({...cmd,controlId:undefined})));
  assert.throws(()=>parseCommand(formatCommand({...cmd,selector:'td'})),/UNKNOWN_FIELD/);
  const cfg={...config,browserBridge:{...config.browserBridge,deniedSites:[]}};
  const raw={browser:'chrome',status:'ok',url:local+'MainPage.aspx',code:'UNIT_ROW_READ',
    controlId:'c1',unit:{code:'PCS',name:'Cái',private:'PRIVATE'},private:'PRIVATE'};
  const result=sanitizeBrowserControlResult(raw,cfg,cmd);
  assert.equal(result.status,'ok');
  assert.deepEqual(result.result.unit,{code:'PCS',name:'Cái'});
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.equal(sanitizeBrowserControlResult({...raw,unit:{code:'PCS',name:'a@b.com'}},cfg,cmd).status,'error');
});

test('generic grid commands require scoped explicit columns, token and bounded rows',()=>{
  const local='http://localhost/anco1/';
  const schema={...command('browser.grid.schema'),site:local,controlId:'c2',pageToken:token};
  const read={...schema,action:'browser.grid.read',gridToken:token,columns:['ma_hang','sl'],rowMode:'range',rowStart:1,rowCount:24};
  assert.deepEqual(parseCommand(formatCommand(schema)),schema);
  assert.deepEqual(parseCommand(formatCommand(read)),read);
  assert.throws(()=>parseCommand(formatCommand({...read,rowCount:25})),/BAD_GRID_RANGE/);
  assert.throws(()=>parseCommand(formatCommand({...read,columns:['ma_hang','ma_hang']})),/BAD_GRID_COLUMNS/);
  const otherProject={...read,site};
  assert.deepEqual(parseCommand(formatCommand(otherProject)),otherProject);
  assert.throws(()=>parseCommand(formatCommand({...schema,columns:['ma_hang']})),/GRID_FIELDS_NOT_APPLICABLE/);
  assert.throws(()=>parseCommand(formatCommand({...read,rowMode:'selected'})),/BAD_GRID_RANGE/);
  const selected={...read,rowMode:'selected'};delete selected.rowStart;delete selected.rowCount;
  assert.deepEqual(parseCommand(formatCommand(selected)),selected);
  const cfg={...config,browserBridge:{...config.browserBridge,deniedSites:[]}};
  const base={browser:'chrome',status:'ok',url:local+'MainPage.aspx',controlId:'c2',gridId:'gridMD_01_GENERIC',gridToken:token};
  const rawSchema={...base,code:'GRID_SCHEMA',rowCount:50,selectedCount:1,selectedRows:[2],
    columns:[{key:'ma_hang',title:'Mã hàng',readable:true},{key:'customer_email',title:'Email',readable:true}]};
  const clean=sanitizeBrowserControlResult(rawSchema,cfg,schema);
  assert.equal(clean.status,'ok');
  assert.equal(clean.result.columns[1].readable,false);
  const cmd={...read,rowCount:1};
  const raw={...base,code:'GRID_READ',columns:[{key:'ma_hang',title:'Mã hàng',readable:true},{key:'sl',title:'Số lượng',readable:true}],
    rows:[{position:1,values:[{state:'ok',value:'SP-123'},{state:'ok',value:'mail@example.com'}]}]};
  const result=sanitizeBrowserControlResult(raw,cfg,cmd);
  assert.equal(result.status,'ok');
  assert.deepEqual(result.result.rows[0].values,[{state:'ok',value:'SP-123'},{state:'redacted'}]);
  assert.equal(sanitizeBrowserControlResult({...raw,columns:[{key:'ma_hang',title:'Khách hàng',readable:true},raw.columns[1]]},cfg,cmd).status,'error');
  assert.equal(sanitizeBrowserControlResult({...raw,gridToken:'b'.repeat(24)},cfg,cmd).status,'error');
  assert.equal(sanitizeBrowserControlResult({...raw,rows:[{position:2,values:raw.rows[0].values}]},cfg,cmd).status,'error');
});
