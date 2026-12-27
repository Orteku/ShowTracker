'use strict';
// Streaming platforms: colour, recognised hosts/names and a search URL used when there is no direct link.
const PLATFORMS = [
  { id: 'crunchyroll', name: 'Crunchyroll', color: '#F47521', hosts: ['crunchyroll.com'], aliases: ['crunchyroll'], search: 'https://www.crunchyroll.com/search?q=%s' },
  { id: 'prime', name: 'Prime Video', color: '#1A98FF', hosts: ['primevideo.com', 'amazon.'], aliases: ['prime video', 'primevideo', 'amazon prime video', 'amazon', 'prime'], search: 'https://www.primevideo.com/search/?phrase=%s' },
  { id: 'stremio', name: 'Stremio', color: '#7B5BF5', hosts: ['stremio.com', 'strem.io'], aliases: ['stremio'], search: 'stremio:///search?search=%s' },
  { id: 'netflix', name: 'Netflix', color: '#E50914', hosts: ['netflix.com'], aliases: ['netflix'], search: 'https://www.netflix.com/search?q=%s' },
  { id: 'hbomax', name: 'HBO Max', color: '#3D3D48', hosts: ['hbomax.com', 'max.com', 'hbo.com'], aliases: ['hbo max', 'hbo', 'max', 'hbomax'], search: 'https://play.hbomax.com/search?q=%s' },
  { id: 'disney', name: 'Disney+', color: '#0B5ED7', hosts: ['disneyplus.com'], aliases: ['disney+', 'disney plus', 'disneyplus'], search: 'https://www.disneyplus.com/search?q=%s' },
  { id: 'apple', name: 'Apple TV', color: '#3A3A3F', hosts: ['tv.apple.com'], aliases: ['apple tv+', 'apple tv', 'appletv'], search: 'https://tv.apple.com/search?term=%s' },
  { id: 'viki', name: 'Viki', color: '#0E8FE0', hosts: ['viki.com'], aliases: ['viki', 'rakuten viki'], search: 'https://www.viki.com/search?q=%s' },
  { id: 'hidive', name: 'HIDIVE', color: '#00A3D9', hosts: ['hidive.com'], aliases: ['hidive'], search: 'https://www.hidive.com/search?q=%s' },
  { id: 'bilibili', name: 'Bilibili', color: '#FB7299', hosts: ['bilibili.tv', 'bilibili.com'], aliases: ['bilibili', 'bilibili tv'], search: 'https://www.bilibili.tv/en/search-result?q=%s' },
  { id: 'youtube', name: 'YouTube', color: '#E62117', hosts: ['youtube.com', 'youtu.be'], aliases: ['youtube'], search: 'https://www.youtube.com/results?search_query=%s' },
  { id: 'skyshowtime', name: 'SkyShowtime', color: '#4B2AAD', hosts: ['skyshowtime.com'], aliases: ['skyshowtime'], search: 'https://www.skyshowtime.com/search?q=%s' },
  { id: 'movistar', name: 'Movistar Plus+', color: '#0B7CC1', hosts: ['movistarplus.es'], aliases: ['movistar', 'movistar plus', 'movistar plus+', 'movistar+'], search: 'https://ver.movistarplus.es/buscar/?q=%s' },
  { id: 'atresplayer', name: 'Atresplayer', color: '#E8580C', hosts: ['atresplayer.com'], aliases: ['atresplayer'], search: 'https://www.atresplayer.com/buscar/?q=%s' },
  { id: 'rtve', name: 'RTVE Play', color: '#C8102E', hosts: ['rtve.es'], aliases: ['rtve', 'rtve play'], search: 'https://www.rtve.es/play/buscador/?q=%s' },
  { id: 'filmin', name: 'Filmin', color: '#333338', hosts: ['filmin.es'], aliases: ['filmin'], search: 'https://www.filmin.es/buscador?q=%s' },
];

function platformByUrl(url) {
  if (!url) return null;
  if (/^stremio:/i.test(url)) return PLATFORMS.find((p) => p.id === 'stremio');
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  return PLATFORMS.find((p) => p.hosts.some((h) => host.includes(h))) || { id: 'web', name: host.replace(/^www\./, ''), color: '#5B6270' };
}

function platformByName(name) {
  if (!name) return null;
  const n = name.trim().toLowerCase();
  return PLATFORMS.find((p) => p.aliases.includes(n) || p.name.toLowerCase() === n) || null;
}

// Stremio links open in the desktop app instead of the browser:
// - web links: web.stremio.com/#/detail/series/tt123 → stremio:///detail/series/tt123
// - share links: strem.io/s/series/tokyo-revengers-13196080 → stremio:///detail/series/tt13196080
function openableUrl(url) {
  const share = url.match(/^https?:\/\/(?:www\.)?strem\.io\/s\/(movie|series)\/(?:[^/?#]*-)?(\d{6,})\/?(?:[?#].*)?$/i);
  if (share) return `stremio:///detail/${share[1].toLowerCase()}/tt${share[2]}`;
  const m = url.match(/^https?:\/\/[^/]*(?:stremio\.com|strem\.io)[^#]*#\/(.+)$/i);
  return m ? 'stremio:///' + m[1] : url;
}
