// Título (español + original) y año para buscar en sitios indexados por
// título (los proveedores latinos), portado del ctx de latam_scrapper:
// TMDB con clave opcional (TMDB_TOKEN/TMDB_API_KEY) tiene prioridad. Sin
// clave se usa Cinemeta (tmdbmap); Nuvio solo completa o sustituye los datos
// cuando Cinemeta/TMDB no pueden resolver la ficha.
//
// Memo de proceso con TTL (los tres proveedores latinos comparten la
// búsqueda por petición); con `fetchImpl` de prueba no se cachea, igual que
// en tmdbmap, para que cada test vea solo sus propias respuestas.
import { fetchJson } from './provider-common.js';
import { cinemetaMeta } from './tmdbmap.js';
import { nuvioMeta } from './nuvio.js';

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

// Idioma del título localizado que se pide a TMDB/Nuvio: español por
// defecto (los catálogos latinos), `pl-PL` en los proveedores polacos.
// Sin esta opción el alias de Nuvio de un sitio polaco llegaba en
// español, que allí no casa nada.
export function titleLanguageOf(opts = {}) {
  return String(opts.titleLanguage || opts.nuvioLanguage || '').trim() || 'es-ES';
}

function languageCacheSuffix(opts = {}) {
  const language = String(opts.titleLanguage || opts.nuvioLanguage || '').trim();
  return language ? `:${language}` : '';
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
    signal: opts.signal,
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

function fromCinemeta(meta, imdbId) {
  if (!meta?.name) return null;
  return {
    names: uniqueNames([meta.name, ...(Array.isArray(meta.names) ? meta.names : [])]),
    year: meta.year ? Number(meta.year) : undefined,
    tmdbId: meta.tmdbId ? String(meta.tmdbId) : undefined,
    imdbId: imdbId || meta.imdbId || undefined,
  };
}

function fromNuvio(meta, fallbackImdbId = '') {
  if (!meta) return null;
  const names = uniqueNames(meta.names || [meta.name]);
  if (!names.length) return null;
  const fallback = /^tt\d{6,12}$/i.test(String(fallbackImdbId || ''))
    ? String(fallbackImdbId).toLowerCase()
    : '';
  return {
    names,
    year: meta.year ? Number(meta.year) : undefined,
    tmdbId: meta.tmdbId ? String(meta.tmdbId) : undefined,
    imdbId: meta.imdbId || fallback || undefined,
  };
}

// La identidad la respaldan los IDs canónicos y el tipo validado por Nuvio.
// El año también debe coincidir cuando ambas fuentes lo declaran; un título
// localizado puede ser distinto sin ser otra obra.
function compatible(primary, secondary) {
  if (!primary || !secondary) return true;
  if (primary.tmdbId && secondary.tmdbId && String(primary.tmdbId) !== String(secondary.tmdbId)) return false;
  if (primary.imdbId && secondary.imdbId && String(primary.imdbId).toLowerCase() !== String(secondary.imdbId).toLowerCase()) return false;
  if (primary.year && secondary.year && Number(primary.year) !== Number(secondary.year)) return false;
  return true;
}

function mergeTitleInfo(primary, secondary) {
  if (!compatible(primary, secondary)) return primary || null;
  const names = uniqueNames([...(primary?.names || []), ...(secondary?.names || [])]);
  if (!names.length) return null;
  const year = primary?.year || secondary?.year;
  return {
    names,
    year: year ? Number(year) : undefined,
    tmdbId: primary?.tmdbId || secondary?.tmdbId || undefined,
    imdbId: primary?.imdbId || secondary?.imdbId || undefined,
  };
}

async function nuvioFor(kind, id, opts) {
  if (opts.nuvioFallback === false) return null;
  return nuvioMeta(kind, id, opts).catch(() => null);
}

/** Detalles TMDB o, como respaldo validado, Nuvio, de un ID numérico o `tmdb:<id>`. */
export async function getTitleInfoByTmdb(tmdbId, type, opts = {}) {
  const id = String(tmdbId || '').trim().match(/^(?:tmdb:)?(\d{1,10})$/i)?.[1] || '';
  if (!id) return null;
  const stremioKind = type === 'series' || type === 'tv' ? 'series' : 'movie';
  const kind = stremioKind === 'series' ? 'tv' : 'movie';
  let info = null;

  // Con token, TMDB sigue siendo la fuente principal. Si external_ids falla o
  // no trae IMDb, Nuvio puede completarlo sin sustituir el título de TMDB.
  if (tmdbTokenOf(opts)) {
    try {
      const details = await tmdbJson(`/${kind}/${id}`, { language: titleLanguageOf(opts) }, opts);
      if (details && typeof details === 'object') {
        const names = namesOf(details);
        if (names.length) {
          let imdbId;
          try {
            const ext = await tmdbJson(`/${kind}/${id}/external_ids`, {}, opts);
            const found = String(ext?.imdb_id || '').trim().toLowerCase();
            if (/^tt\d{6,12}$/.test(found)) imdbId = found;
          } catch { /* Nuvio puede completarlo abajo */ }
          info = { names, year: yearOf(details), tmdbId: id, ...(imdbId ? { imdbId } : {}) };
        }
      }
    } catch { /* se intenta Nuvio abajo */ }
  }

  if (!info?.imdbId || !info) {
    const secondary = fromNuvio(await nuvioFor(stremioKind, id, opts));
    if (secondary) info = mergeTitleInfo(info, secondary);
  }
  return info ? { ...info, tmdbId: id } : null;
}

async function fetchTitleInfo(imdbId, type, opts) {
  const kind = type === 'series' || type === 'tv' ? 'series' : 'movie';
  const id = String(imdbId).toLowerCase();
  if (tmdbTokenOf(opts)) {
    try {
      const found = await tmdbJson(`/find/${id}`, { external_source: 'imdb_id' }, opts);
      const results = kind === 'series' ? found?.tv_results : found?.movie_results;
      const tmdbId = results?.[0]?.id;
      if (tmdbId) {
        const info = await getTitleInfoByTmdb(tmdbId, kind, opts);
        // No aceptamos una equivalencia que devuelva otro IMDb al título
        // pedido; en ese caso se conserva el fallback de Cinemeta.
        if (info && (!info.imdbId || info.imdbId === id)) {
          return { ...info, imdbId: info.imdbId || id };
        }
      }
    } catch { /* Cinemeta y Nuvio siguen disponibles como respaldo. */ }
  }

  // Cinemeta conserva el orden histórico. No se añade una petición a Nuvio
  // cuando ya tiene un título usable: los alias localizada se piden por
  // separado solo si el fallback de búsqueda de un proveedor los necesita.
  // `nuvioFallback: true` permite completar también campos que falten.
  const meta = await cinemetaMeta(kind, id, {
    ...opts,
    nuvioFallback: opts.nuvioFallback === true,
  }).catch(() => null);
  const primary = fromCinemeta(meta, id);
  if (primary && opts.nuvioFallback !== true) return primary;

  const secondary = fromNuvio(await nuvioFor(kind, id, opts), id);
  if (secondary) return mergeTitleInfo(primary, secondary);
  return primary;
}

/**
 * La misma ficha pero con los nombres localizados delante.
 *
 * Cinemeta solo da el título original («Fight Club») y los catálogos latinos
 * indexan el localizado («El club de la pelea»): sin TMDB_TOKEN el primer
 * pase no casa nada en ellos y por eso solo entregaban los proveedores que
 * buscan por ID o por el título original (MovieMaster, FanPelis con su
 * reintento). Este helper es ese reintento, compartido: se llama solo tras
 * el primer fallo, así que el camino que ya acierta en inglés no paga la
 * petición extra. Los nombres localizados van primero porque varios
 * proveedores puntúan contra names[0]/names[1] y cortan las consultas a
 * 2-3: con el localizado delante, la consulta y el score principales ya
 * son los del sitio. Si Nuvio no responde, no declara esa obra (IDs/año
 * incompatibles) o `nuvioFallback: false`, devuelve la ficha tal cual.
 *
 * El idioma localizado es `opts.titleLanguage` (es-ES por defecto para los
 * latinos; `pl-PL` en los proveedores polacos, para TMDB y para Nuvio).
 */
export async function withLocalizedTitleInfo(info, type, opts = {}) {
  if (!info || opts.nuvioFallback === false) return info;
  const kind = type === 'series' || type === 'tv' ? 'series' : 'movie';
  const imdbId = /^tt\d{6,12}$/i.test(String(info.imdbId || ''))
    ? String(info.imdbId).toLowerCase()
    : '';
  const tmdbId = /^\d{1,10}$/.test(String(info.tmdbId || '')) ? String(info.tmdbId) : '';
  if (!imdbId && !tmdbId) return info;
  let localized = null;
  try {
    localized = imdbId
      ? await getTitleInfo(imdbId, kind, { ...opts, nuvioFallback: true })
      : await getTitleInfoByTmdb(tmdbId, kind, { ...opts, nuvioFallback: true });
  } catch { /* sin alias: se conserva la ficha de Cinemeta */ }
  if (!localized?.names?.length || !compatible(info, localized)) return info;
  // Ojo: getTitleInfo(nuvioFallback:true) ya fusiona Cinemeta delante
  // («Fight Club» primero), así que el orden hay que rehacerlo aquí: los
  // nombres que la ficha original no traía (el localizado) van primero.
  const known = new Set((info.names || []).map((name) => String(name).toLocaleLowerCase()));
  const freshNames = localized.names.filter((name) => !known.has(String(name).toLocaleLowerCase()));
  if (!freshNames.length) return info;
  const names = uniqueNames([...freshNames, ...(info.names || []), ...localized.names]);
  return {
    ...info,
    names,
    year: info.year ? Number(info.year) : (localized.year ? Number(localized.year) : undefined),
    tmdbId: info.tmdbId || localized.tmdbId || undefined,
    imdbId: info.imdbId || localized.imdbId || undefined,
  };
}

/**
 * { names: [español?, original], year?, tmdbId? } para un IMDb, o null.
 * El primer nombre es el preferido para buscar (TMDB ES si hay clave;
 * Cinemeta en caso contrario).
 */
export async function getTitleInfo(imdbId, type, opts = {}) {
  const id = String(imdbId || '').trim();
  if (!/^tt\d{6,12}$/i.test(id)) return null;
  const kind = type === 'series' || type === 'tv' ? 'series' : 'movie';
  if (opts.fetchImpl) return fetchTitleInfo(id.toLowerCase(), kind, opts);
  // La variante localizada (`nuvioFallback: true`) fusiona nombres de
  // Nuvio sobre la primaria: debe tener su propia entrada, o devuelve la
  // caché en inglés y los reintentos por nombre localizado no ven nada nuevo.
  const key = `${kind}:${id.toLowerCase()}${opts.nuvioFallback === true ? ':loc' : ''}${languageCacheSuffix(opts)}`;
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
