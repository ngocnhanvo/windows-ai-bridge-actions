// Installs only explicitly reviewed, immutable public tool files.
// No arbitrary URLs, paths, installation hooks, shell or automatic execution.
// Approval is a code change to the private Bridge followed by its CI/stable-agent gate.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir } from './state.mjs';

const MAX_TOOL_BYTES = 64 * 1024;
const APPROVED = Object.freeze({
  'bridge-doctor': Object.freeze({
    repository: 'ngocnhanvo/windows-ai-bridge-actions',
    commit: '59e66ecab9456d69a83c9aaf63fa1456b96d9bee',
    source: 'tools/bridge-doctor.mjs',
    sha256: 'e6ceb0bb9e914fb8e1d1d1ed67b5fc57cf9a7a345dc0a8b665f3fa36b31c3df9'
  })
});

export function approvedToolNames() {
  return Object.keys(APPROVED);
}

function checksum(data) {
  return createHash('sha256').update(data).digest('hex');
}

async function getLocalState(toolId, directory) {
  const spec = APPROVED[toolId];
  if (!spec) return { status: 'denied', result: { code: 'TOOL_NOT_APPROVED' } };
  const target = join(directory, 'public-tools', toolId + '.mjs');
  try {
    const meta = await lstat(target);
    if (!meta.isFile() || meta.isSymbolicLink() || meta.size > MAX_TOOL_BYTES) {
      return { status: 'denied', result: { code: 'LOCAL_TOOL_CONFLICT', toolId } };
    }
    const content = await readFile(target);
    if (checksum(content) !== spec.sha256) {
      return { status: 'denied', result: { code: 'LOCAL_TOOL_CHANGED', toolId } };
    }
    return { status: 'ok', result: { code: 'INSTALLED', toolId, sha256: spec.sha256, commit: spec.commit } };
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'ok', result: { code: 'NOT_INSTALLED', toolId } };
    return { status: 'unavailable', result: { code: 'LOCAL_TOOL_UNAVAILABLE', toolId } };
  }
}

export async function inspectPublicTool(toolId, { directory = dataDir() } = {}) {
  return getLocalState(toolId, directory);
}

async function downloadBounded(response) {
  if (!response || response.status !== 200 || !response.body?.getReader) throw new Error('DOWNLOAD_FAILED');
  const contentType = response.headers?.get?.('content-length');
  if (contentType !== null && contentType !== undefined && Number(contentType) > MAX_TOOL_BYTES) {
    throw new Error('DOWNLOAD_TOO_LARGE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error('DOWNLOAD_INVALID_BODY');
      total += value.byteLength;
      if (total > MAX_TOOL_BYTES) throw new Error('DOWNLOAD_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map(part => Buffer.from(part)), total);
}

export async function installPublicTool(toolId, {
  directory = dataDir(),
  fetchImpl = globalThis.fetch,
  platform = process.platform
} = {}) {
  if (!Object.hasOwn(APPROVED, toolId)) {
    return { status: 'denied', result: { code: 'TOOL_NOT_APPROVED' } };
  }
  if (platform !== 'win32') {
    return { status: 'unavailable', result: { code: 'WINDOWS_ONLY' } };
  }
  const present = await getLocalState(toolId, directory);
  if (present.status !== 'ok' || present.result.code === 'INSTALLED') {
    if (present.result.code === 'INSTALLED') return {
      status: 'ok', result: { ...present.result, code: 'ALREADY_INSTALLED' }
    };
    return present;
  }

  const spec = APPROVED[toolId];
  const url = 'https://raw.githubusercontent.com/' +
    spec.repository + '/' + spec.commit + '/' + spec.source;
  let bytes;
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { accept: 'application/octet-stream' }
    });
    bytes = await downloadBounded(response);
  } catch {
    return { status: 'unavailable', result: { code: 'TOOL_DOWNLOAD_FAILED', toolId } };
  }
  if (checksum(bytes) !== spec.sha256) {
    return { status: 'denied', result: { code: 'TOOL_CHECKSUM_MISMATCH', toolId } };
  }

  const store = join(directory, 'public-tools');
  const target = join(store, toolId + '.mjs');
  const temp = join(store, '.' + toolId + '.' + randomBytes(8).toString('hex') + '.tmp');
  try {
    await mkdir(store, { recursive: true, mode: 0o700 });
    const parent = await lstat(store);
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      return { status: 'denied', result: { code: 'LOCAL_STORE_UNSAFE', toolId } };
    }
    const again = await getLocalState(toolId, directory);
    if (again.status !== 'ok' || again.result.code !== 'NOT_INSTALLED') {
      return { status: 'denied', result: { code: 'LOCAL_TOOL_CONFLICT', toolId } };
    }
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await rename(temp, target);
    return { status: 'ok', result: {
      code: 'INSTALLED', toolId, sha256: spec.sha256, commit: spec.commit,
      note: 'Stored for inspection; not executed automatically'
    } };
  } catch {
    return { status: 'unavailable', result: { code: 'TOOL_INSTALL_FAILED', toolId } };
  } finally {
    await unlink(temp).catch(() => {});
  }
}
