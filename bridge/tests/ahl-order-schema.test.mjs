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

test('generic grid schema and bounded reads are accepted on any valid project site',()=>{
  const schema=envelope('browser.grid.schema');
  assert.equal(parseCommand(formatCommand(schema)).site,site);
  const read=envelope('browser.grid.read',{
    gridToken:'b'.repeat(24),columns:['gianhap'],rowMode:'range',rowStart:1,rowCount:1
  });
  assert.deepEqual(parseCommand(formatCommand(read)),read);
  const other={...schema,site:'https://example.com/project/'};
  assert.deepEqual(parseCommand(formatCommand(other)),other);
  assert.throws(()=>parseCommand(formatCommand({...schema,site:'https://example.com/project/?x=1'})),/BAD_SITE_PATTERN|BAD_TARGET_SITE/);
  assert.throws(()=>parseCommand(formatCommand(envelope('browser.unit.read'))),/BAD_TARGET_SITE/);
});

test('generic sanitizer accepts matching pinned-site grid metadata and keeps field protections',()=>{
  const cmd=envelope('browser.grid.schema');
  const ok=sanitizeBrowserControlResult(raw,config,cmd);
  assert.equal(ok.status,'ok');
  assert.equal(ok.result.gridId,'gridMD_01_DDSDHJQGS');
  assert.equal(ok.result.columns[0].title,'Giá AHL');
  assert.equal(ok.result.columns[1].title,'Giá ANCO');
  assert.equal(ok.result.rows,undefined);
  const other=sanitizeBrowserControlResult({...raw,gridId:'gridMD_00_KhachHang'},config,cmd);
  assert.equal(other.status,'ok');
  assert.equal(sanitizeBrowserControlResult({...raw,url:'http://localhost/anco1/MainPage.aspx'},config,cmd).status,'denied');

  const readCmd=envelope('browser.grid.read',{
    gridToken:'b'.repeat(24),columns:['gianhap'],rowMode:'range',rowStart:1,rowCount:1
  });
  const readRaw={...raw,code:'GRID_READ',columns:[{key:'gianhap',title:'Giá ANCO',readable:true}],
    rows:[{position:1,values:[{state:'ok',value:'123.45'}]}]};
  assert.equal(sanitizeBrowserControlResult(readRaw,config,readCmd).status,'ok');
  const protectedRaw={...readRaw,columns:[{key:'email',title:'Email',readable:true}]};
  const protectedCmd={...readCmd,columns:['email']};
  assert.equal(sanitizeBrowserControlResult(protectedRaw,config,protectedCmd).status,'error');
});

test('extension grid inspection is project-agnostic and still structure-bound',async()=>{
  const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  const fragment=source.slice(source.indexOf("if(task.kind==='grid.schema'||task.kind==='grid.read')"),source.indexOf("if(task.kind==='unit.read')"));
  assert.match(fragment,/project-agnostic/i);
  assert.doesNotMatch(fragment,/ahlOrderSchema/);
  assert.match(fragment,/table\.ui-jqgrid-btable/);
  assert.match(fragment,/GRID_STRUCTURE/);
});
