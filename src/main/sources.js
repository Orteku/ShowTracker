'use strict';
// Fetching and normalizing show data. Runs in the main process (no CORS limits).
// Sources: AniList (anime, no key), Jikan (MAL score, no key), TVmaze (series, no key).

const { t } = require('./i18n');

const UA = 'ShowTracker/0.2 (desktop app)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(url, opts = {}, tries = 3) {
  for (let i = 0; ; i++) {
    let res;
    try {
      const { timeout = 20000, ...rest } = opts;
      res = await fetch(url, { ...rest, headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers || {}) }, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      if (i < tries - 1) { await sleep(800 * (i + 1)); continue; }
      throw new Error(t('err.offline', { host: new URL(url).host }));
    }
    if (res.status === 429 && i < tries - 1) {
      const wait = Math.min(60, Number(res.headers.get('retry-after')) || 2 * (i + 1));
      await sleep(wait * 1000);
      continue;
    }
    if (res.status >= 500 && i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
    return res;
  }
}

async function json(url, opts, tries) {
  const res = await http(url, opts, tries);
  if (!res.ok) {
    const err = new Error(t('err.http', { host: new URL(url).host, status: res.status }));
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/* ---------------- AniList ---------------- */

const AL_FIELDS = `
  id idMal type format status episodes duration countryOfOrigin
  title { romaji english native }
  coverImage { extraLarge large color }
  averageScore
  startDate { year month day }
  siteUrl
  nextAiringEpisode { episode airingAt }
  airingSchedule(perPage: 50) { nodes { episode airingAt } }
  externalLinks { site url type }
`;

async function anilist(query, variables = {}) {
  const res = await json('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (res.errors?.length && !res.data) throw new Error('AniList: ' + res.errors[0].message);
  return res.data;
}

const STREAM_PRIORITY = ['Crunchyroll', 'Netflix', 'Amazon Prime Video', 'Disney Plus', 'HIDIVE', 'Bilibili TV', 'YouTube'];

function dateFromParts(d) {
  if (!d?.year) return { at: null, text: null };
  if (d.month && d.day) return { at: Date.UTC(d.year, d.month - 1, d.day, 12), text: null };
  return { at: null, text: d.month ? `${String(d.month).padStart(2, '0')}/${d.year}` : String(d.year) };
}

function normalizeAnime(m) {
  const sched = (m.airingSchedule?.nodes || []).map((n) => ({ s: 1, n: n.episode, at: n.airingAt * 1000 }));
  const streams = (m.externalLinks || []).filter((l) => l.type === 'STREAMING');
  streams.sort((a, b) => rank(a.site) - rank(b.site));
  function rank(site) { const i = STREAM_PRIORITY.indexOf(site); return i < 0 ? 99 : i; }
  const start = dateFromParts(m.startDate);
  const statusMap = { RELEASING: 'airing', NOT_YET_RELEASED: 'upcoming', FINISHED: 'finished', CANCELLED: 'finished', HIATUS: 'hiatus' };
  return {
    kind: 'anime',
    ids: { anilist: m.id, mal: m.idMal || null },
    titles: { main: m.title.romaji, en: m.title.english || null, native: m.title.native || null },
    cover: m.coverImage?.extraLarge || m.coverImage?.large || null,
    color: m.coverImage?.color || null,
    scoreAniList: m.averageScore ? m.averageScore / 10 : null,
    info: m.idMal ? { label: 'MAL', url: `https://myanimelist.net/anime/${m.idMal}` } : { label: 'AniList', url: m.siteUrl },
    links: { anilist: m.siteUrl, mal: m.idMal ? `https://myanimelist.net/anime/${m.idMal}` : null },
    status: statusMap[m.status] || 'tba',
    total: m.episodes || null,
    next: m.nextAiringEpisode ? { s: 1, n: m.nextAiringEpisode.episode, at: m.nextAiringEpisode.airingAt * 1000 } : null,
    schedule: sched,
    startAt: start.at,
    startText: start.text,
    network: streams[0]?.site || null,
    watchSuggest: streams[0]?.url || null,
    format: m.format,
    fetchedAt: Date.now(),
  };
}

async function anilistByIds({ anilist = [], mal = [] }) {
  const out = [];
  const chunks = (arr) => { const c = []; for (let i = 0; i < arr.length; i += 50) c.push(arr.slice(i, i + 50)); return c; };
  for (const ids of chunks(anilist)) {
    const d = await anilist_(`query($ids:[Int]){ Page(perPage:50){ media(id_in:$ids, type:ANIME){ ${AL_FIELDS} } } }`, { ids });
    out.push(...d.Page.media);
  }
  for (const ids of chunks(mal)) {
    const d = await anilist_(`query($ids:[Int]){ Page(perPage:50){ media(idMal_in:$ids, type:ANIME){ ${AL_FIELDS} } } }`, { ids });
    out.push(...d.Page.media);
  }
  return out.map(normalizeAnime);
}
const anilist_ = anilist;

async function anilistSearch(q, perPage = 6) {
  const d = await anilist(`query($q:String,$n:Int){ Page(perPage:$n){ media(search:$q, type:ANIME, sort:SEARCH_MATCH){ ${AL_FIELDS} } } }`, { q, n: perPage });
  return d.Page.media.map(normalizeAnime);
}

// Several searches in one request using GraphQL aliases (used by the .txt importer).
async function anilistMultiSearch(queries) {
  const out = [];
  for (let i = 0; i < queries.length; i += 8) {
    const part = queries.slice(i, i + 8);
    const vars = {}; const decl = []; const body = [];
    part.forEach((q, j) => {
      vars['q' + j] = q; decl.push(`$q${j}:String`);
      body.push(`r${j}: Page(perPage:1){ media(search:$q${j}, type:ANIME, sort:SEARCH_MATCH){ ${AL_FIELDS} } }`);
    });
    const d = await anilist(`query(${decl.join(',')}){ ${body.join('\n')} }`, vars);
    part.forEach((_, j) => { const m = d?.['r' + j]?.media?.[0]; out.push(m ? normalizeAnime(m) : null); });
  }
  return out;
}

/* ---------------- Jikan (MAL score, no key) ---------------- */

let jikanLast = 0; let jikanDownUntil = 0;
async function jikanScore(malId) {
  if (Date.now() < jikanDownUntil) return null; // Jikan is unofficial and sometimes down: don't slow everything else
  const wait = jikanLast + 450 - Date.now();
  if (wait > 0) await sleep(wait);
  jikanLast = Date.now();
  try {
    const d = await json(`https://api.jikan.moe/v4/anime/${malId}`, { timeout: 4000 }, 1);
    return { score: d.data?.score ?? null, members: d.data?.members ?? null };
  } catch (e) {
    if (e.status !== 404) jikanDownUntil = Date.now() + 15 * 60e3;
    return null;
  }
}

/* ---------------- TVmaze ---------------- */

function normalizeTv(show) {
  const eps = (show._embedded?.episodes || [])
    .filter((e) => e.number != null && e.season != null)
    .map((e) => ({ s: e.season, n: e.number, at: e.airstamp ? Date.parse(e.airstamp) : e.airdate ? Date.parse(e.airdate + 'T12:00:00Z') : null, name: e.name && e.name !== 'TBA' ? e.name : null, ...(e.airtime ? {} : { noTime: true }) }));
  const statusMap = { Running: 'airing', Ended: 'finished', 'To Be Determined': 'tba', 'In Development': 'upcoming' };
  const ex = show.externals || {};
  const channel = show.webChannel || show.network;
  return {
    kind: 'tv',
    ids: { tvmaze: show.id, imdb: ex.imdb || null, tvdb: ex.thetvdb || null },
    titles: { main: show.name, en: null, native: null },
    cover: show.image?.original || show.image?.medium || null,
    color: null,
    scoreTvmaze: show.rating?.average ?? null,
    info: ex.imdb ? { label: 'IMDb', url: `https://www.imdb.com/title/${ex.imdb}/` } : { label: 'TVmaze', url: show.url },
    links: { tvmaze: show.url, imdb: ex.imdb ? `https://www.imdb.com/title/${ex.imdb}/` : null },
    status: statusMap[show.status] || 'tba',
    total: null,
    next: null,
    schedule: eps,
    startAt: show.premiered ? Date.parse(show.premiered + 'T12:00:00Z') : null,
    startText: null,
    network: channel?.name || null,
    watchSuggest: pickOfficial(show),
    language: show.language || null,
    genres: show.genres || [],
    fetchedAt: Date.now(),
  };
}

function pickOfficial(show) {
  const site = show.webChannel?.officialSite || show.network?.officialSite || null;
  try {
    if (show.officialSite && site && new URL(show.officialSite).hostname.replace(/^www\./, '') === new URL(site).hostname.replace(/^www\./, '')) return show.officialSite;
  } catch {}
  return show.webChannel?.officialSite || null;
}

async function tvmazeShow(id) {
  return normalizeTv(await json(`https://api.tvmaze.com/shows/${id}?embed=episodes`));
}

// key: imdb | thetvdb
async function tvmazeLookup(key, id) {
  const res = await http(`https://api.tvmaze.com/lookup/shows?${key}=${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(t('err.http', { host: 'TVmaze', status: res.status }));
  const s = await res.json();
  return tvmazeShow(s.id);
}
const tvmazeByImdb = (imdb) => tvmazeLookup('imdb', imdb);

async function tvmazeSearch(q) {
  const res = await json(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
  return res.slice(0, 6).map((r) => normalizeTv(r.show));
}

/* ---------------- Other sites (mapped to AniList / TVmaze) ---------------- */

// A site's public page, to read the IMDb / AniList links it shows.
async function page(url) {
  const res = await http(url, { headers: { Accept: 'text/html' } }, 2);
  if (!res.ok) throw new Error(t('err.http', { host: new URL(url).host, status: res.status }));
  return res.text();
}

// Anime ID mappings between sites (arm.haglund.dev, open source). null when unknown.
async function armIds(source, id) {
  try {
    const res = await http(`https://arm.haglund.dev/api/v2/ids?source=${source}&id=${encodeURIComponent(id)}`, {}, 2);
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

async function animeFrom({ anilist, mal }) {
  if (anilist) { const [a] = await anilistByIds({ anilist: [anilist] }); if (a) return a; }
  if (mal) { const [a] = await anilistByIds({ mal: [mal] }); if (a) return a; }
  return null;
}

// LiveChart, AniDB, Anime-Planet, aniSearch, Kitsu → AniList.
async function animeFromSite(ref) {
  let id = ref.id;
  if (ref.source === 'kitsu' && !/^\d+$/.test(id)) {
    const r = await json(`https://kitsu.io/api/edge/anime?filter[slug]=${encodeURIComponent(id)}&fields[anime]=slug`, { headers: { Accept: 'application/vnd.api+json' } });
    id = r.data?.[0]?.id;
  }
  const ids = id && await armIds(ref.source, id);
  let a = ids && await animeFrom({ anilist: ids.anilist, mal: ids.myanimelist });
  // New shows can be missing from the mapping: LiveChart links to AniList and MAL on its page.
  if (!a && ref.url && ref.source === 'livechart') {
    const html = await page(ref.url);
    a = await animeFrom({ anilist: +(html.match(/anilist\.co\/anime\/(\d+)/)?.[1] || 0), mal: +(html.match(/myanimelist\.net\/anime\/(\d+)/)?.[1] || 0) });
  }
  if (!a) throw new Error(t('err.linkNotFound', { site: ref.site }));
  return a;
}

// TMDB, TheTVDB, TV Time, Serializd → TVmaze (through the IMDb or TheTVDB id).
async function tvFromSite(ref) {
  let s = null;
  if (ref.tvdb) s = await tvmazeLookup('thetvdb', ref.tvdb);
  if (!s && ref.url) {
    const html = await page(ref.url);
    const imdb = html.match(/imdb\.com\/title\/(tt\d{5,})/)?.[1];
    if (imdb) s = await tvmazeByImdb(imdb);
    const tvdb = !s && ref.source === 'tvdb' && html.match(/thetvdb\.com\/series\/(\d+)|data-id="(\d+)"/);
    if (tvdb) s = await tvmazeLookup('thetvdb', tvdb[1] || tvdb[2]);
  }
  if (!s) throw new Error(t('err.linkNotFound', { site: ref.site }));
  return s;
}

/* ---------------- Streaming platform links ---------------- */

// Platforms don't share ids, so we read the show's title (from the page, or from the link itself)
// and search for it. The pasted link becomes the show's "Watch" button.
const PLATFORM_HOSTS = /(^|\.)(crunchyroll\.com|netflix\.com|primevideo\.com|amazon\.[a-z.]+|hbomax\.com|max\.com|hbo\.com|disneyplus\.com|tv\.apple\.com|viki\.com|hidive\.com|bilibili\.tv|bilibili\.com|youtube\.com|youtu\.be|skyshowtime\.com|movistarplus\.es|atresplayer\.com|rtve\.es|filmin\.es|hulu\.com|paramountplus\.com|peacocktv\.com)$/i;
const STREMIO_HOSTS = /(^|\.)(stremio\.com|strem\.io)$/i;

function hostOf(s) { try { return new URL(s).hostname.toLowerCase(); } catch { return ''; } }

function decodeEntities(s) {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// "Watch Demon Slayer: Kimetsu no Yaiba | Netflix" → "Demon Slayer: Kimetsu no Yaiba"
function cleanPageTitle(raw) {
  let s = decodeEntities(raw || '').replace(/[\u200e\u200f]/g, '').trim();
  s = s.split(/\s+[|·]\s+/)[0];
  s = s.replace(/^(?:prime video|amazon\.[a-z.]+)\s*:\s*/i, '')
    .replace(/^(?:watch|ve|ver|mira|regarder|assista|guarda)\s+/i, '')
    .replace(/\s+[-–]\s+(?:show|series|serie)\s+[-–]\s+apple tv.*$/i, '')
    .replace(/\s*[-–:,]?\s*\(?(?:season|temporada|saison|staffel|stagione)\s+\d+\)?.*$/i, '')
    .replace(/\s+[-–]\s+(?:watch|ver)\b.*$/i, '')
    .trim();
  // Error pages, bot checks and the site's own home-page title are not a show's title.
  if (s.length < 2 || /just a moment|oops|¡?ups!?|404|not found|cannot be found|page you were looking|access denied|^(?:netflix|prime video|hbo max|max|disney\+|crunchyroll|bilibili|hidive|viki|youtube|apple tv)\b/i.test(s)) return null;
  return s;
}

// The most title-like piece of the link: /series/GG5H5XQX4/frieren-beyond-journeys-end → "frieren beyond journeys end".
const NOT_TITLE = new Set(['series', 'serie', 'show', 'shows', 'tv', 'title', 'detail', 'watch', 'play', 'browse', 'season', 'ficha', 'videos', 'video', 'gp', 'es', 'en', 'us']);
function slugTitle(url) {
  let parts;
  try { parts = new URL(url).pathname.split('/').map(decodeURIComponent); } catch { return null; }
  // An episode link's slug is the episode's name, not the show's.
  if (parts.some((p) => /^(?:watch|episode|episodio|play)$/i.test(p))) return null;
  const words = parts
    .map((p) => p.replace(/^[0-9a-z]*\d[0-9a-z]*-(?=[a-z])/i, '')) // viki: 37350c-business-proposal
    .filter((p) => /-/.test(p) && /[a-z]{3}/i.test(p) && !NOT_TITLE.has(p.toLowerCase()) && !/^entity-|^[0-9a-f-]{20,}$/i.test(p))
    .map((p) => p.replace(/[-_]+/g, ' ').trim());
  return words.sort((a, b) => b.length - a.length)[0] || null;
}

async function platformTitle(url) {
  try {
    const res = await http(url, { headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.8' }, timeout: 12000 }, 1);
    if (res.ok) {
      const html = await res.text();
      const raw = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]*)"/i)?.[1]
        || html.match(/<meta[^>]+content="([^"]*)"[^>]+property="og:title"/i)?.[1]
        || html.match(/<title[^>]*>([^<]*)/i)?.[1];
      const title = cleanPageTitle(raw);
      if (title) return title;
    }
  } catch {}
  return slugTitle(url);
}

/* ---------------- Input resolution ---------------- */

function parseInput(input) {
  const s = input.trim();
  let m;
  if ((m = s.match(/myanimelist\.net\/anime\/(\d+)/i))) return { type: 'mal', id: +m[1] };
  if ((m = s.match(/anilist\.co\/anime\/(\d+)/i))) return { type: 'anilist', id: +m[1] };
  // Shikimori uses MAL ids (an optional letter in front: /animes/z52991-…).
  if ((m = s.match(/shikimori\.(?:one|me|io)\/animes\/[a-z]?(\d+)/i))) return { type: 'mal', id: +m[1] };
  if ((m = s.match(/livechart\.me\/anime\/(\d+)/i))) return { type: 'site', source: 'livechart', site: 'LiveChart', id: m[1], url: `https://www.livechart.me/anime/${m[1]}` };
  if ((m = s.match(/anidb\.net\/(?:anime\/|perl-bin\/animedb\.pl\?.*\baid=)(\d+)/i))) return { type: 'site', source: 'anidb', site: 'AniDB', id: m[1] };
  if ((m = s.match(/anime-planet\.com\/anime\/([a-z0-9-]+)/i))) return { type: 'site', source: 'anime-planet', site: 'Anime-Planet', id: m[1].toLowerCase() };
  if ((m = s.match(/anisearch\.[a-z.]+\/anime\/(\d+)/i))) return { type: 'site', source: 'anisearch', site: 'aniSearch', id: m[1] };
  if ((m = s.match(/kitsu\.(?:io|app)\/anime\/([a-z0-9-]+)/i))) return { type: 'site', source: 'kitsu', site: 'Kitsu', id: m[1].toLowerCase() };
  if ((m = s.match(/themoviedb\.org\/tv\/(\d+)/i))) return { type: 'tvsite', source: 'tmdb', site: 'TMDB', url: `https://www.themoviedb.org/tv/${m[1]}` };
  if ((m = s.match(/serializd\.com\/show\/(?:[^/?#]*-)?(\d+)(?:[/?#]|$)/i))) return { type: 'tvsite', source: 'tmdb', site: 'Serializd', url: `https://www.themoviedb.org/tv/${m[1]}` };
  if ((m = s.match(/thetvdb\.com\/(?:\?.*\bid=(\d+)|series\/(\d+)(?:[/?#]|$))/i))) return { type: 'tvsite', source: 'tvdb', site: 'TheTVDB', tvdb: m[1] || m[2] };
  if ((m = s.match(/thetvdb\.com\/series\/([a-z0-9-]+)/i))) return { type: 'tvsite', source: 'tvdb', site: 'TheTVDB', url: `https://thetvdb.com/series/${m[1].toLowerCase()}` };
  if ((m = s.match(/tvtime\.com\/(?:[a-z]{2}\/)?show\/(\d+)/i))) return { type: 'tvsite', source: 'tvdb', site: 'TV Time', tvdb: m[1] };
  if ((m = s.match(/trakt\.tv\/shows\/([a-z0-9-]+)/i))) return { type: 'trakt', slug: m[1].toLowerCase() };
  // Stremio links carry the IMDb id (share links drop the "tt"); the link is also the Watch button.
  if (STREMIO_HOSTS.test(hostOf(s))) {
    if ((m = s.match(/strem\.io\/s\/(?:series|movie)\/(?:[^/?#]*-)?(\d{6,})/i))) return { type: 'imdb', id: 'tt' + m[1], watch: s };
    if ((m = s.match(/\b(tt\d{5,})\b/i))) return { type: 'imdb', id: m[1].toLowerCase(), watch: s };
  }
  if ((m = s.match(/\b(tt\d{5,})\b/i))) return { type: 'imdb', id: m[1].toLowerCase() };
  if (PLATFORM_HOSTS.test(hostOf(s))) return { type: 'platform', url: s };
  if ((m = s.match(/tvmaze\.com\/shows\/(\d+)/i))) return { type: 'tvmaze', id: +m[1] };
  if ((m = s.match(/mydramalist\.com\/(\d+-[^/?#]+)/i))) return { type: 'mdl', id: m[1], url: `https://mydramalist.com/${m[1]}` };
  if (/^https?:\/\//i.test(s)) return { type: 'unknown-url' };
  return { type: 'search', q: s };
}

async function fetchOne(ref) {
  switch (ref.type) {
    case 'mal': { const [a] = await anilistByIds({ mal: [ref.id] }); if (!a) throw new Error(t('err.malNotOnAniList')); return a; }
    case 'anilist': { const [a] = await anilistByIds({ anilist: [ref.id] }); if (!a) throw new Error(t('err.aniListNotFound')); return a; }
    case 'tvmaze': return tvmazeShow(ref.id);
    case 'site': return animeFromSite(ref);
    case 'tvsite': return tvFromSite(ref);
    case 'tvdb': {
      const s = await tvmazeLookup('thetvdb', ref.id);
      if (!s) throw new Error(t('err.tvmazeNotFound'));
      return s;
    }
    case 'imdb': {
      const s = await tvmazeByImdb(ref.id);
      if (!s) throw new Error(t('err.tvmazeNotFound'));
      return s;
    }
    default: throw new Error(t('err.badRef'));
  }
}

// Adds the MAL score to anime entries (rate limited by Jikan, so only when needed).
async function withMalScore(show) {
  if (show.kind === 'anime' && show.ids.mal) {
    const j = await jikanScore(show.ids.mal);
    if (j) { show.scoreMal = j.score; show.scoreMalAt = Date.now(); }
  }
  return show;
}

async function searchAll(q) {
  const [a, t] = await Promise.allSettled([anilistSearch(q), tvmazeSearch(q)]);
  const list = [];
  if (a.status === 'fulfilled') list.push(...a.value);
  if (t.status === 'fulfilled') {
    // Skip TVmaze entries that are obviously the same anime already found on AniList.
    const names = new Set(list.flatMap((x) => [x.titles.main, x.titles.en].filter(Boolean).map(norm)));
    list.push(...t.value.filter((x) => !(x.language === 'Japanese' && names.has(norm(x.titles.main)))));
  }
  const nq = norm(q);
  const rel = (x) => { const ts = [x.titles.main, x.titles.en].filter(Boolean).map(norm); return ts.includes(nq) ? 0 : ts.some((t) => t.startsWith(nq)) ? 1 : 2; };
  list.sort((x, y) => rel(x) - rel(y));
  if (!list.length && a.status === 'rejected' && t.status === 'rejected') throw new Error(t('err.noSources'));
  return list;
}
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/* ---------------- Refresh ---------------- */

// items: [{ key, kind, ids, wantMalScore }]
async function refresh(items) {
  const out = {}; const errors = [];
  const anime = items.filter((i) => i.kind === 'anime' && i.ids?.anilist);
  try {
    const got = await anilistByIds({ anilist: anime.map((i) => i.ids.anilist) });
    const byId = new Map(got.map((g) => [g.ids.anilist, g]));
    for (const i of anime) if (byId.has(i.ids.anilist)) out[i.key] = byId.get(i.ids.anilist);
  } catch (e) { errors.push(e.message); }
  for (const i of items.filter((i) => i.kind === 'tv' && i.ids?.tvmaze)) {
    try { out[i.key] = await tvmazeShow(i.ids.tvmaze); } catch (e) { errors.push(`${i.key}: ${e.message}`); }
    await sleep(250);
  }
  for (const i of anime) {
    if (i.wantMalScore && out[i.key]) await withMalScore(out[i.key]);
  }
  return { data: out, errors };
}

/* ---------------- Plain-text list importer ---------------- */

// Section headers understood in imported lists (Spanish and English).
const DAYS = { LUNES: 0, MARTES: 1, MIERCOLES: 2, 'MIÉRCOLES': 2, JUEVES: 3, VIERNES: 4, SABADO: 5, 'SÁBADO': 5, DOMINGO: 6, MONDAY: 0, TUESDAY: 1, WEDNESDAY: 2, THURSDAY: 3, FRIDAY: 4, SATURDAY: 5, SUNDAY: 6 };

function parseTxt(text) {
  const items = []; let bucket = 'backlog';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    const sec = line.match(/^-\s*(.+?)\s*-$/);
    if (sec) {
      const name = sec[1].toUpperCase();
      bucket = name in DAYS ? DAYS[name] : /PENDIENTE|BACKLOG|PENDING|LATER/.test(name) ? 'backlog' : 'upcoming';
      continue;
    }
    if (/^https?:\/\//i.test(line)) {
      const last = items[items.length - 1];
      if (last && !last.url) last.url = line.split(/\s/)[0];
      continue;
    }
    let [title, platform] = line.split(/\s+~\s+/);
    let url = null;
    const um = title.match(/https?:\/\/\S+/);
    if (um) { url = um[0]; title = title.replace(um[0], ''); }
    if (platform && /^https?:\/\//.test(platform)) { url = platform; platform = null; }
    title = title.replace(/^#/, '').replace(/~\s*$/, '').trim();
    if (title) items.push({ title, platform: platform?.trim() || null, url, bucket });
  }
  return items;
}

async function matchTxtItems(items) {
  const anime = await anilistMultiSearch(items.map((i) => i.title)).catch(() => items.map(() => null));
  const out = [];
  for (let i = 0; i < items.length; i++) {
    let match = anime[i];
    if (!match || !looksSimilar(items[i].title, match)) {
      const tv = await tvmazeSearch(items[i].title).catch(() => []);
      const t = tv.find((x) => looksSimilar(items[i].title, x));
      if (t) match = await tvmazeShow(t.ids.tvmaze).catch(() => t);
      else if (match && !looksSimilar(items[i].title, match)) match = { ...match, weak: true };
      await sleep(200);
    }
    out.push({ ...items[i], match: match || null });
  }
  return out;
}

function looksSimilar(q, show) {
  const a = norm(q);
  return [show.titles.main, show.titles.en].filter(Boolean).some((t) => {
    const b = norm(t);
    return b.includes(a.slice(0, 12)) || a.includes(b.slice(0, 12));
  });
}

module.exports = { parseInput, platformTitle, fetchOne, searchAll, refresh, withMalScore, tvmazeSearch, tvmazeShow, parseTxt, matchTxtItems, json, http, sleep };
