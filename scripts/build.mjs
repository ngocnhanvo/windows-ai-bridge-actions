#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--out')) {
  throw new Error('Usage: node scripts/build.mjs [--out DIRECTORY]');
}
const out = resolve(args.length ? args[1] : join(root, 'dist'));
if (out === root || out === dirname(root)) throw new Error('Unsafe output directory');

// Explicit public allowlist. Never glob or copy the private Bridge checkout.
const PUBLIC_TOOL_FILES = ['tools/bridge-doctor.mjs'];
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const files = [];
for (const name of PUBLIC_TOOL_FILES) {
  const bytes = readFileSync(join(root, name));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  mkdirSync(dirname(join(out, name)), { recursive: true });
  cpSync(join(root, name), join(out, name));
  files.push({ path: name, size: bytes.length, sha256 });
}
const manifest = { schemaVersion: 1, name: 'windows-ai-bridge-public-tools', version, files };
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(out, 'SHA256SUMS.txt'), files.map(f => f.sha256 + '  ' + f.path + '\n').join(''));
console.log('Built ' + files.length + ' public tool(s) at ' + out);
