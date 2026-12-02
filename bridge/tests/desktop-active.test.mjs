import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../src/config.mjs';
import { parseCommand, formatCommand } from '../src/protocol.mjs';
import { assessForegroundObservation, detectForeground } from '../src/desktop.mjs';
import { execute } from '../src/engine.mjs';

const base = {
  repo: 'ngocnhanvo/windows-ai-bridge',
  issueNumber: 1,
  authorizedAuthors: ['ngocnhanvo'],
  pollIntervalMs: 20000,
  browser: { enabled: false, apps: {} },
  desktop: { enabled: false, deniedProcesses: ['1password', 'keepass'] }
};
const freshCommand = () => ({
  id: 'desktop-20261202-001',
  sessionId: 'follow-20261202',
  action: 'desktop.active',
  expiresAt: new Date(Date.now() + 120000).toISOString()
});

test('desktop.active has no URL, appId, shell, target or command fields', () => {
  const cmd = freshCommand();
  assert.deepEqual(parseCommand(formatCommand(cmd)), cmd);
  assert.throws(() => parseCommand(formatCommand({ ...cmd, path: 'C:\\' })), /UNKNOWN_FIELD/);
  assert.throws(() => parseCommand(formatCommand({ ...cmd, appId: 'ancotrading' })), /APP_NOT_APPLICABLE/);
  assert.throws(() => parseCommand(formatCommand({ ...cmd, pageId: 'home' })), /APP_NOT_APPLICABLE/);
});

test('desktop policy is opt-out, validates denied processes and preserves manual disable', async () => {
  const disabled = validateConfig(base);
  assert.deepEqual(await execute(freshCommand(), disabled), {
    status: 'denied', result: { code: 'DESKTOP_DISABLED' }
  });
  assert.deepEqual(validateConfig({ ...base,
    desktop: { enabled: true, deniedProcesses: [] } }).desktop,
    { enabled: true, deniedProcesses: [] });
  assert.deepEqual(validateConfig({ ...base,
    desktop: {enabled: true, allowedProcesses: ['chrome']} }).desktop,
    {enabled: true, deniedProcesses: []}); // legacy key is ignored
  assert.equal(validateConfig({ ...base, desktop: undefined }).desktop.enabled, true);
  assert.throws(() => validateConfig({ ...base,
    desktop: {enabled: true, deniedProcesses: ['C:\\Windows\\system32']} }), /BAD_DESKTOP_CONFIG/);
  assert.throws(() => validateConfig({ ...base,
    desktop: {enabled: true, deniedProcesses: ['chrome', 'CHROME']} }), /BAD_DESKTOP_CONFIG/);
});

test('foreground app identity is available by default, without leaking window title or URL', () => {
  const input = {status:'ok', processName:'chrome', windowTitle:'Private Banking', url:'https://private.invalid', cookie:'secret'};
  assert.deepEqual(assessForegroundObservation(input, []), {
    status:'ok', result: {
      process:'chrome', category:'browser', scope:'foreground_process_only',
      note:'No window title, tab URL, UI text, screenshot, cookies or credentials'
    }
  });
  assert.deepEqual(assessForegroundObservation({status:'ok',processName:'EXCEL'}, []), {
    status:'unavailable', result:{code:'FOREGROUND_UNAVAILABLE'}
  });
  assert.deepEqual(assessForegroundObservation({status:'ok',processName:'excel'}, []).result.category,'desktop');
});

test('user-denied applications are blocked without exposing their identity', () => {
  assert.deepEqual(assessForegroundObservation({status:'ok', processName:'secretapp'},['secretapp']),{
    status:'denied', result:{code:'FOREGROUND_BLOCKED'}
  });
  assert.deepEqual(assessForegroundObservation({status:'no_window'},[]),{
    status:'unavailable', result:{code:'NO_FOREGROUND_WINDOW'}
  });
  assert.deepEqual(assessForegroundObservation({status:'unavailable'},[]),{
    status:'unavailable', result:{code:'FOREGROUND_UNAVAILABLE'}
  });
});

test('desktop disabled does not call the OS helper', async () => {
  const config = validateConfig(base);
  const result = await detectForeground(config, () => { throw new Error('must not call helper'); });
  assert.equal(result.result.code, 'DESKTOP_DISABLED');
});
