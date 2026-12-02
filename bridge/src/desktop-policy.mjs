// Applies a fixed and narrowly scoped update to a local ignored JSON file.
// The GitHub command supplies only the lowercase process name. It cannot
// specify file paths, other config fields, shell commands, URLs or passwords.
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateConfig } from './config.mjs';

export const SAFE_PROCESS = /^[a-z0-9][a-z0-9._-]{0,79}$/;

export function changeDeniedProcesses(current, processName, blocked) {
  if (!SAFE_PROCESS.test(processName ?? '') || typeof blocked !== 'boolean')
    throw new Error('INVALID_DESKTOP_POLICY_CHANGE');
  const updated = new Set(current);
  if (blocked) updated.add(processName);
  else updated.delete(processName);
  if (updated.size > 100) throw new Error('DENYLIST_LIMIT_REACHED');
  return [...updated].sort();
}

export async function updateDesktopDenylist(command, config, configFile) {
  const file = resolve(configFile ?? process.env.WAB_CONFIG_PATH ?? './config/agent.local.json');
  let tmp;
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    const validated = validateConfig(raw);
    if (validated.repo !== config.repo || validated.issueNumber !== config.issueNumber)
      return { status:'denied', result:{ code:'CONFIG_SCOPE_CHANGED' } };
    const blocked = command.action === 'desktop.block';
    const next = changeDeniedProcesses(validated.desktop.deniedProcesses, command.processName, blocked);
    raw.desktop = { ...raw.desktop, enabled: validated.desktop.enabled, deniedProcesses: next };
    // Remove deprecated allowlist, which is no longer enforced.
    delete raw.desktop.allowedProcesses;
    const checked = validateConfig(raw);
    tmp = file + '.' + process.pid + '.tmp';
    await writeFile(tmp, JSON.stringify(raw, null, 2) + '\n', { mode:0o600 });
    await rename(tmp, file);
    tmp = null;
    // Config is shallowly frozen; its nested desktop object is mutable.
    config.desktop.deniedProcesses = checked.desktop.deniedProcesses;
    return { status:'ok', result:{ code: blocked ? 'APP_BLOCKED':'APP_UNBLOCKED', process: command.processName } };
  } catch {
    return { status:'error', result:{ code:'DESKTOP_POLICY_UPDATE_FAILED' } };
  } finally {
    if (tmp) await unlink(tmp).catch(() => {});
  }
}
