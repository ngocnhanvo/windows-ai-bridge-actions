import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCommand, formatCommand, checkFresh, parseResult } from '../src/protocol.mjs';
import { validateConfig } from '../src/config.mjs';
import { processOnce, processActionsOnce, execute } from '../src/engine.mjs';
import { readState } from '../src/state.mjs';
import { GitHubChannel } from '../src/github.mjs';
import { GitHubActionsChannel } from '../src/github-actions.mjs';

const fresh = () => new Date(Date.now() + 120000).toISOString();
const cmd = (id, action = 'ping') => ({ id, action, sessionId: 'session-123', expiresAt: fresh() });
const config = validateConfig({
  repo: 'ngocnhanvo/windows-ai-bridge', issueNumber: 1,
  authorizedAuthors: ['ngocnhanvo'], pollIntervalMs: 20000,
  browser: { enabled: false, apps: {} }
});

test('strict protocol accepts only known actions and whitelisted fields', () => {
  const command = cmd('ping-1234');
  assert.deepEqual(parseCommand(formatCommand(command)), command);
  assert.throws(() => parseCommand(formatCommand({ ...cmd('ping-1234'), action: 'shell.exec' })), /ACTION_NOT_ALLOWED/);
  assert.throws(() => parseCommand(formatCommand({ ...cmd('ping-1234'), command: 'whoami' })), /UNKNOWN_FIELD/);
  assert.throws(() => parseCommand(formatCommand({ ...cmd('ping-1234'), appId: 'excel' })), /APP_NOT_APPLICABLE/);
  assert.equal(parseCommand('Free text is not a command'), null);
});

test('agent relay restart is fixed-purpose and uses only the injected relay callback', async () => {
  const command = cmd('relay-restart1', 'agent.relay.restart');
  assert.deepEqual(parseCommand(formatCommand(command)), command);
  assert.throws(() => parseCommand(formatCommand({ ...command, processName: 'node' })), /PROCESS_NOT_APPLICABLE/);
  assert.throws(() => parseCommand(formatCommand({ ...command, value: 'schtasks' })), /VALUE_NOT_APPLICABLE/);

  const disabled = validateConfig({ ...config, browserBridge: { enabled: false } });
  assert.deepEqual(await execute(command, disabled, { restartRelay: async () => { throw Error('must not run'); } }),
    { status: 'denied', result: { code: 'BROWSER_BRIDGE_DISABLED' } });

  assert.deepEqual(await execute(command, config),
    { status: 'unavailable', result: { code: 'BROWSER_RELAY_RESTART_UNAVAILABLE' } });

  let calls = 0;
  const restarted = await execute(command, config, { restartRelay: async () => {
    calls++;
    return { status: 'ok', result: { code: 'BROWSER_RELAY_RESTARTED', host: '127.0.0.1', port: 17761 } };
  } });
  assert.equal(calls, 1);
  assert.deepEqual(restarted,
    { status: 'ok', result: { code: 'BROWSER_RELAY_RESTARTED', host: '127.0.0.1', port: 17761 } });
});

test('fixed AncoTrading export actions are strictly scoped', () => {
  const open={...cmd('anco-export-open1','browser.ancotrading.export.open'),site:'http://localhost/ancotrading/'};
  assert.deepEqual(parseCommand(formatCommand(open)),open);
  assert.throws(()=>parseCommand(formatCommand({...open,site:'http://localhost/anco1/'})),/BAD_TARGET_SITE/);
  assert.throws(()=>parseCommand(formatCommand({...open,value:'selector'})),/VALUE_NOT_APPLICABLE/);
  const excel=cmd('anco-export-excel1','desktop.excel.open.latest-ancotrading-export');
  assert.deepEqual(parseCommand(formatCommand(excel)),excel);
  assert.throws(()=>parseCommand(formatCommand({...excel,workbookName:'x.xls'})),/EXCEL_TARGET_NOT_APPLICABLE/);
});

test('expiry and 15 minute maximum lifespan are enforced', () => {
  assert.equal(checkFresh({ expiresAt: new Date(Date.now()-1000).toISOString() }), 'EXPIRED');
  assert.equal(checkFresh({ expiresAt: new Date(Date.now()+3600000).toISOString() }), 'TTL_TOO_LONG');
  assert.equal(checkFresh(cmd('ping-1234')), null);
});

test('configuration denies invalid scopes', () => {
  assert.throws(() => validateConfig({ ...config, authorizedAuthors: [] }), /BAD_AUTHORS/);
  assert.throws(() => validateConfig({ ...config, pollIntervalMs: 100 }), /BAD_POLL_INTERVAL/);
  assert.throws(() => validateConfig({ ...config, browser: { enabled: true, apps: { unsafe: {
    startUrl: 'https://internal.example/', allowedOrigins: ['https://other.example']
  } } } }), /START_URL_NOT_ALLOWLISTED/);
});

test('untrusted users cannot submit commands; valid ping replies once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wab-'));
  const posted = [];
  const comments = [
    { id: 1, user: { login: 'attacker' }, body: formatCommand(cmd('ping-evil1')) },
    { id: 2, user: { login: 'ngocnhanvo' }, body: formatCommand(cmd('ping-good1')) }
  ];
  const channel = { listComments: async () => comments, postComment: async b => { posted.push(b); return 300; } };
  try {
    assert.equal((await processOnce({ channel, config, directory: dir })).handled, 1);
    assert.equal(posted.length, 1);
    const outcome = parseResult(posted[0]);
    assert.equal(outcome.id, 'ping-good1');
    assert.equal(outcome.result.message, 'pong');
    assert.equal((await processOnce({ channel, config, directory: dir })).handled, 0);
    assert.equal(posted.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('issue command result replaces the exact command comment so callers can poll by comment id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wab-inplace-'));
  const replacements = [];
  const posted = [];
  const comment = { id: 55, user: { login: 'ngocnhanvo' }, body: formatCommand(cmd('ping-inplace1')) };
  const channel = {
    listComments: async () => [comment],
    replaceComment: async (id, body) => { replacements.push({id,body}); return id; },
    postComment: async body => { posted.push(body); return 99; }
  };
  try {
    const result = await processOnce({ channel, config, directory: dir });
    assert.equal(result.handled,1);
    assert.equal(replacements.length,1);
    assert.equal(replacements[0].id,55);
    assert.equal(posted.length,0);
    const parsed=parseResult(replacements[0].body);
    assert.equal(parsed.id,'ping-inplace1');
    assert.equal(parsed.replyTo,55);
    assert.equal(parsed.result.message,'pong');
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('in-place result failure falls back to a separate result comment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wab-inplace-fallback-'));
  const posted = [];
  const comment = { id: 56, user: { login: 'ngocnhanvo' }, body: formatCommand(cmd('ping-inplace2')) };
  const channel = {
    listComments: async () => [comment],
    replaceComment: async () => { throw Error('GITHUB_HTTP_403'); },
    postComment: async body => { posted.push(body); return 100; }
  };
  try {
    const result=await processOnce({channel,config,directory:dir});
    assert.equal(result.handled,1);
    assert.equal(posted.length,1);
    assert.equal(parseResult(posted[0]).id,'ping-inplace2');
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('executing journal entry after crash is never blindly replayed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wab-'));
  const posted = [];
  const comment = { id: 7, user: { login: 'ngocnhanvo' }, body: formatCommand(cmd('ping-restart')) };
  const channel = { listComments: async () => [comment], postComment: async b => { posted.push(b); return 101; } };
  try {
    await writeFile(join(dir, 'journal.json'), JSON.stringify({version: 1, commands: {7: {phase: 'executing', id: 'ping-restart'}}}));
    const result = await processOnce({ channel, config, directory: dir });
    assert.equal(result.handled, 1);
    assert.equal(parseResult(posted[0]).result.code, 'UNCERTAIN_AFTER_RESTART_NOT_REPLAYED');
    assert.equal((await readState(dir)).commands[7].phase, 'done');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('local STOP file prevents processing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wab-'));
  try {
    await writeFile(join(dir, 'STOP'), '');
    const answer = await processOnce({ channel: { listComments: () => { throw Error('Must not poll'); } }, config, directory: dir });
    assert.equal(answer.stopped, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('browser is disabled by default', async () => {
  const res = await execute({ ...cmd('observe123'), action: 'browser.observe', appId: 'anco1' }, config);
  assert.deepEqual(res, { status: 'denied', result: { code: 'BROWSER_DISABLED' } });
});

test('GitHub channel uses fixed API endpoints and never sends payloads to arbitrary URLs', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({url, options});
    return {ok:true, headers:{get:()=>''}, json:async()=> url.includes('/comments?') ? [] : {id:345}};
  };
  const now=Date.parse('2026-12-03T08:00:00.000Z');
  const gh = new GitHubChannel({repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,token:'secret',fetchImpl,now:()=>now});
  assert.deepEqual(await gh.listComments(), []);
  assert.equal(await gh.postComment('test'),345);
  assert.equal(await gh.replaceComment(345,'result'),345);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, 'https://api.github.com/repos/ngocnhanvo/windows-ai-bridge/issues/1/comments?per_page=100&page=1&since='+encodeURIComponent('2026-12-03T07:44:00.000Z'));
  assert.equal(requests[1].options.method, 'POST');
  assert.equal(requests[1].options.redirect, 'error');
  assert.equal(requests[2].url, 'https://api.github.com/repos/ngocnhanvo/windows-ai-bridge/issues/comments/345');
  assert.equal(requests[2].options.method, 'PATCH');
  await assert.rejects(()=>gh.replaceComment(0,'x'),/BAD_COMMENT_ID/);
});


test('Actions channel executes one command and writes one result file',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'wab-actions-'));
  const command=cmd('action-ping1');
  const body=formatCommand(command);
  const results=[];
  const channel={
    listCommands:async()=>[{key:'wab/commands/action-ping1.txt',id:'action-ping1',body}],
    hasResult:async()=>results.length>0,
    postResult:async(c,b)=>results.push({c,b})
  };
  try{
    const answer=await processActionsOnce({channel,config,directory:dir});
    assert.equal(answer.handled,1);
    assert.equal(results.length,1);
    const parsed=JSON.parse(results[0].b);
    assert.equal(parsed.id,'action-ping1');
    assert.equal(parsed.status,'ok');
    assert.equal(parsed.result.message,'pong');
    assert.equal((await processActionsOnce({channel,config,directory:dir})).handled,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('GitHub Actions channel resolves immutable head and uses PAT only for result write',async()=>{
  const requests=[];
  const sha='a'.repeat(40);
  let headCalls=0;
  const fetchImpl=async(url,options)=>{
    requests.push({url,options});
    if(url.endsWith('/'+sha+'/wab/queue.json'))return {ok:true,status:200,text:async()=>JSON.stringify(['action-ping1'])};
    if(url.endsWith('/'+sha+'/wab/commands/action-ping1.txt'))return {ok:true,status:200,text:async()=>formatCommand(cmd('action-ping1'))};
    if(url.endsWith('/'+sha+'/wab/results/action-ping1.txt'))return {ok:false,status:404,text:async()=>''};
    return {ok:true,status:201,json:async()=>({content:{sha:'x'}})};
  };
  const ch=new GitHubActionsChannel({repo:'ngocnhanvo/windows-ai-bridge-actions',token:'secret',fetchImpl,headResolver:async()=>{headCalls++;return sha;}});
  const commands=await ch.listCommands();
  assert.equal(commands[0].id,'action-ping1');
  assert.equal(await ch.hasResult('action-ping1',commands[0].ref),false);
  assert.equal(headCalls,1);
  await ch.postResult(cmd('action-ping1'),'{}\n');
  const reads=requests.filter(x=>x.options.method==='GET');
  const writes=requests.filter(x=>x.options.method==='PUT');
  assert.ok(reads.every(x=>x.url.startsWith('https://raw.githubusercontent.com/ngocnhanvo/windows-ai-bridge-actions/'+sha+'/')));
  assert.ok(reads.every(x=>!Object.hasOwn(x.options.headers,'Authorization')));
  assert.equal(writes.length,1);
  assert.ok(writes[0].url.startsWith('https://api.github.com/repos/ngocnhanvo/windows-ai-bridge-actions/contents/wab/results/'));
  assert.equal(writes[0].options.headers.Authorization,'Bearer secret');
});


test('runtime issue command polling is capped at two seconds in agent',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../src/agent.mjs',import.meta.url),'utf8');
  assert.ok(source.includes('Math.min(config.pollIntervalMs, 2000)'));
  assert.ok(source.includes("new GitHubChannel({repo:config.repo,issueNumber:config.issueNumber,token})"));
  assert.ok(source.includes('processOnce({ channel, config, directory, activeTabRelay, restartRelay'));
  assert.ok(source.includes("code: 'BROWSER_RELAY_RESTARTED'"));
  assert.ok(!source.includes('new GitHubActionsChannel'));
});
