import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseCommand,formatCommand} from '../src/protocol.mjs';
import {sanitizeBrowserControlResult} from '../src/browser-control-policy.mjs';
import {validateConfig} from '../src/config.mjs';

const site='http://localhost/anhiepluc/';
const config=validateConfig({repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
  authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
  browser:{enabled:false,apps:{}},desktop:{enabled:true,deniedProcesses:[]},
  browserBridge:{enabled:true,port:17761,deniedSites:[]}});
const envelope=(action,override={})=>({id:'ahl-schema-test-001',sessionId:'ahl-readonly',
  expiresAt:new Date(Date.now()+60000).toISOString(),action,site,
  controlId:'c39',pageToken:'a'.repeat(24),...override});
const raw={status:'ok',browser:'chrome',url:'http://localhost/anhiepluc/MainPage.aspx',
  code:'GRID_SCHEMA',controlId:'c39',gridId:'gridMD_01_DDSDHJQGS',
  gridToken:'b'.repeat(24),columns:[
    {key:'giadoichieu',title:'Giá AHL',readable:true},
    {key:'gianhap',title:'Giá ANCO',readable:true}
  ],rowCount:23,selectedCount:1,selectedRows:[4]};
test('AHL order grid schema command accepted but all AHL grid reads blocked',()=>{
  assert.equal(parseCommand(formatCommand(envelope('browser.grid.schema'))).site,site);
  assert.throws(()=>parseCommand(formatCommand(envelope('browser.grid.read',{
    gridToken:'b'.repeat(24),columns:['gianhap'],rowMode:'range',rowStart:1,rowCount:1
  }))),/BAD_TARGET_SITE/);
  assert.throws(()=>parseCommand(formatCommand(envelope('browser.unit.read'))),/BAD_TARGET_SITE/);
  assert.throws(()=>parseCommand(formatCommand(envelope('browser.grid.schema',{
    site:'http://localhost/ancotrading/'
  }))),/BAD_TARGET_SITE/);
});
test('AHL only exposes metadata for two reviewed order grids and refuses rows',()=>{
  const cmd=envelope('browser.grid.schema');
  const ok=sanitizeBrowserControlResult(raw,config,cmd);
  assert.equal(ok.status,'ok');
  assert.equal(ok.result.gridId,'gridMD_01_DDSDHJQGS');
  assert.equal(ok.result.columns[0].title,'Giá AHL');
  assert.equal(ok.result.columns[1].title,'Giá ANCO');
  assert.equal(ok.result.rows,undefined);
  const other=sanitizeBrowserControlResult({...raw,gridId:'gridMD_00_KhachHang'},config,cmd);
  assert.equal(other.status,'error');
  assert.equal(sanitizeBrowserControlResult({...raw,gridId:'gridMD_00_DSDHJQGS'},config,cmd).status,'ok');
  assert.equal(sanitizeBrowserControlResult({...raw,url:'http://localhost/anco1/MainPage.aspx'},config,cmd).status,'denied');
  assert.equal(sanitizeBrowserControlResult({...raw,code:'GRID_READ'},config,cmd).status,'error');
});
test('extension restricts AHL metadata to order grids and no row extraction',async()=>{
  const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  const fragment=source.slice(source.indexOf("if(task.kind==='grid.schema'||task.kind==='grid.read')"),source.indexOf("if(task.kind==='unit.read')"));
  assert.match(fragment,/task.kind==='grid.schema'/);
  assert.match(fragment,/gridMD_01_DDSDHJQGS/);
  assert.match(fragment,/location.pathname.toLowerCase\(\)==='\/anhiepluc\/mainpage.aspx'/);
  assert.match(fragment,/\(!anco1Scope\(\)&&!ahlOrderSchema\)/);
});
