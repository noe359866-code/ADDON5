// VidPrime (vidprime.top): API «vidora» por TMDb (portado del extractor
// público de Manish6523/movies, src/vidprime.js):
//   GET /api/vidora/v1/{movie/{tmdbId}|tv/{tmdbId}/{s}/{e}}?source={key}
// Tres servidores útiles (Helix, Orion, Zenith). El resto del catálogo
// del reproductor solo sirve DASH/HEVC o responde 502 vía Cloudflare y
// quemaría el límite de 15 req/min/IP de la API: no se pregunta. La
// x-player-key viene en el bundle del reproductor y hoy la API no la
// exige, pero se envía igual (VIDPRIME_PLAYER_KEY la sobreescribe).
// Sin fuente directa utilizable se devuelve [].
import { cappedTimeoutMs, fetchJson, formatOf, knownHeightLabel, leftMs, providerDeadlineAt, publicUrl, streamDisplayName, streamOf, subtitleList } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';

export const VIDPRIME_BASE = 'https://vidprime.top';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SERVERS = [['x9pv', 'Helix'], ['w7dn', 'Orion'], ['vjej', 'Zenith']];
const FALLBACK_PLAYER_KEY = 'f3b72e73c80c9a996574379798703796a1936efa3516a7105cb0e43048b46b5a';

/** ID genérico o propio («vidprime:550», «tmdb:550», tt…) → parseo común. */
export function parseVidprimeId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'vidprime');
}

async function tmdbOf(generic, opts) {
  if (generic.tmdbId) return generic.tmdbId;
  if (generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts).catch(() => null);
    return meta?.tmdbId || '';
  }
  return '';
}

/** Subtítulos de una respuesta vidora (tracks/subtitles/captions). */
export function vidoraCaptions(data, source, base, site) {
  const items = [];
  for (const list of [source?.tracks, source?.subtitles, source?.captions, data?.tracks, data?.subtitles, data?.captions]) {
    if (Array.isArray(list)) items.push(...list);
  }
  return subtitleList(items, site, base);
}

/**
 * Fuentes utilizables de una respuesta vidora: directos http(s) no-DASH
 * con su objeto source. Exportado para tests.
 */
export function vidoraSources(data, base) {
  if (!data || typeof data !== 'object' || !data.result || !Array.isArray(data.sources)) return [];
  const out = [];
  for (const source of data.sources) {
    const raw = typeof source?.url === 'string' ? source.url.trim() : '';
    if (!raw || /dash-mpd|\.mpd(?:[?#]|$)/i.test(raw)) continue;
    const url = publicUrl(raw, base);
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    out.push({ url: url.href, source });
  }
  return out;
}

function playerKeyOf(opts) {
  return String(opts.vidprimePlayerKey || process.env.VIDPRIME_PLAYER_KEY || FALLBACK_PLAYER_KEY).trim();
}

async function fetchServer(key, label, generic, tmdbId, opts, deadlineAt) {
  const isTv = generic.kind === 'series';
  const season = generic.season ?? 1;
  const episode = generic.episode ?? 1;
  const path = isTv ? `/v1/tv/${tmdbId}/${season}/${episode}` : `/v1/movie/${tmdbId}`;
  const page = isTv ? `${VIDPRIME_BASE}/tv/${tmdbId}/${season}/${episode}` : `${VIDPRIME_BASE}/movie/${tmdbId}`;
  const headers = { 'User-Agent': UA, Referer: page, 'x-player-key': playerKeyOf(opts) };
  const data = await fetchJson(`${VIDPRIME_BASE}/api/vidora${path}?source=${key}`, {
    headers, timeoutMs: cappedTimeoutMs(opts.vidprimeTimeoutMs || 8000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  const [first] = vidoraSources(data, VIDPRIME_BASE);
  if (!first) return null;
  const format = formatOf(first.url, /\.mp4(?:[?#]|$)/i.test(first.url) ? 'mp4' : 'hls');
  const quality = knownHeightLabel(first.source?.quality) || '';
  const playHeaders = { Referer: `${VIDPRIME_BASE}/`, Origin: VIDPRIME_BASE };
  const stream = streamOf({
    site: 'vidprime', url: first.url, format, quality, provider: label,
    kind: generic.kind, season: generic.season, episode: generic.episode,
    headers: playHeaders, subtitles: vidoraCaptions(data, first.source, VIDPRIME_BASE, 'vidprime'),
  });
  stream.name = streamDisplayName(['VidPrime', label, format, quality]);
  return stream;
}

/** Extractor directo de VidPrime; sin directos utilizables devuelve []. */
export async function resolveVidprime(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const generic = parseVidprimeId(rawId, type);
  if (!generic || generic.slug) return [];
  const tmdbId = await tmdbOf(generic, opts);
  if (!tmdbId || leftMs(deadlineAt) <= 0) return [];
  const results = await Promise.all(
    SERVERS.map(([key, label]) => fetchServer(key, label, generic, tmdbId, opts, deadlineAt).catch(() => null)),
  );
  return results.filter(Boolean);
}
