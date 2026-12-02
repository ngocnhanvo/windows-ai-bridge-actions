#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--dir')) {
  throw new Error('Usage: node scripts/verify.mjs [--dir DIRECTORY]');
}
const dir = resolve(args.length ? args[1] : join(root, 'dist'));
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
if (manifest.schemaVersion !== 1 || manifest.name !== 'windows-ai-bridge-public-tools' ||
    !Array.isArray(manifest.files) || manifest.files.length < 1) throw new Error('Bad manifest');
const seen = new Set();
for (const file of manifest.files) {
  if (!file || typeof file.path !== 'string' ||
      !/^tools\/[a-z0-9][a-z0-9._/-]*\.mjs$/.test(file.path) ||
      file.path.split('/').includes('..') || seen.has(file.path) ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !Number.isSafeInteger(file.size) || file.size < 0) throw new Error('Unsafe manifest entry');
  seen.add(file.path);
  const source = resolve(dir, file.path);
  if (!source.startsWith(dir + sep)) throw new Error('Artifact path escape');
  const buffer = readFileSync(source);
  const actual = createHash('sha256').update(buffer).digest('hex');
  if (buffer.length !== file.size || actual !== file.sha256) {
    throw new Error('SHA-256 mismatch: ' + file.path);
  }
}
const expected = manifest.files.map(f => f.sha256 + '  ' + f.path + '\n').join('');
if (readFileSync(join(dir, 'SHA256SUMS.txt'), 'utf8') !== expected) throw new Error('Checksum list mismatch');
function collect(folder, prefix = '') {
  return readdirSync(folder).flatMap(name => {
    const pathname = join(folder, name);
    if (statSync(pathname).isDirectory()) return collect(pathname, prefix + name + '/');
    return [prefix + name];
  });
}
const expectedFiles = new Set(['manifest.json', 'SHA256SUMS.txt', ...seen]);
for (const entry of collect(dir)) if (!expectedFiles.has(entry)) throw new Error('Unexpected artifact file: ' + entry);
if (collect(dir).length !== expectedFiles.size) throw new Error('Missing artifact file');
console.log('Verified ' + seen.size + ' file(s) with SHA-256');
