// Normalización de IDs de Stremio y despacho únicamente a las fuentes activas.
import { resolveGnulahd } from './gnulahd.js';
import { parseFourMovieId, parseFourMovieUrl, resolveFourMovie } from './fourmovie.js';
import { isCinemaOsHost, parseCinemaOsId, parseCinemaOsUrl, resolveCinemaOs } from './cinemaos.js';
import { parseProviderId, parseProviderUrl, providerByUrl } from './provider-common.js';
import { resolveSvStream } from './svstream.js';
import { resolveCyneva } from './cyneva.js';
import { parseUniqueStreamId, parseUniqueStreamUrl, resolveUniqueStream } from './uniquestream.js';
import { resolveSevenMovies } from './sevenmovies.js';
import { resolveDramaHQ } from './dramahq.js';
import { resolveMovy } from './movy.js';
import { resolveCineSrc } from './cinesrc.js';
import { resolveOneFlow } from './oneflow.js';
import { resolveMp4Hydra } from './mp4hydra.js';
import { resolveTungTube } from './tungtube.js';
import { resolveMovieBox } from './moviebox.js';

// Proveedores adicionales (opts.providers / STREAM_PROVIDERS). Movy, 1Flow,
// MP4Hydra, TungTube y MovieBox extraen HLS/MP4 reales; CineSrc solo
// documenta embed y se sirve como enlace externo. Parsean el ID genérico por
// su cuenta y devuelven [] sin red si no lo entienden.
export const EXTRA_PROVIDERS = {
  sevenmovies: resolveSevenMovies,
  dramahq: resolveDramaHQ,
  movy: resolveMovy,
  cinesrc: resolveCineSrc,
  oneflow: resolveOneFlow,
  mp4hydra: resolveMp4Hydra,
  tungtube: resolveTungTube,
  moviebox: resolveMovieBox,
};

// Proveedores retirados o no verificados: nunca se convierten en slugs de GnulaHD.
const DISABLED_SOURCE = /^(?:(?:flystream|streamlyfun|streamly|videoapp|vimeos|ghostflix|youplex):|(?:[a-z0-9-]+\.)*(?:flystream\.net|streamlyfun\.nl|videoapp\.zip|vimeos\.net|ghostflix\.st|youplex\.site)(?:[/?#]|$))/i;

function decodeId(raw) {
  let id = String(raw ?? '');
  for (let i = 0; i < 2; i += 1) {
    if (/%[0-9A-Fa-f]{2}/.test(id)) {
      try { id = decodeURIComponent(id); } catch { break; }
    } else break;
  }
  return id;
}

function parseGnulahdPath(url) {
  const path = url.pathname || '';
  let match = path.match(/^\/ver\/([^/]+)\/?$/i);
  if (match) return { kind: 'movie', slug: match[1] };
  match = path.match(/^\/([^/]+)-(\d+)x(\d+)\/?$/i);
  if (match) {
    return { kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) };
  }
  return null;
}

export function parseTarget(type, rawId) {
  const id = decodeId(rawId);
  if (DISABLED_SOURCE.test(id)) return { site: 'unsupported', kind: type };
  if (/^(?:uniquestream|uniquestreamanime|animeuniquestream):/i.test(id)) return parseUniqueStreamId(id, type) || { site: 'unsupported', kind: type };
  if (/^(?:svstream|cyneva):/i.test(id)) {
    const site = id.split(':')[0].toLowerCase();
    return parseProviderId(site, id, type) || { site: 'unsupported', kind: type };
  }
  if (/^(?:www\.)?(?:svstream\.cc|cyneva\.space|anime\.uniquestream\.net)(?:[/?#]|$)/i.test(id)) {
    try { return parseTarget(type, `https://${id}`); } catch { return { site: 'unsupported', kind: type }; }
  }
  if (/^cinemaos:/i.test(id)) return parseCinemaOsId(id, type) || { site: 'unsupported', kind: type };
  if (/^(?:www\.)?cinemaos\.live(?:[/?#]|$)/i.test(id)) {
    try { return parseCinemaOsUrl(new URL(`https://${id}`), type) || { site: 'unsupported', kind: type }; }
    catch { return { site: 'unsupported', kind: type }; }
  }
  if (/^https?:\/\//i.test(id)) {
    let url;
    try { url = new URL(id); } catch { return { site: 'unsupported', kind: type }; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'anime.uniquestream.net') return parseUniqueStreamUrl(url, type) || { site: 'unsupported', kind: type };
    const provider = providerByUrl(url);
    if (provider === 'ghostflix' || provider === 'youplex') return { site: 'unsupported', kind: type };
    if (provider) return parseProviderUrl(provider, url, type) || { site: 'unsupported', kind: type };
    if (isCinemaOsHost(url.hostname)) return parseCinemaOsUrl(url, type) || { site: 'unsupported', kind: type };
    if (host === '4movie.in') return parseFourMovieUrl(url, type) || { site: 'unsupported', kind: type };
    if (host === 'gnulahd.nu' || host.endsWith('.gnulahd.nu') || host === 'gnula.nu' || host.endsWith('.gnula.nu')) {
      return { site: 'gnulahd', url: id, ...(parseGnulahdPath(url) || { kind: type }) };
    }
    return { site: 'unsupported', kind: type };
  }
  if (id.startsWith('4movie:') || id.startsWith('tmdb:')) return parseFourMovieId(id, type) || { site: 'unsupported', kind: type };
  if (/^tt\d{6,12}(?::\d+:\d+)?$/i.test(id)) return parseFourMovieId(id, type, false) || { site: 'unsupported', kind: type };
  if (id.startsWith('gnulahd:')) {
    const value = id.slice('gnulahd:'.length);
    const match = value.match(/^(.+)-(\d+)x(\d+)$/i);
    return match
      ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
      : { site: 'gnulahd', kind: 'movie', slug: value };
  }
  // Otros IDs externos no se convierten en búsquedas por título.
  if (/^tt\d+$/i.test(id) || /^[a-z][a-z0-9+.-]*:/i.test(id)) {
    return { site: 'unsupported', kind: type };
  }
  const match = id.match(/^(.+)-(\d+)x(\d+)$/i);
  return match
    ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
    : { site: 'gnulahd', kind: type, slug: id };
}

function dedupe(streams) {
  const seen = new Set();
  return (streams || []).filter((stream) => {
    const key = stream?.url || stream?.externalUrl;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Proveedor primario (slugs/aliases/URLs): mutuamente excluyente, sin extras.
async function resolvePrimary(type, rawId, opts) {
  const target = parseTarget(type, rawId);
  if (target.site === '4movie') return resolveFourMovie(target, opts);
  if (target.site === 'cinemaos') return resolveCinemaOs(target, opts);
  if (target.site === 'svstream') return resolveSvStream(target, opts);
  if (target.site === 'cyneva') return resolveCyneva(target, opts);
  if (target.site === 'uniquestream') return resolveUniqueStream(target, opts);
  if (target.site === 'gnulahd') return resolveGnulahd(target, opts);
  return [];
}

// Ejecuta la función con presupuesto de tiempo: un proveedor lento no puede
// retrasar la respuesta del addon por encima del límite.
function withBudget(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('provider budget exceeded')), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Stremio abandona en silencio las respuestas de /stream que tardan demasiado
// (y el proxy de Beamup/Render corta la conexión): esperar al proveedor más
// lento dejaba la lista vacía aunque otro proveedor ya tuviera streams. Por
// eso la resolución completa tiene un deadline global: al vencer se devuelve
// lo que haya llegado hasta ese momento. El proveedor cortado sigue en
// segundo plano (sus timeouts internos lo cierran), pero ya no retiene la
// respuesta. STREAM_DEADLINE_MS permite ajustarlo sin tocar código.
const DEFAULT_DEADLINE_MS = 9000;

function deadlineMsOf(opts) {
  const n = Number(opts.deadlineMs ?? opts.streamDeadlineMs);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 60000) : DEFAULT_DEADLINE_MS;
}

/**
 * Resuelve streams: primario + (opcional) proveedores de `opts.providers`
 * en paralelo, añadidos después del primario. Deduplica por url/externalUrl.
 * Ningún proveedor puede retener la respuesta más allá del deadline global,
 * y un primario que falla o se cuelga no descarta lo que den los demás.
 */
export async function resolveStreams(type, rawId, opts = {}) {
  const names = Array.isArray(opts.providers) ? opts.providers : [];
  const deadlineMs = deadlineMsOf(opts);
  const slots = new Array(names.length + 1).fill(null);
  const jobs = [];
  const track = (index, promise) => {
    jobs.push(Promise.resolve(promise).then(
      (value) => { slots[index] = Array.isArray(value) ? value : []; },
      () => { slots[index] = []; },
    ));
  };
  track(0, Promise.resolve().then(() => resolvePrimary(type, rawId, opts)));
  names.forEach((name, index) => {
    const fn = EXTRA_PROVIDERS[name];
    if (typeof fn !== 'function') return;
    const budget = Math.min(opts.providerBudgetMs || 10000, deadlineMs);
    track(index + 1, withBudget(Promise.resolve().then(() => fn(type, rawId, opts)), budget));
  });
  let timer;
  const expired = new Promise((resolveExpired) => {
    timer = setTimeout(resolveExpired, deadlineMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  const timedOut = await Promise.race([
    Promise.all(jobs).then(() => false),
    expired.then(() => true),
  ]);
  clearTimeout(timer);
  if (timedOut && Array.isArray(opts.trace)) {
    opts.trace.push(`deadline: respuesta parcial a los ${deadlineMs} ms (proveedores lentos cortados)`);
  }
  return dedupe(slots.flatMap((slot) => slot || []));
}
