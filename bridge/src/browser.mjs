// v0.2 optional allowlisted browser inspection: NEVER click, submit, type,
// capture screenshots, return field values, cookies, page body or table cells.
import { resolveAllowedPage, sanitizeUiSnapshot } from './ui-snapshot.mjs';

async function readPage(appId, config, pageId, includeLabels) {
  if (!config.browser.enabled) return { status: 'denied', result: { code: 'BROWSER_DISABLED' } };
  const app = config.browser.apps[appId];
  if (!app) return { status: 'denied', result: { code: 'APP_NOT_ALLOWED' } };
  if (includeLabels && !app.exposeUiLabels)
    return { status: 'denied', result: { code: 'UI_LABELS_DISABLED' } };

  let destination;
  try { destination = resolveAllowedPage(app, pageId); }
  catch { return { status: 'denied', result: { code: 'PAGE_NOT_ALLOWED' } }; }
  let chromium;
  try { ({ chromium } = await import('playwright')); }
  catch { return { status: 'error', result: { code: 'PLAYWRIGHT_NOT_INSTALLED' } }; }

  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({
      acceptDownloads: false, serviceWorkers: 'block', permissions: [],
      javaScriptEnabled: true
    });
    await context.route('**/*', route => {
      const req = route.request();
      let origin;
      try { origin = new URL(req.url()).origin; } catch { return route.abort(); }
      if (!['GET', 'HEAD'].includes(req.method()) || !app.allowedOrigins.includes(origin)) return route.abort();
      return route.continue();
    });

    const page = await context.newPage();
    const response = await page.goto(destination, { waitUntil: 'domcontentloaded', timeout: 15000 });
    if (!app.allowedOrigins.includes(new URL(page.url()).origin))
      return { status: 'denied', result: { code: 'REDIRECT_OUTSIDE_ALLOWLIST' } };

    const elements = {};
    for (const [name, selector] of Object.entries({
      buttons: 'button, input[type=button], input[type=submit], [role=button]',
      inputs: 'input, textarea, select',
      tables: 'table',
      links: 'a[href]'
    })) elements[name] = Math.min(await page.locator(selector).count(), 10000);

    const result = {
      appId, pageId, httpStatus: response?.status() ?? null, elements,
      note: 'Isolated Edge; no credentials, page body, table cells, field values or screenshots returned'
    };

    if (includeLabels) {
      const raw = await page.evaluate(() => {
        const visible = element => {
          const style = window.getComputedStyle(element);
          return style.display !== 'none' && style.visibility !== 'hidden'
              && element.getClientRects().length > 0;
        };
        const getLabel = element => {
          const role = element.getAttribute('role');
          const explicit = element.getAttribute('aria-label') || element.getAttribute('title');
          if (explicit) return explicit;
          if (element instanceof HTMLInputElement) {
            return ['button', 'submit'].includes(element.type) ? element.getAttribute('value') || '' : '';
          }
          return element.textContent || '';
        };
        const collect = selector => Array.from(document.querySelectorAll(selector))
          .filter(visible).slice(0, 48).map(getLabel);
        return {
          navigation: collect('nav a, nav button, [role="navigation"] a, [role="menuitem"], .navbar a, .sidebar a'),
          actions: collect('button, [role="button"], input[type="button"], input[type="submit"]')
        };
      });
      result.ui = sanitizeUiSnapshot(raw);
    }
    return { status: 'ok', result };
  } catch {
    // Network errors can contain private URLs; never include raw messages.
    return { status: 'error', result: { code: 'BROWSER_READ_FAILED' } };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

export async function observeBrowser(appId, config, pageId = 'home') {
  return readPage(appId, config, pageId, false);
}

export async function inspectBrowser(appId, config, pageId = 'home') {
  return readPage(appId, config, pageId, true);
}
