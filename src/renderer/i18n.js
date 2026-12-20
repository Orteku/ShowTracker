'use strict';
// Renderer side of translations. Strings come from src/locales/<lang>.json through the main process.
//   tr(key, params)  → plain text (for textContent, toasts, attributes after esc()).
//   trh(key, params) → HTML: the message and every param are escaped, except params wrapped in rawHtml().

const I18N = { lang: 'en', locale: 'en', messages: {}, fallback: {}, available: [], auto: 'en', plural: new Intl.PluralRules('en') };

async function loadI18n(pref) {
  const r = await window.api.i18n(pref || 'auto');
  if (!r.ok) throw new Error(r.error);
  Object.assign(I18N, r.value, { plural: new Intl.PluralRules(r.value.locale) });
  document.documentElement.lang = I18N.lang;
  applyStaticI18n();
}

function pickMsg(key, params) {
  let m = I18N.messages[key] ?? I18N.fallback[key] ?? key;
  if (m && typeof m === 'object' && !Array.isArray(m)) m = m[I18N.plural.select(Number(params?.n) || 0)] ?? m.other;
  return m;
}

function fill(msg, params, mapParam) {
  if (typeof msg !== 'string') return msg;
  return msg.replace(/\{(\w+)\}/g, (x, k) => (params && k in params ? mapParam(params[k]) : x));
}

const tr = (key, params) => fill(pickMsg(key, params), params, String);

const escI18n = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rawHtml = (html) => ({ __html: html });
const trh = (key, params) => fill(escI18n(pickMsg(key, params)), params, (v) => (v && v.__html != null ? v.__html : escI18n(v)));

// <el data-i18n="key"> sets the text; data-i18n-attr="aria-label:key; placeholder:key" sets attributes.
function applyStaticI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = tr(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-attr]').forEach((el) => {
    for (const pair of el.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split(':').map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, tr(key));
    }
  });
}
