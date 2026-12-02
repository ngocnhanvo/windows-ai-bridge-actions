import { sanitizeUiSnapshot } from './ui-snapshot.mjs';

const HOST_RE = /^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?::[0-9]{1,5})?$/;
const MAX_PATH = 180;

export function validateDeniedSite(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200 || value.trim() !== value)
    throw new Error('INVALID_DENIED_SITE');
  if (HOST_RE.test(value) && !value.includes('/')) return value.toLowerCase();
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !url.pathname.endsWith('/') || url.href !== value)
    throw new Error('INVALID_DENIED_SITE');
  return url.href;
}

export function isSiteDenied(value, deniedSites = []) {
  let url;
  try { url = new URL(value); } catch { return true; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return true;
  const host = url.hostname.toLowerCase();
  const hostPort = url.host.toLowerCase();
  return deniedSites.some(entry => {
    if (entry.includes('://')) return url.href.startsWith(entry);
    return host === entry || hostPort === entry || host.endsWith('.' + entry);
  });
}

export function sanitizeActiveTabResult(raw, config) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { status:'error', result:{code:'BAD_BROWSER_RESPONSE'} };
  if (raw.status !== 'ok') {
    const codes = new Set(['NO_WORK_TAB','TARGET_TAB_NOT_FOUND','BROWSER_TAB_UNAVAILABLE','TAB_NOT_HTTP','SITE_BLOCKED','BROWSER_EXTENSION_PERMISSION_REQUIRED','ACTIVE_TAB_CHANGED']);
    return {status:'unavailable',result:{code:codes.has(raw.code) ? raw.code : 'BROWSER_TAB_UNAVAILABLE'}};
  }
  if (!['chrome','msedge'].includes(raw.browser))
    return {status:'error',result:{code:'BAD_BROWSER_IDENTITY'}};
  if (config.desktop.deniedProcesses.includes(raw.browser))
    return {status:'denied',result:{code:'BROWSER_BLOCKED'}};
  let url;
  try {
    url = new URL(raw.url);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password)
      throw new Error('BAD_URL');
  } catch { return {status:'error',result:{code:'BAD_TAB_URL'}}; }
  if (isSiteDenied(url.href,config.browserBridge.deniedSites))
    return {status:'denied',result:{code:'SITE_BLOCKED'}};
  const elements = {};
  for (const name of ['buttons','inputs','tables','links']) {
    const value = raw.elements?.[name];
    elements[name] = Number.isSafeInteger(value) && value >= 0 ? Math.min(value,10000) : 0;
  }
  const ui = sanitizeUiSnapshot(raw.ui);
  const path = url.pathname.slice(0,MAX_PATH).replace(/\b[0-9a-f]{24,}\b/gi,'[id]');
  return {status:'ok',result:{
    browser:raw.browser, origin:url.origin, path, elements, ui,
    note:'Existing signed-in tab; read-only UI controls, no cookies, passwords, form values, page body or screenshots'
  }};
}
