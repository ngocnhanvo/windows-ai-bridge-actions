import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, formatCommand } from '../src/protocol.mjs';
import { validateConfig } from '../src/config.mjs';
import { execute } from '../src/engine.mjs';
import { sanitizeUiLabel, sanitizeUiSnapshot, resolveAllowedPage } from '../src/ui-snapshot.mjs';

const base = {
  repo: 'ngocnhanvo/windows-ai-bridge', issueNumber: 1,
  authorizedAuthors: ['ngocnhanvo'], pollIntervalMs: 20000,
  browser: { enabled: true, apps: {
    ancotrading: {
      startUrl: 'https://test.internal.example/',
      allowedOrigins: ['https://test.internal.example'],
      exposeUiLabels: false,
      pages: { home: 'https://test.internal.example/', packing: 'https://test.internal.example/Print/Index.aspx' }
    }
  } }
};
const command = (action, more={}) => ({
  id:'inspect-20261202-0001', sessionId:'session-1234', expiresAt:new Date(Date.now()+120000).toISOString(), action, ...more
});

test('browser.inspect requires a recognized app and only supports safe page IDs', () => {
  const valid = command('browser.inspect',{ appId:'ancotrading',pageId:'packing' });
  assert.deepEqual(parseCommand(formatCommand(valid)), valid);
  assert.throws(()=>parseCommand(formatCommand(command('browser.inspect',{appId:'ancotrading',pageId:'../escape'}))), /BAD_PAGE_ID/);
  assert.throws(()=>parseCommand(formatCommand(command('browser.inspect',{appId:'ancotrading',url:'https://evil.example'}))), /UNKNOWN_FIELD/);
  assert.throws(()=>parseCommand(formatCommand(command('ping',{pageId:'home'}))), /APP_NOT_APPLICABLE/);
});

test('local app page URL must be explicitly allowlisted with same origin, no query', () => {
  const config=validateConfig(base);
  assert.equal(resolveAllowedPage(config.browser.apps.ancotrading,'packing'), 'https://test.internal.example/Print/Index.aspx');
  assert.throws(()=>resolveAllowedPage(config.browser.apps.ancotrading,'notconfigured'),/PAGE_NOT_ALLOWLISTED/);
  const broken=structuredClone(base);
  broken.browser.apps.ancotrading.pages.packing='https://outside.example/p';
  assert.throws(()=>validateConfig(broken),/BAD_PAGE_URL/);
  const withQuery=structuredClone(base);
  withQuery.browser.apps.ancotrading.pages.packing='https://test.internal.example/Print/Index.aspx?token=abc';
  assert.throws(()=>validateConfig(withQuery),/BAD_PAGE_URL/);
});

test('reading names is opt-in per application and defaults off', async () => {
  const config=validateConfig(base);
  const result=await execute(command('browser.inspect',{appId:'ancotrading',pageId:'packing'}),config);
  assert.deepEqual(result,{status:'denied', result:{code:'UI_LABELS_DISABLED'}});
});

test('names are bounded, de-duplicated, redacted, without field values or tables', () => {
  const summary=sanitizeUiSnapshot({
    navigation: ['  Quản lý PO\n', 'Quản lý PO', 'abc@example.com', 'Số 0987654321', 'z'.repeat(200)],
    actions: ['  In Danh mục  ', 'Lưu', 'Lưu', '', null]
  });
  assert.deepEqual(summary.navigation.slice(0,2), ['Quản lý PO','[email]']);
  assert.ok(summary.navigation.some(x=>x.includes('[number]')));
  assert.equal(summary.navigation.at(-1).length,64);
  assert.deepEqual(summary.actions,['In Danh mục','Lưu']);
  assert.equal(sanitizeUiLabel('abc@example.com'), '[email]');
});

test('reject unrecognized page configuration and do not permit cross-origin app', () => {
  const invalid=structuredClone(base);
  invalid.browser.apps.ancotrading.exposeUiLabels='true';
  assert.throws(()=>validateConfig(invalid),/BAD_LABELS_FLAG/);
  const invalid2=structuredClone(base);
  invalid2.browser.apps.ancotrading.pages.home='https://test.internal.example/other';
  assert.throws(()=>validateConfig(invalid2),/HOME_MUST_MATCH_START_URL/);
});
