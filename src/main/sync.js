'use strict';
// Optional account connections: MyAnimeList (OAuth2 + PKCE) and Trakt (device code + PKCE S256).
// Trakt apps created since Oct 2026 get no client secret: it is sent only when one is configured.
// Tokens never reach the renderer; they live encrypted in the auth store.

const http = require('node:http');
const crypto = require('node:crypto');
const { shell } = require('electron');
const { json, http: req } = require('./sources');
const { t } = require('./i18n');

const MAL_PORT = 47615;
const MAL_REDIRECT = `http://localhost:${MAL_PORT}/callback`;
const TRAKT_AUTH = 'https://auth.trakt.tv';

function b64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

class Sync {
  constructor(auth, getCreds, getBuiltin) {
    this.auth = auth; // { get(name), set(name, value), del(name) }
    this.getCreds = getCreds; // () => ({ mal: {clientId, clientSecret}, trakt: {clientId, clientSecret} })
    this.getBuiltin = getBuiltin; // () => ({ mal: bool, trakt: bool }) keys shipped with the app
  }

  status() {
    const mal = this.auth.get('mal'); const trakt = this.auth.get('trakt'); const c = this.getCreds();
    const b = this.getBuiltin();
    return {
      mal: { connected: !!mal, user: mal?.user || null, configured: !!c.mal.clientId, builtin: b.mal },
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

module.exports = { Sync, MAL_REDIRECT };
