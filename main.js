'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, screen, Menu, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const sources = require('./src/main/sources');
const { Store, loadDefaultCreds } = require('./src/main/store');
const { Sync, MAL_REDIRECT, ANILIST_REDIRECT } = require('./src/main/sync');
const i18n = require('./src/main/i18n');
const { Updater } = require('./src/main/updater');
const { t } = i18n;

app.setName('ShowTracker');
// Portable build: keep data next to the .exe so it travels with it on a USB stick.
const portableDir = require('./src/main/portable').portableDir();
const dataDir = process.env.SHOWTRACKER_DATA || (portableDir && path.join(portableDir, 'ShowTracker-data'));
if (dataDir) app.setPath('userData', dataDir);
if (!app.requestSingleInstanceLock()) app.quit();

let win; let store; let sync; let data; let updater;
const defaults = () => loadDefaultCreds();

function creds() {
  const d = defaults(); const s = data?.settings?.creds || {};
  return {
    mal: { clientId: s.malClientId || d.mal?.clientId || '', clientSecret: s.malClientSecret || d.mal?.clientSecret || '' },
    trakt: { clientId: s.traktClientId || d.trakt?.clientId || '', clientSecret: s.traktClientSecret || d.trakt?.clientSecret || '' },
    anilist: { clientId: s.anilistClientId || d.anilist?.clientId || '' },
  };
}

function createWindow() {
  const b = data.settings.bounds;
  const visible = b && screen.getAllDisplays().some((d) => {
    const a = d.workArea; return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
  });
  win = new BrowserWindow({
    width: b?.width || 1440, height: b?.height || 900, x: visible ? b.x : undefined, y: visible ? b.y : undefined,
    minWidth: 720, minHeight: 500, backgroundColor: '#101114', title: 'ShowTracker', autoHideMenuBar: true,
    // No Windows title bar: the app header is the title bar, with the native window buttons drawn over its
    // right end (transparent, so the header and its top edge show through).
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#9097a3', height: 48 },
    icon: path.join(__dirname, 'src/renderer/icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  if (data.settings.maximized) win.maximize();
  win.loadFile(path.join(__dirname, 'src/renderer/index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); openSafe(url); } });
  win.webContents.on('context-menu', (_e, p) => showContextMenu(p));
  // Windows draws no top edge for this kind of window, so the page draws it (not while maximized).
  const sendMax = () => win.webContents.send('win:maximized', win.isMaximized());
  win.on('maximize', sendMax); win.on('unmaximize', sendMax);
  win.on('focus', () => updater?.checkIfStale());
  win.webContents.on('did-finish-load', sendMax);
  const remember = () => {
    data.settings.maximized = win.isMaximized();
    if (!win.isMaximized() && !win.isMinimized()) data.settings.bounds = win.getBounds();
  };
  win.on('close', () => { remember(); store.save(data); });
}

// Electron has no right-click menu by default: offer the usual edit actions in text fields,
// plus "Paste and add" in the add box, and Copy for selected text elsewhere.
// The renderer says (synchronously, so it arrives before the menu event) whether the right-click was on the add box.
let addBoxFocused = false;
ipcMain.on('ui:ctx-target', (e, v) => { addBoxFocused = !!v; e.returnValue = true; });

async function showContextMenu(p) {
  const f = p.editFlags || {};
  const items = [];
  if (p.isEditable) {
    // clipboard.readText() is asynchronous in recent Electron versions; accept either form.
    let clip = '';
    try { clip = String((await clipboard.readText()) ?? '').trim(); } catch {}
    if (addBoxFocused && clip) {
      items.push({ label: t('ctx.pasteAdd'), click: () => win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#add-input'); i.value = ${JSON.stringify(clip.slice(0, 2000))}; document.querySelector('#add-form').requestSubmit(); })()`) }, { type: 'separator' });
    }
    items.push(
      { role: 'undo', label: t('ctx.undo'), enabled: !!f.canUndo },
      { role: 'redo', label: t('ctx.redo'), enabled: !!f.canRedo },
      { type: 'separator' },
      { role: 'cut', label: t('ctx.cut'), enabled: !!f.canCut },
      { role: 'copy', label: t('ctx.copy'), enabled: !!f.canCopy },
      { role: 'paste', label: t('ctx.paste'), enabled: !!f.canPaste },
      { type: 'separator' },
      { role: 'selectAll', label: t('ctx.selectAll'), enabled: !!f.canSelectAll },
    );
  } else if (p.selectionText?.trim()) {
    items.push({ role: 'copy', label: t('ctx.copy') });
  }
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

function openSafe(url) {
  if (/^(https?:|stremio:)/i.test(url)) shell.openExternal(url);
}

// MyDramaList blocks plain HTTP clients, so read the page in a hidden browser window.
async function scrapeMDL(url) {
  const w = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:mdl', sandbox: true } });
  try {
    await w.loadURL(url);
    for (let i = 0; i < 16; i++) {
      const r = await w.webContents.executeJavaScript(`(() => {
        const og = (p) => document.querySelector('meta[property="og:' + p + '"]')?.content || null;
        if (!og('title')) return null;
        const li = [...document.querySelectorAll('li')];
        const field = (name) => { const el = li.find((l) => l.querySelector('b')?.textContent.trim().startsWith(name)); return el ? el.textContent.replace(el.querySelector('b').textContent, '').trim() : null; };
        let rating = null;
        for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { const j = JSON.parse(s.textContent); const v = j.aggregateRating?.ratingValue; if (v) rating = parseFloat(v); } catch {} }
        if (rating == null) { const t = document.querySelector('.deep-orange')?.textContent; if (t && !isNaN(parseFloat(t))) rating = parseFloat(t); }
        return { title: og('title'), image: og('image'), native: field('Native Title'), episodes: parseInt(field('Episodes')) || null, rating };
      })()`);
      if (r) return r;
      await new Promise((res) => setTimeout(res, 500));
    }
    throw new Error(t('err.mdlNoResponse'));
  } finally { w.destroy(); }
}

async function resolveMDL(ref) {
  let page;
  try { page = await scrapeMDL(ref.url); } catch {
    // MyDramaList sometimes blocks automated reads: fall back to searching the title from the link.
    const q = ref.id.replace(/^\d+-/, '').replace(/-/g, ' ');
    return { candidates: await sources.searchAll(q), mdl: ref.url };
  }
  const title = page.title.replace(/\s*-\s*MyDramaList.*$/i, '').replace(/\s*\(\d{4}\)\s*$/, '').trim();
  const info = { label: 'MDL', url: ref.url };
  const found = await sources.tvmazeSearch(title).catch(() => []);
  const n = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hit = found.find((f) => n(f.titles.main) === n(title)) || null;
  let show;
  if (hit) show = await sources.tvmazeShow(hit.ids.tvmaze);
  else show = { kind: 'tv', ids: {}, titles: { main: title }, cover: page.image, schedule: [], status: 'tba', total: page.episodes, fetchedAt: Date.now() };
  show.titles.native = page.native || show.titles.native || null;
  show.info = info; show.links = { ...(show.links || {}), mdl: ref.url };
  show.scoreMdl = page.rating;
  if (!show.cover) show.cover = page.image;
  if (!show.total && page.episodes && !show.schedule.length) show.total = page.episodes;
  return { show };
}

function handle(ch, fn) {
  ipcMain.handle(ch, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (e) { console.error(ch, e); return { ok: false, error: e.message || String(e) }; }
  });
}

app.whenReady().then(() => {
  store = new Store();
  data = store.load();
  data.settings ||= {};
  i18n.setLang(i18n.resolve(data.settings.lang, app.getPreferredSystemLanguages()));
  sync = new Sync(store.auth, creds, () => { const d = defaults(); return { mal: !!d.mal?.clientId, trakt: !!d.trakt?.clientId, anilist: !!d.anilist?.clientId }; });

  handle('store:load', () => data);
  // Returns the strings for the chosen language ('auto' follows the system) and makes it current in main too.
  handle('i18n:get', (pref) => {
    const system = app.getPreferredSystemLanguages();
    const lang = i18n.resolve(pref, system);
    i18n.setLang(lang);
    // Date formats: the system tag when it is the same language, else the UI language with the system region (e.g. en-ES).
    const sysTag = String(system[0] || '').toLowerCase().split('-')[0] === lang ? system[0] : null;
    const region = String(system[0] || '').split('-').slice(1).find((p) => /^[A-Z]{2}$/i.test(p));
    let locale = sysTag || (region ? `${lang}-${region.toUpperCase()}` : lang);
    try { new Intl.Locale(locale); } catch { locale = lang; }
    return { lang, locale, messages: i18n.load(lang) || {}, fallback: i18n.load(i18n.FALLBACK) || {}, available: i18n.available(), auto: i18n.resolve('auto', system) };
  });
  handle('store:save', (d) => {
    const { bounds, maximized } = data.settings;
    data = d; data.settings.bounds = bounds; data.settings.maximized = maximized;
    store.save(data);
  });
  handle('show:resolve', async (input) => {
    const ref = sources.parseInput(input);
    if (ref.type === 'unknown-url') throw new Error(t('err.unknownUrl'));
    if (ref.type === 'search') return { candidates: await sources.searchAll(ref.q) };
    if (ref.type === 'platform') {
      const q = await sources.platformTitle(ref.url);
      if (!q) return { needTitle: true, watch: ref.url };
      return { candidates: await sources.searchAll(q), watch: ref.url, q };
    }
    if (ref.type === 'mdl') return resolveMDL(ref);
    if (ref.type === 'trakt') {
      const ids = await sync.traktShowIds(ref.slug);
      const next = ids.imdb ? { type: 'imdb', id: ids.imdb } : ids.tvdb ? { type: 'tvdb', id: ids.tvdb } : null;
      if (!next) throw new Error(t('err.linkNotFound', { site: 'Trakt' }));
      return { show: await sources.fetchOne(next) };
    }
    return { show: await sources.withMalScore(await sources.fetchOne(ref)), watch: ref.watch };
  });
  handle('show:fetch', async (ref) => sources.withMalScore(await sources.fetchOne(ref)));
  handle('shows:refresh', (items) => sources.refresh(items));
  handle('import:txt', async () => {
    const r = await dialog.showOpenDialog(win, { title: t('dialog.importTxt'), filters: [{ name: t('dialog.textFiles'), extensions: ['txt'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    const items = sources.parseTxt(fs.readFileSync(r.filePaths[0], 'utf8'));
    return sources.matchTxtItems(items);
  });
  handle('backup:export', async (json) => {
    const r = await dialog.showSaveDialog(win, { title: t('dialog.export'), defaultPath: `showtracker-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled) return false;
    fs.writeFileSync(r.filePath, json);
    return true;
  });
  handle('backup:import', async () => {
    const r = await dialog.showOpenDialog(win, { title: t('dialog.importBackup'), filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    const d = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (!Array.isArray(d.shows)) throw new Error(t('err.notBackup'));
    return d;
  });
  handle('open', (url) => openSafe(url));
  handle('auth:status', () => sync.status());
  handle('mal:redirect', () => MAL_REDIRECT);
  handle('mal:connect', () => sync.malConnect());
  handle('mal:disconnect', () => sync.malDisconnect());
  handle('mal:update', (p) => sync.malUpdate(p));
  handle('mal:list', () => sync.malList());
  handle('anilist:redirect', () => ANILIST_REDIRECT);
  handle('anilist:connect', () => sync.anilistConnect());
  handle('anilist:disconnect', () => sync.anilistDisconnect());
  handle('anilist:update', (p) => sync.anilistUpdate(p));
  handle('anilist:list', () => sync.anilistList());
  handle('trakt:start', () => sync.traktStart());
  handle('trakt:poll', () => sync.traktPoll());
  handle('trakt:cancel', () => sync.traktCancel());
  handle('trakt:disconnect', () => sync.traktDisconnect());
  handle('trakt:progress', (p) => sync.traktProgress(p));
  handle('trakt:rate', (p) => sync.traktRate(p));
  handle('trakt:drop', (p) => sync.traktDrop(p));
  handle('trakt:watched', () => sync.traktWatched());
  handle('app:version', () => app.getVersion());
  handle('update:state', () => updater.state);
  handle('update:check', () => updater.check());
  handle('update:install', () => updater.install());

  createWindow();
  updater = new Updater((s) => { if (win && !win.isDestroyed()) win.webContents.send('update:state', s); });
  // Start checking once the page is up, so the notice isn't sent before anyone listens.
  win.webContents.once('did-finish-load', () => updater.start());
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
