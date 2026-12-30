'use strict';
// Optional account connections: MyAnimeList (OAuth2 + PKCE), AniList (OAuth2 implicit grant: a
// public client, no secret) and Trakt (device code + PKCE S256).
// Trakt apps created since Oct 2026 get no client secret: it is sent only when one is configured.
// Tokens never reach the renderer; they live encrypted in the auth store.

const http = require('node:http');
const crypto = require('node:crypto');
const { shell } = require('electron');
const { json, http: req } = require('./sources');
const { t } = require('./i18n');

const MAL_PORT = 47615;
const MAL_REDIRECT = `http://localhost:${MAL_PORT}/callback`;
const ANILIST_REDIRECT = `http://localhost:${MAL_PORT}/anilist`;
const ANILIST_STATUS = { watching: 'CURRENT', completed: 'COMPLETED', dropped: 'DROPPED' };
const ANILIST_STATUS_BACK = { CURRENT: 'watching', REPEATING: 'watching', COMPLETED: 'completed', DROPPED: 'dropped', PAUSED: 'on_hold', PLANNING: 'plan_to_watch' };
const TRAKT_AUTH = 'https://auth.trakt.tv';

function b64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

class Sync {
  constructor(auth, getCreds, getBuiltin) {
    this.auth = auth; // { get(name), set(name, value), del(name) }
    this.getCreds = getCreds; // () => ({ mal: {clientId, clientSecret}, trakt: {clientId, clientSecret} })
    this.getBuiltin = getBuiltin; // () => ({ mal: bool, trakt: bool }) keys shipped with the app
  }

  status() {
    const mal = this.auth.get('mal'); const trakt = this.auth.get('trakt'); const ani = this.auth.get('anilist'); const c = this.getCreds();
    const b = this.getBuiltin();
    return {
      mal: { connected: !!mal, user: mal?.user || null, configured: !!c.mal.clientId, builtin: b.mal },
      anilist: { connected: !!ani, user: ani?.user || null, configured: !!c.anilist?.clientId, builtin: b.anilist },
      trakt: { connected: !!trakt, user: trakt?.user || null, configured: !!c.trakt.clientId, builtin: b.trakt },
    };
  }

  /* ---------------- MyAnimeList ---------------- */

  async malConnect() {
    const { clientId, clientSecret } = this.getCreds().mal;
    if (!clientId) throw new Error(t('err.malNoClientId'));
    const verifier = b64url(crypto.randomBytes(48)); // MAL only supports the "plain" PKCE method
    const state = b64url(crypto.randomBytes(12));
    const code = await this.#waitForMalCode(state, () => {
      const u = new URL('https://myanimelist.net/v1/oauth2/authorize');
      u.search = new URLSearchParams({ response_type: 'code', client_id: clientId, state, redirect_uri: MAL_REDIRECT, code_challenge: verifier, code_challenge_method: 'plain' });
      shell.openExternal(u.toString());
    });
    const body = new URLSearchParams({ client_id: clientId, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: MAL_REDIRECT });
    if (clientSecret) body.set('client_secret', clientSecret);
    const tok = await json('https://myanimelist.net/v1/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const auth = { access: tok.access_token, refresh: tok.refresh_token, expiresAt: Date.now() + tok.expires_in * 1000 };
    this.auth.set('mal', auth);
    const me = await this.#mal('GET', '/users/@me');
    this.auth.set('mal', { ...auth, user: me.name });
    return this.status();
  }

  #waitForMalCode(state, open) {
    return new Promise((resolve, reject) => {
      const servers = [];
      const done = (err, code) => { clearTimeout(timer); servers.forEach((s) => s.close()); err ? reject(err) : resolve(code); };
      const handler = (rq, rs) => {
        const u = new URL(rq.url, MAL_REDIRECT);
        if (u.pathname !== '/callback') { rs.writeHead(404).end(); return; }
        const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
        rs.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          `<!doctype html><meta charset="utf-8"><title>ShowTracker</title><body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:90vh"><p>${t(ok ? 'authPage.ok' : 'authPage.fail')}</p>`);
        ok ? done(null, u.searchParams.get('code')) : done(new Error(u.searchParams.get('error_description') || t('err.malRejected')));
      };
      let listening = 0;
      for (const host of ['127.0.0.1', '::1']) {
        const s = http.createServer(handler);
        s.on('error', () => {});
        s.listen(MAL_PORT, host, () => { if (++listening === 1) open(); });
        servers.push(s);
      }
      const timer = setTimeout(() => done(new Error(t('err.malTimeout'))), 5 * 60 * 1000);
    });
  }

  async #malToken() {
    let a = this.auth.get('mal');
    if (!a) throw new Error(t('err.malNotConnected'));
    if (Date.now() > a.expiresAt - 24 * 3600 * 1000) {
      const { clientId, clientSecret } = this.getCreds().mal;
      const body = new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: a.refresh });
      if (clientSecret) body.set('client_secret', clientSecret);
      try {
        const tok = await json('https://myanimelist.net/v1/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        a = { ...a, access: tok.access_token, refresh: tok.refresh_token, expiresAt: Date.now() + tok.expires_in * 1000 };
        this.auth.set('mal', a);
      } catch (e) {
        if (e.status === 400 || e.status === 401) { this.auth.del('mal'); throw new Error(t('err.malExpired')); }
        throw e;
      }
    }
    return a.access;
  }

  async #mal(method, path, form) {
    const token = await this.#malToken();
    const opts = { method, headers: { Authorization: `Bearer ${token}` } };
    if (form) { opts.headers['Content-Type'] = 'application/x-www-form-urlencoded'; opts.body = new URLSearchParams(form); }
    return json('https://api.myanimelist.net/v2' + path, opts);
  }

  malDisconnect() { this.auth.del('mal'); return this.status(); }

  // status: watching | completed | dropped. score: 1-10, or 0 to clear it; left out = unchanged.
  async malUpdate({ malId, watched, status = 'watching', score }) {
    const form = { status };
    if (watched != null) form.num_watched_episodes = String(watched);
    if (score != null) form.score = String(score);
    const r = await this.#mal('PATCH', `/anime/${malId}/my_list_status`, form);
    return { updatedAt: Date.parse(r.updated_at) || Date.now() };
  }

  // Full list (all statuses) so progress made elsewhere can be pulled in.
  async malList() {
    const items = [];
    let path = '/users/@me/animelist?fields=list_status,num_episodes&limit=1000&nsfw=true';
    while (path) {
      const r = await this.#mal('GET', path);
      for (const d of r.data) items.push({ malId: d.node.id, title: d.node.title, watched: d.list_status.num_episodes_watched, status: d.list_status.status, score: d.list_status.score || 0, updatedAt: Date.parse(d.list_status.updated_at) || 0 });
      path = r.paging?.next ? r.paging.next.replace('https://api.myanimelist.net/v2', '') : null;
    }
    return items;
  }

  /* ---------------- AniList ---------------- */

  // AniList sends the token in the URL fragment, which never reaches a server: the callback page
  // reads it and hands it to our local server.
  async anilistConnect() {
    const { clientId } = this.getCreds().anilist || {};
    if (!clientId) throw new Error(t('err.anilistNoClientId'));
    const token = await new Promise((resolve, reject) => {
      const servers = [];
      const done = (err, v) => { clearTimeout(timer); servers.forEach((s) => s.close()); err ? reject(err) : resolve(v); };
      const page = (msg, script = '') => `<!doctype html><meta charset="utf-8"><title>ShowTracker</title><body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:90vh"><p id="m">${msg}</p>${script}`;
      const handler = (rq, rs) => {
        const u = new URL(rq.url, ANILIST_REDIRECT);
        if (u.pathname === '/anilist') {
          rs.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('…', `<script>
            const p = new URLSearchParams(location.hash.slice(1));
            fetch('/anilist/token?' + new URLSearchParams({ t: p.get('access_token') || '', e: p.get('expires_in') || '', err: new URLSearchParams(location.search).get('error') || '' }))
              .then((r) => r.text()).then((h) => { document.getElementById('m').textContent = h; });
          </script>`));
          return;
        }
        if (u.pathname !== '/anilist/token') { rs.writeHead(404).end(); return; }
        const tok = u.searchParams.get('t');
        rs.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t(tok ? 'authPage.okAniList' : 'authPage.fail'));
        tok ? done(null, { access: tok, expiresAt: Date.now() + (Number(u.searchParams.get('e')) || 365 * 86400) * 1000 }) : done(new Error(t('err.anilistRejected')));
      };
      let listening = 0;
      for (const host of ['127.0.0.1', '::1']) {
        const s = http.createServer(handler);
        s.on('error', () => {});
        s.listen(MAL_PORT, host, () => {
          if (++listening === 1) shell.openExternal(`https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=token`);
        });
        servers.push(s);
      }
      const timer = setTimeout(() => done(new Error(t('err.malTimeout'))), 5 * 60 * 1000);
    });
    this.auth.set('anilist', token);
    let me;
    try { me = await this.#ani('query { Viewer { id name } }'); } catch (e) { this.auth.del('anilist'); throw e; }
    this.auth.set('anilist', { ...token, user: me.Viewer.name, userId: me.Viewer.id });
    return this.status();
  }

  anilistDisconnect() { this.auth.del('anilist'); return this.status(); }

  async #ani(query, variables = {}) {
    const a = this.auth.get('anilist');
    if (!a) throw new Error(t('err.anilistNotConnected'));
    if (Date.now() > a.expiresAt) { this.auth.del('anilist'); throw new Error(t('err.anilistExpired')); }
    try {
      const r = await json('https://graphql.anilist.co', {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.access}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
      if (r.errors?.length) throw new Error(r.errors[0].message);
      return r.data;
    } catch (e) {
      if (e.status === 401) { this.auth.del('anilist'); throw new Error(t('err.anilistExpired')); }
      throw e;
    }
  }

  // status: watching | completed | dropped. score: 1-10, or 0 to clear it; left out = unchanged.
  async anilistUpdate({ anilistId, watched, status = 'watching', score }) {
    const vars = { mediaId: anilistId, status: ANILIST_STATUS[status] || 'CURRENT' };
    if (watched != null) vars.progress = watched;
    if (score != null) vars.scoreRaw = score * 10; // 0-100 whatever score format the user picked
    const r = await this.#ani(`mutation ($mediaId: Int, $status: MediaListStatus, $progress: Int, $scoreRaw: Int) {
      SaveMediaListEntry(mediaId: $mediaId, status: $status, progress: $progress, scoreRaw: $scoreRaw) { updatedAt } }`, vars);
    return { updatedAt: (r.SaveMediaListEntry?.updatedAt || 0) * 1000 || Date.now() };
  }

  // The whole anime list, in the same shape as malList (status names included).
  async anilistList() {
    const a = this.auth.get('anilist');
    const r = await this.#ani(`query ($userId: Int) { MediaListCollection(userId: $userId, type: ANIME) {
      lists { entries { mediaId status progress score(format: POINT_10) updatedAt } } } }`, { userId: a.userId });
    const items = [];
    for (const l of r.MediaListCollection?.lists || []) {
      for (const e of l.entries) items.push({ anilistId: e.mediaId, watched: e.progress || 0, status: ANILIST_STATUS_BACK[e.status] || e.status, score: Math.round(e.score || 0), updatedAt: (e.updatedAt || 0) * 1000 });
    }
    return items;
  }

  /* ---------------- Trakt ---------------- */

  #traktHeaders(token) {
    const h = { 'Content-Type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': this.getCreds().trakt.clientId };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  async traktStart() {
    const { clientId, clientSecret } = this.getCreds().trakt;
    if (!clientId) throw new Error(t('err.traktNoClientId'));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const d = await json(TRAKT_AUTH + '/oauth/device/code', { method: 'POST', headers: this.#traktHeaders(), body: JSON.stringify({ client_id: clientId, code_challenge: challenge, code_challenge_method: 'S256' }) });
    d.verifier = verifier;
    this.traktPending = d;
    shell.openExternal(d.verification_url);
    return { userCode: d.user_code, url: d.verification_url, expiresIn: d.expires_in };
  }

  async traktPoll() {
    const d = this.traktPending;
    if (!d) throw new Error(t('err.traktNoPending'));
    const { clientId, clientSecret } = this.getCreds().trakt;
    const end = Date.now() + d.expires_in * 1000;
    while (Date.now() < end && this.traktPending === d) {
      await new Promise((r) => setTimeout(r, d.interval * 1000));
      const body = { code: d.device_code, client_id: clientId, code_verifier: d.verifier };
      if (clientSecret) body.client_secret = clientSecret;
      const res = await req(TRAKT_AUTH + '/oauth/device/token', { method: 'POST', headers: this.#traktHeaders(), body: JSON.stringify(body) }, 1);
      if (res.status === 200) {
        const tok = await res.json();
        const a = { access: tok.access_token, refresh: tok.refresh_token, expiresAt: (tok.created_at + tok.expires_in) * 1000 };
        this.auth.set('trakt', a);
        try {
          const me = await json('https://api.trakt.tv/users/me', { headers: this.#traktHeaders(a.access) });
          this.auth.set('trakt', { ...a, user: me.username });
        } catch {}
        this.traktPending = null;
        return this.status();
      }
      if (res.status === 400 || res.status === 429) continue; // pending / slow down
      this.traktPending = null;
      throw new Error(res.status === 418 ? t('err.traktDenied') : res.status === 410 || res.status === 404 ? t('err.traktCodeExpired') : t('err.http', { host: 'Trakt', status: res.status }));
    }
    throw new Error(t('err.traktCancelled'));
  }

  traktCancel() { this.traktPending = null; }
  traktDisconnect() {
    const a = this.auth.get('trakt');
    const { clientId, clientSecret } = this.getCreds().trakt;
    if (a?.access && clientId) req(TRAKT_AUTH + '/oauth/revoke', { method: 'POST', headers: this.#traktHeaders(), body: JSON.stringify({ token: a.access, client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) }) }, 1).catch(() => {});
    this.auth.del('trakt');
    return this.status();
  }

  async #traktToken() {
    let a = this.auth.get('trakt');
    if (!a) throw new Error(t('err.traktNotConnected'));
    if (Date.now() > a.expiresAt - 24 * 3600 * 1000) {
      const { clientId, clientSecret } = this.getCreds().trakt;
      try {
        const body = { refresh_token: a.refresh, client_id: clientId, grant_type: 'refresh_token' };
        if (clientSecret) Object.assign(body, { client_secret: clientSecret, redirect_uri: 'urn:ietf:wg:oauth:2.0:oob' });
        const tok = await json(TRAKT_AUTH + '/oauth/token', { method: 'POST', headers: this.#traktHeaders(), body: JSON.stringify(body) });
        a = { ...a, access: tok.access_token, refresh: tok.refresh_token, expiresAt: (tok.created_at + tok.expires_in) * 1000 };
        this.auth.set('trakt', a);
      } catch (e) {
        if (e.status === 400 || e.status === 401) { this.auth.del('trakt'); throw new Error(t('err.traktExpired')); }
        throw e;
      }
    }
    return a.access;
  }

  #traktIds(ids) {
    const out = {};
    if (ids.imdb) out.imdb = ids.imdb;
    if (ids.tvdb) out.tvdb = ids.tvdb;
    if (!out.imdb && !out.tvdb) throw new Error(t('err.traktNoIds'));
    return out;
  }

  async #traktPost(path, body) {
    const token = await this.#traktToken();
    await json('https://api.trakt.tv' + path, { method: 'POST', headers: this.#traktHeaders(token), body: JSON.stringify(body) });
    return { updatedAt: Date.now() };
  }

  // Marks episodes (from, to] as watched, or [to+1, from] as unwatched, in one season.
  async traktProgress({ ids, season, from, to }) {
    if (from === to) return {};
    const lo = Math.min(from, to) + 1; const hi = Math.max(from, to);
    const episodes = []; for (let n = lo; n <= hi; n++) episodes.push({ number: n });
    const show = { ids: this.#traktIds(ids), seasons: [{ number: season, episodes }] };
    return this.#traktPost(to > from ? '/sync/history' : '/sync/history/remove', { shows: [show] });
  }

  // Public show lookup (no account needed): trakt.tv/shows/<slug> → { imdb, tvdb, … }.
  async traktShowIds(slug) {
    if (!this.getCreds().trakt?.clientId) throw new Error(t('err.linkNotFound', { site: 'Trakt' }));
    const r = await json(`https://api.trakt.tv/shows/${encodeURIComponent(slug)}`, { headers: this.#traktHeaders() });
    return r.ids || {};
  }

  // Rates the whole show 1-10; null removes the rating.
  async traktRate({ ids, rating }) {
    const show = { ids: this.#traktIds(ids) };
    if (rating) return this.#traktPost('/sync/ratings', { shows: [{ ...show, rating }] });
    return this.#traktPost('/sync/ratings/remove', { shows: [show] });
  }

  // Trakt's "Drop show": hides it from progress / up next. dropped=false undoes it.
  async traktDrop({ ids, dropped }) {
    return this.#traktPost(dropped ? '/users/hidden/dropped' : '/users/hidden/dropped/remove', { shows: [{ ids: this.#traktIds(ids) }] });
  }

  async traktWatched() {
    const token = await this.#traktToken();
    const full = await json('https://api.trakt.tv/sync/watched/shows', { headers: this.#traktHeaders(token) });
    return full.map((w) => ({
      imdb: w.show.ids.imdb || null,
      tvdb: w.show.ids.tvdb || null,
      updatedAt: Date.parse(w.last_watched_at) || 0,
      seasons: Object.fromEntries((w.seasons || []).map((s) => [s.number, Math.max(0, ...s.episodes.map((e) => e.number))])),
    }));
  }
}

module.exports = { Sync, MAL_REDIRECT, ANILIST_REDIRECT };
