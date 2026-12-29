// MovieNerds (movienerds.site): su API pública de fuentes vive en
// api.movienerds.online (misma familia de backend que Cineruv/Vidflix,
// documentada en los dossiers públicos de KitsuneKode/kunai):
//
//   GET api.movienerds.online/api/stream?tmdbId={tmdb}&type=movie|tv
//       &title={title}&year={year}[&season={s}&episode={e}]
//
// Sin login ni desafío: devuelve JSON con primarySources[] y
// allProviders{...} (filas {id, name, url, type, quality}) cuyas URLs son
// el proxy HLS del propio API (/api/proxy/master.m3u8?url=...) y
// subtitles[] ({url, language, label}). Las filas nombran su fuente
// aguas arriba (vidzee-*, cinejoy-*, vidrock-*): se entregan tal cual por
// el proxy (playlists limpias), con muestras de mejor calidad primero.
// Sin filas utilizables se devuelve [] (nunca el embed).
import { cappedTimeoutMs, fetchJson, mediaFormat, providerDeadlineAt, publicUrl, streamOf, streamDisplayName, knownHeightLabel, normalizeSubtitles } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';
import { getTitleInfo, getTitleInfoByTmdb } from './titleinfo.js';

export const MOVIENerds_SITE = 'https://movienerds.site';
export const MOVIENerds_API = 'https://api.movienerds.online';
// La familia comparte backend entre frontends (dossier público de la
// familia): si el API principal redirige fuera de marca o deja de dar
// filas, las hermanas sirven la misma respuesta /api/stream.
export const MOVIENerds_SIBLING_APIS = ['https://api.movenerds.space', 'https://api.vidflix.live', 'https://api.cineruv.website'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const EMBED_PAGE_RE = /\/(?:embed|player|watch|download)\b/i;

/** ID genérico o propio («movienerds:tt…», «movienerds:693134») → parseo común. */
export function parseMovieNerdsId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'movienerds');
}

function apiBaseOf(opts) {
  const raw = String(opts.movienerdsApiBase || process.env.MOVIENerds_API_BASE || MOVIENerds_API).trim();
  const url = publicUrl(raw, MOVIENerds_API);
  return url && /^https?:$/.test(url.protocol) ? url.href.replace(/\/+$/, '') : MOVIENerds_API;
}

function apiBasesOf(opts) {
  const explicit = String(opts.movienerdsApiBase || process.env.MOVIENerds_API_BASE || '').trim();
  if (explicit) return [apiBaseOf(opts)];
  return [MOVIENerds_API, ...MOVIENerds_SIBLING_APIS];
}

function tmdbTokenOf(opts) {
  const fromOpts = String(opts.tmdbToken || '').trim();
  if (fromOpts) return fromOpts;
  return (process.env.TMDB_TOKEN || process.env.TMDB_API_KEY || '').trim();
}

// La API es por TMDb con título/año: con IMDb mandan Cinemeta (título
// internacional + año); con TMDb pelado, TMDB en inglés si hay clave
// (mismo patrón que titleinfo) y, si no, el título que dé titleinfo.
async function identityOf(generic, opts) {
  if (generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts).catch(() => null);
    if (meta?.tmdbId && meta.name) return { tmdbId: meta.tmdbId, title: meta.name, year: meta.year || '' };
    const info = await getTitleInfo(generic.imdbId, generic.kind, opts).catch(() => null);
    if (info?.tmdbId && info.names?.find(Boolean)) {
      return { tmdbId: String(info.tmdbId), title: info.names.find(Boolean), year: info.year ? String(info.year) : '' };
    }
    return null;
  }
  if (!generic.tmdbId) return null;
  const token = tmdbTokenOf(opts);
  if (token) {
    const path = generic.kind === 'series' ? 'tv' : 'movie';
    const url = new URL(`https://api.themoviedb.org/3/${path}/${generic.tmdbId}`);
    url.searchParams.set('language', 'en-US');
    const headers = {};
    if (token.startsWith('ey')) headers.Authorization = `Bearer ${token}`;
    else url.searchParams.set('api_key', token);
    const details = await fetchJson(url.href, {
      headers,
      timeoutMs: cappedTimeoutMs(opts.movienerdsTimeoutMs || 6000, providerDeadlineAt(opts, 10000)),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    }).catch(() => null);
    const title = String(details?.title || details?.name || '').trim();
    const yearMatch = String(details?.release_date || details?.first_air_date || '').match(/\d{4}/);
    if (title) return { tmdbId: String(generic.tmdbId), title, year: yearMatch ? yearMatch[0] : '' };
  }
  const info = await getTitleInfoByTmdb(generic.tmdbId, generic.kind, opts).catch(() => null);
  if (info?.names?.find(Boolean)) {
    return { tmdbId: String(generic.tmdbId), title: info.names.find(Boolean), year: info.year ? String(info.year) : '' };
  }
  return null;
}

// Etiqueta corta de la fuente desde su id («vidzee-dcloud» → «Vidzee
// Dcloud»); sin id, el nombre declarado recortado.
function labelOfRow(row) {
  const raw = String(row?.id || '').trim();
  if (raw) {
    const parts = raw.toLowerCase().split(/[^a-z0-9]+/).filter((part) => part && !/^\d+$/.test(part));
    if (parts.length) return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
  }
  const name = String(row?.name || '').trim().replace(/\s+/g, ' ');
  return name ? name.slice(0, 48) : 'Directo';
}

function qualityOfRow(row) {
  const combined = `${row?.quality || ''} ${row?.name || ''}`;
  if (/\b(?:2160p|4k|uhd)\b/i.test(combined)) return '2160p';
  return knownHeightLabel(combined);
}

/**
 * Filas utilizables de la respuesta de la API: primarySources y luego
 * allProviders, sin duplicados, solo URLs directas con evidencia de
 * formato (extensión/tipo declarado) o del proxy del API; las páginas
 * embed/watch/descarga quedan fuera. VidZee primero (HSL limpio).
 * Exportado para tests.
 */
export function extractMovieNerdsSources(data, apiBase = MOVIENerds_API) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.success === false) return [];
  const rows = [];
  const seen = new Set();
  const add = (row) => {
    if (!row || typeof row !== 'object') return;
    const url = publicUrl(String(row.url || '').trim(), apiBase);
    if (!url || !/^https?:$/.test(url.protocol) || seen.has(url.href)) return;
    if (EMBED_PAGE_RE.test(url.pathname) && !/\/api\/proxy\//i.test(url.pathname)) return;
    const format = mediaFormat(url.href, row.type)?.format || '';
    if (!format && !/\/api\/proxy\//i.test(url.pathname)) return;
    seen.add(url.href);
    rows.push({
      id: String(row.id || '').toLowerCase(),
      url: url.href,
      format: format || (String(row.type || '').toLowerCase() === 'mp4' ? 'MP4' : 'HLS'),
      quality: qualityOfRow(row),
      label: labelOfRow(row),
    });
  };
  for (const row of Array.isArray(data.primarySources) ? data.primarySources : []) add(row);
  if (data.allProviders && typeof data.allProviders === 'object') {
    for (const list of Object.values(data.allProviders)) {
      if (!Array.isArray(list)) continue;
      for (const row of list) add(row);
    }
  }
  // VidZee (HLS limpio) delante cuando hay empate; el resto conserva orden.
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => ((b.row.id.startsWith('vidzee') ? 1 : 0) - (a.row.id.startsWith('vidzee') ? 1 : 0)) || (a.index - b.index))
    .map(({ row }) => row);
}

function extractSubtitles(data, apiBase) {
  return normalizeSubtitles(data?.subtitles, 'movienerds', apiBase, 16);
}

/** Extractor directo de MovieNerds vía su API; sin filas devuelve []. */
export async function resolveMovieNerds(type, rawId, opts = {}) {
  const generic = parseMovieNerdsId(rawId, type);
  if (!generic || generic.slug) return [];
  const identity = await identityOf(generic, opts);
  if (!identity?.tmdbId || !identity.title) return [];
  const apiBase = apiBaseOf(opts);
  const params = new URLSearchParams({
    tmdbId: String(identity.tmdbId),
    type: generic.kind === 'series' ? 'tv' : 'movie',
    title: identity.title,
  });
  if (/^\d{4}$/.test(identity.year || '')) params.set('year', identity.year);
  if (generic.kind === 'series') {
    params.set('season', String(generic.season ?? 1));
    params.set('episode', String(generic.episode ?? 1));
  }
  const headers = {
    'User-Agent': UA,
    Referer: `${MOVIENerds_SITE}/`,
    Origin: MOVIENerds_SITE,
    Accept: 'application/json',
  };
  // Se prueba el API configurado y, sin configuración explícita, las
  // hermanas de la familia hasta que una devuelva filas utilizables.
  let data = null;
  let rows = [];
  let usedBase = apiBase;
  for (const candidate of apiBasesOf(opts)) {
    data = await fetchJson(`${candidate}/api/stream?${params}`, {
      headers,
      // Acotado al deadline del resolver: sin esto la petición seguía viva
      // después de que su proveedor ya estuviera cortado.
      timeoutMs: cappedTimeoutMs(opts.movienerdsTimeoutMs || 6000, providerDeadlineAt(opts, 10000)),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    }).catch(() => null);
    rows = extractMovieNerdsSources(data, candidate);
    if (rows.length) { usedBase = candidate; break; }
  }
  if (!rows.length) {
    if (Array.isArray(opts.trace)) {
      opts.trace.push(`movienerds:0 streams sin filas (${apiBasesOf(opts).length} APIs)`);
    }
    return [];
  }
  const subtitles = extractSubtitles(data, usedBase);
  const language = typeof data?.language === 'string' ? data.language.trim() : '';
  return rows.slice(0, 8).map((row) => {
    const stream = streamOf({
      site: 'movienerds', url: row.url, format: row.format, quality: row.quality,
      provider: row.label, kind: generic.kind, season: generic.season, episode: generic.episode,
      headers, subtitles, language,
    });
    stream.name = streamDisplayName(['MovieNerds', row.label, row.format, row.quality]);
    return stream;
  });
}
