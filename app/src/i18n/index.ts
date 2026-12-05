/**
 * Tiny i18n. Source strings in the code are Spanish; `t('Texto en español')` returns the
 * English text from the dictionaries in ./en/*.ts when the language is English, and the
 * Spanish text itself otherwise. Placeholders: `t('Hola {name}', { name })`.
 * Changing the language reloads the page (views are rendered once, at mount).
 */
export type Lang = 'en' | 'es';

const LANG_KEY = 'tabbithop.lang';

function readLang(): Lang {
  // No browser (unit tests): keep the Spanish source text.
  if (typeof window === 'undefined') return 'es';
  try {
    const v = window.localStorage.getItem(LANG_KEY);
    if (v === 'es' || v === 'en') return v;
  } catch {
    // Storage blocked: fall back to the default.
  }
  return 'en';
}

let lang: Lang = readLang();

const modules = import.meta.glob<{ default: Record<string, string> }>('./en/*.ts', { eager: true });
const EN: Record<string, string> = {};
for (const m of Object.values(modules)) Object.assign(EN, m.default);

export function getLang(): Lang {
  return lang;
}

export function setLang(next: Lang): void {
  if (next === lang) return;
  lang = next;
  try {
    window.localStorage.setItem(LANG_KEY, next);
  } catch {
    // Not kept.
  }
  window.location.reload();
}

/** Locale for dates and numbers. */
export function locale(): string {
  return lang === 'en' ? 'en' : 'es';
}

export function t(es: string, params?: Record<string, string | number>): string {
  let out = lang === 'en' ? (EN[es] ?? es) : es;
  if (params) for (const [k, v] of Object.entries(params)) out = out.split(`{${k}}`).join(String(v));
  return out;
}

/** Translates the static text of index.html (text nodes and a few attributes). */
export function translateDom(root: HTMLElement): void {
  document.documentElement.lang = lang;
  if (lang === 'es') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const raw = n.nodeValue ?? '';
    const core = raw.trim();
    if (core && EN[core]) n.nodeValue = raw.replace(core, EN[core]);
  }
  for (const node of Array.from(root.querySelectorAll('[aria-label],[title]'))) {
    for (const a of ['aria-label', 'title']) {
      const v = node.getAttribute(a);
      if (v && EN[v]) node.setAttribute(a, EN[v]);
    }
  }
}
