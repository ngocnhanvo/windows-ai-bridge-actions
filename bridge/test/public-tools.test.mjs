import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { approvedToolNames, inspectPublicTool, installPublicTool } from '../src/public-tools.mjs';
import { parseCommand, formatCommand } from '../src/protocol.mjs';

const APPROVED_SOURCE = [
  '#!/usr/bin/env node',
  '// Public example: intentionally no network, files, or host-specific identifiers.',
  'const report = Object.freeze({',
  "  tool: 'bridge-doctor',",
  '  platform: process.platform,',
  '  architecture: process.arch,',
  '  nodeVersion: process.versions.node,',
  '});',
  '',
  "if (process.argv.slice(2).every(arg => arg === '--json')) {",
  '  console.log(JSON.stringify(report));',
  '} else {',
  "  console.error('Usage: node bridge-doctor.mjs [--json]');",
  '  process.exitCode = 2;',
  '}',
  ''
].join('\n');
const SHA = 'e6ceb0bb9e914fb8e1d1d1ed67b5fc57cf9a7a345dc0a8b665f3fa36b31c3df9';
const expectedUrl = 'https://raw.githubusercontent.com/ngocnhanvo/windows-ai-bridge-actions/' +
  '59e66ecab9456d69a83c9aaf63fa1456b96d9bee/tools/bridge-doctor.mjs';
const command = (action, extra = {}) => formatCommand({
  id: 'install-test-0001', sessionId: 'session-test-01', action,
  expiresAt: new Date(Date.now() + 60000).toISOString(), ...extra
});

test('approved public source SHA-256 stays pinned', () => {
  assert.deepEqual(approvedToolNames(), ['bridge-doctor']);
  assert.equal(createHash('sha256').update(APPROVED_SOURCE).digest('hex'), SHA);
});

test('tool commands require a constrained ID; reject URL and local path arguments', () => {
  assert.equal(parseCommand(command('tool.install', { toolId: 'bridge-doctor' })).toolId, 'bridge-doctor');
  assert.equal(parseCommand(command('tool.status', { toolId: 'bridge-doctor' })).toolId, 'bridge-doctor');
  assert.throws(() => parseCommand(command('tool.install')), /BAD_TOOL_ID/);
  assert.throws(() => parseCommand(command('ping', { toolId: 'bridge-doctor' })), /TOOL_NOT_APPLICABLE/);
  assert.throws(() => parseCommand(command('tool.install', { toolId: '../script' })), /BAD_TOOL_ID/);
  assert.throws(() => parseCommand(command('tool.install', { toolId: 'bridge-doctor', url: 'https:\/\/evil.invalid\/x' })), /UNKNOWN_FIELD/);
});

test('allowlisted install stores only checksum-verified bytes without executing the tool', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wab-tools-'));
  try {
    let requests = 0;
    const mockFetch = async (url, options) => {
      requests++;
      assert.equal(url, expectedUrl);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      return new Response(APPROVED_SOURCE, { status: 200 });
    };
    assert.equal((await inspectPublicTool('bridge-doctor', { directory })).result.code, 'NOT_INSTALLED');
    const added = await installPublicTool('bridge-doctor', { directory, platform: 'win32', fetchImpl: mockFetch });
    assert.equal(added.status, 'ok');
    assert.equal(added.result.code, 'INSTALLED');
    assert.equal(requests, 1);
    const filepath = join(directory, 'public-tools', 'bridge-doctor.mjs');
    assert.equal(await readFile(filepath, 'utf8'), APPROVED_SOURCE);
    assert.equal((await inspectPublicTool('bridge-doctor', { directory })).result.code, 'INSTALLED');
    assert.equal((await installPublicTool('bridge-doctor', { directory, platform: 'win32', fetchImpl: mockFetch })).result.code, 'ALREADY_INSTALLED');
    assert.equal(requests, 1, 'Must not re-download or execute installed files');
    await writeFile(filepath, 'changed');
    assert.equal((await inspectPublicTool('bridge-doctor', { directory })).result.code, 'LOCAL_TOOL_CHANGED');
    assert.equal((await installPublicTool('bridge-doctor', { directory, platform: 'win32', fetchImpl: mockFetch })).result.code, 'LOCAL_TOOL_CHANGED');
    assert.equal(await readFile(filepath, 'utf8'), 'changed', 'Must not overwrite modified local file');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('unauthorized tool, wrong checksum, download error and Windows-only gate fail closed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wab-tools-'));
  try {
    const never = async () => { throw new Error('Network must not be used'); };
    assert.equal((await installPublicTool('unknown-tool', { directory, platform:'win32', fetchImpl: never })).result.code, 'TOOL_NOT_APPROVED');
    assert.equal((await installPublicTool('bridge-doctor', { directory, platform:'linux', fetchImpl: never })).result.code, 'WINDOWS_ONLY');
    const corrupted = await installPublicTool('bridge-doctor', {
      directory, platform:'win32',
      fetchImpl: async () => new Response('untrusted', { status:200 })
    });
    assert.equal(corrupted.result.code, 'TOOL_CHECKSUM_MISMATCH');
    const unavailable = await installPublicTool('bridge-doctor', {
      directory, platform:'win32',
      fetchImpl: async () => new Response('Not found', { status:404 })
    });
    assert.equal(unavailable.result.code, 'TOOL_DOWNLOAD_FAILED');
    const oversized = await installPublicTool('bridge-doctor', {
      directory, platform:'win32',
      fetchImpl: async () => new Response('x'.repeat(70000), { status:200 })
    });
    assert.equal(oversized.result.code, 'TOOL_DOWNLOAD_FAILED');
    assert.equal((await inspectPublicTool('bridge-doctor', { directory })).result.code, 'NOT_INSTALLED');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
