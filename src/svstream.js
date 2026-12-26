import { USER_AGENT } from './http.js';
import { parseGenericId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';
import { budgetOf, dedupeStreams, fetchJson, headersOf, hlsInfo, mediaFormat, mediaIsTrailer, normalizeSubtitles, plain, qualityOf, streamOf } from './provider-common.js';

export const SVSTREAM_BASE = 'https://svstream.cc';
export const SVSTREAM_API = 'https://streamstart.cfd';
const DEFAULT_TIMEOUT = 7000;

function apiUrl(target, base) {
  let origin;
  try { origin = new URL(base || SVSTREAM_API); } catch { origin = new URL(SVSTREAM_API); }
  const path = target.kind === 'series' ? `/Zelos/tv/${target.tmdbId}/${target.season}/${target.episode}` : `/Zelos/movie/${target.tmdbId}`;
  const url = new URL(path, origin);
  url.searchParams.set('verify', 'false');
  url.searchParams.set('b', 'svstream');
  return url.href;
}

export function extractSvStream(data, target) {
  if (!data || data.error || !Array.isArray(data.providers)) return [];
  const streams = [];
  const headers = headersOf({}, { 'User-Agent': USER_AGENT, Referer: `${SVSTREAM_BASE}/`, Origin: SVSTREAM_BASE });
  const subtitles = normalizeSubtitles(data.subtitles, 'svstream', SVSTREAM_API);
  for (const provider of data.providers) {
    if (!provider || typeof provider !== 'object') continue;
    const providerName = plain(provider.provider || provider.name || 'Zelos');
    const sources = Array.isArray(provider.sources) ? provider.sources : [];
    const variants = Array.isArray(provider.qualities) ? provider.qualities : [];
    const seen = new Set();
    for (const source of [...sources, ...variants]) {
      if (!source || typeof source !== 'object') continue;
      const raw = source.url || source.src || source.playlist;
      const label = plain(source.label || source.name || '');
      if (mediaIsTrailer(raw, label)) continue;
      const media = mediaFormat(raw, source.type || source.kind || source.format, SVSTREAM_API);
      if (!media || seen.has(media.url)) continue;
      seen.add(media.url);
      const inline = typeof source.master === 'string' ? hlsInfo(source.master) : null;
      const explicit = Number(source.height || source.resolution || 0);
      const advertised4k = explicit >= 2000 || /(?:2160p?|\b4k\b|\buhd\b)/i.test(String(source.quality || source.resolution || label || ''));
      // No se anuncia 4K por el nombre del proveedor ni por un booleano del sitio.
      // Solo se usa 4K si la propia variante HLS declara una resolución 4K.
      if (advertised4k && !(inline && (inline.height >= 2000 || inline.width >= 3840))) continue;
      const quality = advertised4k ? '4K' : qualityOf(source.height || source.resolution || source.quality || label);
      const language = plain(source.language || provider.language || '');
      const safeProvider = quality === '4K' ? providerName : providerName.replace(/\b(?:4k|uhd|2160p?)\b/gi, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
      const details = [safeProvider !== 'p0' ? safeProvider : 'Zelos', language].filter(Boolean).join(' · ');
      streams.push(streamOf({ site: 'svstream', url: media.url, format: media.format, quality, title: plain(data.title), provider: details, kind: target.kind, season: target.season, episode: target.episode, headers, subtitles }));
    }
  }
  return dedupeStreams(streams);
}

export async function resolveSvStream(target, opts = {}) {
  if (target?.site !== 'svstream' || !target.tmdbId) return [];
  const timeout = budgetOf(opts.svstreamTimeoutMs, DEFAULT_TIMEOUT);
  const headers = { Referer: `${SVSTREAM_BASE}/`, Origin: SVSTREAM_BASE };
  const data = await fetchJson(apiUrl(target, opts.svstreamApiBase), { headers, timeoutMs: timeout, fetchImpl: opts.fetchImpl, trace: opts.trace });
  return extractSvStream(data, target);
}

/**
 * Adaptador para el fan-out: SvStream solo indexa por ID TMDb, así que un ID
 * genérico de Stremio (`tt…`, `tmdb:…`) se convierte con Cinemeta y se
 * consulta la misma API que en el primario. Antes, sin el prefijo `svstream:`,
 * el proveedor devolvía [] sin una sola petición («sin fuentes» falso).
 * Con el prefijo o la URL del sitio devuelve []: ahí manda el primario y se
 * evita pagar la misma consulta dos veces.
 */
export async function resolveSvStreamExtra(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  if (/^svstream:/i.test(raw) || /^https?:\/\/(?:www\.)?svstream\.cc(?:[/?#]|$)/i.test(raw)) return [];
  const generic = parseGenericId(raw, type);
  if (!generic) return [];
  let tmdbId = generic.tmdbId || '';
  if (!tmdbId && generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];
  const target = { site: 'svstream', kind: generic.kind, tmdbId };
  if (generic.kind === 'series') {
    target.season = generic.season ?? 1;
    target.episode = generic.episode ?? 1;
  }
  return resolveSvStream(target, opts);
}
