import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Governance guard: no direct paid LLM dependencies/endpoints/keys may be
// introduced into the Windows agent or its installers without failing CI.
const projectRoot = resolve(import.meta.dirname, '..');
const folders = ['src', 'scripts', 'config'];
const prohibited = [
  /api\.(?:openai|anthropic|groq)\.com/i,
  /generativelanguage\.googleapis\.com/i,
  /\b(?:OPENAI|ANTHROPIC|GROQ|GEMINI)_API_KEY\b/i,
  /@anthropic-ai\/sdk/i,
  /@google\/generative-ai/i,
  /@google\/genai/i,
  /(?:from|require\s*\()\s*['"]openai['"]/i
];

async function enumerateFiles(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const all = [];
  for (const entry of entries) {
    const absolute = join(folder, entry.name);
    if (entry.isDirectory()) all.push(...await enumerateFiles(absolute));
    else if (entry.isFile() && /\.(?:mjs|js|cjs|ts|tsx|json|ps1|yaml|yml)$/.test(entry.name)) all.push(absolute);
  }
  return all;
}

test('No paid LLM API calls or credentials in production agent/installer', async () => {
  const paths = [join(projectRoot, 'package.json')];
  for (const folder of folders) paths.push(...await enumerateFiles(join(projectRoot, folder)));
  const violations = [];
  for (const path of paths) {
    const body = await readFile(path, 'utf8');
    if (prohibited.some(pattern => pattern.test(body))) {
      violations.push(path.slice(projectRoot.length + 1));
    }
  }
  assert.deepEqual(violations, [], 'Paid LLM API integration violates CHAT_MODE_ONLY policy');
});
