'use strict';
// Translations: one JSON file per language in src/locales (flat "area.key" strings).
// A value can be a plural object { one, other, ... } chosen with Intl.PluralRules on {n}.
// Missing keys fall back to English, then to the key itself.

const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'locales');
const FALLBACK = 'en';
const cache = new Map();
let lang = FALLBACK;

function load(code) {
  if (!cache.has(code)) {
    let m = null;
    try { m = JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8')); } catch {}
    cache.set(code, m);
  }
  return cache.get(code);
}

function available() {
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
    .map((code) => ({ code, name: load(code)?._name || code }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// pref: 'auto' or a language code; system: preferred system languages like ['es-ES', 'en-US'].
function resolve(pref, system = []) {
  const codes = available().map((a) => a.code);
  if (pref && pref !== 'auto' && codes.includes(pref)) return pref;
  for (const l of system) { const base = String(l).toLowerCase().split('-')[0]; if (codes.includes(base)) return base; }
  return FALLBACK;
}

function format(msg, params, locale) {
  if (msg && typeof msg === 'object' && !Array.isArray(msg)) msg = msg[new Intl.PluralRules(locale).select(Number(params?.n) || 0)] ?? msg.other;
  if (typeof msg !== 'string') return msg;
  return msg.replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m));
}

function t(key, params) {
  return format(load(lang)?.[key] ?? load(FALLBACK)?.[key] ?? key, params, lang);
}

module.exports = { t, load, available, resolve, FALLBACK, setLang: (l) => { lang = l; }, getLang: () => lang };
