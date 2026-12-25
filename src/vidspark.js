// VidSpark (vidspark.to): la misma API «vidora» que VidPrime, pero aquí la
// x-player-key SÍ se exige (401 si caduca). La clave vive en el bundle del
// reproductor y rota de vez en cuando (portado de Manish6523/movies,
// src/vidspark.js + src/keys.js): se usa la última conocida (o
// VIDSPARK_KEY) y, si la respuesta no trae fuentes utilizables, se
// redescubren candidatas hex de 64 caracteres en los scripts del sitio
// y se prueban hasta 6 (cooldown de 10 min entre rondas; si la página ni
// se puede leer no se arma el cooldown, para no bloquear reintentos).
import { cappedTimeoutMs, fetchJson, fetchPage, formatOf, knownHeightLabel, leftMs, providerDeadlineAt, streamDisplayName, streamOf } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';
import { vidoraCaptions, vidoraSources } from './vidprime.js';

export const VIDSPARK_BASE = 'https://vidspark.to';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FALLBACK_PLAYER_KEY = '3a67e8866ae1d2bb9e81fe7f73315a56eb3bdf5e3e755c7554c8be6910aa6b13';
const REFRESH_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_STREAMS = 8;

/** ID genérico o propio («vidspark:550», «tmdb:550», tt…) → parseo común. */
export function parseVidsparkId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'vidspark');
}

async function tmdbOf(generic, opts) {
  if (generic.tmdbId) return generic.tmdbId;
  if (generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts).catch(() => null);
    return meta?.tmdbId || '';
  }
  return '';
}

/** Literales hex de 64 caracteres (formato de la x-player-key). Para tests. */
export function vidsparkKeyCandidates(code) {
  return [...new Set([...String(code || '').matchAll(/["'`]([0-9a-fA-F]{64})["'`]/g)].map((m) => m[1]))];
}

let currentKey = String(process.env.VIDSPARK_KEY || '').trim() || FALLBACK_PLAYER_KEY;
let lastRefreshAt = 0;
let refreshing = null;

/** Reinicia el estado de la clave (tests). */
export function resetVidsparkKeyState() {
  currentKey = String(process.env.VIDSPARK_KEY || '').trim() || FALLBACK_PLAYER_KEY;
  lastRefreshAt = 0;
  refreshing = null;
}

function discoverKeys(opts, deadlineAt) {
  if (refreshing) return refreshing;
  if (Date.now() - lastRefreshAt < REFRESH_COOLDOWN_MS) return Promise.resolve([]);
  refreshing = (async () => {
    const baseOpts = { headers: { 'User-Agent': UA }, timeoutMs: cappedTimeoutMs(8000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace };
    const html = await fetchPage(`${VIDSPARK_BASE}/movie/550`, baseOpts).catch(() => '');
    if (!html) return [];
    lastRefreshAt = Date.now();
    const srcs = [...new Set([...html.matchAll(/<script[^>]+src="([^"]+\.js[^"]*)"/g)].map((m) => m[1]))]
      .map((s) => { try { return new URL(s, VIDSPARK_BASE); } catch { return null; } })
      .filter((u) => u && u.origin === VIDSPARK_BASE)
      .slice(0, 12);
    const codes = await Promise.all(srcs.map((u) => fetchPage(u.href, baseOpts).catch(() => '')));
    return vidsparkKeyCandidates([html, ...codes].join('\n'));
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function ask(key, path, page, opts, deadlineAt) {
  const headers = { 'User-Agent': UA, Referer: page, 'x-player-key': key };
  const data = await fetchJson(`${VIDSPARK_BASE}/api/vidora/v1${path}`, {
    headers, timeoutMs: cappedTimeoutMs(opts.vidsparkTimeoutMs || 8000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  return { data, sources: vidoraSources(data, VIDSPARK_BASE) };
}

function toStreams(data, sources, generic) {
  const playHeaders = { Referer: `${VIDSPARK_BASE}/`, Origin: VIDSPARK_BASE };
  return sources.slice(0, MAX_STREAMS).map(({ url, source }) => {
    const format = formatOf(url, /\.mp4(?:[?#]|$)/i.test(url) ? 'mp4' : 'hls');
    const quality = knownHeightLabel(source?.quality) || '';
    const stream = streamOf({
      site: 'vidspark', url, format, quality, kind: generic.kind,
      season: generic.season, episode: generic.episode, headers: playHeaders,
      subtitles: vidoraCaptions(data, source, VIDSPARK_BASE, 'vidspark'),
    });
    stream.name = streamDisplayName(['VidSpark', format, quality]);
    return stream;
  });
}

/** Extractor directo de VidSpark; sin directos utilizables devuelve []. */
export async function resolveVidspark(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const generic = parseVidsparkId(rawId, type);
  if (!generic || generic.slug) return [];
  const tmdbId = await tmdbOf(generic, opts);
  if (!tmdbId || leftMs(deadlineAt) <= 0) return [];
  const isTv = generic.kind === 'series';
  const season = generic.season ?? 1;
  const episode = generic.episode ?? 1;
  const path = isTv ? `/tv/${tmdbId}/${season}/${episode}` : `/movie/${tmdbId}`;
  const page = isTv ? `${VIDSPARK_BASE}/tv/${tmdbId}/${season}/${episode}` : `${VIDSPARK_BASE}/movie/${tmdbId}`;
  let { data, sources } = await ask(currentKey, path, page, opts, deadlineAt);
  if (!sources.length && leftMs(deadlineAt) > 0) {
    const candidates = await discoverKeys(opts, deadlineAt).catch(() => []);
    for (const key of candidates.slice(0, 6)) {
      if (key === currentKey || leftMs(deadlineAt) <= 0) continue;
      const retry = await ask(key, path, page, opts, deadlineAt);
      if (retry.sources.length) {
        currentKey = key;
        ({ data, sources } = retry);
        break;
      }
    }
  }
  return sources.length ? toStreams(data, sources, generic) : [];
}
