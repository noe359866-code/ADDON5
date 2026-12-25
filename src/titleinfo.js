// Título (español + original) y año para buscar en sitios indexados por
// título (los proveedores latinos), portado del ctx de latam_scrapper:
// TMDB con clave opcional (TMDB_TOKEN/TMDB_API_KEY) devuelve el título en
// español; sin clave se usa Cinemeta (tmdbmap), cuyo nombre suele ser el
// original/internacional — los sitios latinos también indexan así.
//
// Memo de proceso con TTL (los tres proveedores latinos comparten la
// búsqueda por petición); con `fetchImpl` de prueba no se cachea, igual que
// en tmdbmap, para que cada test vea solo sus propias respuestas.
import { fetchJson } from './provider-common.js';
import { cinemetaMeta } from './tmdbmap.js';

const MAX_CACHE = 500;
const TTL_MS = 10 * 60_000;
const NEGATIVE_TTL_MS = 60_000;
const cache = new Map();
const inflight = new Map();

export function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function levenshtein(a, b) {
  const aa = String(a || '');
  const bb = String(b || '');
  if (!aa) return bb.length;
  if (!bb) return aa.length;
  let row = Array.from({ length: bb.length + 1 }, (_, i) => i);
  for (let i = 1; i <= aa.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= bb.length; j += 1) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (aa[i - 1] === bb[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[bb.length];
}

function tmdbTokenOf(opts) {
  const fromOpts = String(opts.tmdbToken || '').trim();
  if (fromOpts) return fromOpts;
  return (process.env.TMDB_TOKEN || process.env.TMDB_API_KEY || '').trim();
}

async function tmdbJson(path, params, opts) {
  const token = tmdbTokenOf(opts);
  if (!token) return null;
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  const headers = {};
  if (token.startsWith('ey')) headers.Authorization = `Bearer ${token}`;
  else url.searchParams.set('api_key', token);
  return fetchJson(url.href, {
    headers,
    timeoutMs: opts.titleTimeoutMs || 5000,
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
}

function yearOf(details) {
  const date = details?.release_date || details?.first_air_date || '';
  const match = String(date).match(/\d{4}/);
  return match ? Number(match[0]) : undefined;
}

function namesOf(details) {
  const es = String(details?.title || details?.name || '').trim();
  const original = String(details?.original_title || details?.original_name || '').trim();
  const names = [];
  for (const name of [es, original]) {
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Detalles TMDB (título ES + original) de un ID numérico; null sin clave. */
export async function getTitleInfoByTmdb(tmdbId, type, opts = {}) {
  const kind = type === 'series' ? 'tv' : 'movie';
  const details = await tmdbJson(`/${kind}/${tmdbId}`, { language: 'es-ES' }, opts);
  if (!details || typeof details !== 'object') return null;
  const names = namesOf(details);
  if (!names.length) return null;
  // IMDb asociado (external_ids): lo usan los proveedores indexados por
  // IMDb (familia embed69) cuando Stremio pide por TMDB.
  let imdbId;
  if (tmdbTokenOf(opts)) {
    const ext = await tmdbJson(`/${kind}/${tmdbId}/external_ids`, {}, opts);
    const found = String(ext?.imdb_id || '').trim().toLowerCase();
    if (/^tt\d{6,12}$/.test(found)) imdbId = found;
  }
  return { names, year: yearOf(details), tmdbId: String(tmdbId), ...(imdbId ? { imdbId } : {}) };
}

async function fetchTitleInfo(imdbId, type, opts) {
  const kind = type === 'series' ? 'series' : 'movie';
  if (tmdbTokenOf(opts)) {
    const found = await tmdbJson(`/find/${imdbId}`, { external_source: 'imdb_id' }, opts);
    const results = kind === 'series' ? found?.tv_results : found?.movie_results;
    const tmdbId = results?.[0]?.id;
    if (tmdbId) {
      const info = await getTitleInfoByTmdb(tmdbId, kind, opts);
      if (info) return { ...info, imdbId: info.imdbId || String(imdbId).toLowerCase() };
    }
  }
  const meta = await cinemetaMeta(kind, imdbId, opts);
  if (!meta || !meta.name) return null;
  return {
    names: [meta.name],
    year: meta.year ? Number(meta.year) : undefined,
    tmdbId: meta.tmdbId || undefined,
    imdbId: String(imdbId).toLowerCase(),
  };
}

/**
 * { names: [español?, original], year?, tmdbId? } para un IMDb, o null.
 * El primer nombre es el preferido para buscar (TMDB ES si hay clave;
 * Cinemeta en caso contrario).
 */
export async function getTitleInfo(imdbId, type, opts = {}) {
  const id = String(imdbId || '');
  if (!/^tt\d{6,12}$/i.test(id)) return null;
  const kind = type === 'series' ? 'series' : 'movie';
  if (opts.fetchImpl) return fetchTitleInfo(id.toLowerCase(), kind, opts);
  const key = `${kind}:${id.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;
  const work = fetchTitleInfo(id.toLowerCase(), kind, opts)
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
