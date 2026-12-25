// VixSrc (vixsrc.to): agregador por TMDb sin claves ni JS de terceros.
// Flujo (portado del extractor público de Manish6523/movies, src/vixsrc.js):
//   1. GET /api/{movie/{tmdbId}|tv/{tmdbId}/{s}/{e}} → { src } con la ruta
//      firmada de la página embed (/embed/<id>?token=…&expires=…).
//   2. La página embed trae token/expires y la URL del máster HLS; si el
//      título tiene FHD (window.canPlayFHD) se añade ?h=1.
// Verificado en vivo contra su API el 2026-12-25 (TMDB 550). Sin máster
// utilizable se devuelve []: nunca se entrega la página embed.
import { cappedTimeoutMs, fetchJson, fetchPage, formatOf, leftMs, providerDeadlineAt, publicUrl, streamDisplayName, streamOf } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';

export const VIXSRC_BASE = 'https://vixsrc.to';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** ID genérico o propio («vixsrc:550», «tmdb:550», tt…) → parseo común. */
export function parseVixsrcId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'vixsrc');
}

async function tmdbOf(generic, opts) {
  if (generic.tmdbId) return generic.tmdbId;
  if (generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts).catch(() => null);
    return meta?.tmdbId || '';
  }
  return '';
}

/**
 * Extrae token/expires/máster de la página embed. Exportado para tests.
 */
export function parseVixsrcEmbed(html) {
  const text = String(html || '');
  const token = text.match(/['"]token['"]\s*:\s*['"]([^'"]+)['"]/)?.[1] || '';
  const expires = text.match(/['"]expires['"]\s*:\s*['"]([^'"]+)['"]/)?.[1] || '';
  const rawUrl = text.match(/masterPlaylist[\s\S]*?url["']?\s*:\s*['"]([^'"]+)['"]/)?.[1] || '';
  if (!token || !expires || !rawUrl) return null;
  return { token, expires, url: rawUrl.replace(/\\\//g, '/'), fhd: /window\.canPlayFHD\s*=\s*true/.test(text) };
}

/** Máster final con token/expires (y h=1 si hay FHD). '' si no es usable. */
export function buildVixsrcMasterUrl(parsed) {
  const url = publicUrl(parsed?.url, VIXSRC_BASE);
  if (!url || !/^https?:$/.test(url.protocol)) return '';
  url.searchParams.set('token', parsed.token);
  url.searchParams.set('expires', parsed.expires);
  if (parsed.fhd) url.searchParams.set('h', '1');
  return url.href;
}

/** Extractor directo de VixSrc; sin directo utilizable devuelve []. */
export async function resolveVixsrc(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const generic = parseVixsrcId(rawId, type);
  if (!generic || generic.slug) return [];
  const tmdbId = await tmdbOf(generic, opts);
  if (!tmdbId || leftMs(deadlineAt) <= 0) return [];
  const isTv = generic.kind === 'series';
  const path = isTv
    ? `/tv/${tmdbId}/${generic.season ?? 1}/${generic.episode ?? 1}`
    : `/movie/${tmdbId}`;
  const headers = { 'User-Agent': UA, Referer: `${VIXSRC_BASE}${path}` };
  const timeoutMs = cappedTimeoutMs(opts.vixsrcTimeoutMs || 6000, deadlineAt);
  const data = await fetchJson(`${VIXSRC_BASE}/api${path}`, {
    headers, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  const src = typeof data?.src === 'string' ? data.src.trim() : '';
  if (!src || leftMs(deadlineAt) <= 0) return [];
  const embedUrl = publicUrl(src, VIXSRC_BASE);
  if (!embedUrl) return [];
  const html = await fetchPage(embedUrl.href, {
    headers, timeoutMs: cappedTimeoutMs(opts.vixsrcTimeoutMs || 6000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => '');
  const parsed = parseVixsrcEmbed(html);
  const master = parsed && buildVixsrcMasterUrl(parsed);
  if (!master) return [];
  const format = formatOf(master, 'hls') || 'HLS';
  const quality = parsed.fhd ? '1080p' : '';
  const stream = streamOf({
    site: 'vixsrc', url: master, format, quality, kind: generic.kind,
    season: generic.season, episode: generic.episode, headers,
  });
  stream.name = streamDisplayName(['VixSrc', format, quality]);
  return [stream];
}
