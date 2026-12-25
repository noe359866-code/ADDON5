// 1Flow (1flow.st) — front end indexado por TMDb. Port del proveedor
// open-source Zenda-Cross/vega-providers (providers/1flex), sin la rama
// Viduki (WASM pesado). Tres fuentes:
// 1. Ciudades de api.wecollege.net (la API de Movy pero con el descifrado
//    «vidy» propio de este sitio, src/vidy-decrypt.js) — miami…delhi en
//    paralelo, con los parámetros del sitio (title, mediaType, year…).
// 2. core.vidzee.wtf (peak/dcloud): payload {c} cifrado con WASM embebido
//    (src/vidzee.js) o {url} en claro.
// 3. Subtítulos de core.vidzee.wtf/subs (o los que traiga el payload vidy).
import { fetchJson, subtitleList, knownHeightLabel, mediaFormat, publicUrl, streamDisplayName } from './provider-common.js';
import { fetchText } from './http.js';
import { decryptVidyPayload } from './vidy-decrypt.js';
import { decryptStreamPayload } from './vidzee.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const FIREFOX_UA = 'Mozilla/5.0 (Windows NT10.0; Win64; x64; rv:154.0) Gecko/20100101 Firefox/154.0';
const CHROME_UA = 'Mozilla/5.0 (Windows NT10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WE_API = 'https://api.wecollege.net';
const CORE_API = 'https://core.vidzee.wtf';
const DB_API = 'https://db.1flow.st';
const VIDZEE_SERVERS = ['peak', 'dcloud'];
const CITIES = [
  'miami', 'boise', 'chicago', 'vegas', 'reno', 'oakland',
  'seattle', 'phoenix', 'austin', 'dallas', 'delhi',
];
const LOOKUP_BUDGET_MS = 8000;
const REQUEST_TIMEOUT_MS = 4500;

const API_HEADERS = {
  'User-Agent': FIREFOX_UA,
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-GPC': '1',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'cross-site',
  Priority: 'u=0',
  Referer: 'https://www.vidy.st/',
  Origin: 'https://www.vidy.st',
};
const PLAY_HEADERS = {
  'User-Agent': FIREFOX_UA,
  Referer: 'https://vidy.st/',
  Origin: 'https://vidy.st',
};
const VIDZEE_HEADERS = {
  'User-Agent': CHROME_UA,
  Referer: 'https://player.vidzee.wtf/',
  Origin: 'https://player.vidzee.wtf',
};

export function oneFlowBase(opts = {}) {
  return String(opts.oneFlowBase || process.env.ONEFLOW_BASE || 'https://www.1flow.st').replace(/\/+$/, '');
}

function buildQuery(params) {
  const parts = [];
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value !== undefined && value !== null && value !== '') {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.join('&');
}

function qualityLabel(raw) {
  const labelled = knownHeightLabel(raw);
  if (!labelled) return '';
  return Number(labelled.slice(0, -1)) >= 2160 ? '4K' : labelled;
}

/** URL del sitio (…/play?id=278&type=movie) o ID genérico → TMDb + episodio. */
export function parseOneFlowId(rawId, type) {
  const raw = String(rawId ?? '').trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const host = url.hostname.replace(/^www\./, '');
      if (host === '1flow.st' || host.endsWith('.1flow.st')) {
        const tmdbId = url.searchParams.get('id') || url.searchParams.get('tmdbId') || '';
        const kindParam = (url.searchParams.get('type') || '').toLowerCase();
        const kind = kindParam === 'tv' ? 'series' : kindParam === 'movie' ? 'movie' : (type === 'series' ? 'series' : 'movie');
        const season = Number(url.searchParams.get('season') || url.searchParams.get('s') || 0) || undefined;
        const episode = Number(url.searchParams.get('episode') || url.searchParams.get('e') || 0) || undefined;
        if (tmdbId) return { tmdbId, kind, season, episode };
      }
    } catch { /* URL inválida → intento genérico */ }
  }
  return parseGenericId(raw, type);
}

async function fetchSeed(tmdbId, opts, timeoutMs) {
  const data = await fetchJson(`${WE_API}/seed?mediaId=${encodeURIComponent(tmdbId)}`, {
    headers: API_HEADERS, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  return data && data.seed ? String(data.seed) : null;
}

/** Metadatos del sitio (título/año/imdb) para los parámetros vidy. */
async function fetchDetail(tmdbId, kind, opts, timeoutMs) {
  const data = await fetchJson(
    `${DB_API}/${kind === 'series' ? 'tv' : 'movie'}/${encodeURIComponent(tmdbId)}?append_to_response=external_ids`,
    { headers: { 'User-Agent': CHROME_UA, Referer: 'https://www.1flow.st/', Origin: 'https://www.1flow.st' }, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace }
  ).catch(() => null);
  if (!data || typeof data !== 'object') return {};
  const isTv = kind === 'series';
  const dateStr = String((isTv ? data.first_air_date : data.release_date) || '');
  const yearMatch = /^(\d{4})/.exec(dateStr);
  const imdb = (data.external_ids && data.external_ids.imdb_id) || data.imdb_id;
  return {
    title: (isTv ? data.name || data.original_name : data.title || data.original_title) || '',
    year: yearMatch ? yearMatch[1] : '',
    imdbId: imdb && /^tt\d+$/.test(imdb) ? imdb : '',
  };
}

// Rama1: ciudades de wecollege con el descifrado vidy.
async function fetchCityStreams(params, tmdbId, seed, opts, timeoutMs) {
  const results = await Promise.allSettled(CITIES.map((city) => (async () => {
    const response = await fetchText(`${WE_API}/${city}/sources?${buildQuery(params)}`, {
      headers: API_HEADERS, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
    });
    if (!response || typeof response.text !== 'string') return null;
    return decryptVidyPayload(response.text, seed, Number(tmdbId));
  })()));
  const streams = [];
  const subtitles = [];
  const seen = new Set();
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled' || !result.value) return;
    const city = CITIES[index];
    const data = result.value;
    for (const source of Array.isArray(data.sources) ? data.sources : []) {
      if (!source || typeof source.url !== 'string') continue;
      const parsed = publicUrl(source.url);
      if (!parsed || seen.has(parsed.href)) continue;
      seen.add(parsed.href);
      const label = qualityLabel(source.quality);
      const fmt = mediaFormat(parsed.href, source.type || source.format)?.format || '';
      streams.push({
        name: `1Flow · ${city.charAt(0).toUpperCase()}${city.slice(1)}${label ? ` · ${label}` : ''}`,
        title: streamDisplayName(['Película/Serie', label || fmt]),
        url: parsed.href,
        behaviorHints: { notWebReady: true, proxyHeaders: { request: { ...PLAY_HEADERS } } },
        subtitles: [],
      });
    }
    for (const sub of Array.isArray(data.subtitles) ? data.subtitles : []) {
      const url = sub && (sub.url || sub.file);
      if (!url || String(url).includes('api.playhq.net/sub')) continue;
      subtitles.push({ url, label: sub.label || sub.lang || 'Subtitle', lang: sub.lang || sub.label || 'und' });
    }
  });
  return { streams, subtitles };
}

// Rama2: servidores vidzee de core.vidzee.wtf ({url} o {c} con WASM).
async function fetchVidzeeStreams(tmdbId, kind, season, episode, opts, timeoutMs) {
  const isTv = kind === 'series';
  const results = await Promise.allSettled(VIDZEE_SERVERS.map(async (server) => {
    const endpoint = isTv
      ? `${CORE_API}/streams/tv/${encodeURIComponent(tmdbId)}/${season ?? 1}/${episode ?? 1}?s=${server}&e=1`
      : `${CORE_API}/streams/movie/${encodeURIComponent(tmdbId)}?s=${server}&e=1`;
    const data = await fetchJson(endpoint, {
      headers: VIDZEE_HEADERS, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
    }).catch(() => null);
    if (!data || typeof data !== 'object') return null;
    let url = typeof data.url === 'string' ? data.url : '';
    if (!url && typeof data.c === 'string') {
      const decrypted = await decryptStreamPayload(data.c, 'player.vidzee.wtf');
      url = decrypted && typeof decrypted.url === 'string' ? decrypted.url : '';
    }
    const parsed = publicUrl(url);
    if (!parsed) return null;
    return { server, url: parsed.href };
  }));
  const streams = [];
  for (const result of results) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const { server, url } = result.value;
    const fmt = mediaFormat(url)?.format || '';
    streams.push({
      name: streamDisplayName(['1Flow', server.charAt(0).toUpperCase() + server.slice(1), fmt]),
      title: streamDisplayName([isTv ? 'Serie' : 'Película', fmt]),
      url,
      behaviorHints: { notWebReady: true, proxyHeaders: { request: { ...VIDZEE_HEADERS } } },
      subtitles: [],
    });
  }
  return streams;
}

// Rama3: subtítulos de core.vidzee.wtf (mejor esfuerzo).
async function fetchCoreSubtitles(tmdbId, kind, season, episode, opts, timeoutMs) {
  const endpoint = kind === 'series'
    ? `${CORE_API}/subs/tv/${encodeURIComponent(tmdbId)}/${season ?? 1}/${episode ?? 1}`
    : `${CORE_API}/subs/movie/${encodeURIComponent(tmdbId)}`;
  const list = await fetchJson(endpoint, {
    headers: VIDZEE_HEADERS, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && item.file)
    .map((item) => ({ url: item.file, label: item.label || 'Subtitle', lang: item.label || 'und' }));
}

/** Resuelve streams de1flow.st. IDs: URLs del sitio,1flow:{tmdb}, tt vía Cinemeta. */
export async function resolveOneFlow(type, rawId, opts = {}) {
  const parsed = parseOneFlowId(rawId, type);
  if (!parsed) return [];
  const kind = parsed.kind;
  let tmdbId = parsed.tmdbId || '';
  if (!tmdbId && parsed.imdbId) {
    const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];

  const season = parsed.season ?? (kind === 'series' ? 1 : undefined);
  const episode = parsed.episode ?? (kind === 'series' ? 1 : undefined);
  const budgetMs = Math.min(opts.oneFlowTimeoutMs || LOOKUP_BUDGET_MS, opts.providerBudgetMs || LOOKUP_BUDGET_MS);
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const perRequest = () => Math.max(500, Math.min(REQUEST_TIMEOUT_MS, left()));

  try {
    const seedPromise = fetchSeed(tmdbId, opts, perRequest());
    const detailPromise = fetchDetail(tmdbId, kind, opts, Math.min(2500, Math.max(500, left())));
    const subsPromise = fetchCoreSubtitles(tmdbId, kind, season, episode, opts, Math.min(2500, Math.max(500, left())));
    const vidzeePromise = fetchVidzeeStreams(tmdbId, kind, season, episode, opts, perRequest());

    const [seed, detail, vidzeeStreams] = await Promise.all([
      seedPromise,
      detailPromise,
      vidzeePromise,
    ]);

    let cityStreams = [];
    let payloadSubs = [];
    if (seed && left() > 500) {
      const params = {
        title: encodeURIComponent(detail.title || ''),
        mediaType: kind === 'series' ? 'tv' : 'movie',
        year: detail.year || '',
        episodeId: episode ?? 1,
        seasonId: season ?? 1,
        tmdbId: Number(tmdbId),
        imdbId: detail.imdbId || '',
        seed,
      };
      const cities = await fetchCityStreams(params, tmdbId, seed, opts, perRequest());
      cityStreams = cities.streams;
      payloadSubs = cities.subtitles;
    }

    const streams = [...cityStreams, ...vidzeeStreams];
    if (!streams.length) return [];

    let subs = payloadSubs;
    if (!subs.length) subs = (await subsPromise.catch(() => [])) || [];
    const normalized = subtitleList(subs, 'oneflow');
    for (const stream of streams) stream.subtitles = normalized;
    return streams;
  } catch {
    return [];
  }
}
