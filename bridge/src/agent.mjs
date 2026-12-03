import { loadConfig } from './config.mjs';
import { GitHubActionsChannel } from './github-actions.mjs';
import { acquireLock, dataDir, isStopped } from './state.mjs';
import { processActionsOnce } from './engine.mjs';
import { reportUpdateStatus } from './update-status.mjs';
import { startActiveTabRelay } from './active-tab-relay.mjs';

const config = await loadConfig();
const token = process.env.WAB_GITHUB_TOKEN;
if (!token) throw new Error('Missing WAB_GITHUB_TOKEN; use scripts/Start-Agent.ps1');
const directory = dataDir();
const unlock = await acquireLock(directory);
const channel = new GitHubActionsChannel({repo:config.commandRepo,token});
const activeTabRelay = await startActiveTabRelay(config);
if (config.browserBridge?.enabled && !activeTabRelay) console.warn('[bridge] Local Chrome bridge unavailable: address or port already in use');
const once = process.argv.includes('--once');
// Runtime command transport is interactive: cap the command-channel poll at 5s.
// Existing local configs may still contain the historical 20s interval.
const commandPollIntervalMs = Math.min(config.pollIntervalMs, 5000);
let closing = false;
let pendingUpdate = false;
process.on('SIGINT', () => { closing = true; });
process.on('SIGTERM', () => { closing = true; });

try {
  console.log('[bridge] Started; command channel GitHub Actions repo ' + config.commandRepo + '; poll ' + commandPollIntervalMs + 'ms');
  do {
    if (closing || await isStopped(directory)) break;
    try {
      // Retry after temporary GitHub failures without requiring a restart.
      try { await reportUpdateStatus(channel, directory); }
      catch { console.warn('[bridge] Update report pending; retrying next poll'); }
      const result = await processActionsOnce({ channel, config, directory, activeTabRelay,
        logger: message => console.warn('[bridge] ' + message) });
      if (result.handled > 0) console.log('[bridge] Completed ' + result.handled + ' Actions command(s)');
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
