import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCommand,formatCommand} from '../src/protocol.mjs';
import {localTransferGuard} from '../src/anco1-transfer.mjs';
import {sanitizeBrowserControlResult} from '../src/browser-control-policy.mjs';
const site='http://localhost/anco1/';
const base={id:'transfer-test-001',sessionId:'transfer-test',expiresAt:'2026-12-03T00:00:00Z',site,documentNumber:'PVC/00001/26'};
const controls={controlId:'c0',pageToken:'a'.repeat(24)};
test('transfer actions require exact owner-authorized localhost site and voucher; no DB input',()=>{
  for(const stage of ['status','confirm','prepare','effect']){
    const action='browser.anco1.transfer.'+stage;
    const cmd={...base,action,...(stage==='status'?{}:controls)};
    assert.equal(parseCommand(formatCommand(cmd)).action,action);
    assert.deepEqual(localTransferGuard(cmd),{localTest:true});
    for(const bad of [{site:'https://example.com/anco1/'},{documentNumber:'all'},{value:'99'},{transferGuard:{}}])
      assert.throws(()=>parseCommand(formatCommand({...cmd,...bad})));
    if(stage!=='status')assert.throws(()=>parseCommand(formatCommand({...base,action})));
    assert.equal(localTransferGuard({...cmd,site:'http://localhost/other/'}),null);
    assert.equal(localTransferGuard({...cmd,documentNumber:'all'}),null);
  }
});
test('status returns only bounded UI aggregates, not IDs or secrets',()=>{
  const config={desktop:{deniedProcesses:[]},browserBridge:{deniedSites:[]}};
  const cmd={...base,action:'browser.anco1.transfer.status'};
  const raw={browser:'chrome',url:site+'MainPage.aspx',status:'ok',code:'TRANSFER_UI_STATUS',module:'transfer',state:'HIEULUC',rowCount:2,totalRequested:5,totalActual:1,private:'secret'};
  const result=sanitizeBrowserControlResult(raw,config,cmd);
  assert.equal(result.status,'ok');
  assert.equal(result.result.totalActual,1);
  assert.equal(result.result.source,'local-ui');
  assert.equal(result.result.private,undefined);
  for(const bad of [{state:'UNKNOWN'},{totalActual:9},{rowCount:0},{module:'other'},{url:'http://example.com/anco1/MainPage.aspx'}])
    assert.notEqual(sanitizeBrowserControlResult({...raw,...bad},config,cmd).status,'ok');
});

test('extension dispatches every scoped transfer job to the UI control handler',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  const start=source.indexOf("const data=job.kind==='bind'");
  const end=source.indexOf("await api('/v1/result'",start);
  assert.ok(start>=0 && end>start,'the complete multi-line dispatch must exist');
  const dispatch=source.slice(start,end);
  for(const stage of ['status','confirm','prepare','effect'])
    assert.ok(dispatch.includes("'anco1.transfer."+stage+"'"));
});
