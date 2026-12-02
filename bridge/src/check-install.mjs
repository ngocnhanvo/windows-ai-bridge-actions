// Local, offline post-update validation. Never touches GitHub, app data or the token.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateConfig } from './config.mjs';

const path = resolve(process.env.WAB_CONFIG_PATH || './config/agent.local.json');
const data = JSON.parse(await readFile(path, 'utf8'));
const config = validateConfig(data);
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
if (manifest.name !== 'windows-ai-bridge' || !/^\d+\.\d+\.\d+/.test(manifest.version))
  throw new Error('BAD_BRIDGE_VERSION');
if (config.repo !== 'ngocnhanvo/windows-ai-bridge' || config.issueNumber !== 1)
  throw new Error('UNEXPECTED_CONTROL_REPO');
console.log('[bridge] local configuration validation PASS');
