import { mkdir, readFile, rename, writeFile, open, unlink, access } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir, platform } from 'node:os';

export function dataDir() {
  return join(platform() === 'win32' ? (process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')) : join(homedir(), '.local', 'state'), 'WindowsAIBridge');
}

export function statePath(directory = dataDir()) { return join(directory, 'journal.json'); }

export async function readState(directory = dataDir()) {
  try {
    const data = JSON.parse(await readFile(statePath(directory), 'utf8'));
    if (!data || data.version !== 1 || typeof data.commands !== 'object' || !data.commands) throw new Error('BAD_JOURNAL');
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, commands: {} };
    throw error;
  }
}

export async function writeState(state, directory = dataDir()) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, 'journal.' + process.pid + '.tmp');
  await writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temp, statePath(directory));
}

export async function acquireLock(directory = dataDir()) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'agent.lock');
  const file = await open(path, 'wx', 0o600);
  await file.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  await file.close();
  return async () => { await unlink(path).catch(() => {}); };
}

export async function isStopped(directory = dataDir()) {
  try { await access(join(directory, 'STOP')); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
