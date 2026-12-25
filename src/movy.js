// Movy (movy.sc) — front end indexado por TMDb sobre la API de wecollege.
// Flujo (port del proveedor open-source phuanh004/direct-streams-providers):
// 1. GET api.wecollege.net/seed?mediaId={tmdb} → { seed, ttlMs }
// 2. GET db.wecollege.net/3/{movie|tv}/{tmdb} → título/año/imdb (los
//    parámetros que el sitio envía a cada servidor).
// 3. GET api.wecollege.net/{server}/sources?...&enc=2&seed=… → payload
//    cifrado MVM1 descifrado con el keystream de seed+mediaId (src/mvm1.js).
// 4. La respuesta trae playlist HLS (Auto), sources por calidad y subtítulos.
// Miami + Boise primero («puede tener 4K»); si no hay nada, el resto en
// ventanas de3. Los streams necesitan Referer/Origin del sitio: el CDN
// (goldenkite/vividstone) responde403 sin ellos.
import { fetchJson, knownHeightLabel, mediaFormat, publicUrl, streamDisplayName } from './provider-common.js';
import { fetchText } from './http.js';
import { decryptSources } from './mvm1.js';
import { subtitleList } from './provider-common.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MEDIA_UA = 'okhttp/4.12.0';
const API = 'https://api.wecollege.net';
const META_API = 'https://db.wecollege.net/3';
const SUBS_API = 'https://subtitles.vidy.st/search';
const PRIMARY_SERVERS = ['miami', 'boise'];
const REST_SERVERS = [
  'nashville', 'chicago', 'vegas', 'reno', 'oakland', 'seattle',
  'phoenix', 'atlanta', 'portland', 'austin', 'dallas',
];
const FALLBACK_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 3500;
const LOOKUP_BUDGET_MS = 8000;
const SITE_URL = /^https?:\/\/(?:www\.)?movy\.(?:sc|sx)\/(movie|tv)\/(\d{1,10})(?:[/?#]|$)/i;

export function movyBase(opts = {}) {
  return String(opts.movyBase || process.env.MOVY_BASE || 'https://www.movy.sc').replace(/\/+$/, '');
}

function siteHeaders(base) {
  return { 'User-Agent': BROWSER_UA, Origin: base, Referer: `${base}/` };
}

function streamHeaders(base) {
  return { 'User-Agent': MEDIA_UA, Referer: `${base}/`, Origin: base };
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

/** URL de Movy o ID genérico → TMDb + episodio. */
export function parseMovyId(rawId, type) {
  const site = String(rawId ?? '').trim().match(SITE_URL);
  if (site) {
    return { tmdbId: site[2], kind: site[1].toLowerCase() === 'tv' ? 'series' : 'movie', season: undefined, episode: undefined };
  }
  return parseGenericId(rawId, type);
}

// Parámetros que el sitio envía a cada servidor (player script). El título ya
// viene encodeURIComponent y se vuelve a codificar en la query (doble, como
// hace la web).
function siteParams(kind, tmdbId, detail, season, episode) {
  const isTv = kind === 'series';
  return {
    title: detail.title,
    mediaType: isTv ? 'tv' : 'movie',
    year: detail.year,
    totalSeasons: isTv ? detail.totalSeasons : 0,
    episodeId: isTv ? episode : 1,
    seasonId: isTv ? season : 1,
    tmdbId: Number(tmdbId),
    imdbId: detail.imdbId,
  };
}

/** Metadatos ligeros para los parámetros del sitio (mejor esfuerzo). */
async function fetchDetail(tmdbId, kind, opts, timeoutMs) {
  const data = await fetchJson(
    `${META_API}/${kind === 'series' ? 'tv' : 'movie'}/${encodeURIComponent(tmdbId)}?append_to_response=external_ids`,
    { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' }, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace }
  ).catch(() => null);
  if (!data || typeof data !== 'object') return {};
  const isTv = kind === 'series';
  const rawTitle = isTv ? data.name || data.original_name : data.title || data.original_title;
  const dateStr = String((isTv ? data.first_air_date : data.release_date) || '');
  const yearMatch = /^(\d{4})/.exec(dateStr);
  const imdb = (data.external_ids && data.external_ids.imdb_id) || data.imdb_id;
  const totalSeasons = isTv
    ? (Number.isInteger(data.number_of_seasons)
      ? data.number_of_seasons
      : (Array.isArray(data.seasons) ? data.seasons.filter((s) => s && s.season_number > 0).length : undefined))
    : undefined;
  return {
    title: rawTitle ? encodeURIComponent(String(rawTitle)) : undefined,
    year: yearMatch ? Number(yearMatch[1]) : undefined,
    imdbId: imdb && /^tt\d+$/.test(imdb) ? imdb : undefined,
    totalSeasons,
  };
}

// Un intento por servidor (como la web: retry0); un fallo de payload
// (seed caducado → «mvm1 magic mismatch» o HTTP) repite una vez con seed nuevo.
async function fetchServerSources(server, params, mediaId, seed, opts, base, timeoutMs) {
  const attempt = async (seedValue) => {
    const query = buildQuery({ ...params, enc: '2', seed: seedValue });
    const response = await fetchText(`${API}/${server}/sources?${query}`, {
      headers: siteHeaders(base),
      timeoutMs,
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    if (!response || typeof response.text !== 'string') throw new Error(`movy ${server} sin respuesta`);
    return JSON.parse(decryptSources(response.text, seedValue, mediaId));
  };
  try {
    return await attempt(seed);
  } catch {
    try {
      const fresh = await fetchJson(`${API}/seed?mediaId=${encodeURIComponent(mediaId)}`, {
        headers: siteHeaders(base), timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
      });
      if (!fresh || !fresh.seed) return null;
      return await attempt(fresh.seed);
    } catch {
      return null;
    }
  }
}

function qualityLabel(raw) {
  const text = String(raw || '');
  const labelled = knownHeightLabel(text);
  if (labelled) return Number(labelled.slice(0, -1)) >= 2160 ? '4K' : labelled;
  if (/4k|uhd/i.test(text)) return '4K';
  return '';
}

function prefixFor(kind, season, episode) {
  if (kind === 'series') {
    const pad = (n) => String(n ?? 1).padStart(2, '0');
    return `S${pad(season)}E${pad(episode)}`;
  }
  return 'Película';
}

function collectSources(data, server, ctx, base) {
  if (!data || typeof data !== 'object') return;
  const headers = streamHeaders(base);
  if (Array.isArray(data.subtitles) && data.subtitles.length && !ctx.payloadSubs) {
    ctx.payloadSubs = data.subtitles
      .filter((sub) => sub && (sub.url || sub.file))
      .map((sub) => ({
        url: sub.url || sub.file,
        label: sub.display || sub.label || sub.language || 'Subtitle',
        lang: sub.language || sub.lang || 'und',
      }));
  }
  const playlistUrl = typeof data.playlist === 'string' ? publicUrl(data.playlist) : null;
  if (playlistUrl && !ctx.seen.has(playlistUrl.href)) {
    ctx.seen.add(playlistUrl.href);
    ctx.streams.push({
      name: `Movy ${server} · Auto`,
      title: streamDisplayName([ctx.prefix, 'Auto', mediaFormat(playlistUrl.href, 'hls')?.format || 'HLS']),
      url: playlistUrl.href,
      behaviorHints: { notWebReady: true, proxyHeaders: { request: headers } },
      subtitles: [],
    });
  }
  const sources = Array.isArray(data.sources) ? data.sources : [];
  for (const source of sources) {
    if (!source || typeof source.url !== 'string') continue;
    const parsed = publicUrl(source.url);
    if (!parsed || ctx.seen.has(parsed.href)) continue;
    const rawQuality = String(source.quality || '');
    const isAuto = /^\s*auto\s*$/i.test(rawQuality);
    const label = isAuto ? 'Auto' : (qualityLabel(rawQuality) || (/^\d/.test(rawQuality) ? '' : rawQuality));
    const fmt = mediaFormat(parsed.href, source.type || source.format)?.format || '';
    const detail = [label, !isAuto && rawQuality && !/\d/.test(rawQuality) ? rawQuality : ''].filter(Boolean).join(' ');
    ctx.seen.add(parsed.href);
    ctx.streams.push({
      name: streamDisplayName([`Movy ${server}`, label]),
      title: streamDisplayName([ctx.prefix, detail, fmt]),
      url: parsed.href,
      behaviorHints: { notWebReady: true, proxyHeaders: { request: headers } },
      subtitles: [],
    });
  }
}

/** Subtítulos de subtitles.vidy.st (mejor esfuerzo, en paralelo). */
async function fetchSubtitles(tmdbId, kind, season, episode, opts, timeoutMs) {
  let url = `${SUBS_API}?id=${encodeURIComponent(tmdbId)}`;
  if (kind === 'series') url += `&season=${season ?? 1}&episode=${episode ?? 1}`;
  const list = await fetchJson(url, {
    headers: { 'User-Agent': BROWSER_UA }, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const items = [];
  for (const item of list) {
    if (!item || !item.url) continue;
    const lang = item.language || 'und';
    if (seen.has(lang)) continue;
    seen.add(lang);
    items.push({ url: item.url, label: item.display || lang, lang });
    if (items.length >= 20) break;
  }
  return items;
}

/**
 * Resuelve streams de movy.sc. IDs admitidos: URLs del sitio, tmdb:/4movie:/…,
 * y tt… vía Cinemeta. Devuelve [] sin red si el ID no es genérico.
 */
export async function resolveMovy(type, rawId, opts = {}) {
  const parsed = parseMovyId(rawId, type);
  if (!parsed) return [];
  const kind = parsed.kind;
  let tmdbId = parsed.tmdbId || '';
  if (!tmdbId && parsed.imdbId) {
    const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];

  const base = movyBase(opts);
  const season = parsed.season ?? (kind === 'series' ? 1 : undefined);
  const episode = parsed.episode ?? (kind === 'series' ? 1 : undefined);
  const budgetMs = Math.min(opts.movyTimeoutMs || LOOKUP_BUDGET_MS, opts.providerBudgetMs || LOOKUP_BUDGET_MS);
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const perRequest = () => Math.max(500, Math.min(REQUEST_TIMEOUT_MS, left()));

  try {
    // Seed, metadatos y subtítulos en paralelo.
    const detailPromise = fetchDetail(tmdbId, kind, opts, Math.min(2000, Math.max(500, left())));
    const subsPromise = fetchSubtitles(tmdbId, kind, season, episode, opts, Math.min(3000, Math.max(500, left())));
    const seedData = await fetchJson(`${API}/seed?mediaId=${encodeURIComponent(tmdbId)}`, {
      headers: siteHeaders(base), timeoutMs: perRequest(), fetchImpl: opts.fetchImpl, trace: opts.trace,
    });
    if (!seedData || !seedData.seed) return [];
    const seed = seedData.seed;
    const detail = (await detailPromise.catch(() => ({}))) || {};
    const params = siteParams(kind, tmdbId, detail, season, episode);

    const ctx = { streams: [], seen: new Set(), payloadSubs: null, prefix: prefixFor(kind, season, episode) };

    // Miami + Boise en paralelo; si no hay nada, el resto en ventanas de3.
    const primary = await Promise.allSettled(PRIMARY_SERVERS.map((server) =>
      fetchServerSources(server, params, tmdbId, seed, opts, base, perRequest())));
    primary.forEach((result, i) => {
      if (result.status === 'fulfilled' && result.value) collectSources(result.value, PRIMARY_SERVERS[i], ctx, base);
    });
    for (let i = 0; i < REST_SERVERS.length && !ctx.streams.length && left() > 500; i += FALLBACK_CONCURRENCY) {
      const batch = REST_SERVERS.slice(i, i + FALLBACK_CONCURRENCY);
      const results = await Promise.allSettled(batch.map((server) =>
        fetchServerSources(server, params, tmdbId, seed, opts, base, perRequest())));
      results.forEach((result, j) => {
        if (result.status === 'fulfilled' && result.value) collectSources(result.value, batch[j], ctx, base);
      });
    }
    if (!ctx.streams.length) return [];

    // Subtítulos: los del payload; si no, los de vidy.st.
    let subs = ctx.payloadSubs;
    if (!subs) subs = (await subsPromise.catch(() => [])) || [];
    const normalized = subtitleList(subs, 'movy');
    for (const stream of ctx.streams) stream.subtitles = normalized;
    return ctx.streams;
  } catch {
    return [];
  }
}
