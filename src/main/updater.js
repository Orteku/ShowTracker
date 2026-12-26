'use strict';
// Update checks against the GitHub releases of the project.
// Installed build: electron-updater downloads the new version in the background and installs it
// on restart (or when the app quits). Portable build: it can't replace itself, so we only tell the
// user and link to the release page.

const { app } = require('electron');
const { json } = require('./sources');

const OWNER = 'Orteku';
const REPO = 'ShowTracker';
const RELEASES = `https://github.com/${OWNER}/${REPO}/releases/latest`;
// updates/latest.yml in the repo (written by scripts/feed.js), so the release page stays clean.
const FEED = `https://raw.githubusercontent.com/${OWNER}/${REPO}/main/updates`;
const EVERY = 3600e3; // every hour while open, and when the window comes back after an hour away

const isPortable = () => !!require('./portable').portableDir();

// 1.10.0 > 1.9.3; ignores a leading "v" and any "-beta" suffix.
function newer(a, b) {
  const p = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((n) => Number(n) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

class Updater {
  // notify(state) sends { status, version, url } to the renderer.
  constructor(notify) {
    this.notify = notify;
    this.state = { status: 'idle', current: app.getVersion() };
    this.au = null;
    if (app.isPackaged && !isPortable()) {
      try {
        this.au = require('electron-updater').autoUpdater;
        this.au.setFeedURL({ provider: 'generic', url: FEED });
        this.au.disableDifferentialDownload = true; // no .blockmap in the release: full download
        this.au.autoDownload = true;
        this.au.autoInstallOnAppQuit = true;
        this.au.on('update-available', (i) => this.#set({ status: 'downloading', version: i.version }));
        this.au.on('update-not-available', () => this.#set({ status: 'latest' }));
        this.au.on('update-downloaded', (i) => this.#set({ status: 'ready', version: i.version }));
        this.au.on('error', (e) => this.#set({ status: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 160) }));
      } catch (e) { this.au = null; }
    }
  }

  #set(s) { this.state = { current: app.getVersion(), ...s }; this.notify(this.state); }

  start() {
    if (!app.isPackaged) return; // running from source: nothing to update
    setTimeout(() => this.check(), 3e3);
    setInterval(() => this.check(), EVERY);
  }

  // Called when the window gets focus: catches releases made while the app sat in the background.
  checkIfStale() {
    if (app.isPackaged && Date.now() - (this.lastCheck || 0) > EVERY) this.check();
  }

  async check() {
    if (!app.isPackaged) { this.#set({ status: 'dev' }); return this.state; }
    if (this.state.status === 'downloading' || this.state.status === 'ready') return this.state;
    this.lastCheck = Date.now();
    this.#set({ status: 'checking' });
    try {
      if (this.au) { await this.au.checkForUpdates(); return this.state; }
      const r = await json(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, timeout: 10000 }, 1);
      if (newer(r.tag_name, app.getVersion())) this.#set({ status: 'available', version: String(r.tag_name).replace(/^v/, ''), url: r.html_url || RELEASES });
      else this.#set({ status: 'latest' });
    } catch (e) {
      this.#set({ status: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 160) });
    }
    return this.state;
  }

  install() { if (this.au && this.state.status === 'ready') this.au.quitAndInstall(false, true); }
}

module.exports = { Updater, RELEASES };
