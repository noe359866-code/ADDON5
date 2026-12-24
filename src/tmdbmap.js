// Mapeo IMDb → TMDb y título vía Cinemeta (sin clave de API).
//
// Los proveedores nuevos se indexan por TMDb (7Movies) o buscan por título
// (DramaHQ); Stremio, en cambio, envía IDs IMDb. Cinemeta declara
// `moviedb_id` y `name` en su meta. Con `fetchImpl` de prueba se salta la
// caché para que cada test vea solo sus propias respuestas.
import { fetchJson } from './provider-common.js';

const CINEMETA = 'https://v3-cinemeta.strem.io/meta';
const MAX_CACHE = 1000;
const TTL_MS = 60 * 60_000;
const NEGATIVE_TTL_MS = 5 * 60_000;
const cache = new Map();

export async function cinemetaMeta(type, imdbId, opts = {}) {
  const kind = type === 'series' ? 'series' : 'movie';
  const id = String(imdbId || '');
  if (!/^tt\d{6,12}$/.test(id)) return null;
  const useCache = !opts.fetchImpl;
  const key = `${kind}:${id}`;
  if (useCache) {
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
  }
  const data = await fetchJson(`${CINEMETA}/${kind}/${id}.json`, {
    timeoutMs: opts.cinemetaTimeoutMs || 6000,
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  const meta = data && data.meta ? data.meta : null;
  const release = meta ? String(meta.releaseInfo || '') : '';
  const yearMatch = release.match(/\d{4}/);
  const value = meta
    ? {
      tmdbId: String(meta.moviedb_id || '').trim(),
      name: String(meta.name || meta.original_name || '').trim(),
      year: yearMatch ? yearMatch[0] : '',
    }
    : null;
  if (useCache) {
    if (cache.size >= MAX_CACHE) cache.clear();
    cache.set(key, { value, expires: Date.now() + (value ? TTL_MS : NEGATIVE_TTL_MS) });
  }
  return value;
}

/** TMDb ID para un IMDb ID ('' si Cinemeta no lo declara). */
export async function tmdbIdFor(type, imdbId, opts = {}) {
  const meta = await cinemetaMeta(type, imdbId, opts);
  return meta ? meta.tmdbId : '';
}

/** Título para buscar en sitios indexados por slug (DramaHQ). */
export async function titleFor(type, imdbId, opts = {}) {
  const meta = await cinemetaMeta(type, imdbId, opts);
  return meta ? meta.name : '';
}
