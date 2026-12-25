import { USER_AGENT } from './http.js';
import { parseGenericId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';
import { budgetOf, dedupeStreams, fetchJson, headersOf, hlsInfo, mediaFormat, mediaIsTrailer, normalizeSubtitles, plain, publicUrl, qualityOf, streamOf } from './provider-common.js';

export const CYNEVA_BASE = 'https://cyneva.space';
export const CYNEVA_API = 'https://api.cyneva.space';
const DEFAULT_TIMEOUT = 9000;
const MAX_SOURCES = 8;

function apiUrl(target, base) {
  let origin;
  try { origin = new URL(base || CYNEVA_API); } catch { origin = new URL(CYNEVA_API); }
  const path = target.kind === 'series' ? `/api/v1/streams/tv/${target.tmdbId}` : `/api/v1/streams/movie/${target.tmdbId}`;
  const url = new URL(path, origin);
  if (target.kind === 'series') { url.searchParams.set('season', target.season); url.searchParams.set('episode', target.episode); }
  url.searchParams.set('lang', 'en');
  url.searchParams.set('mode', 'balanced');
  url.searchParams.set('hevc', '0');
  return url.href;
}

function fromEnvelope(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data?.sources)) return data.data.sources;
  if (Array.isArray(data?.data?.data?.sources)) return data.data.data.sources;
  if (Array.isArray(data?.sources)) return data.sources;
  if (Array.isArray(data?.data?.streams)) return data.data.streams;
  if (Array.isArray(data?.streams)) return data.streams;
  return [];
}

function baseOrigin(base) {
  try { return new URL(base || CYNEVA_API).href; } catch { return CYNEVA_API; }
}

function resolveUrl(value, base) {
  const url = publicUrl(value, baseOrigin(base));
  if (!url) return null;
  if (url.hostname.toLowerCase() === 'api.cyneva.space' && /^\/api\/v1\/proxy\/hls\//i.test(url.pathname)) return url.href;
  return url.href;
}

export function extractCyneva(data, target, base = CYNEVA_API) {
  const sources = fromEnvelope(data);
  const streams = [];
  const headers = headersOf({}, { 'User-Agent': USER_AGENT, Referer: `${CYNEVA_BASE}/`, Origin: CYNEVA_BASE });
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const raw = source.url || source.streamUrl || source.src;
    const label = plain(source.serverName || source.providerId || source.name || '');
    if (mediaIsTrailer(raw, label)) continue;
    const resolved = resolveUrl(raw, base);
    const media = mediaFormat(resolved, source.kind || source.type || source.format, base);
    if (!media) continue;
    const variants = Array.isArray(source.variants) ? source.variants : [];
    const variantHeight = Math.max(0, ...variants.map((variant) => Number(variant.height || variant.resolution || 0) || 0));
    const resolution = typeof source.resolution === 'string' ? hlsInfo(`#EXT-X-STREAM-INF:RESOLUTION=${source.resolution}`) : null;
    const knownHeight = Number(source.resolution) || resolution?.height || variantHeight;
    const quality = knownHeight ? qualityOf(knownHeight) : qualityOf(source.quality || source.resolution || source.label || '');
    const rawProvider = plain(source.serverName || source.providerId || source.name || '');
    const provider = quality === '4K' ? rawProvider : rawProvider.replace(/\b(?:4k|uhd|2160p?)\b/gi, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
    const subs = normalizeSubtitles(Array.isArray(source.subtitles) && source.subtitles.length ? source.subtitles : data?.subtitles || data?.data?.subtitles, 'cyneva', (baseOrigin(base)));
    const upstream = publicUrl(media.url);
    const requestHeaders = upstream?.hostname.toLowerCase() === 'api.cyneva.space' || /^\/api\/v1\/proxy\/hls\//i.test(upstream?.pathname || '') ? headers : { 'User-Agent': USER_AGENT };
    streams.push(streamOf({ site: 'cyneva', url: media.url, format: media.format, quality, title: plain(data?.title || data?.data?.title), provider, kind: target.kind, season: target.season, episode: target.episode, headers: headersOf(source.headers, requestHeaders, base), subtitles: subs }));
    if (streams.length >= MAX_SOURCES) break;
  }
  return dedupeStreams(streams);
}

/**
 * Adaptador para el fan-out de proveedores extra: con un ID genérico
 * (tt…/tmdb:…) se consulta la misma API JSON que en el primario. Con
 * prefijo `cyneva:` o URL del sitio devuelve []: ahí manda el primario
 * (resolveCyneva) y se evita pagar la misma consulta dos veces.
 */
export async function resolveCynevaExtra(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  if (/^cyneva:/i.test(raw) || /^https?:\/\/(?:www\.)?cyneva\.space(?:[/?#]|$)/i.test(raw)) return [];
  const generic = parseGenericId(raw, type);
  if (!generic) return [];
  let tmdbId = generic.tmdbId || '';
  if (!tmdbId && generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];
  const target = { site: 'cyneva', kind: generic.kind, tmdbId };
  if (generic.kind === 'series') {
    target.season = generic.season ?? 1;
    target.episode = generic.episode ?? 1;
  }
  return resolveCyneva(target, opts);
}

export async function resolveCyneva(target, opts = {}) {
  if (target?.site !== 'cyneva' || !target.tmdbId) return [];
  const timeout = budgetOf(opts.cynevaTimeoutMs, DEFAULT_TIMEOUT);
  const headers = { Referer: `${CYNEVA_BASE}/`, Origin: CYNEVA_BASE };
  const data = await fetchJson(apiUrl(target, opts.cynevaApiBase), { headers, timeoutMs: timeout, fetchImpl: opts.fetchImpl, trace: opts.trace });
  return extractCyneva(data, target, opts.cynevaApiBase || CYNEVA_API);
}
