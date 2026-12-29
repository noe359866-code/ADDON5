// Nuvio Catalog Addon (TMDB) como fuente alternativa de metadatos.
//
// El manifiesto público declara `catalog` y `meta` para movie/series y acepta
// tanto `tt…` como `tmdb:<id>`. No declara `stream`: este módulo solo lee
// metadatos y nunca devuelve reproducción. La configuración en español se
// codifica en la ruta, como hace el configurador oficial; las consultas
// `?language=` no localizan las fichas.
import { cappedTimeoutMs, fetchJson, providerDeadlineAt } from './provider-common.js';

const DEFAULT_ORIGIN = 'https://catalog.nuvio.tv';
const MAX_CACHE = 1000;
const TTL_MS = 60 * 60_000;
const NEGATIVE_TTL_MS = 5 * 60_000;
const cache = new Map();
const inflight = new Map();

function kindOf(type) {
  return type === 'series' || type === 'tv' ? 'series' : 'movie';
}

function requestParts(rawId) {
  const id = String(rawId || '').trim().toLowerCase();
  const imdbId = id.match(/^tt\d{6,12}$/)?.[0] || '';
  const tmdbId = id.match(/^(?:tmdb:)?(\d{1,10})$/)?.[1] || '';
  if (!imdbId && !tmdbId) return null;
  return { id, imdbId, tmdbId, requested: imdbId || `tmdb:${tmdbId}` };
}

function uniqueNames(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const name = String(value || '').trim();
    const key = name.toLocaleLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function yearOf(meta) {
  const raw = String(meta?.releaseInfo || meta?.released || meta?.release_date || meta?.first_air_date || '');
  const match = raw.match(/\b((?:19|20)\d{2})\b/);
  return match ? Number(match[1]) : undefined;
}

function sourceIds(meta, kind) {
  let tmdbId = '';
  let tmdbKind = '';
  let imdbId = '';
  let invalid = false;
  for (const link of Array.isArray(meta?.links) ? meta.links : []) {
    // Solo los enlaces de fuente identifican la obra; los de actores,
    // géneros o search no deben interpretarse como equivalencias.
    if (link?.category && String(link.category).toLowerCase() !== 'source') continue;
    let url;
    try { url = new URL(String(link?.url || '')); } catch { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'themoviedb.org') {
      const match = url.pathname.match(/^\/(movie|tv)\/(\d{1,10})(?:\/|$)/i);
      if (match) {
        const linkedKind = match[1].toLowerCase() === 'tv' ? 'series' : 'movie';
        if ((tmdbId && tmdbId !== match[2]) || (tmdbKind && tmdbKind !== linkedKind)) invalid = true;
        tmdbId = match[2];
        tmdbKind = linkedKind;
      }
    } else if (host === 'imdb.com') {
      const match = url.pathname.match(/^\/title\/(tt\d{6,12})(?:\/|$)/i);
      if (match) {
        const linkedImdb = match[1].toLowerCase();
        if (imdbId && imdbId !== linkedImdb) invalid = true;
        imdbId = linkedImdb;
      }
    }
  }

  const ownId = String(meta?.id || '').trim().toLowerCase();
  const ownImdb = ownId.match(/^tt\d{6,12}$/)?.[0] || '';
  const ownTmdb = ownId.match(/^tmdb:(\d{1,10})$/)?.[1] || '';
  if (ownImdb) {
    if (imdbId && imdbId !== ownImdb) invalid = true;
    imdbId = ownImdb;
  }
  if (ownTmdb) {
    if (tmdbId && tmdbId !== ownTmdb) invalid = true;
    tmdbId = ownTmdb;
    if (tmdbKind && tmdbKind !== kind) invalid = true;
    tmdbKind = kind;
  }
  return { tmdbId, tmdbKind, imdbId, ownId, ownImdb, ownTmdb, invalid };
}

/** URL de la ficha; `nuvioBase` admite un prefijo configurado completo. */
export function nuvioMetaUrl(type, rawId, opts = {}) {
  const request = requestParts(rawId);
  if (!request) return '';
  const kind = kindOf(type);
  const customBase = String(opts.nuvioBase || process.env.NUVIO_BASE || '').trim();
  let base = customBase.replace(/\/+$/, '');
  if (!base) {
    // `titleLanguage` (titleinfo) pide la ficha en otro idioma localizado
    // —los proveedores polacos pasan `pl-PL`—; sin él manda la config
    // es-ES de siempre. La región sigue siendo US salvo petición expresa
    // del idioma (pl-PL → PL), para no cambiar la URL de los alias ES.
    const language = String(opts.nuvioLanguage || opts.titleLanguage || process.env.NUVIO_LANGUAGE || 'es-ES').trim() || 'es-ES';
    const languageRegion = String(opts.titleLanguage || '').match(/-([a-z]{2})$/i)?.[1]?.toUpperCase() || '';
    const region = String(
      opts.nuvioRegion || process.env.NUVIO_REGION || (!opts.nuvioLanguage && opts.titleLanguage ? languageRegion : '') || 'US',
    ).trim() || 'US';
    // El configurador oficial usa este segmento JSON, no query parameters.
    base = `${DEFAULT_ORIGIN}/${encodeURIComponent(JSON.stringify({ language, region }))}`;
  }
  return `${base}/meta/${kind}/${request.requested}.json`;
}

function parseMeta(type, rawId, data) {
  const kind = kindOf(type);
  const request = requestParts(rawId);
  const meta = data?.meta;
  if (!request || !meta || typeof meta !== 'object') return null;
  const responseKind = String(meta.type || kind).toLowerCase();
  if (!['movie', 'series', 'tv'].includes(responseKind)) return null;
  if ((responseKind === 'tv' ? 'series' : responseKind) !== kind) return null;

  const source = sourceIds(meta, kind);
  if (source.invalid || (source.tmdbKind && source.tmdbKind !== kind)) return null;
  // No aceptamos una ficha de otro título aunque el nombre coincida. Para una
  // consulta IMDb el ID canónico debe coincidir; para TMDb hay que comprobar
  // el enlace TMDB o el prefijo devuelto por Nuvio.
  if (request.imdbId) {
    if ((source.ownImdb && source.ownImdb !== request.imdbId)
      || (source.imdbId && source.imdbId !== request.imdbId)) return null;
    if (!source.ownImdb && !source.imdbId) return null;
  }
  if (request.tmdbId) {
    if ((source.ownTmdb && source.ownTmdb !== request.tmdbId)
      || (source.tmdbId && source.tmdbId !== request.tmdbId)) return null;
    if (!source.ownTmdb && !source.tmdbId) return null;
  }

  const names = uniqueNames([meta.name, meta.original_name, meta.title, meta.original_title]);
  if (!names.length) return null;
  const imdbId = request.imdbId || source.imdbId || source.ownImdb || '';
  const tmdbId = source.tmdbId || request.tmdbId || source.ownTmdb || '';
  const year = yearOf(meta);
  return {
    names,
    name: names[0],
    year: year ? String(year) : '',
    ...(tmdbId ? { tmdbId } : {}),
    ...(imdbId ? { imdbId } : {}),
  };
}

async function fetchMeta(type, rawId, opts) {
  const url = nuvioMetaUrl(type, rawId, opts);
  if (!url) return null;
  const deadlineAt = providerDeadlineAt(opts, 5000);
  const timeoutMs = cappedTimeoutMs(Number(opts.nuvioTimeoutMs) || 4000, deadlineAt);
  const data = await fetchJson(url, {
    headers: { Accept: 'application/json' },
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  }).catch(() => null);
  return parseMeta(type, rawId, data);
}

/**
 * Metadatos normalizados de Nuvio, o null si la ficha no es válida.
 * La caché se comparte entre todos los proveedores del proceso.
 */
export async function nuvioMeta(type, rawId, opts = {}) {
  const kind = kindOf(type);
  const request = requestParts(rawId);
  if (!request) return null;
  if (opts.fetchImpl) return fetchMeta(kind, request.id, opts);
  const key = `${kind}:${nuvioMetaUrl(kind, request.id, opts)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;
  const work = fetchMeta(kind, request.id, opts)
    .then((value) => {
      if (cache.size >= MAX_CACHE) cache.clear();
      cache.set(key, { value, expires: Date.now() + (value ? TTL_MS : NEGATIVE_TTL_MS) });
      return value;
    })
    .finally(() => {
      if (inflight.get(key) === work) inflight.delete(key);
    });
  inflight.set(key, work);
  return work;
}
