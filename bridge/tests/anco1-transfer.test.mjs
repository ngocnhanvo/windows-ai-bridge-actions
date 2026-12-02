import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCommand,formatCommand} from '../src/protocol.mjs';
import {validateTransferProbe,transferStageAllowed,inspectTestTransfer} from '../src/anco1-transfer.mjs';
const base={id:'transfer-test-001',sessionId:'transfer-test',expiresAt:'2026-12-03T00:00:00Z',site:'http://localhost/anco1/',documentNumber:'PVC/00001/26'};
const controls={controlId:'c0',pageToken:'a'.repeat(24)};
test('transfer commands require exact local site, voucher and fresh control snapshot for mutations',()=>{
  for(const stage of ['status','confirm','prepare','effect']){
    const action='browser.anco1.transfer.'+stage;
    const cmd={...base,action,...(stage==='status'?{}:controls)};
    assert.equal(parseCommand(formatCommand(cmd)).action,action);
    for(const bad of [{site:'https://example.com/anco1/'},{documentNumber:'all'},{value:'99'},{transferGuard:{}}])
      assert.throws(()=>parseCommand(formatCommand({...cmd,...bad})));
    if(stage!=='status')assert.throws(()=>parseCommand(formatCommand({...base,action})));
  }
});
const raw={status:'ok',code:'TEST_TRANSFER_VERIFIED',masterId:'master-1',state:'SOANTHAO',rows:[{id:'row-1',requested:5,actual:0}]};
test('probe result separates aggregate status from local guard; blocks wrong stages and invalid quantities',()=>{
  const p=validateTransferProbe(raw);
  assert.equal(p.result.totalRequested,5);
  assert.equal(p.result.masterId,undefined);
  assert.equal(p.result.rows,undefined);
  assert.equal(transferStageAllowed('browser.anco1.transfer.confirm',p),true);
  assert.equal(transferStageAllowed('browser.anco1.transfer.effect',p),false);
  const confirmed=validateTransferProbe({...raw,state:'DANHAN'});
  assert.equal(transferStageAllowed('browser.anco1.transfer.prepare',confirmed),true);
  assert.equal(transferStageAllowed('browser.anco1.transfer.effect',confirmed),true);
  assert.equal(transferStageAllowed('browser.anco1.transfer.effect',validateTransferProbe({...raw,state:'DANHAN',rows:[{id:'row-1',requested:5,actual:1}]})),false);
  for(const rows of [[],[...raw.rows,...raw.rows],[{id:'row-1',requested:-1,actual:0}]]){
    assert.notEqual(validateTransferProbe({...raw,rows}).status,'ok');
  }
});
test('helper is fixed-purpose, no credentials/IDs in public result, fails closed on non-Windows or bad input',async()=>{
  const fake=(exe,args,opts,cb)=>{
    assert.equal(exe,'powershell.exe');
    assert.deepEqual(args.slice(-2),['-DocumentNumber',base.documentNumber]);
    assert.ok(args[3].endsWith('Inspect-Anco1TestTransfer.ps1'));
    cb(null,JSON.stringify(raw));
  };
  assert.equal((await inspectTestTransfer(base.documentNumber,fake,'win32')).status,'ok');
  assert.equal((await inspectTestTransfer(base.documentNumber,fake,'linux')).result.code,'WINDOWS_ONLY');
  assert.equal((await inspectTestTransfer('anything',fake,'win32')).status,'denied');
});

test('HTTP.sys read-only owner classification is never treated as an authorized transfer',()=>{
  const diagnostics=['LOCAL_HTTP_SYS_QUEUE_UNAVAILABLE','LOCAL_HTTP_SYS_QUEUE_UNVERIFIED',
    'LOCAL_HTTP_SYS_QUEUE_AMBIGUOUS','LOCAL_HTTP_SYS_IIS_EXPRESS_CANDIDATE',
    'LOCAL_HTTP_SYS_IIS_WORKER_CANDIDATE','LOCAL_HTTP_SYS_OTHER_CANDIDATE'];
  for(const code of diagnostics){
    const result=validateTransferProbe({status:'unavailable',code});
    assert.equal(result.status,'unavailable');
    assert.equal(result.result.code,code);
    assert.equal(transferStageAllowed('browser.anco1.transfer.confirm',result),false);
  }
});
