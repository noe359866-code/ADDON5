// BingeBox (bingebox.st, espejo de PopcornMovies/popcornmovies.st) —
// extractor directo de su API de fuentes.
// Protocolo público:
//   1. GET <base>/watch/<movie|tv>/<tmdbId>[?s=S&e=E]
//      → el payload RSC trae tmdbId y playToken («<expiración>.<hmac>»);
//        se verifica que el título/episodio servido sea el pedido.
//   2. GET <base>/api/sources?type&tmdbId[&season&episode]
//      con cabecera x-play-token (y SIN Referer: con Referer responde 403)
//      → { sources: [{ label, url, kind, quality }], subtitles[] }
//      Las URLs son tokens firmados en api.vidpop.st/cdn.vidpop.st y
//      exigen Referer del sitio al reproducir (va como proxyHeaders).
// Todo el sitio está tras el desafío gestionado de Cloudflare: hace
// falta una cookie cf_clearance válida para la IP y el User-Agent del
// servidor (BINGEBOX_CF_CLEARANCE + BINGEBOX_UA). Sin ella, 403 y no se
// entrega nada (sin embeds).
import { fetchGuarded, readTextTruncated } from './http.js';
import { parseGenericId } from './genericids.js';
import { mediaFormat, publicUrl, streamOf } from './provider-common.js';

const SITE_URL = /^https?:\/\/(?:www\.)?(?:bingebox\.st|popcornmovies\.st)\/(?:watch\/)?(movie|tv|show)\/(\d{1,10})(?:[/?#]|$)/i;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';

export function bingeboxBase(opts = {}) {
  return String(opts.bingeboxBase || process.env.BINGEBOX_BASE || 'https://popcornmovies.st').replace(/\/+$/, '');
}

/** URL de BingeBox/PopcornMovies → { tmdbId, kind, season, episode } o null. */
export function parseBingeboxUrl(rawId) {
  const text = String(rawId ?? '').trim();
  const match = text.match(SITE_URL);
  if (!match) return null;
  const params = new URLSearchParams(text.split('?')[1] || '');
  const seasonParam = params.get('s') || params.get('season');
  const episodeParam = params.get('e') || params.get('episode');
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: seasonParam ? Number(seasonParam) : undefined,
    episode: episodeParam ? Number(episodeParam) : undefined,
  };
}

/** Calidad del sitio («fhd», «4k», «720p»…) → etiqueta «1080p» o ''. */
export function qualityFromSite(value) {
  const q = String(value || '').trim().toLowerCase();
  if (/^\d{3,4}p$/.test(q)) return q;
  if (/^\d{3,4}$/.test(q)) return new Set([144, 240, 360, 480, 540, 576, 720, 1080, 1440, 2160, 4320]).has(Number(q)) ? `${q}p` : '';
  if (q === 'fhd') return '1080p';
  if (q === 'uhd' || q === '4k') return '2160p';
  if (q === 'hd') return '720p';
  return '';
}

/**
 * Extrae y verifica el playToken del payload RSC de la página watch:
 * el tmdbId (y en series, temporada/episodio) servido debe ser el pedido.
 */
export function extractPlayToken(html, tmdbId, type, season, episode) {
  const text = String(html || '');
  const token = /playToken\\?":\\?"(\d{10,}\.[0-9a-f]{32,})/.exec(text);
  const id = /tmdbId\\?":(\d+)/.exec(text);
  if (!token || !id || id[1] !== String(tmdbId)) return null;
  if (type === 'tv') {
    const s = /\\?"season\\?":(\d+)/.exec(text);
    const e = /\\?"episode\\?":(\d+)/.exec(text);
    if (!s || !e || Number(s[1]) !== Number(season) || Number(e[1]) !== Number(episode)) return null;
  }
  return token[1];
}

function bingeFormat(url, declared) {
  // Formato solo con evidencia: extensión/tipo/query reales (mediaFormat).
  // Sin evidencia NO se afirma HLS: etiquetar HLS un MP4 sin extensión lo
  // dejaba mal formado (nombre mentiroso y reproductor web equivocado).
  const known = mediaFormat(url.href, declared);
  if (known) return known.format;
  const type = String(declared || '').trim().toLowerCase();
  if (type === 'mp4' || type === 'mkv' || type === 'webm') return type.toUpperCase();
  if (type === 'dash' || type === 'mpd') return 'DASH';
  if (/hls|m3u8|mpegurl|playlist/.test(type)) return 'HLS';
  const path = url.pathname.toLowerCase();
  if (/\.(?:m3u8|m3u)(?:$|[?&#])/.test(`${path} ${url.search}`.toLowerCase())) return 'HLS';
  if (path.includes('/hls/') || path.includes('playlist')) return 'HLS';
  return '';
}

function widthToLabel(width, height) {
  if (!width && !height) return '';
  if (width >= 3200 || height >= 2000) return '2160p';
  if (width >= 2400 || height >= 1300) return '1440p';
  if (width >= 1700 || height >= 900) return '1080p';
  if (width >= 1200 || height >= 600) return '720p';
  if (width >= 800 || height >= 400) return '480p';
  return '360p';
}

async function fetchBinge(url, { headers = {}, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(String(url), { headers, signal: controller.signal }, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    let text = '';
    text = await readTextTruncated(res, 8388608);
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text, json: payload };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function cleanSubtitles(list, base) {
  const out = [];
  const seen = new Set();
  for (const sub of list || []) {
    if (!sub || typeof sub !== 'object') continue;
    const url = publicUrl(String(sub.url || sub.file || ''), base);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    const language = String(sub.language || sub.label || 'Subtítulos').trim() || 'Subtítulos';
    out.push({ url: url.href, language });
    if (out.length >= 8) break;
  }
  return out;
}

// Etiqueta de calidad desde la master cuando el sitio no la declara.
async function masterQuality(url, referer, request) {
  const res = await fetchBinge(url, {
    ...request, timeoutMs: Math.min(request.timeoutMs || 3000, 1500),
    headers: { 'User-Agent': DEFAULT_UA, Referer: referer, Accept: '*/*' },
  });
  if (!res?.ok || !res.text.includes('#EXTM3U')) return '';
  let best = 0;
  let label = '';
  for (const match of res.text.matchAll(/RESOLUTION=(\d+)x(\d+)/g)) {
    const pixels = Number(match[1]) * Number(match[2]);
    if (pixels > best) { best = pixels; label = widthToLabel(Number(match[1]), Number(match[2])); }
  }
  return label;
}

async function tryBingeboxDirect(target, opts) {
  const site = bingeboxBase(opts);
  const referer = `${site}/`;
  const timeoutMs = opts.bingeboxTimeoutMs || 3000;
  const budgetMs = opts.bingeboxBudgetMs || 6500;
  const startedAt = Date.now();
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const clearance = String(opts.bingeboxCfClearance || process.env.BINGEBOX_CF_CLEARANCE || '').trim();
  const userAgent = String(opts.bingeboxUa || process.env.BINGEBOX_UA || DEFAULT_UA).trim() || DEFAULT_UA;
  const siteHeaders = (extra = {}) => ({
    'User-Agent': userAgent, Accept: '*/*',
    ...(clearance ? { Cookie: `cf_clearance=${clearance}` } : {}),
    ...extra,
  });
  const type = target.kind === 'series' ? 'tv' : 'movie';
  const season = type === 'tv' ? (target.season ?? 1) : 0;
  const episode = type === 'tv' ? (target.episode ?? 1) : 0;

  // 1) Página watch → playToken (con verificación de título/episodio).
  const watchUrl = `${site}/watch/${type}/${target.tmdbId}`
    + (type === 'tv' ? `?s=${season}&e=${episode}` : '');
  const watch = await fetchBinge(watchUrl, { ...request, headers: siteHeaders({ Accept: 'text/html,*/*;q=0.8' }) });
  if (!watch?.ok) throw new Error(`BingeBox watch HTTP ${watch?.status || 'sin respuesta'}`);
  const token = extractPlayToken(watch.text, target.tmdbId, type, season, episode);
  if (!token) throw new Error('BingeBox sin playToken válido para este título/episodio');

  // 2) Fuentes con el token (sin Referer: con Referer el sitio da 403).
  if (Date.now() - startedAt > budgetMs) throw new Error('BingeBox fuera de presupuesto');
  const query = `type=${type}&tmdbId=${encodeURIComponent(target.tmdbId)}`
    + (type === 'tv' ? `&season=${season}&episode=${episode}` : '');
  let payload = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const res = await fetchBinge(`${site}/api/sources?${query}`, {
      ...request, headers: siteHeaders({ 'x-play-token': token }),
    });
    if (res?.ok && res.json && Array.isArray(res.json.sources)) { payload = res.json; break; }
    if (Date.now() - startedAt > budgetMs) break;
  }
  if (!payload?.sources?.length) throw new Error('BingeBox sin fuentes');

  const subtitles = cleanSubtitles(payload.subtitles, site);
  const entries = [];
  const seen = new Set();
  for (const source of payload.sources) {
    if (!source || typeof source.url !== 'string' || seen.has(source.url)) continue;
    const url = publicUrl(source.url, site);
    if (!url) continue;
    seen.add(source.url);
    entries.push({
      url: url.href, format: bingeFormat(url, source.kind || source.type),
      quality: qualityFromSite(source.quality),
      serverName: String(source.label || source.provider || 'Server'),
      language: source.language || '',
    });
    if (entries.length >= 10) break;
  }

  // 3) Calidad desde la master solo cuando el sitio no la declara.
  const needsLabel = entries.filter((e) => !e.quality && e.format === 'HLS');
  if (needsLabel.length && Date.now() - startedAt <= budgetMs) {
    await Promise.allSettled(needsLabel.map(async (entry) => {
      entry.quality = await masterQuality(entry.url, referer, request).catch(() => '');
    }));
  }

  const streams = [];
  for (const entry of entries) {
    const stream = streamOf({
      site: 'bingebox', url: entry.url, format: entry.format,
      quality: entry.quality || '', provider: entry.serverName, kind: target.kind,
      season: target.season, episode: target.episode,
      headers: { Referer: referer }, language: entry.language || '',
    });
    stream.name = ['BingeBox', entry.serverName, entry.format, entry.quality]
      .filter(Boolean).join(' · ');
    if (subtitles.length && !stream.subtitles?.length) stream.subtitles = subtitles;
    streams.push(stream);
  }
  if (!streams.length) throw new Error('BingeBox sin fuentes directas');
  if (Array.isArray(opts.trace)) opts.trace.push(`bingebox: ${streams.length} directos`);
  return streams;
}

/** Extractor directo de BingeBox/PopcornMovies; sin directo no entrega nada. */
export async function resolveBingeBox(type, rawId, opts = {}) {
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseBingeboxUrl(rawId);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const generic = parseGenericId(rawId, type);
    if (!generic?.tmdbId) return [];
    tmdbId = generic.tmdbId;
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
  }
  if (!tmdbId) return [];

  if (opts.bingeboxDirect !== false) {
    try {
      const direct = await tryBingeboxDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`bingebox: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
