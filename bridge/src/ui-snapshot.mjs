// Public UI-control labels can themselves be untrusted user content.
// Never return field values, tables, links or document text.
const MAX_LABELS = 24;
const MAX_CHARS = 64;

export function sanitizeUiLabel(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(?:\+?\d[\s().-]*){9,}/g, '[number]')
    .replace(/\b(?:[A-F0-9]{24,}|eyJ[A-Za-z0-9_.-]{20,})\b/gi, '[redacted]')
    .replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, MAX_CHARS);
}

export function sanitizeUiSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('BAD_UI_SNAPSHOT');
  const cleanList = input => Array.isArray(input) ? input.slice(0, MAX_LABELS)
    .map(sanitizeUiLabel).filter(Boolean) : [];
  return {
    navigation: [...new Set(cleanList(snapshot.navigation))],
    actions: [...new Set(cleanList(snapshot.actions))]
  };
}

export function resolveAllowedPage(app, pageId = 'home') {
  const pages = app.pages ?? { home: app.startUrl };
  if (!Object.hasOwn(pages, pageId)) throw new Error('PAGE_NOT_ALLOWLISTED');
  const location = new URL(pages[pageId]);
  if (!app.allowedOrigins.includes(location.origin)) throw new Error('PAGE_ORIGIN_NOT_ALLOWLISTED');
  return location.href;
}
