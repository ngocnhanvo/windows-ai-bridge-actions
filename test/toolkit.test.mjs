import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const execute = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });

test('public doctor emits bounded non-sensitive runtime facts', () => {
  const result = execute('tools/bridge-doctor.mjs', '--json');
  assert.equal(result.status, 0, result.stderr);
  const facts = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(facts).sort(), ['architecture', 'nodeVersion', 'platform', 'tool']);
  assert.equal(facts.tool, 'bridge-doctor');
  assert.equal(facts.platform, process.platform);
  assert.equal(facts.architecture, process.arch);
});

test('build is reproducible, verifier rejects tampered data', () => {
  const out = mkdtempSync(join(tmpdir(), 'wab-public-ci-'));
  try {
    const built = execute('scripts/build.mjs', '--out', out);
    assert.equal(built.status, 0, built.stderr);
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.files.length, 1);
    const file = manifest.files[0];
    const bytes = readFileSync(join(out, file.path));
    assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'));
    const verified = execute('scripts/verify.mjs', '--dir', out);
    assert.equal(verified.status, 0, verified.stderr);
    const firstManifest = readFileSync(join(out, 'manifest.json'), 'utf8');
    assert.equal(execute('scripts/build.mjs', '--out', out).status, 0);
    assert.equal(readFileSync(join(out, 'manifest.json'), 'utf8'), firstManifest);
    writeFileSync(join(out, file.path), 'tampered\n');
    assert.notEqual(execute('scripts/verify.mjs', '--dir', out).status, 0);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
