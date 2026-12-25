// Bikiniflix (bikiniflix.xyz): una sola llamada JSON a su API de media
// devuelve el HLS adaptativo del título (más sus subtítulos). Protocolo
// portado del extractor público de Cinemana (Abn3li1/Cinemana-ceebuz-plguins,
// src/bikiniflix.js), que a su vez sigue al reproductor del sitio:
//
//   GET media.bikiniflix.xyz/source1/{movie/{tmdbId}|tv/{tmdbId}/{s}/{e}}
//       ?format=png&title=..&year=..&imdb=tt..
//   Referer/Origin del sitio + UA móvil (sin eso responde 403).
//
// La API exige título + año + IMDb; sin IMDb no se pregunta. La primera
// forma (format=png) es la que usa el reproductor, pero a veces el vídeo
// viene «codificado» dentro de imágenes (encoded != 'none' y el reproductor
// no lo lee): en ese caso se reintenta con la forma llana una sola vez.
// Si ninguna de las dos da un directo utilizable se devuelve []: nunca se
// entrega el embed ni una URL dudosa.
import { cappedTimeoutMs, fetchJson, fetchPage, leftMs, mediaFormat, providerDeadlineAt, publicUrl, streamOf, streamDisplayName, knownHeightLabel, normalizeSubtitles } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';
import { getTitleInfo, getTitleInfoByTmdb } from './titleinfo.js';

export const BIKINIFLIX_SITE = 'https://bikiniflix.xyz';
export const BIKINIFLIX_MEDIA = 'https://media.bikiniflix.xyz';
const UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** ID genérico o propio («bikiniflix:tt…», «bikiniflix:693134») → parseo común. */
export function parseBikiniflixId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'bikiniflix');
}

function tmdbTokenOf(opts) {
  const fromOpts = String(opts.tmdbToken || '').trim();
  if (fromOpts) return fromOpts;
  return (process.env.TMDB_TOKEN || process.env.TMDB_API_KEY || '').trim();
}

// Con solo el ID TMDb hacen falta título/año/IMDb: TMDB (con clave, igual
// que en titleinfo) con nombre en inglés y los external_ids.
async function identityFromTmdb(tmdbId, kind, opts) {
  const info = await getTitleInfoByTmdb(tmdbId, kind, opts).catch(() => null);
  const token = tmdbTokenOf(opts);
  let imdbId = '';
  let title = info?.names?.find(Boolean) || '';
  let year = info?.year ? String(info.year) : '';
  if (token) {
    const path = kind === 'series' ? 'tv' : 'movie';
    const url = new URL(`https://api.themoviedb.org/3/${path}/${tmdbId}`);
    url.searchParams.set('language', 'en-US');
    url.searchParams.set('append_to_response', 'external_ids');
    const headers = {};
    if (token.startsWith('ey')) headers.Authorization = `Bearer ${token}`;
    else url.searchParams.set('api_key', token);
    const details = await fetchJson(url.href, {
      headers, timeoutMs: cappedTimeoutMs(opts.bikiniflixTimeoutMs || 6000, providerDeadlineAt(opts, 10000)), fetchImpl: opts.fetchImpl, trace: opts.trace,
    }).catch(() => null);
    if (details && typeof details === 'object') {
      const english = String(details.title || details.name || '').trim();
      if (english) title = english;
      const foundYear = String(details.release_date || details.first_air_date || '').match(/\d{4}/);
      if (foundYear) year = foundYear[0];
      const imdb = String(details.imdb_id || details.external_ids?.imdb_id || '').trim();
      if (/^tt\d{6,12}$/i.test(imdb)) imdbId = imdb.toLowerCase();
    }
  }
  if (!tmdbId || !title || !imdbId) return null;
  return { tmdbId: String(tmdbId), title, year, imdbId };
}

async function identityOf(generic, opts) {
  const kind = generic.kind;
  if (generic.imdbId) {
    const meta = await cinemetaMeta(kind, generic.imdbId, opts).catch(() => null);
    if (meta?.tmdbId) {
      return { tmdbId: meta.tmdbId, title: meta.name || '', year: meta.year || '', imdbId: generic.imdbId.toLowerCase() };
    }
    const info = await getTitleInfo(generic.imdbId, kind, opts).catch(() => null);
    if (info?.tmdbId) {
      return {
        tmdbId: String(info.tmdbId),
        title: info.names?.find(Boolean) || '',
        year: info.year ? String(info.year) : '',
        imdbId: generic.imdbId.toLowerCase(),
      };
    }
    return null;
  }
  if (generic.tmdbId) return identityFromTmdb(generic.tmdbId, kind, opts);
  return null;
}

/**
 * Extrae el directo utilizable de la respuesta de la API: url + subtítulos
 * absolutos. Devuelve null si no es utilizable (incl. encoded != 'none',
 * que el reproductor no sabe leer y obliga a reintentar en forma llana).
 * Exportado para tests.
 */
export function extractBikiniflix(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.encoded && data.encoded !== 'none') return null;
  const raw = String(data.url || '').trim();
  if (!raw) return null;
  const url = publicUrl(raw, BIKINIFLIX_MEDIA);
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  const subtitles = normalizeSubtitles(data.captions, 'bikiniflix', BIKINIFLIX_MEDIA, 16);
  return { url: url.href, subtitles };
}

// Calidad desde el máster HLS (mejor esfuerzo): si la sonda de entrega ya
// lo va a abrir, aquí solo se lee la altura de la variante mayor para el
// nombre; cualquier fallo deja la etiqueta vacía (nunca una inventada).
async function masterQuality(url, headers, opts) {
  try {
    const text = await fetchPage(url, {
      headers,
      timeoutMs: cappedTimeoutMs(Math.min(Number(opts.bikiniflixTimeoutMs) || 3000, 3000), providerDeadlineAt(opts, 10000)),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    if (typeof text !== 'string' || !text.includes('#EXTM3U')) return '';
    let best = 0;
    for (const match of text.matchAll(/RESOLUTION=\d+x(\d+)/gi)) {
      best = Math.max(best, Number(match[1]) || 0);
    }
    return knownHeightLabel(best);
  } catch {
    return '';
  }
}

/** Extractor directo de Bikiniflix; sin directo utilizable devuelve []. */
export async function resolveBikiniflix(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const generic = parseBikiniflixId(rawId, type);
  if (!generic || generic.slug) return [];
  const identity = await identityOf(generic, scoped);
  if (!identity?.tmdbId || !identity.title || !/^tt\d{6,12}$/.test(identity.imdbId || '')) return [];
  if (leftMs(deadlineAt) <= 0) return [];
  const headers = { 'User-Agent': UA, Referer: `${BIKINIFLIX_SITE}/`, Origin: BIKINIFLIX_SITE };
  const timeoutMs = opts.bikiniflixTimeoutMs || 6000;
  const base = generic.kind === 'series'
    ? `${BIKINIFLIX_MEDIA}/source1/tv/${identity.tmdbId}/${generic.season ?? 1}/${generic.episode ?? 1}`
    : `${BIKINIFLIX_MEDIA}/source1/movie/${identity.tmdbId}`;
  const query = new URLSearchParams();
  query.set('title', identity.title);
  if (identity.year) query.set('year', String(identity.year));
  query.set('imdb', identity.imdbId);
  const ask = async (qs) => fetchJson(`${base}?${qs}`, {
    headers, timeoutMs: cappedTimeoutMs(timeoutMs, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  // Como el reproductor (format=png); si viene codificado en imágenes, la
  // forma llana una vez. Cualquier otra respuesta inútil → [].
  let found = extractBikiniflix(await ask(`format=png&${query}`));
  if (!found && leftMs(deadlineAt) > 0) found = extractBikiniflix(await ask(`${query}`));
  if (!found) return [];
  const format = mediaFormat(found.url)?.format || '';
  const quality = format === 'HLS' && leftMs(deadlineAt) > 200 ? await masterQuality(found.url, headers, scoped) : '';
  const stream = streamOf({
    site: 'bikiniflix', url: found.url, format, quality,
    kind: generic.kind, season: generic.season, episode: generic.episode,
    headers, subtitles: found.subtitles,
  });
  stream.name = streamDisplayName(['Bikiniflix', format, quality]);
  return [stream];
}
