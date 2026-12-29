// CinemaOS: enlaces públicos del reproductor, sin guardar URLs firmadas.
import { decodeEntities, fetchGuarded, readTextCapped, USER_AGENT } from './http.js';
import { parseGenericId } from './genericids.js';
import { providerDeadlineAt, leftMs } from './provider-common.js';
import { cinemetaMeta } from './tmdbmap.js';

export const CINEMAOS_BASE = 'https://cinemaos.live';
export const CINEMAOS_READER_BASE = 'https://r.jina.ai/';
const DEFAULT_BUDGET = 15000;
const READER_HEADERS = { Accept: 'text/plain, */*', 'User-Agent': USER_AGENT };
const PAGE_HEADERS = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'User-Agent': USER_AGENT };
const FORMATS = { mp4: 'MP4', m4v: 'M4V', mkv: 'MKV', webm: 'WEBM', mov: 'MOV', m3u8: 'HLS', m3u: 'HLS', mpd: 'DASH' };
const PROVIDERS = /\b(Prism|Bolt|Zoom|NetMovie|Lumen|Rive|Helix|Multimovies|VidnestFun|Cinetaro)\b/i;

function number(value, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && (allowZero ? n >= 0 : n > 0) ? n : null;
}

function tmdbId(value) {
  const text = String(value ?? '').trim();
  return /^\d{1,12}$/.test(text) && Number(text) > 0 ? text : '';
}

function kindOf(value) {
  return /^(tv|series|show)$/i.test(String(value || '')) ? 'series' : 'movie';
}

function target(kind, id, season, episode, url) {
  const identity = tmdbId(id);
  if (!identity) return null;
  const out = { site: 'cinemaos', kind, tmdbId: identity };
  if (kind === 'series') {
    if (season == null && episode == null) { season = 1; episode = 1; }
    const s = number(season, true);
    const e = number(episode);
    if (s === null || e === null) return null;
    out.season = s;
    out.episode = e;
  } else if (season != null || episode != null) return null;
  if (url) out.url = url;
  return out;
}

export function isCinemaOsHost(host) {
  return /^(?:www\.)?cinemaos\.live$/i.test(String(host || ''));
}

export function parseCinemaOsId(value, type = 'movie') {
  const text = String(value || '');
  if (!/^cinemaos:/i.test(text)) return null;
  const parts = text.slice('cinemaos:'.length).split(':');
  let kind = kindOf(type);
  let explicitKind = false;
  if (parts[0] && /^(movie|tv|series|show)$/i.test(parts[0])) {
    kind = kindOf(parts.shift());
    explicitKind = true;
  }
  if (parts[0] && /^tmdb$/i.test(parts[0])) parts.shift();
  if (!parts.length || parts.length > 3 || parts.length === 2) return null;
  if (parts.length === 3 && kind === 'movie' && !explicitKind) kind = 'series';
  return target(kind, parts[0], parts[1], parts[2]);
}

export function parseCinemaOsUrl(url, type = 'movie') {
  if (!url || !isCinemaOsHost(url.hostname) || !/^https?:$/.test(url.protocol)) return null;
  const path = url.pathname.replace(/\/+$/, '');
  let match = path.match(/^\/player\/(\d{1,12})(?:\/(\d{1,6})\/(\d{1,6}))?$/i);
  if (match) {
    const kind = match[2] != null || match[3] != null ? 'series' : kindOf(type);
    return target(kind, match[1], match[2], match[3], url.href);
  }
  match = path.match(/^\/(?:watch|embed)\/(movie|tv|series|show)\/(\d{1,12})(?:\/(\d{1,6})\/(\d{1,6}))?$/i);
  if (match) {
    const kind = kindOf(match[1]);
    return target(kind, match[2], match[3] ?? (kind === 'series' ? url.searchParams.get('season') ?? url.searchParams.get('s') : null),
      match[4] ?? (kind === 'series' ? url.searchParams.get('episode') ?? url.searchParams.get('e') : null), url.href);
  }
  if (/^\/(?:embed|watch)$/.test(path)) {
    const kind = kindOf(url.searchParams.get('type') || type);
    const id = url.searchParams.get('tmdbId') || url.searchParams.get('tmdb') || url.searchParams.get('id');
    return target(kind, id, kind === 'series' ? url.searchParams.get('season') ?? url.searchParams.get('s') : null,
      kind === 'series' ? url.searchParams.get('episode') ?? url.searchParams.get('e') : null, url.href);
  }
  return null;
}

export function buildCinemaOsUrl(target, base = CINEMAOS_BASE) {
  const id = tmdbId(target?.tmdbId);
  if (!id) return null;
  const path = target.kind === 'series' ? `/player/${id}/${target.season}/${target.episode}` : `/player/${id}`;
  try {
    const origin = new URL(base);
    if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password) return null;
    return new URL(path, origin).href;
  } catch { return null; }
}

function clean(value) {
  return decodeEntities(String(value || '')).replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=');
}

function publicUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = clean(value.trim());
  if (!/^https?:\/\//i.test(text) || /^(?:blob|data|javascript|file|magnet):/i.test(text)) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') return null;
    if (/^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || /^\[?(?:::1|fc|fd|fe80)/i.test(host)) return null;
    return url;
  } catch { return null; }
}

function formatOf(url) {
  if (/\/(?:embed|player|watch)\//i.test(url.pathname)) return '';
  const ext = (url.pathname.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (FORMATS[ext]) return FORMATS[ext];
  const query = [...url.searchParams.values()].join(' ').match(/\.(m3u8|m3u|mpd|mp4|m4v|mkv|webm|mov)(?:$|[?&#\s])/i);
  return query ? FORMATS[query[1].toLowerCase()] : '';
}

function isTrailer(url, label = '') {
  return /\b(?:trailer|preview|sample)\b/i.test(label)
    || /(?:^|[/_.-])(?:trailer|preview|sample)(?:$|[/_.-])/i.test(url.pathname)
    || /\/media\/vone\//i.test(url.pathname);
}

function knownCdn(url) {
  return /(?:^|\.)(?:hakunaymatata\.com|aoneroom\.com)$/.test(url.hostname.toLowerCase());
}

function qualityOf(text) {
  const match = String(text || '').match(/(?:\b(2160|1440|1080|720|576|540|480|360|240)p?\b|\b(4k|uhd|fhd|hd|sd)\b)/i);
  if (!match) return '';
  if (match[1]) return match[1] === '2160' ? '4K' : `${match[1]}p`;
  return ({ '4k': '4K', uhd: '4K', fhd: '1080p', hd: '720p', sd: '480p' })[match[2].toLowerCase()] || '';
}

function plain(value) {
  return clean(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleOf(text) {
  const html = text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const markdown = text.match(/^\s*#\s+([^\n]+)$/m);
  return plain(html?.[1] || markdown?.[1] || '');
}

function languageOf(value) {
  const text = String(value || '').toLowerCase().trim();
  const map = { es: 'es', español: 'es', spanish: 'es', en: 'en', english: 'en', inglés: 'en', fr: 'fr', french: 'fr', français: 'fr', pt: 'pt', portuguese: 'pt', português: 'pt', hi: 'hi', hindi: 'hi', ar: 'ar', arabic: 'ar', de: 'de', german: 'de', it: 'it', italian: 'it', ja: 'ja', japanese: 'ja', ko: 'ko', korean: 'ko', zh: 'zh', chinese: 'zh', ru: 'ru', russian: 'ru' };
  if (map[text]) return map[text];
  const word = text.split(/[^\p{L}]+/u).find((part) => map[part]);
  if (word) return map[word];
  const short = text.match(/^([a-z]{2,3})(?:[-_]|$)/);
  return short ? short[1] : 'und';
}

function captionsOf(text) {
  const out = [];
  const seen = new Set();
  function add(value, label, lang) {
    const url = publicUrl(value);
    if (!url || !/\.(?:vtt|srt|ass|ssa|ttml)$/i.test(url.pathname) || /thumbnails?/i.test(url.pathname) || seen.has(url.href)) return;
    seen.add(url.href);
    out.push({ id: `cinemaos-${lang || languageOf(label)}-${out.length + 1}`, url: url.href, lang: lang || languageOf(label) });
  }
  for (const match of text.matchAll(/<track\b[^>]*>/gi)) {
    const tag = match[0];
    const attr = (name) => (tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(1).find((part) => part != null);
    if (attr('kind') && !/^(?:subtitles|captions)$/i.test(attr('kind'))) continue;
    const label = attr('label') || attr('srclang') || '';
    add(attr('src'), label, attr('srclang') ? languageOf(attr('srclang')) : '');
  }
  for (const match of text.matchAll(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi)) {
    if (/subtitle|caption|subt[ií]tulo|\b(?:es|en|fr|pt|hi|ar|de|it|ja|ko|zh|ru)\b/i.test(match[1])) add(match[2], match[1]);
  }
  return out;
}

export function extractCinemaOsMedia(text) {
  const source = String(text || '');
  const normalized = clean(source);
  const candidates = [];
  const seen = new Set();
  function add(value, label = '') {
    const url = publicUrl(value);
    if (!url || isTrailer(url, label)) return;
    const format = formatOf(url);
    if (!format || seen.has(url.href)) return;
    seen.add(url.href);
    candidates.push({ url: url.href, format, quality: qualityOf(`${label} ${url.pathname} ${url.searchParams.get('filename') || ''}`) });
  }
  for (const match of normalized.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
    const tag = match[0];
    const attr = (name) => (tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(1).find((part) => part != null);
    const src = attr('src') || attr('data-src');
    const label = attr('label') || attr('title') || attr('aria-label') || '';
    if (src) add(src, label);
  }
  for (const match of normalized.matchAll(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/gi)) {
    const label = plain(match[1]);
    if (/^(?:video|source|stream|media|reproduc|play|download|descarg|1080p|720p|480p|2160p|4k)/i.test(label)
      || /(?:mp4|m3u8|mpd|mkv|webm)/i.test(label)) add(match[2], label);
  }
  for (const match of normalized.matchAll(/https?:\/\/[^\s"'<>\]\)\\]+/gi)) {
    const url = publicUrl(match[0]);
    if (url && knownCdn(url) && formatOf(url)) add(url.href);
  }
  const provider = (normalized.match(PROVIDERS) || [])[1] || '';
  return { title: titleOf(normalized), provider, media: candidates, subtitles: captionsOf(normalized) };
}

function readerUrl(base, playerUrl) {
  try {
    const url = new URL(base || CINEMAOS_READER_BASE);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return `${url.href.replace(/\/+$/, '')}/${playerUrl}`;
  } catch { return null; }
}

async function request(url, headers, timeoutMs, fetchImpl, controller, trace, label) {
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const response = await fetchGuarded(url, { method: 'GET', signal: controller.signal, headers }, { fetchImpl });
    if (!response) { if (trace) trace.push(`cinemaos: ${label} sin respuesta`); return { status: 0, text: '' }; }
    if (!response.ok && !(response.status >= 200 && response.status < 300)) {
      if (trace) trace.push(`cinemaos: ${label} HTTP ${response.status}`);
      return { status: response.status, text: '' };
    }
    if (trace) trace.push(`cinemaos: ${label} HTTP ${response.status}`);
    return { status: response.status, text: (await readTextCapped(response)) || '' };
  } catch (err) {
    if (trace) trace.push(`cinemaos: ${label} ${controller.signal.aborted ? 'tiempo agotado/cancelado' : String(err?.message || err)}`);
    return { status: 0, text: '' };
  } finally { clearTimeout(timer); }
}

function toStreams(result, target) {
  return result.media.map((item) => {
    const title = [result.title, result.provider ? `CinemaOS · ${result.provider}` : 'CinemaOS'];
    if (target.kind === 'series') title.push(`S${String(target.season).padStart(2, '0')}E${String(target.episode).padStart(2, '0')}`);
    const stream = {
      name: `CinemaOS · ${item.format}${item.quality ? ` · ${item.quality}` : ''}`,
      title: title.filter(Boolean).join('\n'),
      url: item.url,
      behaviorHints: {
        // Solo DASH exige cliente nativo: el HLS/MP4 de CinemaOS no pide
        // Referer ni Origin, y marcarlo notWebReady lo ocultaba en Stremio Web.
        notWebReady: item.format === 'DASH',
        proxyHeaders: { request: { 'User-Agent': USER_AGENT }, response: {} },
      },
    };
    if (result.subtitles.length) stream.subtitles = result.subtitles;
    return stream;
  });
}

async function firstMedia(jobs) {
  return new Promise((resolve) => {
    let remaining = jobs.length;
    for (const job of jobs) job.then((result) => {
      if (result.streams.length) resolve(result);
      else if (--remaining === 0) resolve(null);
    });
  });
}

export async function resolveCinemaOs(target, opts = {}) {
  if (target?.site !== 'cinemaos') return [];
  if (target.kind === 'series' && (number(target.season, true) === null || number(target.episode) === null)) return [];
  const player = buildCinemaOsUrl(target, opts.cinemaosBase);
  if (!player) return [];
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return [];
  // Presupuesto acotado por el deadline compartido del addon: antes el
  // reintento browser (Jina) ignoraba ese tope y siempre acababa en
  // «proveedor lento descartado» (>9000 ms en el Doctor).
  const ownBudget = Math.min(Math.max(Number(opts.cinemaosTimeoutMs || opts.timeoutMs) || DEFAULT_BUDGET, 1000), 60000);
  const deadlineAt = providerDeadlineAt(opts, ownBudget);
  const budget = leftMs(deadlineAt);
  if (budget <= 0) return [];
  const directController = new AbortController();
  const readerController = new AbortController();
  const reader = readerUrl(opts.cinemaosReaderBase, player);
  const auth = opts.jinaApiKey ? { Authorization: `Bearer ${opts.jinaApiKey}` } : {};
  const page = request(player, PAGE_HEADERS, Math.min(3000, budget), fetchImpl, directController, opts.trace, 'reproductor');
  const read = reader ? request(reader, { ...READER_HEADERS, ...auth }, Math.min(8000, budget), fetchImpl, readerController, opts.trace, 'reproductor renderizado') : Promise.resolve({ status: 0, text: '' });
  const directJob = page.then((response) => ({ name: 'direct', status: response.status, streams: toStreams(extractCinemaOsMedia(response.text), target) }));
  const readerJob = read.then((response) => ({ name: 'reader', status: response.status, streams: toStreams(extractCinemaOsMedia(response.text), target) }));
  const first = await firstMedia([directJob, readerJob]);
  if (first) {
    if (first.name === 'direct') readerController.abort(); else directController.abort();
    return first.streams;
  }
  const readerResult = await readerJob;
  const remaining = leftMs(deadlineAt);
  if (!reader || readerResult.status === 429 || remaining < 2500) return [];
  const fresh = new URL(player);
  fresh.searchParams.set('autoPlay', 'true');
  const retryController = new AbortController();
  const retry = await request(readerUrl(opts.cinemaosReaderBase, fresh.href), {
    ...READER_HEADERS, ...auth, 'X-Engine': 'browser', 'X-No-Cache': 'true', 'X-Respond-With': 'markdown',
    'X-Wait-For-Selector': 'video[src]', 'X-Timeout': String(Math.ceil(remaining / 1000)),
  }, remaining, fetchImpl, retryController, opts.trace, 'reintento renderizado');
  return toStreams(extractCinemaOsMedia(retry.text), target);
}

/**
 * Adaptador para el fan-out: el reproductor de CinemaOS se direcciona con ID
 * TMDb, así que un ID genérico de Stremio (`tt…`, `tmdb:…`) se convierte con
 * Cinemeta y se resuelve igual que el primario. Antes, con un ID IMDb, este
 * proveedor devolvía [] sin pedir nada a la red (el «sin fuentes» del doctor
 * era en realidad «no entiende el id»). Con prefijo `cinemaos:` o URL del
 * sitio devuelve [] y manda el primario.
 */
export async function resolveCinemaOsExtra(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  if (/^cinemaos:/i.test(raw) || /^https?:\/\/(?:www\.)?cinemaos\.live(?:[/?#]|$)/i.test(raw)) return [];
  const generic = parseGenericId(raw, type);
  if (!generic) return [];
  let tmdbId = generic.tmdbId || '';
  if (!tmdbId && generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];
  const built = target(generic.kind, tmdbId, generic.season ?? (generic.kind === 'series' ? 1 : null),
    generic.episode ?? (generic.kind === 'series' ? 1 : null));
  if (!built) return [];
  return resolveCinemaOs(built, opts);
}
