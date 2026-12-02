#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = resolve(root,'bridge');
const manifest = JSON.parse(readFileSync(resolve(root,'bridge-source-manifest.json'),'utf8'));
if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.files) || manifest.files.length < 40) {
  throw new Error('Invalid Bridge source manifest');
}
const prefixes = ['src/', 'scripts/', 'extension/', 'tests/', 'test/'];
const singles = new Set(['config/agent.example.json','package.json']);
const expected = new Set();
for (const entry of manifest.files) {
  const path = entry.path;
  if (typeof path !== 'string' || !/^[a-zA-Z0-9._/-]+$/.test(path)
      || path.split('/').includes('..')
      || !(prefixes.some(p=>path.startsWith(p)) || singles.has(path))
      || expected.has(path) || !/^[a-f0-9]{40}$/.test(entry.sha1)) throw new Error('Bad source entry');
  expected.add(path);
  // Git's committed blob is canonical across Windows autocrlf and Linux.
  // Read it from HEAD; working trees may translate LF to CRLF at checkout.
  const bytes = execFileSync('git', ['show', 'HEAD:bridge/' + path], {
    cwd: root, maxBuffer: 1024 * 1024
  });
  const hash = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  if (hash !== entry.sha1) throw new Error('Source snapshot mismatch: '+path);
}
function files(folder, prefix='') {
  return readdirSync(folder).flatMap(name=>{
    const dest=join(folder,name);
    return statSync(dest).isDirectory()? files(dest,prefix+name+'/'):[prefix+name];
  });
}
const actual=files(bundle).filter(path=>prefixes.some(p=>path.startsWith(p))||singles.has(path));
if (actual.length !== expected.size || actual.some(path=>!expected.has(path))) {
  throw new Error('Unmanifested or missing Bridge source file');
}
console.log('Source parity verified ('+actual.length+' Git blobs) against reviewed private checkpoint');
