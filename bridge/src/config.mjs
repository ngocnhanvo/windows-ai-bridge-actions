import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateDeniedSite } from './active-tab-policy.mjs';

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const USER = /^[A-Za-z0-9-]{1,39}$/;
const DEFAULT_COMMAND_REPO = 'ngocnhanvo/windows-ai-bridge-actions';

export function validateConfig(input) {
  if (!input || typeof input !== 'object' || !REPO.test(input.repo ?? '')) throw new Error('BAD_REPO');
  if (input.issueNumber !== undefined && (!Number.isSafeInteger(input.issueNumber) || input.issueNumber <= 0)) throw new Error('BAD_ISSUE_NUMBER');
  const commandRepo=input.commandRepo??DEFAULT_COMMAND_REPO;
  if(!REPO.test(commandRepo))throw new Error('BAD_COMMAND_REPO');
  if (!Array.isArray(input.authorizedAuthors) || input.authorizedAuthors.length === 0 ||
      input.authorizedAuthors.some(name => !USER.test(name))) throw new Error('BAD_AUTHORS');
  const interval = input.pollIntervalMs ?? 20000;
  if (!Number.isSafeInteger(interval) || interval < 5000 || interval > 60000) throw new Error('BAD_POLL_INTERVAL');
  const browser = input.browser ?? { enabled: false, apps: {} };
  if (typeof browser.enabled !== 'boolean' || !browser.apps || typeof browser.apps !== 'object' || Array.isArray(browser.apps)) throw new Error('BAD_BROWSER_CONFIG');
  const apps = {};
  for (const [id, app] of Object.entries(browser.apps)) {
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(id) || !app || typeof app !== 'object' || typeof app.startUrl !== 'string' || !Array.isArray(app.allowedOrigins)) throw new Error('BAD_APP');
    const initial = new URL(app.startUrl);
    if (!['http:', 'https:'].includes(initial.protocol) || initial.username || initial.password || initial.search || initial.hash) throw new Error('BAD_START_URL');
    const origins = app.allowedOrigins.map(origin => {
      const parsed = new URL(origin);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.href !== parsed.origin + '/' || parsed.username || parsed.password) throw new Error('BAD_ORIGIN');
      return parsed.origin;
    });
    if (!origins.includes(initial.origin)) throw new Error('START_URL_NOT_ALLOWLISTED');
    const exposeUiLabels = app.exposeUiLabels ?? false;
    if (typeof exposeUiLabels !== 'boolean') throw new Error('BAD_LABELS_FLAG');
    const pageInput = app.pages ?? { home: initial.href };
    if (!pageInput || typeof pageInput !== 'object' || Array.isArray(pageInput)
        || Object.keys(pageInput).length < 1 || Object.keys(pageInput).length > 20) throw new Error('BAD_PAGE_MAP');
    const pages = Object.create(null);
    for (const [pageId, pageUrl] of Object.entries(pageInput)) {
      if (!/^[a-z][a-z0-9_-]{1,39}$/.test(pageId) || typeof pageUrl !== 'string')
        throw new Error('BAD_PAGE');
      const destination = new URL(pageUrl);
      if (!['http:', 'https:'].includes(destination.protocol)
          || destination.username || destination.password || destination.search || destination.hash
          || !origins.includes(destination.origin)) throw new Error('BAD_PAGE_URL');
      pages[pageId] = destination.href;
    }
    if (!Object.hasOwn(pages, 'home')) throw new Error('HOME_PAGE_REQUIRED');
    if (pages.home !== initial.href) throw new Error('HOME_MUST_MATCH_START_URL');
    apps[id] = { startUrl: initial.href, allowedOrigins: origins, pages, exposeUiLabels };
  }
  // The operator requested an opt-out desktop policy: observe any foreground
  // application except those explicitly denied on this Windows installation.
  // Existing allowedProcesses is accepted as a deprecated no-op for upgrades.
  const desktop = input.desktop ?? { enabled: true, deniedProcesses: [] };
  if (!desktop || typeof desktop !== 'object' || Array.isArray(desktop)
    || typeof desktop.enabled !== 'boolean'
    || (desktop.allowedProcesses !== undefined && !Array.isArray(desktop.allowedProcesses))
    || (desktop.allowedProcesses !== undefined && desktop.allowedProcesses.some(p =>
      typeof p !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(p) || p !== p.toLowerCase()))
    || (desktop.deniedProcesses !== undefined && !Array.isArray(desktop.deniedProcesses))
    || (desktop.deniedProcesses?.length ?? 0) > 100
    || (desktop.deniedProcesses ?? []).some(p => typeof p !== 'string'
      || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(p) || p !== p.toLowerCase())) {
    throw new Error('BAD_DESKTOP_CONFIG');
  }
  const deniedProcesses = [...new Set(desktop.deniedProcesses ?? [])];
  const browserBridge = input.browserBridge ?? { enabled:true, port:17761, deniedSites:[] };
  if (!browserBridge || typeof browserBridge !== 'object' || Array.isArray(browserBridge)
      || typeof browserBridge.enabled !== 'boolean'
      || !Number.isSafeInteger(browserBridge.port ?? 17761)
      || (browserBridge.port ?? 17761)<1024 || (browserBridge.port ?? 17761)>65535
      || !Array.isArray(browserBridge.deniedSites ?? [])
      || (browserBridge.deniedSites ?? []).length>100
      || Object.keys(browserBridge).some(key=>!['enabled','port','deniedSites'].includes(key)))
    throw new Error('BAD_BROWSER_BRIDGE');
  let deniedSites;
  try { deniedSites = [...new Set((browserBridge.deniedSites ?? []).map(validateDeniedSite))]; }
  catch { throw new Error('BAD_DENIED_SITE'); }
  // Installing the new supervised launcher is the local operator opt-in.
  // Existing configs do not need editing: self-update defaults on after upgrade.
  const updates = input.updates ?? { enabled: true };
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)
      || typeof updates.enabled !== 'boolean'
      || Object.keys(updates).some(key => key !== 'enabled'))
    throw new Error('BAD_UPDATES_CONFIG');
  return Object.freeze({
    repo: input.repo, issueNumber: input.issueNumber ?? 1, commandRepo, authorizedAuthors: input.authorizedAuthors.map(s => s.toLowerCase()),
    pollIntervalMs: interval, browser: { enabled: browser.enabled, apps },
    desktop: { enabled: desktop.enabled, deniedProcesses },
    updates: { enabled: updates.enabled },
    browserBridge: { enabled: browserBridge.enabled, port: browserBridge.port ?? 17761, deniedSites }
  });
}

export async function loadConfig() {
  const file = resolve(process.env.WAB_CONFIG_PATH || './config/agent.local.json');
  return validateConfig(JSON.parse(await readFile(file, 'utf8')));
}
