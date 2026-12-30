'use strict';
/* global PLATFORMS, platformByUrl, platformByName, openableUrl, I18N, loadI18n, tr, trh, rawHtml, applyStaticI18n */

const HOUR = 3600e3, DAY = 24 * HOUR;
let DAY_NAMES = [];
const REFRESH_EVERY = 30 * 60e3;

let D = { version: 1, shows: [], settings: {} };
let AUTH = { mal: {}, anilist: {}, trakt: {} };
// Which connected services can take this show (anime: MAL and/or AniList, series: Trakt).
const canMal = (d) => d?.kind === 'anime' && !!d.ids?.mal && !!AUTH.mal.connected;
const canAni = (d) => d?.kind === 'anime' && !!d.ids?.anilist && !!AUTH.anilist?.connected;
const canTrakt = (d) => d?.kind === 'tv' && !!(d.ids?.imdb || d.ids?.tvdb) && !!AUTH.trakt.connected;
let refreshing = false;

const $ = (s, el = document) => el.querySelector(s);
const board = $('#board');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const S = () => D.settings;

async function call(fn, ...args) {
  const r = await window.api[fn](...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

/* ================= Time helpers ================= */

const weekday = (ms) => (new Date(ms).getDay() + 6) % 7; // Monday = 0
// Date formatters follow the UI language (with the system region when it matches, e.g. es-ES).
let fmtTime, fmtDay, fmtShortDay;
function setupLocale() {
  const loc = I18N.locale;
  const h12 = new Intl.DateTimeFormat(loc, { hour: 'numeric' }).resolvedOptions().hour12;
  fmtTime = new Intl.DateTimeFormat(loc, { hour: h12 ? 'numeric' : '2-digit', minute: '2-digit' });
  fmtDay = new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'short' });
  fmtShortDay = new Intl.DateTimeFormat(loc, { weekday: 'short' });
  DAY_NAMES = tr('days');
}
const bucketName = (b) => (typeof b === 'number' ? DAY_NAMES[b] : tr(`bucket.${b}`));

// TVmaze gives some episodes only a date (no airtime): show the day without an invented hour.
function when(at, noTime) {
  const now = Date.now();
  const diff = at - now;
  const sameWeekish = Math.abs(diff) < 6 * DAY;
  const base = `${(sameWeekish ? fmtShortDay : fmtDay).format(at)}${noTime ? '' : ' ' + fmtTime.format(at)}`;
  return base;
}

function countdown(at, noTime) {
  const d = at - Date.now();
  if (noTime && d > -DAY && d < DAY) return tr(new Date(at).toDateString() === new Date().toDateString() ? 'time.today' : 'time.tomorrow');
  if (d <= 0) return tr('time.available');
  if (d < HOUR) return tr('time.inMinutes', { n: Math.ceil(d / 60e3) });
  if (d < DAY) return tr('time.inHours', { n: Math.round(d / HOUR) });
  return tr('time.inDays', { n: Math.round(d / DAY) });
}

/* ================= Episode model ================= */

function seasonsOf(d) {
  const map = new Map();
  for (const e of d.schedule || []) {
    if (!map.has(e.s)) map.set(e.s, []);
    map.get(e.s).push(e);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([s, eps]) => ({ s, eps: eps.sort((a, b) => a.n - b.n) }));
}

function defaultSeason(d) {
  if (d.kind === 'anime') return 1;
  const now = Date.now();
  const ss = seasonsOf(d);
  if (!ss.length) return 1;
  let idx = -1;
  ss.forEach((x, i) => { if (x.eps.some((e) => e.at && e.at <= now)) idx = i; });
  if (idx === -1) return ss[0].s;
  const nextS = ss[idx + 1];
  if (nextS && nextS.eps[0]?.at && nextS.eps[0].at - now < 30 * DAY && ss[idx].eps.every((e) => e.at && e.at <= now)) return nextS.s;
  return ss[idx].s;
}

function track(show) {
  const d = show.data; const now = Date.now();
  if (!d) return { eps: [], watched: 0, airedCount: 0, season: 1 };
  const season = d.kind === 'anime' ? 1 : (show.season ?? defaultSeason(d));
  const w = show.watched?.[season] || 0;
  let eps = [];
  if (d.kind === 'anime') {
    const map = new Map();
    for (const e of d.schedule || []) map.set(e.n, e.at);
    if (d.next) map.set(d.next.n, d.next.at);
    const total = show.totalOverride || d.total || 0;
    const count = Math.max(total, map.size ? Math.max(...map.keys()) : 0, w);
    for (let n = 1; n <= count; n++) {
      const at = map.get(n) ?? null;
      let aired;
      if (at != null) aired = at <= now;
      else if (d.next) aired = n < d.next.n;
      else if (d.status === 'finished') aired = true;
      else if (d.status === 'airing' && !map.size) aired = null;
      else aired = false;
      eps.push({ n, at, aired });
    }
  } else {
    eps = (d.schedule || []).filter((e) => e.s === season).sort((a, b) => a.n - b.n)
      // Date-only episodes count as aired once their date is over, not at TVmaze's placeholder noon.
      .map((e) => ({ n: e.n, at: e.at, name: e.name, noTime: e.noTime, aired: e.at != null ? e.at + (e.noTime ? 12 * HOUR : 0) <= now : false }));
    const manual = !(d.schedule || []).length;
    const target = show.totalOverride || (manual ? d.total : 0) || 0;
    for (let n = eps.length + 1; n <= Math.max(target, manual ? w : 0); n++) eps.push({ n, at: null, aired: manual ? null : false });
  }
  const airedCount = eps.filter((e) => e.aired === true).length;
  const nextEp = eps.find((e) => e.aired === false) || null;
  const airedWithDate = eps.filter((e) => e.aired === true && e.at);
  const prevEp = airedWithDate[airedWithDate.length - 1] || null;

  // Delay: weekly show whose next episode did not land a week after the previous one,
  // or whose announced date moved later since we first saw it.
  let delay = null;
  if (nextEp && prevEp && d.status !== 'finished') {
    const gaps = [];
    for (let i = Math.max(1, airedWithDate.length - 4); i < airedWithDate.length; i++) gaps.push(airedWithDate[i].at - airedWithDate[i - 1].at);
    gaps.sort((a, b) => a - b);
    const med = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    const weekly = med > 6 * DAY && med < 8 * DAY;
    const due = prevEp.at + 7 * DAY;
    const seen = show.expected?.[`${season}:${nextEp.n}`];
    if (weekly && nextEp.at && nextEp.at > due + DAY) delay = { n: nextEp.n, due, now: nextEp.at, nowNoTime: nextEp.noTime };
    else if (weekly && !nextEp.at && now > due + 6 * HOUR) delay = { n: nextEp.n, due, now: null };
    else if (seen && nextEp.at && nextEp.at > seen + 12 * HOUR) delay = { n: nextEp.n, due: seen, now: nextEp.at, nowNoTime: nextEp.noTime };
  }
  return { eps, watched: w, airedCount, nextEp, prevEp, delay, season, total: eps.length };
}

function allEps(d) {
  if (d.kind === 'anime') {
    const list = [...(d.schedule || [])];
    if (d.next && !list.some((e) => e.n === d.next.n)) list.push(d.next);
    return list;
  }
  return d.schedule || [];
}
function globalNext(d) {
  const now = Date.now();
  if (d.kind === 'anime' && d.next) return d.next;
  return allEps(d).filter((e) => e.at && e.at > now).sort((a, b) => a.at - b.at)[0] || null;
}
function globalPrev(d) {
  const now = Date.now();
  return allEps(d).filter((e) => e.at && e.at <= now).sort((a, b) => b.at - a.at)[0] || null;
}

function autoBucket(show, t = track(show)) {
  const d = show.data; const now = Date.now();
  if (!d) return 'backlog';
  const gn = globalNext(d); const gp = globalPrev(d);
  const caughtUp = t.watched >= t.airedCount;
  if (gn?.at) {
    const daysTo = (gn.at - now) / DAY;
    // A premiere (first episode of the show or of a new season) waits in "Próximos estrenos" until it airs.
    const premiere = gn.n === 1;
    if (premiere) { if (caughtUp || !gp) return 'upcoming'; }
    else if (daysTo <= 21) return weekday(gn.at);
  }
  if (gp) {
    // A show you followed while it aired stays on its day after its last episode, unless the user
    // turned on "move finished shows to Backlog after N days". One added after it had finished
    // (an old show to catch up on) goes to Backlog after 10 days, as before.
    const followed = gp.at > (show.addedAt || 0) - 10 * DAY;
    const keep = !followed ? 10 * DAY : S().autoBacklog ? (S().autoBacklogDays ?? 7) * DAY : Infinity;
    if (now - gp.at < keep) return weekday(gp.at);
  }
  if (!gp && (d.status === 'upcoming' || d.status === 'tba' || (d.startAt && d.startAt > now))) return 'upcoming';
  return 'backlog';
}

function bucketOf(show, t) {
  if (show.status) return show.status; // 'completed' | 'dropped'
  return show.day ?? autoBucket(show, t);
}

/* ================= Display helpers ================= */

function titleOf(show) {
  if (show.customTitle) return show.customTitle;
  const t = show.data?.titles || {};
  if (show.data?.kind === 'anime' && S().titleLang === 'english' && t.en) return t.en;
  return t.main || tr('untitled');
}
function altTitles(show) {
  const t = show.data?.titles || {}; const main = titleOf(show);
  return [t.main, t.en, t.native].filter((x) => x && x !== main);
}
function scoreOf(show) {
  const d = show.data || {};
  if (d.scoreMal) return { v: d.scoreMal, src: 'MyAnimeList' };
  if (d.scoreMdl) return { v: d.scoreMdl, src: 'MyDramaList' };
  if (d.scoreAniList) return { v: d.scoreAniList, src: 'AniList' };
  if (d.scoreTvmaze) return { v: d.scoreTvmaze, src: 'TVmaze' };
  return null;
}
// Logos: bundled favicons for known sites (icons/<id>.png); for any other site, its own /favicon.ico.
const SITE_ICONS = { MAL: 'mal', MyAnimeList: 'mal', AniList: 'anilist', IMDb: 'imdb', TVmaze: 'tvmaze', MDL: 'mdl', MyDramaList: 'mdl', Trakt: 'trakt' };
function iconFor(p, url) {
  if (p?.id && p.id !== 'web') return `icons/${p.id}.png`;
  try { const u = new URL(url); if (/^https?:$/.test(u.protocol)) return `${u.origin}/favicon.ico`; } catch {}
  return null;
}
const logoHtml = (src, cls = 'site-ic') => (src ? `<img class="${cls}" src="${esc(src)}" alt="" draggable="false">` : '');
const siteLogo = (label) => (SITE_ICONS[label] ? logoHtml(`icons/${SITE_ICONS[label]}.png`) : '');
// Watch button: the logo sits on a dark tab (so any logo reads well) joined to the platform-coloured ▶ part.
const watchInner = (w, withName) => `${w.icon ? `<span class="wlogo">${logoHtml(w.icon)}</span>` : ''}<span class="wplay">▶${withName ? ` ${esc(w.name)}` : ''}</span>`;

function watchOf(show) {
  const d = show.data || {};
  const url = show.watchUrl || null;
  if (url) { const p = platformByUrl(url); return { url, name: p?.name || tr('watch'), color: p?.color || '#5B6270', icon: iconFor(p, url), direct: true }; }
  const p = platformByName(show.platform) || platformByName(d.network) || platformByUrl(d.watchSuggest);
  if (d.watchSuggest && (!show.platform || platformByUrl(d.watchSuggest)?.id === p?.id)) {
    const pp = platformByUrl(d.watchSuggest);
    return { url: d.watchSuggest, name: pp?.name || p?.name || tr('watch'), color: pp?.color || p?.color || '#5B6270', icon: iconFor(pp || p, d.watchSuggest), direct: true, suggested: true };
  }
  if (p) return { url: p.search.replace('%s', encodeURIComponent(titleOf(show))), name: p.name, color: p.color, icon: iconFor(p), direct: false };
  return null;
}

function epState(e, t) {
  if (e.n <= t.watched) return 'w';
  if (t.delay && e.n === t.delay.n) return 'late';
  if (e.aired === true) return 'aired';
  if (e.aired === null) return 'unk';
  return 'fut';
}
function epTitle(e, t) {
  const st = epState(e, t);
  const label = tr({ w: 'ep.watched', late: 'ep.late', aired: 'ep.aired', unk: 'ep.unknown', fut: 'ep.future' }[st]);
  const date = e.at ? ` · ${fmtDay.format(e.at)}${e.noTime ? '' : ' ' + fmtTime.format(e.at)}` : '';
  return tr(e.name ? 'ep.labelNamed' : 'ep.label', { n: e.n, name: e.name, state: label }) + date;
}

function boxesHtml(t, max) {
  let list = t.eps;
  if (!list.length) return '';
  let pre = '';
  if (list.length > max) {
    const end = Math.min(list.length, Math.max(t.airedCount, t.watched) + 3);
    const start = Math.max(0, end - max);
    if (start > 0) pre = `<span class="box-more">${start}…</span>`;
    list = list.slice(start, start + max);
  }
  return `<div class="boxes">${pre}${list.map((e) => `<button type="button" class="box ${epState(e, t)}" data-act="ep" data-n="${e.n}" aria-label="${esc(epTitle(e, t))}" title="${esc(epTitle(e, t))}"></button>`).join('')}</div>`;
}

function statusLine(show, t) {
  const d = show.data || {};
  const parts = [];
  if (t.delay) parts.push(`<span class="late-txt">${trh('status.late', { due: fmtDay.format(t.delay.due) })}${t.delay.now ? trh('status.lateNow', { when: when(t.delay.now, t.delay.nowNoTime) }) : trh('status.lateNoDate')}</span>`);
  else if (t.nextEp?.at) parts.push(`${trh('ep.short', { n: t.nextEp.n })} · ${esc(when(t.nextEp.at, t.nextEp.noTime || !shows('time')))} <span class="muted">(${esc(countdown(t.nextEp.at, t.nextEp.noTime || !shows('time')))})</span>`);
  else {
    const gn = d && globalNext(d);
    if (gn?.at) parts.push(`${d.kind === 'tv' ? trh('season.short', { s: gn.s }) + ' ' : ''}${trh('ep.short', { n: gn.n })} · ${esc(fmtDay.format(gn.at))}`);
    else if (d.status === 'finished') parts.push(trh('status.finished'));
    else if (d.status === 'upcoming' || d.status === 'tba') parts.push(d.startText ? trh('status.premiere', { date: d.startText }) : trh('status.tba'));
  }
  const pend = Math.max(0, t.airedCount - t.watched);
  if (pend && shows('pending')) parts.push(`<span class="pend-txt">${trh('status.unwatched', { n: pend })}</span>`);
  return parts.join(' · ');
}

// The watched count is a button: clicking it turns it into a number field to type the episode directly.
let editingCount = false;
function countHtml(t) {
  const tot = t.total || '?';
  return `<button type="button" class="count" data-act="count" title="${trh(t.total ? 'count.title' : 'count.titleUnknown')} · ${trh('count.editHint')}">${t.watched}<small>/${tot}</small></button>`;
}

function editCount(btn, show) {
  const t = track(show);
  const input = document.createElement('input');
  input.type = 'number'; input.min = '0'; input.className = 'count-input'; input.value = String(t.watched);
  if (t.total) input.max = String(t.total);
  input.setAttribute('aria-label', tr('edit.watched'));
  const holder = btn.closest('[draggable]'); if (holder) holder.draggable = false;
  btn.replaceWith(input);
  editingCount = true;
  input.focus(); input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return; done = true;
    editingCount = false;
    const n = Math.max(0, Math.floor(Number(input.value)));
    if (commit && input.value !== '' && Number.isFinite(n) && n !== t.watched) setWatched(show, t.season, n);
    else render();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

/* ================= Rendering ================= */

function render() {
  // Don't redraw under the user's fingers while they type a count; it redraws when they finish.
  if (editingCount) return;
  const view = S().view || 'grid';
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  const groups = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], upcoming: [], backlog: [], completed: [], dropped: [] };
  for (const show of D.shows) {
    const t = track(show);
    const b = bucketOf(show, t);
    (groups[b] || groups.backlog).push({ show, t });
  }
  const timeKey = ({ show, t }) => {
    const at = t.nextEp?.at || (show.data && globalNext(show.data)?.at) || t.prevEp?.at;
    if (!at) return 1e9;
    const dt = new Date(at); return dt.getHours() * 60 + dt.getMinutes();
  };
  for (let i = 0; i < 7; i++) groups[i].sort((a, b) => timeKey(a) - timeKey(b) || titleOf(a.show).localeCompare(titleOf(b.show)));
  const upAt = ({ show }) => (show.data && (globalNext(show.data)?.at || show.data.startAt)) || 9e15;
  groups.upcoming.sort((a, b) => upAt(a) - upAt(b));
  groups.backlog.sort((a, b) => titleOf(a.show).localeCompare(titleOf(b.show)));
  // Most recently finished first.
  for (const b of ['completed', 'dropped']) groups[b].sort((a, b2) => (b2.show.finishedAt || 0) - (a.show.finishedAt || 0) || titleOf(a.show).localeCompare(titleOf(b2.show)));

  if (!D.shows.length) {
    board.innerHTML = `<div class="empty">
      <h2>${trh('empty.title')}</h2>
      <p>${trh('empty.add')}</p>
      <p>${trh('empty.auto')}</p>
      <p><button type="button" class="btn" data-act="import-txt">${trh('empty.import')}</button></p>
    </div>`;
    return;
  }
  const scroll = board.scrollTop;
  board.innerHTML = view === 'grid' ? gridHtml(groups) : listHtml(groups);
  board.scrollTop = scroll;
}

function gridHtml(g) {
  const today = weekday(Date.now());
  const fold = S().gridFold || {};
  const tpl = DAY_NAMES.map((_, i) => (fold[i] ? '44px' : 'minmax(150px, 230px)')).join(' ');
  const cols = DAY_NAMES.map((name, i) => `
    <section class="day-col ${i === today ? 'today' : ''} ${fold[i] ? 'folded' : ''}" data-bucket="${i}" aria-label="${esc(name)}">
      <h2><button type="button" class="fold" data-fold="${i}" aria-expanded="${!fold[i]}" title="${trh(fold[i] ? 'grid.unfold' : 'grid.fold', { day: name })}">
        <span class="name">${esc(name)}</span><small>${g[i].length || ''}</small></button></h2>
      ${fold[i] ? '' : `<div class="drop">${g[i].map((x) => cardHtml(x, i)).join('') || `<p class="hint">${trh('hint.dropHere')}</p>`}</div>`}
    </section>`).join('');
  return `<div class="week" style="grid-template-columns:${tpl}">${cols}</div>
    ${shelf('upcoming', g.upcoming, false)}
    ${shelf('backlog', g.backlog, false)}
    ${shelf('completed', g.completed, false)}
    ${shelf('dropped', g.dropped, false)}`;
}

function shelf(bucket, items, def) {
  const open = S().gridOpen || {};
  return `<details class="shelf" data-bucket="${bucket}" data-store="gridOpen" ${(bucket in open ? open[bucket] : def) ? 'open' : ''}>
    <summary><h2>${trh(`bucket.${bucket}`)} <small>${items.length}</small></h2></summary>
    <div class="shelf-row">${items.map((x) => cardHtml(x, bucket)).join('') || `<p class="hint">${trh(`hint.${bucket}`)}</p>`}</div></details>`;
}

function cardHtml({ show, t }, bucket) {
  const d = show.data || {};
  const sc = scoreOf(show);
  const w = watchOf(show);
  const pend = Math.max(0, t.airedCount - t.watched);
  const gn = show.data && globalNext(show.data);
  let chip = '';
  if (bucket === 'upcoming') {
    const at = gn?.at || d.startAt;
    chip = `<span class="chip date">${at ? esc(fmtDay.format(at)) : esc(d.startText || tr('card.tba'))}</span>`;
  } else if ((bucket === 'completed' || bucket === 'dropped') && show.rating) {
    chip = `<span class="chip mine" title="${trh('rate.yours')}">♥ ${show.rating}</span>`;
  } else if (typeof bucket === 'number' && shows('time')) {
    const ne = t.nextEp?.at ? t.nextEp : gn;
    const at = ne?.at;
    if (at && weekday(at) === bucket && at - Date.now() < 7 * DAY && at > Date.now() && !ne.noTime) chip = `<span class="chip time">${esc(fmtTime.format(at))}</span>`;
    else if (t.prevEp?.at && weekday(t.prevEp.at) === bucket && Date.now() - t.prevEp.at < 7 * DAY) chip = `<span class="chip done" title="${trh('card.airedThisWeek')}">${t.prevEp.noTime ? '' : esc(fmtTime.format(t.prevEp.at)) + ' '}✓</span>`;
  }
  // "Premiere" while the first episode of this season is new (under a week) and not watched yet.
  const ep1 = t.eps?.[0];
  const premiere = ep1?.n === 1 && ep1.at && ep1.at <= Date.now() && Date.now() - ep1.at < 7 * DAY && t.watched === 0;
  const tip = [titleOf(show), ...altTitles(show)].join('\n');
  const bar = t.total > 26
    ? `<div class="bar" title="${trh('card.bar', { w: t.watched, a: t.airedCount, t: t.total })}"><i class="w" style="width:${(100 * t.watched) / t.total}%"></i><i class="a" style="width:${(100 * Math.max(0, t.airedCount - t.watched)) / t.total}%"></i></div>`
    : boxesHtml(t, 26);
  return `<article class="card" draggable="true" data-key="${show.key}" style="${d.color ? `--tint:${d.color}` : ''}">
    <div class="poster">
      ${d.cover ? `<img src="${esc(d.cover)}" alt="" loading="lazy" draggable="false">` : `<div class="noimg">${esc(titleOf(show).slice(0, 2))}</div>`}
      <div class="chips">${chip}${premiere ? `<span class="chip new">${trh('card.premiere')}</span>` : ''}${t.delay ? `<span class="chip late">${trh('card.delay')}</span>` : ''}</div>
      ${pend && shows('pending') ? `<span class="pend" title="${trh('card.unwatched', { n: pend })}">+${pend}</span>` : ''}
      ${sc && shows('score') ? `<span class="score" title="${trh('card.scoreOn', { site: sc.src })}">★ ${sc.v.toFixed(1)}</span>` : ''}
      <button type="button" class="more" data-act="menu" aria-label="${trh('card.options', { title: titleOf(show) })}">⋯</button>
    </div>
    <h3 class="title" title="${esc(tip)}">${esc(titleOf(show))}</h3>
    ${bar}
    <div class="controls">
      <button type="button" class="pm" data-act="dec" aria-label="${trh('card.dec')}">−</button>
      ${countHtml(t)}
      <button type="button" class="pm" data-act="inc" aria-label="${trh('card.inc')}">+</button>
      ${w ? `<button type="button" class="watch" data-act="watch" style="--pc:${w.color}" title="${trh(w.direct ? 'card.watchOn' : 'card.searchOn', { name: w.name })}" aria-label="${trh('card.watchOn', { name: w.name })}">${watchInner(w, false)}</button>` : `<button type="button" class="watch none" data-act="edit" title="${trh('card.addLink')}" aria-label="${trh('card.addLink')}">＋▶</button>`}
    </div>
  </article>`;
}

function listHtml(g) {
  const today = weekday(Date.now());
  const open = S().open || {};
  const isOpen = (k, def) => (k in open ? open[k] : def);
  const section = (bucket, title, sub, items, def) => `
    <details class="lday ${bucket === today ? 'today' : ''}" data-bucket="${bucket}" ${isOpen(bucket, def) ? 'open' : ''}>
      <summary><h2>${esc(title)}</h2><span class="sub">${esc(sub)}</span><span class="n">${items.length}</span></summary>
      <div class="rows">${items.map((x) => rowHtml(x, bucket)).join('') || `<p class="hint">${trh('hint.dropShows')}</p>`}</div>
    </details>`;
  return `<div class="list">
    ${DAY_NAMES.map((n, i) => section(i, n, i === today ? tr('time.today') : '', g[i], true)).join('')}
    ${['upcoming', 'backlog', 'completed', 'dropped'].map((b) => section(b, bucketName(b), '', g[b], false)).join('')}
  </div>`;
}

function rowHtml({ show, t }) {
  const d = show.data || {};
  const sc = scoreOf(show); const w = watchOf(show);
  const alt = altTitles(show);
  return `<article class="row" draggable="true" data-key="${show.key}">
    ${d.cover ? `<img class="thumb" src="${esc(d.cover)}" alt="" loading="lazy" draggable="false">` : '<div class="thumb noimg"></div>'}
    <div class="info">
      <h3>${esc(titleOf(show))} ${sc && shows('score') ? `<span class="score-inline" title="${trh('card.scoreOn', { site: sc.src })}">★ ${sc.v.toFixed(1)}</span>` : ''}${d.kind === 'tv' && t.season ? ` <span class="tag">T${t.season}</span>` : ''}</h3>
      ${alt.length ? `<p class="alt">${alt.map(esc).join(' · ')}</p>` : ''}
      <p class="meta">${statusLine(show, t)}</p>
    </div>
    <div class="eps">${boxesHtml(t, 40)}</div>
    <div class="controls">
      <button type="button" class="pm" data-act="dec" aria-label="${trh('card.dec')}">−</button>
      ${countHtml(t)}
      <button type="button" class="pm" data-act="inc" aria-label="${trh('card.inc')}">+</button>
      ${w ? `<button type="button" class="watch wide" data-act="watch" style="--pc:${w.color}" title="${trh(w.direct ? 'card.watchOn' : 'card.searchOn', { name: w.name })}">${watchInner(w, true)}</button>` : `<button type="button" class="watch wide none" data-act="edit">${trh('card.addLinkShort')}</button>`}
      ${d.info ? (SITE_ICONS[d.info.label]
        ? `<button type="button" class="info-logo" data-act="info" title="${trh('card.infoOn', { site: d.info.label })}" aria-label="${trh('card.infoOn', { site: d.info.label })}">${logoHtml(`icons/${SITE_ICONS[d.info.label]}.png`)}</button>`
        : `<button type="button" class="btn small" data-act="info" title="${trh('card.infoOn', { site: d.info.label })}">${esc(d.info.label)}</button>`) : ''}
      <button type="button" class="icon-btn" data-act="menu" aria-label="${trh('card.options', { title: titleOf(show) })}">⋯</button>
    </div>
  </article>`;
}

/* ================= Persistence ================= */

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => window.api.save(D), 300);
}
window.addEventListener('beforeunload', () => { clearTimeout(saveTimer); window.api.save(D); });

/* ================= Toasts ================= */

function toast(msg, { error = false, action = null, ms = 5000 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn small'; b.textContent = action.label;
    b.onclick = () => { el.remove(); action.fn(); };
    el.append(b);
  }
  const x = document.createElement('button'); x.type = 'button'; x.className = 'x'; x.setAttribute('aria-label', tr('toast.close')); x.textContent = '×';
  x.onclick = () => el.remove(); el.append(x);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), error ? ms * 2 : ms);
}

/* ================= Shows: add / progress / sync ================= */

const findShow = (key) => D.shows.find((s) => s.key === key);

function duplicateOf(d) {
  return D.shows.find((s) => {
    const a = s.data?.ids || {}; const b = d.ids || {};
    return (a.anilist && a.anilist === b.anilist) || (a.mal && a.mal === b.mal) || (a.tvmaze && a.tvmaze === b.tvmaze) || (s.data?.links?.mdl && s.data.links.mdl === d.links?.mdl);
  });
}

function makeShow(d, extra = {}) {
  const show = { key: uid(), addedAt: Date.now(), data: d, watched: {}, day: null, watchUrl: null, platform: null, expected: {}, ...extra };
  if (d.kind === 'tv') show.season = defaultSeason(d);
  return show;
}

function addShow(d, extra) {
  const dup = duplicateOf(d);
  if (dup) { toast(tr('toast.duplicate', { title: titleOf(dup) })); flash(dup.key); return dup; }
  const show = makeShow(d, extra);
  if (autoBucket(show) === 'upcoming') show.premierePending = true;
  D.shows.push(show);
  save(); render();
  const b = bucketOf(show);
  toast(tr('toast.added', { title: titleOf(show), where: bucketName(b) }), { action: { label: tr('action.edit'), fn: () => openEdit(show.key) } });
  flash(show.key);
  return show;
}

function flash(key) {
  requestAnimationFrame(() => {
    const el = board.querySelector(`[data-key="${key}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600);
  });
}

const pendingSync = new Map();

function setWatched(show, season, n) {
  const t = track(show);
  const max = t.total ? Math.max(t.total, 0) : Infinity;
  n = Math.max(0, Math.min(n, show.data?.kind === 'anime' && !show.data.total && !show.totalOverride ? Infinity : max));
  const old = show.watched[season] || 0;
  if (n === old) return;
  show.watched[season] = n;
  show.progressAt = Date.now();
  save(); render();
  queueSync(show, season, old, n);
  // Just watched the last episode of the whole show: offer to rate and complete it.
  if (n > old && !show.status && isFinale(show, season, n)) openComplete(show, { auto: true });
}

// True when episode n of this season is the very last one of the show.
function isFinale(show, season, n) {
  const d = show.data; if (!d) return false;
  if (d.kind === 'anime') { const total = show.totalOverride || d.total; return !!total && n >= total; }
  if (d.status !== 'finished') return false;
  const ss = seasonsOf(d); const last = ss[ss.length - 1];
  return !!last && last.s === season && n >= last.eps.length;
}

function step(show, dir) {
  const t = track(show);
  if (dir > 0 && t.total && t.watched >= t.total && show.data?.kind === 'tv') {
    // Finished the season: jump to the next one if it exists.
    const ss = seasonsOf(show.data).map((x) => x.s);
    const nxt = ss[ss.indexOf(t.season) + 1];
    if (nxt != null) {
      show.season = nxt;
      toast(tr('toast.nextSeason', { title: titleOf(show), s: nxt }));
      setWatched(show, nxt, (show.watched[nxt] || 0) + 1);
      return;
    }
  }
  setWatched(show, t.season, t.watched + dir);
}

function queueSync(show, season, from, to) {
  const d = show.data || {};
  if (!canMal(d) && !canAni(d) && !canTrakt(d)) return;
  const k = `${show.key}:${season}`;
  const p = pendingSync.get(k) || { from };
  clearTimeout(p.timer);
  p.timer = setTimeout(async () => {
    pendingSync.delete(k);
    const now = show.watched[season] || 0;
    const jobs = [];
    if (canMal(d)) jobs.push(call('malUpdate', { malId: d.ids.mal, watched: now, status: show.status || 'watching' }));
    if (canAni(d)) jobs.push(call('anilistUpdate', { anilistId: d.ids.anilist, watched: now, status: show.status || 'watching' }));
    if (canTrakt(d) && now !== p.from) jobs.push(call('traktProgress', { ids: d.ids, season, from: p.from, to: now }));
    for (const r of await Promise.allSettled(jobs)) {
      if (r.status === 'rejected') toast(tr('toast.syncFailed', { title: titleOf(show), error: r.reason.message }), { error: true });
    }
    if (jobs.length) { show.syncedAt = Date.now(); save(); }
  }, 1500);
  pendingSync.set(k, p);
}

/* ================= Premiere notices ================= */

// Remembers which shows were waiting in "Próximos estrenos"; when one has aired, say where it went.
function checkPremieres() {
  let changed = false;
  for (const s of D.shows) {
    if (s.status || !s.data) continue;
    const auto = autoBucket(s);
    if (auto === 'upcoming') { if (!s.premierePending) { s.premierePending = true; changed = true; } continue; }
    if (!s.premierePending) continue;
    delete s.premierePending; changed = true;
    const b = bucketOf(s);
    if (typeof b !== 'number') continue;
    const msg = tr('toast.premiered', { title: titleOf(s), day: DAY_NAMES[b] });
    toast(msg, { ms: 15000 });
    if (!document.hasFocus()) { try { new Notification('ShowTracker', { body: msg, silent: false }); } catch {} }
  }
  if (changed) save();
}

/* ================= Refresh ================= */

async function refreshAll({ quiet = false } = {}) {
  if (refreshing) return;
  refreshing = true;
  $('#btn-refresh').classList.add('spin');
  try {
    const items = D.shows.filter((s) => !s.status && s.data?.ids && (s.data.ids.anilist || s.data.ids.tvmaze)).map((s) => ({
      key: s.key, kind: s.data.kind, ids: s.data.ids,
      wantMalScore: s.data.kind === 'anime' && !!s.data.ids.mal && (!s.data.scoreMalAt || Date.now() - s.data.scoreMalAt > DAY),
    }));
    const { data, errors } = await call('refresh', items);
    for (const s of D.shows) {
      const nd = data[s.key];
      if (!nd) continue;
      const od = s.data || {};
      if (od.links?.mdl) { nd.info = od.info; nd.links = { ...nd.links, mdl: od.links.mdl }; nd.scoreMdl = od.scoreMdl; }
      if (!nd.titles.native && od.titles?.native) nd.titles.native = od.titles.native;
      if (nd.scoreMal == null && od.scoreMal != null) { nd.scoreMal = od.scoreMal; nd.scoreMalAt = od.scoreMalAt; }
      s.data = nd;
      if (nd.kind === 'tv' && s.season == null) s.season = defaultSeason(nd);
      const t = track(s);
      if (t.nextEp?.at) {
        s.expected ||= {};
        const k = `${t.season}:${t.nextEp.n}`;
        if (!(k in s.expected)) s.expected[k] = t.nextEp.at;
        const keys = Object.keys(s.expected); if (keys.length > 30) delete s.expected[keys[0]];
      }
    }
    S().lastRefresh = Date.now();
    await pullAccounts();
    save(); render(); checkPremieres();
    if (errors.length && !quiet) toast(tr('toast.refreshPartial', { error: errors[0] }), { error: true });
    else if (!quiet) toast(tr('toast.refreshed'));
  } catch (e) {
    if (!quiet) toast(tr('toast.refreshFailed', { error: e.message }), { error: true });
  } finally {
    refreshing = false;
    $('#btn-refresh').classList.remove('spin');
  }
}

// Two-way sync with the connected accounts. Brings in progress, status and score made elsewhere
// (MAL website, Trakt apps) when newer than ours, adds anime from the MAL "Watching" list, and sends
// MAL the anime it doesn't have yet. Runs on start, on refresh and after connecting (unless turned off).
const MAL_STATUS = { completed: 'completed', dropped: 'dropped', watching: null };
// MAL and AniList are synced the same way; only the names differ.
const ANIME_SERVICES = {
  mal: { name: 'MyAnimeList', list: 'malList', update: 'malUpdate', idKey: 'mal', entryId: 'malId', arg: 'malId', pushed: 'malPushed', ignore: 'syncIgnore', ref: 'mal' },
  anilist: { name: 'AniList', list: 'anilistList', update: 'anilistUpdate', idKey: 'anilist', entryId: 'anilistId', arg: 'anilistId', pushed: 'aniPushed', ignore: 'syncIgnoreAni', ref: 'anilist' },
};

async function pullAnimeList(sv) {
  let imported = 0;
  try {
    const list = await call(sv.list);
    const byId = new Map(list.map((x) => [x[sv.entryId], x]));
    for (const s of D.shows) {
      const id = s.data?.kind === 'anime' && s.data.ids?.[sv.idKey];
      if (!id) continue;
      const e = byId.get(id);
      if (!e) {
        // On our board but not on the account: add it there once, with our progress.
        if (!s[sv.pushed] && ((s.watched[1] || 0) > 0 || s.status)) {
          s[sv.pushed] = true;
          call(sv.update, { [sv.arg]: id, watched: s.watched[1] || 0, status: s.status || 'watching', score: s.rating || undefined }).catch(() => { s[sv.pushed] = false; });
        }
        continue;
      }
      if (e.updatedAt > (s.progressAt || 0) + 60e3 && e.watched !== (s.watched[1] || 0)) { s.watched[1] = e.watched; s.progressAt = e.updatedAt; }
      if (e.status in MAL_STATUS && e.updatedAt > (s.statusAt || 0) + 60e3) {
        const st = MAL_STATUS[e.status];
        if (st !== (s.status || null)) {
          if (st) { s.status = st; s.finishedAt = e.updatedAt; s.day = null; } else { delete s.status; delete s.finishedAt; }
          s.statusAt = e.updatedAt;
        }
        if (e.score && e.score !== s.rating) { s.rating = e.score; s.statusAt = e.updatedAt; }
      }
    }
    const ignore = new Set(S()[sv.ignore] || []);
    for (const x of list) {
      const id = x[sv.entryId];
      if (x.status !== 'watching' || ignore.has(id) || D.shows.some((s) => s.data?.ids?.[sv.idKey] === id)) continue;
      try {
        const d = await call('fetchOne', { type: sv.ref, id });
        if (duplicateOf(d)) continue;
        const show = makeShow(d); show.watched[1] = x.watched; show.progressAt = x.updatedAt; show.statusAt = x.updatedAt; show[sv.pushed] = true;
        D.shows.push(show); imported++;
      } catch {}
    }
  } catch (e) { toast(`${sv.name}: ${e.message}`, { error: true }); }
  return imported;
}

async function pullAccounts({ force = false } = {}) {
  if (!force && S().autoSync === false) return 0;
  let imported = 0;
  if (AUTH.mal.connected) imported += await pullAnimeList(ANIME_SERVICES.mal);
  if (AUTH.anilist?.connected) imported += await pullAnimeList(ANIME_SERVICES.anilist);
  if (AUTH.trakt.connected) {
    try {
      const list = await call('traktWatched');
      for (const s of D.shows) {
        if (s.data?.kind !== 'tv') continue;
        const e = list.find((x) => (x.imdb && x.imdb === s.data.ids.imdb) || (x.tvdb && x.tvdb === s.data.ids.tvdb));
        if (!e || e.updatedAt <= (s.progressAt || 0) + 60e3) continue;
        for (const [season, n] of Object.entries(e.seasons)) s.watched[season] = n;
        s.progressAt = e.updatedAt;
      }
    } catch (e) { toast(`Trakt: ${e.message}`, { error: true }); }
  }
  if (imported) toast(tr('malImport.done', { n: imported }));
  return imported;
}

async function syncNow() {
  if (refreshing) return;
  toast(tr('sync.running'));
  await pullAccounts({ force: true });
  save(); render();
  toast(tr('sync.done'));
}

/* ================= Complete / drop ================= */

// Card details the user can hide in Settings: 'time', 'score', 'pending'.
const shows = (what) => !S().hide?.[what];

// Older versions had a single "Archived" shelf: those shows count as completed.
function migrate() {
  for (const s of D.shows || []) {
    if (s.archived && !s.status) s.status = 'completed';
    delete s.archived;
    // A local status counts as newer than whatever the account says until it changes there.
    if (s.status && !s.statusAt) s.statusAt = s.finishedAt || Date.now();
  }
}

// Sends a status change to MAL / Trakt when the show is linked and the account connected.
async function syncStatus(show, { status, rating, wasDropped }) {
  const d = show.data || {};
  const jobs = [];
  const score = rating === undefined ? undefined : rating || 0;
  if (canMal(d)) jobs.push(call('malUpdate', { malId: d.ids.mal, watched: track(show).watched, status: status || 'watching', score }));
  if (canAni(d)) jobs.push(call('anilistUpdate', { anilistId: d.ids.anilist, watched: track(show).watched, status: status || 'watching', score }));
  if (canTrakt(d)) {
    if (rating !== undefined) jobs.push(call('traktRate', { ids: d.ids, rating: rating || null }));
    if (status === 'dropped') jobs.push(call('traktDrop', { ids: d.ids, dropped: true }));
    else if (wasDropped) jobs.push(call('traktDrop', { ids: d.ids, dropped: false }));
  }
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === 'rejected') toast(tr('toast.syncFailed', { title: titleOf(show), error: r.reason.message }), { error: true });
  }
  if (jobs.length) { show.syncedAt = Date.now(); save(); }
}

// Where the show's status and score will be sent, for the note in the dialog.
function syncTarget(show) {
  const d = show.data || {};
  const names = [canMal(d) && 'MyAnimeList', canAni(d) && 'AniList', canTrakt(d) && 'Trakt'].filter(Boolean);
  return names.length ? new Intl.ListFormat(I18N.locale || undefined, { type: 'conjunction' }).format(names) : null;
}

function setStatus(show, status, rating) {
  const prev = { status: show.status, rating: show.rating, finishedAt: show.finishedAt, statusAt: show.statusAt, day: show.day, watched: { ...show.watched } };
  show.status = status; show.finishedAt = Date.now(); show.statusAt = Date.now(); show.day = null;
  if (rating !== undefined) show.rating = rating || null;
  if (status === 'completed') {
    // Completing means every episode is watched.
    const t = track(show);
    if (t.total && t.watched < t.total) { show.watched[t.season] = t.total; show.progressAt = Date.now(); }
  }
  save(); render();
  syncStatus(show, { status, rating, wasDropped: prev.status === 'dropped' });
  toast(tr(status === 'completed' ? 'toast.completed' : 'toast.dropped', { title: titleOf(show) }), {
    action: { label: tr('action.undo'), fn: () => {
      Object.assign(show, prev); if (!prev.status) delete show.status;
      save(); render(); flash(show.key);
      syncStatus(show, { status: prev.status, rating: rating === undefined ? undefined : prev.rating || null, wasDropped: status === 'dropped' });
    } },
  });
}

function reactivate(show, { quiet = false } = {}) {
  const wasDropped = show.status === 'dropped';
  delete show.status; delete show.finishedAt; show.statusAt = Date.now(); show.day = null;
  if (!quiet) { save(); render(); flash(show.key); }
  syncStatus(show, { status: 'watching', wasDropped });
}

const RATINGS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
// One dialog to finish a show: complete it, drop it, or just change the score (mode 'rate').
function openComplete(show, { auto = false, mode = 'complete' } = {}) {
  const d = show.data || {};
  const editing = mode === 'rate';
  const target = syncTarget(show);
  const cur = show.rating || 0;
  const titleKey = editing ? 'rate.titleEdit' : mode === 'drop' ? 'rate.titleDrop' : auto ? 'rate.titleAuto' : 'rate.title';
  const okKey = editing ? 'btn.save' : mode === 'drop' ? 'rate.drop' : 'rate.complete';
  const okClass = editing ? 'primary' : mode === 'drop' ? 'drop' : 'complete';
  const signal = openDialog(dlg, `<form method="dialog" class="dform complete">
    <div class="complete-head">
      ${d.cover ? `<img src="${esc(d.cover)}" alt="" draggable="false">` : ''}
      <div>
        <h1>${trh(titleKey, { title: titleOf(show) })}</h1>
        <p class="muted">${trh('rate.ask')}</p>
      </div>
    </div>
    <div class="rate" role="radiogroup" aria-label="${trh('rate.ask')}">
      ${RATINGS.slice().reverse().map((n) => `<label title="${trh('rate.' + n)}"><input type="radio" name="rating" value="${n}" ${n === cur ? 'checked' : ''}><span>${n}</span></label>`).join('')}
    </div>
    <p class="rate-label" aria-live="polite"></p>
    ${target ? `<p class="muted small">${trh('rate.sync', { site: target })}</p>` : ''}
    <div class="actions">
      ${d.info ? `<button type="button" class="btn site-link" data-open>${siteLogo(d.info.label)}${trh('menu.openIn', { site: d.info.label })}</button>` : ''}
      <span class="grow"></span>
      <button value="cancel" class="btn" formnovalidate>${trh(auto ? 'rate.notNow' : 'btn.cancel')}</button>
      <button value="ok" class="btn ${okClass}" autofocus>${trh(okKey)}</button>
    </div>
  </form>`);
  const form = dlg.querySelector('form');
  const label = dlg.querySelector('.rate-label');
  const chosen = () => Number(form.rating.value) || 0;
  const showLabel = (n) => { label.textContent = n ? `${n} · ${tr('rate.' + n)}` : tr('rate.none'); };
  showLabel(cur);
  // Clicking the selected score again clears it (the score is optional).
  let before = cur;
  form.addEventListener('pointerdown', (e) => { if (e.target.closest('.rate label')) before = chosen(); }, { signal });
  form.addEventListener('click', (e) => {
    const inp = e.target.closest('.rate input'); if (!inp) return;
    if (e.detail && Number(inp.value) === before) { inp.checked = false; before = 0; }
    showLabel(chosen());
  }, { signal });
  form.addEventListener('change', () => showLabel(chosen()), { signal });
  dlg.querySelector('[data-open]')?.addEventListener('click', () => call('open', d.info.url), { signal });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const rating = chosen() || null;
    if (editing) {
      if (rating === (show.rating || null)) return;
      show.rating = rating; show.statusAt = Date.now(); save(); render();
      syncStatus(show, { status: show.status, rating });
      toast(tr('toast.rated', { title: titleOf(show) }));
    } else setStatus(show, mode === 'drop' ? 'dropped' : 'completed', rating);
  }, { signal });
}

function toBacklog(show) {
  if (show.status) reactivate(show, { quiet: true });
  show.day = autoBucket(show) === 'backlog' ? null : 'backlog';
  save(); render(); flash(show.key);
}

/* ================= Menu ================= */

const menu = $('#menu');
// btn: the ⋯ button, or a {x, y} point for right-click.
function openMenu(key, btn) {
  const show = findShow(key);
  const d = show.data || {};
  const items = [
    ['edit', tr('menu.edit')],
    d.info && ['info', tr('menu.openIn', { site: d.info.label })],
    d.links?.anilist && d.info?.label !== 'AniList' && ['open:' + d.links.anilist, tr('menu.openIn', { site: 'AniList' })],
    d.links?.tvmaze && ['open:' + d.links.tvmaze, tr('menu.openIn', { site: 'TVmaze' })],
    ['refresh-one', tr('menu.refresh')],
    show.day != null && !show.status && ['auto-day', tr('menu.autoDay')],
    bucketOf(show) !== 'backlog' && ['backlog', tr('menu.backlog')],
    show.status && ['reactivate', tr('menu.reactivate')],
    'sep',
    show.status !== 'completed' && ['complete', tr('menu.complete')],
    !show.status && ['drop', tr('menu.drop')],
    show.status && ['rate', tr('menu.rate')],
    'sep',
    ['delete', tr('menu.delete')],
  ].filter(Boolean);
  const site = (a) => (a === 'info' ? d.info.label : a === 'open:' + d.links?.anilist ? 'AniList' : a === 'open:' + d.links?.tvmaze ? 'TVmaze' : null);
  const cls = { delete: 'danger', complete: 'm-complete', drop: 'm-drop' };
  const icon = { complete: '✓', drop: '✕' };
  menu.innerHTML = items.map((it) => (it === 'sep' ? '<hr>' : `<button type="button" data-menu="${esc(it[0])}" ${cls[it[0]] ? `class="${cls[it[0]]}"` : ''}>${site(it[0]) ? siteLogo(site(it[0])) : icon[it[0]] ? `<span class="m-ic">${icon[it[0]]}</span>` : ''}${esc(it[1])}</button>`)).join('');
  menu.dataset.key = key;
  menu.showPopover();
  const m = menu.getBoundingClientRect();
  if (btn instanceof Element) {
    const r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth - m.width - 8, r.right - m.width)) + 'px';
    menu.style.top = (r.bottom + m.height + 8 > innerHeight ? r.top - m.height - 4 : r.bottom + 4) + 'px';
  } else {
    menu.style.left = Math.max(8, Math.min(innerWidth - m.width - 8, btn.x)) + 'px';
    menu.style.top = Math.max(8, btn.y + m.height + 8 > innerHeight ? btn.y - m.height : btn.y) + 'px';
  }
  menu.querySelector('button')?.focus();
}

menu.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-menu]'); if (!b) return;
  const show = findShow(menu.dataset.key); menu.hidePopover();
  if (!show) return;
  const a = b.dataset.menu;
  if (a === 'edit') openEdit(show.key);
  else if (a === 'info') call('open', show.data.info.url);
  else if (a.startsWith('open:')) call('open', a.slice(5));
  else if (a === 'auto-day') { show.day = null; save(); render(); flash(show.key); }
  else if (a === 'complete') openComplete(show);
  else if (a === 'drop') openComplete(show, { mode: 'drop' });
  else if (a === 'rate') openComplete(show, { mode: 'rate' });
  else if (a === 'reactivate') reactivate(show);
  else if (a === 'backlog') toBacklog(show);
  else if (a === 'delete') confirmDelete(show);
  else if (a === 'refresh-one') refreshOne(show);
});

async function refreshOne(show) {
  const ids = show.data?.ids || {};
  try {
    const ref = ids.anilist ? { type: 'anilist', id: ids.anilist } : ids.tvmaze ? { type: 'tvmaze', id: ids.tvmaze } : null;
    if (!ref) { toast(tr('toast.noSource')); return; }
    const nd = await call('fetchOne', ref);
    const od = show.data;
    if (od.links?.mdl) { nd.info = od.info; nd.links = { ...nd.links, mdl: od.links.mdl }; nd.scoreMdl = od.scoreMdl; nd.titles.native ||= od.titles.native; }
    show.data = nd; save(); render(); toast(tr('toast.updatedOne', { title: titleOf(show) }));
  } catch (e) { toast(e.message, { error: true }); }
}

/* ================= Dialogs ================= */

const dlg = $('#dlg'); const dlg2 = $('#dlg2');
// Each (re)open replaces the dialog's content and drops listeners from the previous use.
const dlgCtrl = new WeakMap();
function openDialog(el, html) {
  dlgCtrl.get(el)?.abort();
  const ac = new AbortController();
  dlgCtrl.set(el, ac);
  el.innerHTML = html;
  el.returnValue = '';
  const h = el.querySelector('h1');
  if (h) { h.id = el.id + '-t'; el.setAttribute('aria-labelledby', h.id); }
  if (!el.open) el.showModal();
  el.addEventListener('close', () => setTimeout(() => { if (dlgCtrl.get(el) === ac) ac.abort(); }), { once: true, signal: ac.signal });
  return ac.signal;
}

function confirmDelete(show) {
  const signal = openDialog(dlg, `<form method="dialog" class="dform">
    <h1>${trh('delete.title', { title: titleOf(show) })}</h1>
    <p>${trh('delete.body')}</p>
    <div class="actions"><button value="cancel" class="btn" autofocus>${trh('btn.cancel')}</button><button value="delete" class="btn danger">${trh('btn.delete')}</button></div>
  </form>`);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'delete') {
      const i = D.shows.indexOf(show); D.shows.splice(i, 1);
      // Don't bring it back from the MAL / AniList "Watching" list on the next sync.
      for (const sv of Object.values(ANIME_SERVICES)) {
        const id = show.data?.ids?.[sv.idKey];
        if (id) { S()[sv.ignore] ||= []; if (!S()[sv.ignore].includes(id)) S()[sv.ignore].push(id); }
      }
      save(); render();
      toast(tr('toast.deleted', { title: titleOf(show) }), { action: { label: tr('action.undo'), fn: () => { D.shows.splice(i, 0, show); save(); render(); } } });
    }
    dlg.returnValue = '';
  }, { once: true, signal });
}

function openEdit(key) {
  const show = findShow(key); if (!show) return;
  const d = show.data || {}; const t = track(show);
  const auto = autoBucket(show, t);
  const dayOpts = [`<option value="">${trh('edit.dayAuto', { where: bucketName(auto) })}</option>`, ...DAY_NAMES.map((n, i) => `<option value="${i}" ${show.day === i ? 'selected' : ''}>${esc(n)}</option>`), `<option value="backlog" ${show.day === 'backlog' ? 'selected' : ''}>${trh('bucket.backlog')}</option>`].join('');
  const seasons = d.kind === 'tv' ? seasonsOf(d) : [];
  const seasonOpts = seasons.map((x) => {
    const y = x.eps[0]?.at ? new Date(x.eps[0].at).getFullYear() : '';
    return `<option value="${x.s}" ${x.s === t.season ? 'selected' : ''}>${trh('edit.seasonOption', { s: x.s, n: x.eps.length })}${y ? ` · ${y}` : ''}</option>`;
  }).join('');
  const sugg = d.watchSuggest ? trh('edit.watchUrlDefault', { url: d.watchSuggest }) : trh('edit.watchUrlExamples');
  const signal = openDialog(dlg, `<form method="dialog" class="dform" id="edit-form">
    <h1>${esc(titleOf(show))}</h1>
    ${altTitles(show).length ? `<p class="muted">${altTitles(show).map(esc).join(' · ')}</p>` : ''}
    <label>${trh('edit.watchUrl')}
      <input name="watchUrl" type="url" value="${esc(show.watchUrl || '')}" placeholder="https://…" autofocus>
      <small>${sugg}. ${trh('edit.stremio')}</small>
    </label>
    <label>${trh('edit.day')}
      <select name="day">${dayOpts}</select>
    </label>
    ${seasons.length > 1 ? `<label>${trh('edit.season')}<select name="season">${seasonOpts}</select></label>` : ''}
    <div class="two">
      <label>${trh('edit.watched')}<input name="watched" type="number" min="0" value="${t.watched}"></label>
      <label>${trh('edit.total')}<input name="total" type="number" min="0" value="${show.totalOverride || ''}" placeholder="${t.total || 'auto'}"><small>${trh('edit.totalHint')}</small></label>
    </div>
    <label>${trh('edit.customTitle')}<input name="customTitle" type="text" value="${esc(show.customTitle || '')}" placeholder="${esc(d.titles?.main || '')}"></label>
    <div class="actions"><button value="cancel" class="btn" formnovalidate>${trh('btn.cancel')}</button><button value="save" class="btn primary">${trh('btn.save')}</button></div>
  </form>`);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'save') return;
    const f = new FormData($('#edit-form', dlg));
    show.watchUrl = f.get('watchUrl').trim() || null;
    const day = f.get('day');
    show.day = day === '' ? null : day === 'backlog' ? 'backlog' : Number(day);
    if (f.has('season')) show.season = Number(f.get('season'));
    show.totalOverride = Number(f.get('total')) || null;
    show.customTitle = f.get('customTitle').trim() || null;
    const t2 = track(show);
    const w = Math.max(0, Number(f.get('watched')) || 0);
    save(); render();
    if (w !== t2.watched) setWatched(show, t2.season, w);
    dlg.returnValue = '';
  }, { once: true, signal });
}

/* ----- Search results picker ----- */

function pickFromCandidates(cands, { title = tr('pick.title'), target = dlg } = {}) {
  return new Promise((resolve) => {
    const item = (c, i) => {
      const year = c.startAt ? new Date(c.startAt).getFullYear() : c.startText || '';
      const kind = c.kind === 'anime' ? `${tr('kind.anime')}${c.format ? ` · ${c.format.replace('_', ' ')}` : ''}` : `${tr('kind.tv')}${c.language ? ` · ${c.language}` : ''}`;
      const status = ['airing', 'finished', 'upcoming', 'tba', 'hiatus'].includes(c.status) ? trh(`st.${c.status}`) : '';
      return `<li><button type="submit" value="${i}" class="cand">
        ${c.cover ? `<img src="${esc(c.cover)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}
        <span><b>${esc(c.titles.main)}</b>${c.titles.en && c.titles.en !== c.titles.main ? `<br><span class="muted">${esc(c.titles.en)}</span>` : ''}
        <br><small>${esc(kind)}${year ? ` · ${esc(year)}` : ''}${c.network ? ` · ${esc(c.network)}` : ''}${status ? ` · ${status}` : ''}</small></span>
      </button></li>`;
    };
    const signal = openDialog(target, `<form method="dialog" class="dform wide">
      <h1>${esc(title)}</h1>
      ${cands.length ? `<ul class="cands">${cands.map(item).join('')}</ul>` : `<p>${trh('pick.none')}</p>`}
      <div class="actions"><button value="cancel" class="btn" formnovalidate>${trh('btn.cancel')}</button></div>
    </form>`);
    target.addEventListener('close', () => {
      const v = target.returnValue; target.returnValue = '';
      resolve(v !== '' && v !== 'cancel' ? cands[Number(v)] : null);
    }, { once: true, signal });
  });
}

async function fullFromCandidate(c) {
  if (c.kind === 'anime') return c.schedule ? c : call('fetchOne', { type: 'anilist', id: c.ids.anilist });
  return call('fetchOne', { type: 'tvmaze', id: c.ids.tvmaze });
}

// Adds the show with the pasted platform link as its Watch button. Already on the board: just set the link.
function addWithWatch(d, watch) {
  if (!watch) return addShow(d);
  const dup = duplicateOf(d);
  if (dup) {
    dup.watchUrl = watch; dup.platform = null; save(); render(); flash(dup.key);
    toast(tr('toast.watchSet', { title: titleOf(dup), name: platformByUrl(watch)?.name || '' }));
    return dup;
  }
  return addShow(d, { watchUrl: watch });
}

function askTitle(url) {
  return new Promise((resolve) => {
    const name = platformByUrl(url)?.name || '';
    const signal = openDialog(dlg, `<form method="dialog" class="dform">
      <h1>${trh('askTitle.title')}</h1>
      <p class="muted">${trh('askTitle.body', { name })}</p>
      <label>${trh('askTitle.label')}<input name="q" required autocomplete="off" autofocus></label>
      <div class="actions"><button value="cancel" class="btn" formnovalidate>${trh('btn.cancel')}</button><button value="ok" class="btn primary">${trh('askTitle.search')}</button></div>
    </form>`);
    dlg.addEventListener('close', () => {
      const q = dlg.querySelector('[name=q]')?.value.trim();
      resolve(dlg.returnValue === 'ok' && q ? q : null);
    }, { once: true, signal });
  });
}

/* ----- Add form ----- */

$('#add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#add-input'); const v = input.value.trim();
  if (!v) return;
  const btn = e.submitter || $('#add-form button'); btn.disabled = true; btn.textContent = tr('header.searching');
  try {
    let r = await call('resolve', v);
    // A platform link whose page doesn't say the title: ask for it, keep the link for "Watch".
    if (r.needTitle) {
      const q = await askTitle(r.watch);
      if (!q) return;
      r = { ...(await call('resolve', q)), watch: r.watch, q };
    }
    if (r.show) { addWithWatch(r.show, r.watch); input.value = ''; }
    else {
      const c = await pickFromCandidates(r.candidates, { title: r.mdl ? tr('pick.mdlBlocked') : tr('pick.results', { q: r.q || v }) });
      if (c) {
        const d = await fullFromCandidate(c);
        if (r.mdl) { d.info = { label: 'MDL', url: r.mdl }; d.links = { ...d.links, mdl: r.mdl }; }
        addWithWatch(d, r.watch); input.value = '';
      }
    }
  } catch (err) {
    toast(err.message, { error: true });
  } finally { btn.disabled = false; btn.textContent = tr('header.add'); }
});

/* ----- Import .txt ----- */

async function importTxt() {
  let items;
  try {
    toast(tr('import.reading'));
    items = await call('importTxt');
  } catch (e) { toast(e.message, { error: true }); return; }
  if (!items) return;
  const label = (b) => (b === 'upcoming' ? tr('import.premiere') : bucketName(b));
  const rowHtmlI = (it, i) => {
    const m = it.match;
    return `<tr data-i="${i}">
      <td><input type="checkbox" name="use" value="${i}" ${m && !m.weak && !duplicateOf(m) ? 'checked' : ''} aria-label="${trh('import.include', { title: it.title })}"></td>
      <td><b>${esc(it.title)}</b><br><small class="muted">${esc(label(it.bucket))}${it.platform ? ` · ${esc(it.platform)}` : ''}</small></td>
      <td class="match">${m ? `${m.cover ? `<img src="${esc(m.cover)}" alt="">` : ''}<span>${esc(m.titles.main)}${m.weak ? ` <span class="late-txt">${trh('import.doubtful')}</span>` : ''}${duplicateOf(m) ? ` <span class="muted">${trh('import.already')}</span>` : ''}<br><small class="muted">${trh(m.kind === 'anime' ? 'kind.anime' : 'kind.tv')}${m.status === 'airing' || m.status === 'finished' ? ` · ${trh(`st.${m.status}`)}` : ''}</small></span>` : `<span class="muted">${trh('import.noMatch')}</span>`}</td>
      <td><button type="button" class="btn small" data-change="${i}">${trh(m ? 'import.change' : 'import.search')}</button></td>
    </tr>`;
  };
  const signal = openDialog(dlg, `<form method="dialog" class="dform wide" id="imp-form">
    <h1>${trh('import.title', { n: items.length })}</h1>
    <p class="muted">${trh('import.hint')}</p>
    <div class="imp-wrap"><table class="imp"><tbody>${items.map(rowHtmlI).join('')}</tbody></table></div>
    <div class="actions"><button value="cancel" class="btn" formnovalidate>${trh('btn.cancel')}</button><button value="import" class="btn primary">${trh('import.submit')}</button></div>
  </form>`);
  const onClick = async (e) => {
    const b = e.target.closest('[data-change]'); if (!b) return;
    const it = items[Number(b.dataset.change)];
    const q = it.title;
    b.disabled = true;
    try {
      const r = await call('resolve', q);
      const c = r.show || await pickFromCandidates(r.candidates || [], { title: tr('import.searchFor', { q }), target: dlg2 });
      if (c) {
        it.match = await fullFromCandidate(c);
        const tr = b.closest('tr'); const tmp = document.createElement('tbody'); tmp.innerHTML = rowHtmlI(it, Number(b.dataset.change));
        tr.replaceWith(tmp.firstElementChild);
        dlg.querySelector(`input[value="${b.dataset.change}"]`).checked = true;
      }
    } catch (err) { toast(err.message, { error: true }); }
    b.disabled = false;
  };
  dlg.addEventListener('click', onClick, { signal });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'import') return;
    const chosen = [...dlg.querySelectorAll('input[name="use"]:checked')].map((x) => items[Number(x.value)]);
    let n = 0;
    for (const it of chosen) {
      if (!it.match || duplicateOf(it.match)) continue;
      const { weak, ...data } = it.match; void weak;
      const show = makeShow(data, { watchUrl: it.url || null, platform: it.platform || null });
      if (it.bucket !== 'upcoming') {
        const auto = autoBucket(show);
        if (auto !== it.bucket) show.day = it.bucket;
      }
      D.shows.push(show); n++;
    }
    dlg.returnValue = '';
    save(); render();
    toast(tr('import.done', { n }));
  }, { once: true, signal });
}

/* ----- Settings ----- */

async function openSettings() {
  AUTH = await call('authStatus').catch(() => AUTH);
  const redirect = await call('malRedirect').catch(() => '');
  const aniRedirect = await call('anilistRedirect').catch(() => '');
  const version = await call('appVersion').catch(() => '');
  const c = S().creds || {};
  const autoName = I18N.available.find((l) => l.code === I18N.auto)?.name || I18N.auto;
  const langOpts = [`<option value="auto">${trh('settings.languageAuto', { name: autoName })}</option>`,
    ...I18N.available.map((l) => `<option value="${esc(l.code)}" ${S().lang === l.code ? 'selected' : ''}>${esc(l.name)}</option>`)].join('');
  const acc = (id, name, st, extra = '') => `
    <div class="acc">
      <div><b>${esc(name)}</b><br><small class="muted">${st.connected ? trh('settings.connectedAs', { user: rawHtml(`<b>${esc(st.user || '?')}</b>`) }) : trh(st.configured ? 'settings.notConnected' : 'settings.unavailable')}</small></div>
      ${st.connected ? `${extra}<button type="button" class="btn small" data-set="${id}-off">${trh('settings.disconnect')}</button>` : `<button type="button" class="btn small primary" data-set="${id}-on" ${st.configured ? '' : 'disabled'}>${trh('settings.connect')}</button>`}
    </div>`;
  const link = (url, text) => rawHtml(`<a href="${esc(url)}" data-ext>${esc(text)}</a>`);
  const signal = openDialog(dlg, `<form method="dialog" class="dform wide" id="set-form">
    <h1>${trh('settings.title')}</h1>
    <fieldset><legend>${trh('settings.view')}</legend>
      <label class="inline"><input type="radio" name="view" value="grid" ${S().view !== 'list' ? 'checked' : ''}> ${trh('settings.grid')}</label>
      <label class="inline"><input type="radio" name="view" value="list" ${S().view === 'list' ? 'checked' : ''}> ${trh('settings.list')}</label>
      <p class="muted">${trh('settings.timezone', { tz: rawHtml(`<b>${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</b>`) })}</p>
      <div>
        <span class="muted small-label">${trh('settings.showOnCards')}</span>
        <label class="inline"><input type="checkbox" name="showTime" ${shows('time') ? 'checked' : ''}> ${trh('settings.showTime')}</label>
        <label class="inline"><input type="checkbox" name="showScore" ${shows('score') ? 'checked' : ''}> ${trh('settings.showScore')}</label>
        <label class="inline"><input type="checkbox" name="showPending" ${shows('pending') ? 'checked' : ''}> ${trh('settings.showPending')}</label>
      </div>
      <label class="inline"><input type="checkbox" name="autoBacklog" ${S().autoBacklog ? 'checked' : ''}> ${trh('settings.autoBacklog', { days: rawHtml(`<input type="number" name="autoBacklogDays" class="days" min="1" max="365" value="${S().autoBacklogDays ?? 7}" aria-label="${trh('settings.autoBacklogDays')}">`) })}</label>
      <div class="two">
        <label>${trh('settings.language')}<select name="lang">${langOpts}</select></label>
        <label>${trh('settings.titles')}
          <select name="titleLang"><option value="romaji">${trh('settings.titlesRomaji')}</option><option value="english" ${S().titleLang === 'english' ? 'selected' : ''}>${trh('settings.titlesEnglish')}</option></select>
        </label>
      </div>
    </fieldset>
    <fieldset><legend>${trh('settings.accounts')}</legend>
      <p class="muted">${trh('settings.accountsHint')}</p>
      ${acc('mal', tr('settings.mal'), AUTH.mal)}
      ${acc('anilist', tr('settings.anilist'), AUTH.anilist || {})}
      ${acc('trakt', tr('settings.trakt'), AUTH.trakt)}
      <div class="acc">
        <label class="inline"><input type="checkbox" name="autoSync" ${S().autoSync === false ? '' : 'checked'}> ${trh('settings.autoSync')}</label>
        ${AUTH.mal.connected || AUTH.anilist?.connected || AUTH.trakt.connected ? `<button type="button" class="btn small" data-set="sync-now">${trh('settings.syncNow')}</button>` : ''}
      </div>
    </fieldset>
    <fieldset><legend>${trh('settings.data')}</legend>
      <div class="row-btns">
        <button type="button" class="btn small" data-set="import-txt">${trh('settings.importTxt')}</button>
        <button type="button" class="btn small" data-set="export">${trh('settings.export')}</button>
        <button type="button" class="btn small" data-set="import-json">${trh('settings.restore')}</button>
        <button type="button" class="btn small" data-set="reset-days">${trh('settings.resetDays')}</button>
      </div>
    </fieldset>
    <fieldset><legend>${trh('settings.about')}</legend>
      <div class="acc">
        <div><b>ShowTracker ${esc(version)}</b><br><small class="muted" id="upd-status">${esc(updateText(UPDATE))}</small></div>
        <button type="button" class="btn small" data-set="update">${trh(UPDATE.status === 'ready' ? 'update.restart' : UPDATE.status === 'available' ? 'update.download' : 'settings.checkUpdates')}</button>
      </div>
    </fieldset>
    ${AUTH.mal.builtin && AUTH.trakt.builtin && AUTH.anilist?.builtin ? '' : `<details class="adv"><summary>${trh('settings.dev')}</summary>
      <p class="muted">${trh('settings.devHint')}</p>
      <p class="muted">${trh('settings.devMal', { link: link('https://myanimelist.net/apiconfig', 'myanimelist.net/apiconfig'), redirect: rawHtml(`<code>${esc(redirect)}</code>`) })}<br>
      ${trh('settings.devTrakt', { link: link('https://trakt.tv/oauth/applications', 'trakt.tv/oauth/applications') })}<br>
      ${trh('settings.devAniList', { link: link('https://anilist.co/settings/developer', 'anilist.co/settings/developer'), redirect: rawHtml(`<code>${esc(aniRedirect)}</code>`) })}</p>
      <div class="two">
        <label>MAL Client ID<input name="malClientId" value="${esc(c.malClientId || '')}" autocomplete="off"></label>
        <label><span>MAL Client Secret <small>${trh('settings.optional')}</small></span><input name="malClientSecret" type="password" value="${esc(c.malClientSecret || '')}" autocomplete="off"></label>
        <label>Trakt Client ID<input name="traktClientId" value="${esc(c.traktClientId || '')}" autocomplete="off"></label>
        <label><span>Trakt Client Secret <small>${trh('settings.optional')}</small></span><input name="traktClientSecret" type="password" value="${esc(c.traktClientSecret || '')}" autocomplete="off"></label>
        <label>AniList Client ID<input name="anilistClientId" value="${esc(c.anilistClientId || '')}" autocomplete="off"></label>
      </div>
    </details>`}
    <div class="actions"><button value="close" class="btn primary" autofocus>${trh('btn.close')}</button></div>
  </form>`);
  const form = $('#set-form', dlg);
  const onChange = async (e) => {
    const f = new FormData(form);
    S().view = f.get('view'); S().titleLang = f.get('titleLang');
    if (f.get('autoSync')) delete S().autoSync; else S().autoSync = false;
    S().autoBacklog = !!f.get('autoBacklog');
    const days = Math.round(Number(f.get('autoBacklogDays')));
    S().autoBacklogDays = days >= 1 && days <= 365 ? days : 7;
    S().hide = { time: !f.get('showTime'), score: !f.get('showScore'), pending: !f.get('showPending') };
    const lang = f.get('lang');
    const langChanged = (S().lang || 'auto') !== lang;
    if (lang === 'auto') delete S().lang; else S().lang = lang;
    if (f.has('malClientId')) S().creds = Object.fromEntries(['malClientId', 'malClientSecret', 'traktClientId', 'traktClientSecret', 'anilistClientId'].map((k) => [k, (f.get(k) || '').trim()]));
    await window.api.save(D);
    if (langChanged) { await setLanguage(S().lang); if (e?.type === 'change') { openSettings(); return; } }
    render();
  };
  form.addEventListener('change', onChange, { signal });
  const onClick = async (e) => {
    const ext = e.target.closest('a[data-ext]');
    if (ext) { e.preventDefault(); call('open', ext.href); return; }
    const b = e.target.closest('[data-set]'); if (!b) return;
    const a = b.dataset.set;
    await onChange();
    try {
      if (a === 'mal-on') { b.disabled = true; b.textContent = tr('settings.waitingBrowser'); AUTH = await call('malConnect'); toast(tr('settings.malConnected')); openSettings(); await syncNow(); }
      else if (a === 'mal-off') { AUTH = await call('malDisconnect'); openSettings(); }
      else if (a === 'anilist-on') { b.disabled = true; b.textContent = tr('settings.waitingBrowser'); AUTH = await call('anilistConnect'); toast(tr('settings.anilistConnected')); openSettings(); await syncNow(); }
      else if (a === 'anilist-off') { AUTH = await call('anilistDisconnect'); openSettings(); }
      else if (a === 'trakt-on') { await traktConnect(); openSettings(); }
      else if (a === 'trakt-off') { AUTH = await call('traktDisconnect'); openSettings(); }
      else if (a === 'sync-now') { dlg.close(); await syncNow(); }
      else if (a === 'update') {
        if (UPDATE.status === 'ready') call('updateInstall');
        else if (UPDATE.status === 'available') call('open', UPDATE.url);
        else onUpdateState(await call('updateCheck'));
      }
      else if (a === 'import-txt') { dlg.close(); importTxt(); }
      else if (a === 'export') { if (await call('exportBackup', JSON.stringify({ ...D, settings: { ...D.settings, creds: undefined } }, null, 1))) toast(tr('settings.exported')); }
      else if (a === 'import-json') {
        const nd = await call('importBackup');
        if (nd) {
          const { creds, lang } = S(); D = nd; D.settings ||= {}; D.settings.creds = creds; migrate();
          if (lang) D.settings.lang = lang; else delete D.settings.lang;
          save(); render(); dlg.close(); toast(tr('settings.restored', { n: D.shows.length }));
        }
      } else if (a === 'reset-days') { D.shows.forEach((s) => { s.day = null; }); save(); render(); toast(tr('settings.resetDone')); }
    } catch (err) { toast(err.message, { error: true }); if (dlg.open) openSettings(); }
  };
  dlg.addEventListener('click', onClick, { signal });
}

// Switch the UI language ('auto' or undefined follows the system) and redraw everything.
async function setLanguage(pref) {
  await loadI18n(pref || 'auto');
  setupLocale();
  render();
}

async function traktConnect() {
  const st = await call('traktStart');
  const signal = openDialog(dlg2, `<form method="dialog" class="dform">
    <h1>${trh('trakt.title')}</h1>
    <p>${trh('trakt.opened', { url: rawHtml(`<b>${esc(st.url)}</b>`) })}</p>
    <p class="code">${esc(st.userCode)}</p>
    <p class="muted">${trh('trakt.waiting')}</p>
    <div class="actions"><button value="cancel" class="btn">${trh('btn.cancel')}</button></div>
  </form>`);
  void signal;
  const onClose = () => call('traktCancel');
  dlg2.addEventListener('close', onClose, { once: true });
  try {
    AUTH = await call('traktPoll');
    toast(tr('trakt.connected'));
    syncNow();
  } finally {
    dlg2.removeEventListener('close', onClose);
    if (dlg2.open) dlg2.close();
  }
}



/* ================= Board events ================= */

board.addEventListener('click', (e) => {
  const fold = e.target.closest('[data-fold]');
  if (fold) {
    S().gridFold ||= {}; const i = fold.dataset.fold;
    S().gridFold[i] = !S().gridFold[i]; save(); render();
    board.querySelector(`[data-fold="${i}"]`)?.focus();
    return;
  }
  const actEl = e.target.closest('[data-act]'); if (!actEl) return;
  const act = actEl.dataset.act;
  if (act === 'import-txt') { importTxt(); return; }
  const key = actEl.closest('[data-key]')?.dataset.key; const show = key && findShow(key);
  if (!show) return;
  const t = track(show);
  if (act === 'inc') step(show, +1);
  else if (act === 'dec') step(show, -1);
  else if (act === 'ep') { const n = Number(actEl.dataset.n); setWatched(show, t.season, n === t.watched ? n - 1 : n); }
  else if (act === 'watch') { const w = watchOf(show); if (w) call('open', openableUrl(w.url)); }
  else if (act === 'count') editCount(actEl, show);
  else if (act === 'info') call('open', show.data.info.url);
  else if (act === 'menu') openMenu(key, actEl);
  else if (act === 'edit') openEdit(key);
});

// Right-click on a show opens its menu too (not on its buttons' own text, which has no menu anyway).
board.addEventListener('contextmenu', (e) => {
  const card = e.target.closest('[data-key]'); if (!card) return;
  e.preventDefault();
  openMenu(card.dataset.key, { x: e.clientX, y: e.clientY });
});

// A site without a reachable favicon: fall back to the play symbol (error events don't bubble, so capture).
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img?.tagName === 'IMG' && img.classList.contains('site-ic')) (img.closest('.wlogo') || img).remove();
}, true);

board.addEventListener('toggle', (e) => {
  const det = e.target;
  if (det.tagName !== 'DETAILS' || !det.dataset.bucket) return;
  const store = det.dataset.store || 'open';
  S()[store] ||= {}; S()[store][det.dataset.bucket] = det.open; save();
}, true);

// Drag a card or row onto another day (or Pendientes / Archivadas).
let dragKey = null;
board.addEventListener('dragstart', (e) => {
  const el = e.target.closest?.('[data-key]'); if (!el) return;
  dragKey = el.dataset.key;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragKey);
  requestAnimationFrame(() => el.classList.add('dragging'));
  document.documentElement.classList.add('is-dragging');
});
board.addEventListener('dragend', (e) => {
  e.target.closest?.('[data-key]')?.classList.remove('dragging');
  document.documentElement.classList.remove('is-dragging');
  board.querySelectorAll('.drop-over').forEach((x) => x.classList.remove('drop-over'));
  dragKey = null;
});
board.addEventListener('dragover', (e) => {
  const zone = e.target.closest('[data-bucket]');
  if (!zone || !dragKey || zone.dataset.bucket === 'upcoming') return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  if (!zone.classList.contains('drop-over')) {
    board.querySelectorAll('.drop-over').forEach((x) => x.classList.remove('drop-over'));
    zone.classList.add('drop-over');
  }
});
board.addEventListener('drop', (e) => {
  const zone = e.target.closest('[data-bucket]');
  if (!zone || !dragKey) return;
  e.preventDefault();
  const show = findShow(dragKey); if (!show) return;
  const raw = zone.dataset.bucket;
  if (raw === show.status) return;
  if (raw === 'completed') { openComplete(show); return; }
  if (raw === 'dropped') { openComplete(show, { mode: 'drop' }); return; }
  const b = /^\d$/.test(raw) ? Number(raw) : raw;
  if (show.status) reactivate(show, { quiet: true });
  show.day = b === autoBucket(show) ? null : b;
  save(); render(); flash(show.key);
});

/* ================= Header ================= */

document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { S().view = b.dataset.view; save(); render(); }));
$('#btn-refresh').addEventListener('click', () => refreshAll());
// Lets the right-click menu offer "Paste and add" in the add box.
document.addEventListener('contextmenu', (e) => window.api.ctxTarget(e.target.id === 'add-input'));
$('#btn-settings').addEventListener('click', () => openSettings());
document.addEventListener('keydown', (e) => {
  if (e.key === 'F5') { e.preventDefault(); refreshAll(); }
  if ((e.ctrlKey && e.key.toLowerCase() === 'l') || (e.key === '/' && !e.target.closest('input,select,textarea'))) { e.preventDefault(); $('#add-input').focus(); }
});

/* ================= Updates ================= */

// The main process checks GitHub releases. Installed builds download in the background and ask to
// restart; the portable build only links to the download page.
let UPDATE = { status: 'idle' };
let updateToastFor = null;
function updateText(s) {
  return {
    checking: tr('update.checking'), latest: tr('update.latest'), dev: tr('update.dev'),
    downloading: tr('update.downloading', { version: s.version }), ready: tr('update.readyShort', { version: s.version }),
    available: tr('update.availableShort', { version: s.version }), error: tr('update.error', { error: s.error || '' }),
  }[s.status] || '';
}
function onUpdateState(s) {
  UPDATE = s;
  const el = document.getElementById('upd-status');
  if (el) {
    el.textContent = updateText(s);
    const b = document.querySelector('[data-set="update"]');
    if (b) { b.textContent = tr(s.status === 'ready' ? 'update.restart' : s.status === 'available' ? 'update.download' : 'settings.checkUpdates'); b.disabled = s.status === 'checking' || s.status === 'downloading'; }
  }
  if ((s.status === 'ready' || s.status === 'available') && updateToastFor !== s.version) {
    updateToastFor = s.version;
    if (s.status === 'ready') toast(tr('update.ready', { version: s.version }), { ms: 3600e3, action: { label: tr('update.restart'), fn: () => call('updateInstall') } });
    else toast(tr('update.available', { version: s.version }), { ms: 3600e3, action: { label: tr('update.download'), fn: () => call('open', s.url) } });
  }
}
window.api.onUpdate(onUpdateState);
window.api.onMaximized((v) => document.documentElement.classList.toggle('maximized', v));

/* ================= Boot ================= */

(async function boot() {
  D = await call('load');
  D.shows ||= []; D.settings ||= {};
  migrate();
  await loadI18n(S().lang).catch((e) => console.error(e));
  setupLocale();
  AUTH = await call('authStatus').catch(() => AUTH);
  // The check may have finished before this page was listening: show its notice now.
  onUpdateState(await call('updateState').catch(() => UPDATE));
  render();
  checkPremieres();
  if (D.shows.length && (!S().lastRefresh || Date.now() - S().lastRefresh > 10 * 60e3)) refreshAll({ quiet: true });
  else if (AUTH.mal.connected || AUTH.anilist?.connected || AUTH.trakt.connected) pullAccounts().then((n) => { save(); render(); return n; });
  setInterval(() => refreshAll({ quiet: true }), REFRESH_EVERY);
  // Re-render every minute so countdowns and amber/red states stay current.
  setInterval(() => { if (!document.querySelector('dialog[open]') && !dragKey) render(); checkPremieres(); }, 60e3);
})();
