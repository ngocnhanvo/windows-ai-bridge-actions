import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatCommand, parseCommand, parseResult } from '../src/protocol.mjs';
import { validateConfig } from '../src/config.mjs';
import { execute, processOnce } from '../src/engine.mjs';
import { reportUpdateStatus, sanitizeUpdateStatus } from '../src/update-status.mjs';

const now = () => new Date(Date.now() + 120000).toISOString();
const cmd = () => ({
  id:'update-20261202-0001', action:'agent.update',
  sessionId:'supervisor-smoke', expiresAt:now()
});
const config = validateConfig({
  repo:'ngocnhanvo/windows-ai-bridge', issueNumber:1,
  authorizedAuthors:['ngocnhanvo'], pollIntervalMs:20000,
  browser:{enabled:false,apps:{}}
});

test('self-update is a fixed no-argument action; no arbitrary command, branch or URL', () => {
  const input = cmd();
  assert.deepEqual(parseCommand(formatCommand(input)), input);
  for (const key of ['command','branch','url','path','appId','pageId']) {
    assert.throws(() => parseCommand(formatCommand({...input,[key]:'main'})), /UNKNOWN_FIELD|APP_NOT_APPLICABLE/);
  }
});

test('self-update is on after supervised upgrade, can be disabled in local config', async () => {
  assert.equal(config.updates.enabled, true);
  const ok = await execute(cmd(), config);
  assert.equal(ok.status,'ok');
  assert.equal(ok.result.code,'UPDATE_QUEUED');
  const disabled = validateConfig({...config,updates:{enabled:false}});
  assert.equal((await execute(cmd(),disabled)).result.code,'UPDATES_DISABLED');
  assert.throws(() => validateConfig({...config,updates:{enabled:'false'}}),/BAD_UPDATES_CONFIG/);
  const status = await execute({...cmd(), action:'agent.status'},config);
  assert.equal(status.status,'ok');
  assert.equal(status.result.selfUpdateEnabled,true);
});

test('only trusted unexpired command queues a supervisor restart after acknowledgment', async () => {
  const dir = await mkdtemp(join(tmpdir(),'wab-update-'));
  const posted = [];
  const command = cmd();
  const comments = [
    {id:101,user:{login:'stranger'},body:formatCommand(cmd())},
    {id:102,user:{login:'ngocnhanvo'},body:formatCommand(command)}
  ];
  const channel = {listComments:async()=>comments,postComment:async b=>{posted.push(b); return 900}};
  try {
    const first = await processOnce({channel,config,directory:dir});
    assert.equal(first.handled,1);
    assert.equal(first.updateRequested,true);
    const response=parseResult(posted[0]);
    assert.equal(response.replyTo,102);
    assert.equal(response.result.code,'UPDATE_QUEUED');
    const replay = await processOnce({channel,config,directory:dir});
    assert.equal(replay.updateRequested,false);
    assert.equal(posted.length,1);
  } finally {await rm(dir,{recursive:true,force:true})}
});

test('four queued update commands enter safe pause without killing Agent or replaying updates',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'wab-update-storm-'));
  const comments=Array.from({length:4},(_,i)=>({
    id:201+i,user:{login:'ngocnhanvo'},
    body:formatCommand({...cmd(),id:'update-storm-'+i})
  }));
  comments.push({id:205,user:{login:'ngocnhanvo'},
    body:formatCommand({...cmd(),id:'ping-after-pause',action:'ping'})});
  const posted=[];
  const channel={listComments:async()=>comments,postComment:async body=>{posted.push(parseResult(body));return 800+posted.length}};
  const previous=process.env.WAB_UPDATE_PAUSED;
  try{
    for(let n=0;n<3;n++){
      const reply=await processOnce({channel,config,directory:dir});
      assert.equal(reply.updateRequested,true);
      assert.equal(posted[n].result.code,'UPDATE_QUEUED');
    }
    // The supervised PowerShell launcher enters this mode rather than
    // throwing Too many self-update restarts and taking the bridge offline.
    process.env.WAB_UPDATE_PAUSED='1';
    const fourth=await processOnce({channel,config,directory:dir});
    assert.equal(fourth.updateRequested,false);
    assert.equal(fourth.handled,2);
    assert.equal(posted[3].result.code,'UPDATES_PAUSED');
    assert.equal(posted[3].status,'denied');
    assert.equal(posted[4].result.message,'pong');
    const next=await processOnce({channel,config,directory:dir});
    assert.equal(next.updateRequested,false);
    assert.equal(posted.length,5);
    const status=await execute({...cmd(),action:'agent.status'},config);
    assert.equal(status.result.selfUpdateEnabled,false);
    assert.equal(status.result.selfUpdatePaused,true);
  }finally{
    if(previous===undefined)delete process.env.WAB_UPDATE_PAUSED;
    else process.env.WAB_UPDATE_PAUSED=previous;
    await rm(dir,{recursive:true,force:true});
  }
});

test('status reporter only publishes whitelisted codes and hashes, then removes file', async () => {
  const dir=await mkdtemp(join(tmpdir(),'wab-status-'));
  const name=join(dir,'pending-update-report.json');
  const comments=[];
  const channel={postComment:async s=>{comments.push(s);return 100}};
  try {
    const sha='f'.repeat(40);
    await writeFile(name,JSON.stringify({code:'UPDATED',commit:sha,token:'private-token',path:'C:\\Secret'}));
    assert.equal(await reportUpdateStatus(channel,dir),true);
    assert.deepEqual(comments,['WAB_UPDATE_V1\n'+JSON.stringify({code:'UPDATED',commit:sha})]);
    assert.rejects(readFile(name,'utf8'),/ENOENT/);
    assert.equal(await reportUpdateStatus(channel,dir),false);
    assert.throws(()=>sanitizeUpdateStatus({code:'ARBITRARY'}),/INVALID_UPDATE_STATUS/);
    assert.deepEqual(sanitizeUpdateStatus({code:'FAILED',commit:'not-a-hash'}),{code:'FAILED',commit:null});
  } finally {await rm(dir,{recursive:true,force:true})}
});
