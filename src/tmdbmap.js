// Mapeo IMDb → TMDb y título vía Cinemeta (sin clave de API).
//
// Los proveedores nuevos se indexan por TMDb (7Movies) o buscan por título
// (DramaHQ); Stremio, en cambio, envía IDs IMDb. Cinemeta es la fuente
// preferida. Nuvio se usa como respaldo cuando Cinemeta falla o no declara el
// TMDb; nunca se usa como proveedor de streams. Con `fetchImpl` de prueba se
// salta la caché para que cada test vea solo sus propias respuestas.
import { fetchJson } from './provider-common.js';
import { nuvioMeta } from './nuvio.js';

const CINEMETA = 'https://v3-cinemeta.strem.io/meta';
const MAX_CACHE = 1000;
const TTL_MS = 60 * 60_000;
const NEGATIVE_TTL_MS = 5 * 60_000;
const cache = new Map();
// Peticiones a Cinemeta en vuelo: los extras corren en paralelo y cada uno
// pedía la misma meta (7-8 veces por título). Se comparte una sola.
const inflight = new Map();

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

function fromNuvio(meta, imdbId) {
  if (!meta) return null;
  const names = uniqueNames(meta.names || [meta.name]);
  return {
    tmdbId: meta.tmdbId ? String(meta.tmdbId) : '',
    name: names[0] || '',
    names,
    year: meta.year ? String(meta.year) : '',
    imdbId: meta.imdbId || (/^tt\d{6,12}$/i.test(imdbId || '') ? String(imdbId).toLowerCase() : ''),
  };
}

function compatible(primary, secondary) {
  if (!primary || !secondary) return true;
  if (primary.tmdbId && secondary.tmdbId && String(primary.tmdbId) !== String(secondary.tmdbId)) return false;
  if (primary.imdbId && secondary.imdbId && String(primary.imdbId).toLowerCase() !== String(secondary.imdbId).toLowerCase()) return false;
  if (primary.year && secondary.year && String(primary.year) !== String(secondary.year)) return false;
  return true;
}

function mergeMeta(primary, secondary) {
  if (!compatible(primary, secondary)) return primary || null;
  const names = uniqueNames([...(primary?.names || []), ...(primary?.name ? [primary.name] : []), ...(secondary?.names || [])]);
  const name = primary?.name || secondary?.name || names[0] || '';
  if (!name && !primary?.tmdbId && !secondary?.tmdbId) return null;
  return {
    ...primary,
    tmdbId: primary?.tmdbId || secondary?.tmdbId || '',
    name,
    ...(names.length ? { names } : {}),
    year: primary?.year || secondary?.year || '',
    ...(primary?.imdbId || secondary?.imdbId ? { imdbId: primary?.imdbId || secondary?.imdbId } : {}),
  };
}

async function fetchMeta(kind, id, opts) {
  let data = null;
  try {
    data = await fetchJson(`${CINEMETA}/${kind}/${id}.json`, {
      timeoutMs: opts.cinemetaTimeoutMs || 6000,
      fetchImpl: opts.fetchImpl,
      signal: opts.signal,
      trace: opts.trace,
    });
  } catch { /* Nuvio puede seguir resolviendo si Cinemeta no responde. */ }
  const meta = data && data.meta ? data.meta : null;
  const release = meta ? String(meta.releaseInfo || '') : '';
  const yearMatch = release.match(/\d{4}/);
  const cinemeta = meta
    ? {
      tmdbId: String(meta.moviedb_id || '').trim(),
      name: String(meta.name || meta.original_name || '').trim(),
      year: yearMatch ? yearMatch[0] : '',
      imdbId: /^tt\d{6,12}$/i.test(id) ? id.toLowerCase() : '',
    }
    : null;

  // Por defecto se completa también un TMDb ausente: muchos proveedores lo
  // necesitan para construir su propia URL. titleinfo pide `false` cuando
  // solo busca un título y ya tiene uno usable, evitando una llamada extra.
  const needsNuvio = opts.nuvioFallback !== false && (!cinemeta?.name || !cinemeta?.tmdbId);
  if (needsNuvio) {
    const nuvio = fromNuvio(await nuvioMeta(kind, id, opts).catch(() => null), id);
    if (nuvio) return mergeMeta(cinemeta, nuvio) || nuvio;
  }
  return cinemeta;
}

export async function cinemetaMeta(type, imdbId, opts = {}) {
  const kind = type === 'series' || type === 'tv' ? 'series' : 'movie';
  const id = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d{6,12}$/.test(id)) return null;
  const useCache = !opts.fetchImpl;
  const mode = opts.nuvioFallback === false ? 'cinemeta' : opts.nuvioFallback === true ? 'complete' : 'auto';
  // El modo forma parte de la clave: una lectura solo de título no debe
  // contaminar después una solicitud que necesita el ID TMDb. El idioma
  // localizado (es-ES/latinos, pl-PL/polacos) también: una ficha en
  // español no debe tapar la polaca pedida después en el mismo proceso.
  const language = String(opts.titleLanguage || opts.nuvioLanguage || '').trim();
  const key = `${kind}:${id}:${mode}${language ? `:${language}` : ''}`;
  if (!useCache) return fetchMeta(kind, id, opts);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;
  const work = fetchMeta(kind, id, opts)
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

/** TMDb ID para un IMDb ID ('' si ninguna fuente lo declara). */
export async function tmdbIdFor(type, imdbId, opts = {}) {
  const meta = await cinemetaMeta(type, imdbId, opts);
  return meta ? meta.tmdbId : '';
}

/** Título para buscar en sitios indexados por slug (DramaHQ). */
export async function titleFor(type, imdbId, opts = {}) {
  const meta = await cinemetaMeta(type, imdbId, opts);
  return meta ? meta.name : '';
}
