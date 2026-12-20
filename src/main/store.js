'use strict';
// Local persistence: data.json (shows + settings) and auth.json (tokens, encrypted with the OS keychain when available).

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

class Store {
  constructor() {
    this.dir = app.getPath('userData');
    this.dataFile = path.join(this.dir, 'data.json');
    this.authFile = path.join(this.dir, 'auth.json');
  }

  load() {
    return readJson(this.dataFile, { version: 1, shows: [], settings: {} });
  }

  save(data) {
    // Keep one previous copy as a safety net.
    if (fs.existsSync(this.dataFile)) { try { fs.copyFileSync(this.dataFile, this.dataFile + '.bak'); } catch {} }
    writeAtomic(this.dataFile, JSON.stringify(data));
  }

  // auth: { [name]: encrypted base64 | plain object }
  #authAll() { return readJson(this.authFile, {}); }

  get auth() {
    return {
      get: (name) => {
        const v = this.#authAll()[name];
        if (!v) return null;
        try {
          if (v.enc) return JSON.parse(safeStorage.decryptString(Buffer.from(v.enc, 'base64')));
          return v.plain || null;
        } catch { return null; }
      },
      set: (name, value) => {
        const all = this.#authAll();
        all[name] = safeStorage.isEncryptionAvailable()
          ? { enc: safeStorage.encryptString(JSON.stringify(value)).toString('base64') }
          : { plain: value };
        writeAtomic(this.authFile, JSON.stringify(all));
      },
      del: (name) => {
        const all = this.#authAll();
        delete all[name];
        writeAtomic(this.authFile, JSON.stringify(all));
      },
    };
  }
}

// API credentials: settings (per user) override credentials.json next to the app (for whoever packages releases).
function loadDefaultCreds() {
  const files = [path.join(app.getAppPath(), 'credentials.json'), path.join(path.dirname(app.getPath('exe')), 'credentials.json')];
  for (const f of files) { const c = readJson(f, null); if (c) return c; }
  return {};
}

module.exports = { Store, loadDefaultCreds };
