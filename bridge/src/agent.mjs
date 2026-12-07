import { loadConfig } from './config.mjs';
import { GitHubChannel } from './github.mjs';
import { acquireLock, dataDir, isStopped } from './state.mjs';
import { processOnce } from './engine.mjs';
import { reportUpdateStatus } from './update-status.mjs';
import { startActiveTabRelay } from './active-tab-relay.mjs';
import { runWindowsAction } from './windows-automation.mjs';

const config = await loadConfig();
const token = process.env.WAB_GITHUB_TOKEN;
if (!token) throw new Error('Missing WAB_GITHUB_TOKEN; use scripts/Start-Agent.ps1');
const directory = dataDir();
const unlock = await acquireLock(directory);
const channel = new GitHubChannel({repo:config.repo,issueNumber:config.issueNumber,token});
let activeTabRelay = await startActiveTabRelay(config);
if (config.browserBridge?.enabled && !activeTabRelay) console.warn('[bridge] Local Chrome bridge unavailable: address or port already in use');
const restartRelay = async () => {
  const previous = activeTabRelay;
  if (previous) {
    try { await previous.close(); } catch {}
    if (activeTabRelay === previous) activeTabRelay = null;
  }

  let next = await startActiveTabRelay(config);
  let legacyCleanup = false;
  if (!next) {
    const cleanup = await runWindowsAction('agent.relay.cleanup', config);
    legacyCleanup = cleanup.status === 'ok';
    if (legacyCleanup) {
      await new Promise(resolve => setTimeout(resolve, 250));
      next = await startActiveTabRelay(config);
    }
  }

  if (!next) {
    console.warn('[bridge] Browser relay restart failed: address or port still in use');
    return { status: 'unavailable', result: {
      code: 'BROWSER_RELAY_RESTART_FAILED',
      legacyCleanup
    } };
  }
  activeTabRelay = next;
  return { status: 'ok', result: {
    code: 'BROWSER_RELAY_RESTARTED',
    port: next.port,
    host: '127.0.0.1',
    legacyCleanup
  } };
};
const once = process.argv.includes('--once');
// Interactive control uses the Issue mailbox directly. Existing local configs can
// keep their historical 20s value; cap the effective command latency at 2s.
const commandPollIntervalMs = Math.min(config.pollIntervalMs, 2000);
let closing = false;
let pendingUpdate = false;
process.on('SIGINT', () => { closing = true; });
process.on('SIGTERM', () => { closing = true; });

try {
  console.log('[bridge] Started; command channel GitHub Issue #' + config.issueNumber + ' in ' + config.repo + '; poll ' + commandPollIntervalMs + 'ms');
  do {
    if (closing || await isStopped(directory)) break;
    try {
      try { await reportUpdateStatus(channel, directory); }
      catch { console.warn('[bridge] Update report pending; retrying next poll'); }
      const result = await processOnce({ channel, config, directory, activeTabRelay, restartRelay,
        logger: message => console.warn('[bridge] ' + message) });
      if (result.handled > 0) console.log('[bridge] Completed ' + result.handled + ' Issue command(s)');
      if (result.stopped) break;
      if (result.updateRequested) { pendingUpdate = true; break; }
    } catch (error) {
      // No secrets, issue bodies, HTTP response bodies or environment variables in logs.
      console.error('[bridge] Poll failed: ' + String(error.message).replace(/[^A-Z0-9_ -]/gi, '').slice(0, 90));
    }
    if (!once && !closing) await new Promise(resolve => setTimeout(resolve, commandPollIntervalMs));
  } while (!once && !closing);
} finally {
  if (activeTabRelay) await activeTabRelay.close();
  await unlock();
  console.log('[bridge] Stopped');
  if (pendingUpdate) process.exitCode = 75;
}
