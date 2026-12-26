// PrimeSrc (primesrc.me): catálogo de servidores con audio original en inglés.
// La API sólo publica metadatos y enlaces a reproductores; nunca se entrega
// ese enlace como stream. Se resuelven los hosts que ya tienen extractor y se
// aceptan únicamente HLS/MP4 con evidencia de formato. PrimeVid, Byse y los
// servidores con bloqueo no se intentan abrir ni se elude su restricción.
import { parsePrefixedId } from './genericids.js';
import { extractHostStream } from './hostextract.js';
import { normalizeLanguage } from './languages.js';
import {
  cappedTimeoutMs, fetchJson, leftMs, mediaFormat, pathFormat, providerDeadlineAt,
  publicUrl, qualityOf, streamDisplayName,
} from './provider-common.js';
import { rejectReason } from './delivery.js';

const DEFAULT_BASE = 'https://primesrc.me';
const MAX_LINK_REQUESTS = 12;
const MAX_EXTRACTS = 8;
const MAX_STREAMS = 6;

// Un /d/<id> sin extensión es una página de Dood/FileMoon; /d/<id>.mp4 puede
// ser, en cambio, el archivo directo que devolvió el extractor.
const PLAYER_PAGE_PATH = /\/(?:e|embed(?:tv)?|player|watch|play)(?:\/|$)/i;
const PROMOTION_LABEL = /\b(?:bumper|promo|publicidad|anuncio|advertisement|advertising|commercial|preroll|pre-roll|sponsor(?:ed)?|placeholder|teaser|trailer|sample)\b/i;
const PRIORITY_SERVER = /\b(?:dood|streamtape|voe|streamwish)\b/i;
const FILEMOON_SERVER = /\bfilemoon\b/i;

export function primeSrcBase(opts = {}) {
  return String(opts.primesrcBase || opts.primesrcBaseUrl || process.env.PRIMESRC_BASE || DEFAULT_BASE).replace(/\/+$/, '');
}

export function primeSrcApiBase(opts = {}) {
  return String(opts.primesrcApiBase || process.env.PRIMESRC_API_BASE || `${primeSrcBase(opts)}/api/v1`).replace(/\/+$/, '');
}

function kindOf(type) {
  return type === 'series' ? 'series' : 'movie';
}

function idFromValue(value, kind, season, episode, extra = {}) {
  const imdb = String(value || '').match(/^(tt\d{6,12})$/i);
  if (imdb) return { imdbId: imdb[1].toLowerCase(), kind, season, episode, ...extra };
  if (/^\d{1,10}$/.test(String(value || ''))) return { tmdbId: String(value), kind, season, episode, ...extra };
  return null;
}

/** URL de embed de PrimeSrc; la portada y otros enlaces no son targets. */
export function parsePrimeSrcUrl(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?primesrc\.me\//i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.hostname.toLowerCase().replace(/^www\./, '') !== 'primesrc.me') return null;
  const match = url.pathname.match(/^\/embed\/(movie|tv)\/([^/]+)(?:\/(\d+)\/(\d+))?\/?$/i);
  const queryEmbed = url.pathname.match(/^\/embed\/(movie|tv)\/?$/i);
  if (!match && !queryEmbed) return null;
  const kind = (match?.[1] || queryEmbed?.[1]).toLowerCase() === 'tv' ? 'series' : 'movie';
  if (kind !== kindOf(type)) return null;
  const idValue = match?.[2] || url.searchParams.get('imdb') || url.searchParams.get('tmdb') || '';
  const seasonValue = match?.[3] ?? url.searchParams.get('season') ?? url.searchParams.get('s');
  const episodeValue = match?.[4] ?? url.searchParams.get('episode') ?? url.searchParams.get('e');
  const season = seasonValue == null || seasonValue === '' ? undefined : Number(seasonValue);
  const episode = episodeValue == null || episodeValue === '' ? undefined : Number(episodeValue);
  if (kind === 'series' && (season == null || episode == null || !Number.isInteger(season) || !Number.isInteger(episode))) return null;
  if (kind === 'movie' && (season != null || episode != null)) return null;
  const parsed = idFromValue(idValue, kind, season, episode, { prefixed: false, url: url.href });
  return parsed;
}

/**
 * Acepta IMDb/TMDb genéricos y el alias propio `primesrc:`. El alias admite
 * `primesrc:movie:tt…`, `primesrc:tv:tt…:S:E` y `primesrc:tmdb:…`.
 */
export function parsePrimeSrcTarget(rawId, type) {
  const value = String(rawId ?? '').trim();
  if (/^(?:https?:\/\/)?(?:www\.)?primesrc\.me\//i.test(value)) return parsePrimeSrcUrl(value, type);
  const own = value.match(/^primesrc:([\s\S]*)$/i);
  if (own) {
    let rest = own[1];
    const kindPrefix = rest.match(/^(movie|tv|series|show):([\s\S]*)$/i);
    if (kindPrefix) {
      const requested = /^(?:tv|series|show)$/i.test(kindPrefix[1]) ? 'series' : 'movie';
      if (requested !== kindOf(type)) return null;
      rest = kindPrefix[2];
    }
    return parsePrefixedId(`primesrc:${rest}`, type, 'primesrc');
  }
  return parsePrefixedId(value, type, 'primesrc');
}

async function apiJson(path, params, opts) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  if (leftMs(deadlineAt) <= 0) return null;
  let url;
  try {
    url = new URL(`${primeSrcApiBase(opts)}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  } catch {
    return null;
  }
  let base;
  try { base = new URL(`${primeSrcBase(opts)}/`); } catch { base = null; }
  return fetchJson(url.href, {
    headers: { Accept: 'application/json', ...(base ? { Referer: base.href } : {}) },
    timeoutMs: cappedTimeoutMs(opts.primesrcTimeoutMs || 6000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  }).catch(() => null);
}

/** Sólo audio original inglés declarado; nunca se infiere del nombre del host. */
export function primeSrcServerEligible(server) {
  if (!server || typeof server !== 'object') return false;
  // No se intenta desbloquear nada: una marca de bloqueo descarta el server.
  if (server.adUnlockRequired || server.vipLocked) return false;
  if (normalizeLanguage(server.audio_language) !== 'en') return false;
  if (String(server.audio_type || '').trim().toLowerCase() !== 'orig') return false;
  if (PROMOTION_LABEL.test(`${server.name || ''} ${server.file_name || ''}`)) return false;
  return String(server.key || '').trim().length > 0;
}

function payloadMatches(payload, parsed, kind) {
  const info = payload?.info;
  if (!info || !Array.isArray(payload?.servers)) return false;
  const expectedType = kind === 'series' ? 'tv' : 'movie';
  if (String(info.type || '') !== expectedType) return false;
  if (parsed.imdbId && String(info.imdb_id || '').toLowerCase() !== parsed.imdbId) return false;
  // Algunas respuestas de PrimeSrc ponen el IMDb en tmdb_id; si el valor es
  // numérico sí podemos compararlo, pero no rechazamos por esa anomalía.
  if (parsed.tmdbId && /^\d+$/.test(String(info.tmdb_id || '')) && String(info.tmdb_id) !== parsed.tmdbId) return false;
  if (kind === 'series') {
    const episode = info.episode;
    if (!episode || Number(episode.season) !== Number(parsed.season)
      || Number(episode.episode) !== Number(parsed.episode)) return false;
  }
  return true;
}

function playerPageUrl(url) {
  if (!url) return false;
  if (PLAYER_PAGE_PATH.test(url.pathname)) return true;
  return /\/d\//i.test(url.pathname) && !pathFormat(url.href);
}

function linkIsOwnApi(url, opts) {
  try {
    const base = new URL(primeSrcBase(opts));
    const api = new URL(primeSrcApiBase(opts));
    return url.hostname.toLowerCase() === base.hostname.toLowerCase()
      || (url.origin === api.origin && url.pathname.startsWith('/api/'));
  } catch {
    return false;
  }
}

function serverRank(server) {
  const name = String(server.name || '');
  return PRIORITY_SERVER.test(name) ? 0 : FILEMOON_SERVER.test(name) ? 1 : 2;
}

async function resolveLink(server, opts) {
  const payload = await apiJson('/l', { key: String(server.key).trim() }, opts);
  const url = publicUrl(payload?.link || payload?.data?.link || '');
  if (!url || linkIsOwnApi(url, opts)) return null;
  return { server, url };
}

function makeStream(candidate, extracted, payload, parsed, opts) {
  const { server, url } = candidate;
  const finalUrl = publicUrl(extracted.url);
  if (!finalUrl || playerPageUrl(finalUrl)) return null;
  const format = mediaFormat(finalUrl.href, extracted.format)?.format || pathFormat(finalUrl.href);
  if (format !== 'HLS' && format !== 'MP4') return null;
  const kind = parsed.kind;
  const info = payload.info || {};
  const episode = kind === 'series'
    ? `S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}`
    : '';
  const title = [episode, kind === 'series' ? info.episode?.title : info.title].filter(Boolean).join(' · ');
  const quality = qualityOf(server.quality) || (extracted.height ? qualityOf(`${extracted.height}p`) : '');
  const referer = extracted.referer || (url.href.includes('/e/') ? url.href : `${primeSrcBase(opts)}/`);
  const stream = {
    name: streamDisplayName(['PrimeSrc', server.name || extracted.label, quality, format]),
    title,
    url: finalUrl.href,
    audioLanguage: 'en',
    behaviorHints: {
      format,
      ...(referer ? { proxyHeaders: { request: { Referer: referer } } } : {}),
    },
  };
  // La misma política que se aplica al resolver: fuera páginas, anuncios y
  // trailers; aquí también antes de que el extractor devuelva el resultado.
  return rejectReason(stream) ? null : stream;
}

async function resolveCandidate(candidate, payload, parsed, opts) {
  const { url } = candidate;
  let extracted;
  const direct = mediaFormat(url.href);
  if (direct && !playerPageUrl(url)) {
    extracted = { url: url.href, label: candidate.server.name, referer: `${primeSrcBase(opts)}/` };
  } else {
    extracted = await extractHostStream(url.href, `${primeSrcBase(opts)}/`, opts);
  }
  if (!extracted?.url) return null;
  return makeStream(candidate, extracted, payload, parsed, opts);
}

/** Resuelve PrimeSrc sin devolver embeds, placeholders ni fuentes bloqueadas. */
export async function resolvePrimeSrc(type, rawId, opts = {}) {
  const parsed = parsePrimeSrcTarget(rawId, type);
  if (!parsed) return [];
  const kind = parsed.kind || kindOf(type);
  if (kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];
  if (parsed.slug) {
    if (Array.isArray(opts.trace)) opts.trace.push('primesrc: slug sin lookup verificado; usa IMDb o TMDb');
    return [];
  }
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  const params = { type: kind === 'series' ? 'tv' : 'movie' };
  if (parsed.imdbId) params.imdb = parsed.imdbId;
  else if (parsed.tmdbId) params.tmdb = parsed.tmdbId;
  else return [];
  if (kind === 'series') {
    params.season = parsed.season;
    params.episode = parsed.episode;
  }
  const payload = await apiJson('/s', params, scoped);
  if (payload?.adUnlockRequired || payload?.vipLocked || payload?.info?.adUnlockRequired
    || payload?.info?.vipLocked || payload?.data?.adUnlockRequired || payload?.data?.vipLocked) return [];
  if (!payloadMatches(payload, parsed, kind)) return [];

  const eligible = payload.servers.filter(primeSrcServerEligible)
    .map((server, index) => ({ server, index }))
    .sort((a, b) => serverRank(a.server) - serverRank(b.server) || a.index - b.index)
    .slice(0, MAX_LINK_REQUESTS)
    .map(({ server }) => server);
  const links = await Promise.all(eligible.map((server) => resolveLink(server, scoped).catch(() => null)));
  const candidates = links.filter(Boolean).slice(0, MAX_EXTRACTS);
  const extracted = await Promise.all(candidates.map((candidate) => resolveCandidate(candidate, payload, parsed, scoped).catch(() => null)));

  const streams = [];
  const seen = new Set();
  for (const stream of extracted) {
    if (!stream || seen.has(stream.url) || streams.length >= MAX_STREAMS) continue;
    seen.add(stream.url);
    streams.push(stream);
  }
  return streams;
}
