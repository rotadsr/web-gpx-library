/**
 * I18n — interface translations (English, Español, Català, Français).
 *
 * Gettext-style: the English text is the key, so source code stays readable and
 * anything not translated yet simply shows in English.
 *   t('Analyse terrain')                       → translated string
 *   t('{n} min walk', { n: 34 })               → placeholders filled in
 *   tn('{n} change', '{n} changes', n)         → plural form for the language
 * Context: 'avalanche|moderate' shows as "moderate" in English but is a separate entry,
 * because one English word can need different words elsewhere (EAWS danger level
 * "moderate" = "limitado" in Spanish, but UV/pollen "moderate" = "moderado").
 * Dictionaries live in js/i18n/{lang}.js and call I18n.add(lang, { english: translation }).
 * A plural entry is { one: '…', other: '…' } (plus 'many' etc. where a language needs it),
 * keyed by the English plural ("other") form.
 *
 * Static text in index.html is translated on load by exact match (text nodes and
 * title / aria-label / placeholder / alt attributes). Paragraphs that mix text and
 * markup carry data-i18n-html and are translated whole, keyed by their inner HTML,
 * so word order can change between languages. Changing language reloads the page,
 * so every view is rebuilt in the new language.
 */

const I18n = (() => {
  const LANGS = { en: 'English', es: 'Español', ca: 'Català', fr: 'Français' };
  const LOCALES = { es: 'es-ES', ca: 'ca-ES', fr: 'fr-FR' }; // en: the browser's own English locale
  const PREF_KEY = 'gpxlib-lang';
  const dicts = { en: {} };

  function detect() {
    let saved = null;
    try { saved = localStorage.getItem(PREF_KEY); } catch (_) {} // storage blocked / not a browser
    if (saved && LANGS[saved]) return saved;
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    for (const l of nav.languages || [nav.language || 'en']) {
      const base = String(l).toLowerCase().split('-')[0];
      if (LANGS[base]) return base;
    }
    return 'en';
  }
  const lang = detect();

  function add(code, entries) {
    dicts[code] = Object.assign(dicts[code] || {}, entries);
  }

  const fill = (s, params) => params
    ? s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined && params[k] !== null ? String(params[k]) : m))
    : s;

  function lookup(key) {
    const d = dicts[lang];
    return d && Object.prototype.hasOwnProperty.call(d, key) ? d[key] : undefined;
  }

  // English text of a key: the part after a "context|" prefix.
  const english = key => { const i = key.lastIndexOf('|'); return i >= 0 && !/\s/.test(key.slice(0, i)) ? key.slice(i + 1) : key; };

  /** Translate an English string; {placeholders} are filled from params. */
  function t(key, params) {
    const v = lookup(key);
    return fill(typeof v === 'string' ? v : english(key), params);
  }

  /** Plural-aware translation. n is also available as {n}. */
  function tn(one, other, n, params) {
    const p = { n, ...(params || {}) };
    const v = lookup(other);
    if (v && typeof v === 'object') {
      const cat = new Intl.PluralRules(locale() || 'en').select(n);
      return fill(v[cat] || v.other || other, p);
    }
    return fill(english(n === 1 ? one : other), p);
  }

  /** BCP-47 locale for dates/numbers (undefined = the browser default, for English). */
  function locale() { return LOCALES[lang]; }

  // ── Static DOM translation ───────────────────────────────────────────────────

  const norm = s => s.replace(/\s+/g, ' ').trim();
  const SKIP = new Set(['SCRIPT', 'STYLE', 'SVG', 'svg', 'CODE']);
  const NO_TEXT = new Set(['TEXTAREA']); // translate their placeholder, never their content
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

  function apply(root = document.body) {
    document.documentElement.lang = lang;
    if (lang === 'en' || !root) return;
    // Whole-paragraph translations first (their text isn't translated piecemeal).
    root.querySelectorAll('[data-i18n-html]').forEach(el => {
      const v = lookup(norm(el.innerHTML));
      if (typeof v === 'string') el.innerHTML = v;
      el.setAttribute('data-i18n-done', '');
    });
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 1) {
          if (SKIP.has(node.nodeName) || node.hasAttribute('data-i18n-done') || node.hasAttribute('data-no-i18n')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) {
        if (n.parentNode && NO_TEXT.has(n.parentNode.nodeName)) continue;
        const key = norm(n.nodeValue);
        if (!key) continue;
        const v = lookup(key);
        if (typeof v === 'string') n.nodeValue = n.nodeValue.replace(n.nodeValue.trim(), v);
      } else if (n.nodeType === 1) {
        for (const a of ATTRS) {
          const val = n.getAttribute(a);
          if (!val) continue;
          const v = lookup(norm(val));
          if (typeof v === 'string') n.setAttribute(a, v);
        }
      }
    }
  }

  function setLang(code) {
    if (!LANGS[code] || code === lang) return;
    localStorage.setItem(PREF_KEY, code);
    location.reload(); // rebuild every view in the new language
  }

  // Runs before app.js's own DOMContentLoaded handler (registered earlier), so the
  // static page is translated before the app starts drawing dynamic parts.
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', () => {
      apply();
      const sel = document.getElementById('lang-select');
      if (sel) {
        sel.value = lang;
        sel.addEventListener('change', () => setLang(sel.value));
      }
    });
  }

  return { LANGS, lang, t, tn, add, locale, apply, setLang, _dicts: dicts };
})();

const t = I18n.t;
const tn = I18n.tn;
