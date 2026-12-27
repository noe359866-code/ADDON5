// LookMovie2 / lmscript.xyz — adaptador condicional de la API pública actual.
//
// El frontend de LookMovie2 carga esta API; no se reutilizan los endpoints
// antiguos de security/movie-access. La cadena comprobada es:
//   película:  /v1/movies?filters[q]=…  o  /v2/movies/view?slug=…
//   serie:     /v1/shows?filters[q]=…  o  /v2/shows/view?slug=…
//   episodio:  /v2/episodes/view?id=…&expand=streams,subtitles
//
// Las respuestas publican metadatos y URLs HLS firmadas. Que el API las
// devuelva no demuestra que el CDN las sirvan: el adaptador conserva el
// pipeline de validación y se activa explícitamente, sin embeds ni enlaces
// externos. No se ejecutan scripts del reproductor ni se eluden challenges.
import { parsePrefixedId } from './genericids.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { USER_AGENT } from './http.js';
import {
  cappedTimeoutMs,
  fetchJson,
  knownHeightLabel,
  leftMs,
  mediaFormat,
  mediaIsTrailer,
  normalizeSubtitles,
  providerDeadlineAt,
  publicUrl,
  streamDisplayName,
  streamOf,
} from './provider-common.js';

export const LOOKMOVIE2_DEFAULT_BASE = 'https://www.lookmovie2.to';
export const LOOKMOVIE2_DEFAULT_API = 'https://lmscript.xyz';
const MAX_SEARCHES = 4;
const MAX_EPISODE_ATTEMPTS = 3;

export function lookmovie2Base(opts = {}) {
  return String(opts.lookmovie2Base || opts.lookmovieBase || process.env.LOOKMOVIE2_BASE || LOOKMOVIE2_DEFAULT_BASE).replace(/\/+$/, '');
}

export function lookmovie2ApiBase(opts = {}) {
  const configured = opts.lookmovie2ApiBase || opts.lmscriptApiBase
    || process.env.LOOKMOVIE2_API_BASE || process.env.LMSCRIPT_API_BASE;
  return String(configured || LOOKMOVIE2_DEFAULT_API).replace(/\/+$/, '');
}

function siteReferer(opts) {
  try { return `${new URL(lookmovie2Base(opts)).origin}/`; }
  catch { return `${lookmovie2Base(opts)}/`; }
}

function positiveInteger(value, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && (allowZero ? number >= 0 : number > 0) ? number : null;
}

function episodeNumbers(url) {
  const path = url.pathname;
  let match = path.match(/(?:^|\/)(\d{1,4})x(\d{1,4})(?:\/|$)/i);
  if (!match) match = path.match(/(?:^|\/)s(\d{1,4})e(\d{1,4})(?:\/|$)/i);
  if (!match) {
    const parts = path.split('/').filter(Boolean);
    if (parts.length >= 5 && /^\d{1,4}$/.test(parts.at(-2)) && /^\d{1,4}$/.test(parts.at(-1))) {
      match = [null, parts.at(-2), parts.at(-1)];
    }
  }
  if (!match) match = url.hash.match(/^#s?(\d{1,4})[-x]e?(\d{1,4})$/i);
  const season = match ? positiveInteger(match[1], true) : null;
  const episode = match ? positiveInteger(match[2]) : null;
  const querySeason = positiveInteger(url.searchParams.get('season') || url.searchParams.get('s'), true);
  const queryEpisode = positiveInteger(url.searchParams.get('episode') || url.searchParams.get('e'));
  return {
    season: season ?? querySeason ?? undefined,
    episode: episode ?? queryEpisode ?? undefined,
  };
}

function siteUrlTarget(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?(?:lookmovie2\.to|lmscript\.xyz)(?:[/?#]|$)/i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const requestedKind = type === 'series' || type === 'tv' ? 'series' : 'movie';

  if (host === 'lookmovie2.to') {
    if (!['movies', 'shows'].includes(parts[0]?.toLowerCase()) || !['view', 'play'].includes(parts[1]?.toLowerCase()) || !parts[2]) return null;
    const kind = parts[0].toLowerCase() === 'shows' ? 'series' : 'movie';
    if (kind !== requestedKind || !parts[2] || /[\s:]/.test(parts[2])) return null;
    const numbers = episodeNumbers(url);
    if (kind === 'movie' && (numbers.season != null || numbers.episode != null)) return null;
    return { slug: parts[2], kind, ...numbers, prefixed: false, url: url.href };
  }

  if (host !== 'lmscript.xyz') return null;
  // También se aceptan las URLs de la propia API ya inspeccionadas. Así una
  // ficha copiada desde lmscript.xyz no se confunde con un slug de GnulaHD.
  const version = parts[0] === 'v1' || parts[0] === 'v2' ? parts[0] : '';
  const resource = version ? parts[1] : parts[0];
  const action = version ? parts[2] : parts[1];
  if (resource === 'movies' && action === 'view') {
    const id = positiveInteger(url.searchParams.get('id'));
    const slug = url.searchParams.get('slug') || '';
    if (!id && !slug) return null;
    return { id: id ? String(id) : undefined, slug: slug || undefined, kind: 'movie', prefixed: false, url: url.href };
  }
  if (resource === 'shows' && action === 'view') {
    const id = positiveInteger(url.searchParams.get('id') || url.searchParams.get('id_show'));
    const slug = url.searchParams.get('slug') || '';
    if (!id && !slug) return null;
    return { id: id ? String(id) : undefined, slug: slug || undefined, kind: 'series', ...episodeNumbers(url), prefixed: false, url: url.href };
  }
  if (resource === 'episodes' && action === 'view') {
    const id = positiveInteger(url.searchParams.get('id') || url.searchParams.get('id_episode'));
    if (!id) return null;
    return { episodeId: String(id), kind: 'series', ...episodeNumbers(url), prefixed: false, url: url.href };
  }
  return null;
}

/**
 * ID propio, IMDb/TMDb genérico o URL de LookMovie2/lmscript.
 * `lookmovie2:293660` es TMDb; para el ID interno de la API se usa la forma
 * explícita `lookmovie2:movie:14105`, `lookmovie2:show:21` o
 * `lookmovie2:episode:35691`.
 */
export function parseLookMovie2Target(raw, type = 'movie') {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const ownUrl = siteUrlTarget(value, type);
  if (ownUrl) return ownUrl;
  if (/^(?:https?:\/\/|(?:www\.)?(?:lookmovie2\.to|lmscript\.xyz)[/?#])/i.test(value)) return null;

  const internal = value.match(/^lookmovie2:(movie|show|series|episode):(\d{1,9})(?::(\d{1,4}):(\d{1,4}))?$/i);
  if (internal) {
    const kind = internal[1].toLowerCase() === 'episode' || ['show', 'series'].includes(internal[1].toLowerCase()) ? 'series' : 'movie';
    if (kind !== (type === 'series' || type === 'tv' ? 'series' : 'movie')) return null;
    const season = internal[3] == null ? undefined : positiveInteger(internal[3], true);
    const episode = internal[4] == null ? undefined : positiveInteger(internal[4]);
    if (internal[3] != null && season == null || internal[4] != null && episode == null) return null;
    if (kind === 'movie' && (season != null || episode != null)) return null;
    if (internal[1].toLowerCase() === 'episode') return { episodeId: internal[2], kind, season, episode, prefixed: true };
    return { id: internal[2], kind, season, episode, prefixed: true };
  }

  // Las formas explícitas de ID interno no deben caer en el parser genérico
  // de slugs si están incompletas o llevan temporada/episodio mal formados.
  if (/^lookmovie2:(?:movie|show|series|episode):/i.test(value)) return null;
  const parsed = parsePrefixedId(value, type, 'lookmovie2');
  if (!parsed) return null;
  if (parsed.kind === 'movie' && (parsed.season != null || parsed.episode != null)) return null;
  return parsed;
}

// Alias corto para llamadores que usan el nombre del sitio sin el número.
export const parseLookMovieTarget = parseLookMovie2Target;

function apiJson(path, opts) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  if (leftMs(deadlineAt) <= 0) return Promise.resolve(null);
  const api = lookmovie2ApiBase(opts);
  return fetchJson(`${api}${path}`, {
    headers: { Referer: siteReferer(opts), Accept: 'application/json' },
    timeoutMs: cappedTimeoutMs(opts.lookmovie2TimeoutMs || opts.lmscriptTimeoutMs || 7000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  }).catch(() => null);
}

function viewPath(version, resource, key, value, expand = 'streams,subtitles') {
  const query = new URLSearchParams({ expand });
  query.set(key, value);
  return `/${version}/${resource}/view?${query}`;
}

function searchPath(version, resource, name, expand = 'streams,subtitles') {
  const query = new URLSearchParams({ 'filters[q]': name, expand });
  return `/${version}/${resource}?${query}`;
}

function idOf(item, kind = '') {
  const value = kind === 'series'
    ? item?.id_show ?? item?.id ?? item?.show_id
    : item?.id_movie ?? item?.id ?? item?.movie_id;
  return positiveInteger(value) == null ? '' : String(value);
}

function episodeIdOf(item) {
  const value = item?.id ?? item?.id_episode ?? item?.episode_id;
  return positiveInteger(value) == null ? '' : String(value);
}

function tmdbOf(item) {
  const value = item?.tmdb_prefix ?? item?.tmdb_id ?? item?.tmdbId;
  return positiveInteger(value) == null ? '' : String(value);
}

function imdbOf(item) {
  const raw = String(item?.imdb_id ?? item?.imdbId ?? '').trim().toLowerCase();
  if (/^tt\d{6,12}$/.test(raw)) return raw;
  if (/^\d{6,12}$/.test(raw)) return `tt${raw}`;
  return '';
}

function yearOf(item) {
  const match = String(item?.year || item?.release_date || item?.first_air_date || '').match(/\b((?:19|20)\d{2})\b/);
  return match ? match[1] : '';
}

function titleOf(item) {
  return String(item?.title || item?.original_title || item?.name || '').trim();
}

function uniqueNames(values) {
  const out = [];
  const seen = new Set();
  for (const value of values || []) {
    const name = String(value || '').trim();
    const key = normalizeName(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function compatibleYear(wanted, candidate) {
  return !wanted || !candidate || String(wanted) === String(candidate);
}

function identityMatches(item, identity, kind) {
  if (!item || typeof item !== 'object' || item.is_active === 0 || item.is_active === '0') return false;
  if (item.resource_type && !['movie', 'show', 'tv', 'series'].includes(String(item.resource_type).toLowerCase())) return false;
  if (kind === 'movie' && ['show', 'tv', 'series'].includes(String(item.resource_type || '').toLowerCase())) return false;
  if (kind === 'series' && String(item.resource_type || '').toLowerCase() === 'movie') return false;

  const itemTmdb = tmdbOf(item);
  const itemImdb = imdbOf(item);
  const wantedTmdb = identity.tmdbId ? String(identity.tmdbId) : '';
  const wantedImdb = identity.imdbId ? String(identity.imdbId).toLowerCase() : '';
  // Si el API declara un ID distinto, un título parecido no basta: evita
  // entregar una secuela, un spin-off o una película de otro año.
  if (wantedTmdb && itemTmdb && wantedTmdb !== itemTmdb) return false;
  if (wantedImdb && itemImdb && wantedImdb !== itemImdb) return false;
  if (!compatibleYear(identity.year, yearOf(item))) return false;

  const exactId = (wantedTmdb && itemTmdb === wantedTmdb) || (wantedImdb && itemImdb === wantedImdb);
  if (exactId) return true;
  const references = uniqueNames(identity.names);
  const candidates = uniqueNames([titleOf(item), item?.original_title, item?.name]);
  if (!references.length || !candidates.length) return false;
  return candidates.some((candidate) => references.some((reference) => normalizeName(candidate) === normalizeName(reference)));
}

async function identityFor(parsed, kind, opts) {
  let imdbId = parsed.imdbId ? String(parsed.imdbId).toLowerCase() : '';
  let tmdbId = parsed.tmdbId ? String(parsed.tmdbId) : '';
  let info = null;
  if (imdbId) {
    info = await getTitleInfo(imdbId, kind, { ...opts, nuvioFallback: opts.nuvioFallback ?? true }).catch(() => null);
    imdbId = info?.imdbId || imdbId;
    tmdbId = tmdbId || info?.tmdbId || '';
  } else if (tmdbId) {
    info = await getTitleInfoByTmdb(tmdbId, kind, { ...opts, nuvioFallback: opts.nuvioFallback ?? true }).catch(() => null);
    imdbId = info?.imdbId || '';
  }
  return {
    imdbId,
    tmdbId,
    year: info?.year || '',
    names: uniqueNames(info?.names || []),
  };
}

function validMovie(data, requested = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.resource_type && String(data.resource_type).toLowerCase() !== 'movie') return null;
  if (requested.id && idOf(data, 'movie') && idOf(data, 'movie') !== String(requested.id)) return null;
  if (requested.slug && data.slug && String(data.slug) !== String(requested.slug)) return null;
  return data;
}

function validShow(data, requested = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.resource_type && !['show', 'tv', 'series'].includes(String(data.resource_type).toLowerCase())) return null;
  if (requested.id && idOf(data, 'series') && idOf(data, 'series') !== String(requested.id)) return null;
  if (requested.slug && data.slug && String(data.slug) !== String(requested.slug)) return null;
  return data;
}

async function movieById(id, opts) {
  for (const version of ['v2', 'v1']) {
    const data = validMovie(await apiJson(viewPath(version, 'movies', 'id', id), opts), { id });
    if (data) return data;
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
  }
  return null;
}

async function movieBySlug(slug, opts) {
  for (const version of ['v2', 'v1']) {
    const data = validMovie(await apiJson(viewPath(version, 'movies', 'slug', slug), opts), { slug });
    if (data) return data;
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
  }
  return null;
}

async function showById(id, opts) {
  for (const version of ['v2', 'v1']) {
    const data = validShow(await apiJson(viewPath(version, 'shows', 'id', id, 'episodes'), opts), { id });
    if (data) return data;
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
  }
  return null;
}

async function showBySlug(slug, opts) {
  for (const version of ['v2', 'v1']) {
    const data = validShow(await apiJson(viewPath(version, 'shows', 'slug', slug, 'episodes'), opts), { slug });
    if (data) return data;
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
  }
  return null;
}

async function findMovie(identity, opts) {
  for (const name of identity.names.slice(0, MAX_SEARCHES)) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const payload = await apiJson(searchPath('v1', 'movies', name), opts);
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const match = items.find((item) => identityMatches(item, identity, 'movie'));
    if (match) return match;
  }
  return null;
}

async function findShow(identity, opts) {
  for (const name of identity.names.slice(0, MAX_SEARCHES)) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const payload = await apiJson(searchPath('v1', 'shows', name, 'episodes'), opts);
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const match = items.find((item) => identityMatches(item, identity, 'series'));
    if (match) return match;
  }
  return null;
}

function streamEntries(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((entry, index) => {
      if (typeof entry === 'string') return { key: '', value: entry, index };
      if (!entry || typeof entry !== 'object') return null;
      return { key: entry.key || entry.label || entry.quality || entry.name || '', value: entry.url || entry.file || entry.src || entry.href || '', declared: entry.type || entry.format || entry.mime || '', index };
    }).filter(Boolean);
  }
  if (typeof raw !== 'object') return [];
  return Object.entries(raw).map(([key, value], index) => {
    if (typeof value === 'string') return { key, value, index };
    if (!value || typeof value !== 'object') return null;
    return { key: value.key || value.label || value.quality || value.name || key, value: value.url || value.file || value.src || value.href || '', declared: value.type || value.format || value.mime || '', index };
  }).filter(Boolean);
}

function qualityLabel(key, declared = '') {
  const text = `${key || ''} ${declared || ''}`.toLowerCase();
  if (/2160|\b4k\b|\buhd\b/.test(text)) return '4K';
  if (/1440/.test(text)) return '1440p';
  if (/1080|\bfhd\b|full\s*hd/.test(text)) return '1080p';
  if (/720|\bhd\b/.test(text)) return '720p';
  if (/480|\bsd\b/.test(text)) return '480p';
  return knownHeightLabel(text);
}

function qualityRank(label) {
  if (label === '4K') return 2160;
  const match = String(label).match(/(\d{3,4})p/);
  return match ? Number(match[1]) : 0;
}

function subtitleItems(media, opts) {
  const raw = Array.isArray(media?.subtitles) ? media.subtitles : media?.subtitles && typeof media.subtitles === 'object' ? Object.values(media.subtitles) : [];
  const items = raw.map((item) => {
    if (typeof item === 'string') return { url: item };
    if (!item || typeof item !== 'object') return null;
    return {
      url: item.url || item.file || item.src,
      lang: item.iso_code || item.lang || item.language || '',
      label: item.language || item.label || item.name || '',
    };
  }).filter(Boolean);
  return normalizeSubtitles(items, 'lookmovie2', `${lookmovie2ApiBase(opts)}/`, 16);
}

function mediaStreams(media, { kind, season, episode, opts }) {
  const subtitles = subtitleItems(media, opts);
  const entries = streamEntries(media?.streams).map((entry) => {
    const parsed = publicUrl(entry.value, `${lookmovie2ApiBase(opts)}/`);
    if (!parsed) return null;
    const format = mediaFormat(parsed.href, entry.declared || (String(entry.key).includes('p') ? 'hls' : ''))?.format || '';
    if (!['HLS', 'MP4'].includes(format) || mediaIsTrailer(parsed.href, titleOf(media))) return null;
    const quality = qualityLabel(entry.key, entry.declared);
    return { url: parsed.href, format, quality, index: entry.index };
  }).filter(Boolean).sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality) || a.index - b.index);

  const episodeLabel = kind === 'series' && season != null && episode != null
    ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '';
  const headers = { Referer: siteReferer(opts), 'User-Agent': USER_AGENT };
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    const stream = streamOf({
      site: 'lookmovie2', url: entry.url, format: entry.format, quality: entry.quality,
      title: titleOf(media), kind, season, episode, headers, subtitles,
    });
    stream.name = streamDisplayName(['LookMovie2', entry.format, entry.quality]);
    stream.title = streamDisplayName([titleOf(media), episodeLabel, entry.quality]);
    out.push(stream);
  }
  return out;
}

async function episodeById(id, opts) {
  for (const version of ['v2', 'v1']) {
    const data = await apiJson(viewPath(version, 'episodes', 'id', id), opts);
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    if (episodeIdOf(data) && episodeIdOf(data) !== String(id)) continue;
    return data;
  }
  return null;
}

function exactEpisode(episodes, season, episode) {
  return (Array.isArray(episodes) ? episodes : []).filter((item) => item
    && Number(item.season ?? item.season_number) === Number(season)
    && Number(item.episode ?? item.episode_number) === Number(episode)
    && episodeIdOf(item));
}

async function resolveMovie(parsed, opts) {
  let movie = null;
  if (parsed.episodeId) return [];
  if (parsed.id) movie = await movieById(parsed.id, opts);
  else if (parsed.slug) movie = await movieBySlug(parsed.slug, opts);
  else {
    const identity = await identityFor(parsed, 'movie', opts);
    if (!identity.names.length && !identity.tmdbId && !identity.imdbId) return [];
    if (!identity.names.length) return [];
    movie = await findMovie(identity, opts);
  }
  if (!movie) return [];
  // El listado puede venir sin expand=streams en una versión futura; se pide
  // la ficha por ID antes de declaration vacía.
  if (!streamEntries(movie.streams).length && idOf(movie, 'movie')) {
    const detailed = await movieById(idOf(movie, 'movie'), opts);
    if (detailed) movie = { ...movie, ...detailed };
  }
  return mediaStreams(movie, { kind: 'movie', opts });
}

async function resolveSeries(parsed, opts) {
  // Una serie sin temporada/episodio explícitos no debe convertirla
  // silenciosamente en S01E01: el contrato de este adaptador es un episodio
  // exacto (o un ID de episodio cuyo API sí declare ambos números).
  if ((parsed.season == null) !== (parsed.episode == null)) return [];
  if (!parsed.episodeId && (parsed.season == null || parsed.episode == null)) return [];
  const requestedSeason = parsed.season ?? 1;
  const requestedEpisode = parsed.episode ?? 1;
  if (positiveInteger(requestedSeason, true) == null || positiveInteger(requestedEpisode) == null) return [];

  if (parsed.episodeId) {
    const episode = await episodeById(parsed.episodeId, opts);
    if (!episode) return [];
    const season = positiveInteger(episode.season ?? episode.season_number, true);
    const number = positiveInteger(episode.episode ?? episode.episode_number);
    if (season == null || number == null) return [];
    if (parsed.season != null && Number(parsed.season) !== season || parsed.episode != null && Number(parsed.episode) !== number) return [];
    return mediaStreams(episode, { kind: 'series', season, episode: number, opts });
  }

  let show = null;
  if (parsed.id) show = await showById(parsed.id, opts);
  else if (parsed.slug) show = await showBySlug(parsed.slug, opts);
  else {
    const identity = await identityFor(parsed, 'series', opts);
    if (!identity.names.length) return [];
    show = await findShow(identity, opts);
  }
  if (!show) return [];

  let episodes = exactEpisode(show.episodes, requestedSeason, requestedEpisode);
  const showId = idOf(show, 'series');
  if (!episodes.length && showId) {
    const detailed = await showById(showId, opts);
    if (detailed) {
      show = { ...show, ...detailed };
      episodes = exactEpisode(show.episodes, requestedSeason, requestedEpisode);
    }
  }
  if (!episodes.length) return [];

  for (const candidate of episodes.slice(0, MAX_EPISODE_ATTEMPTS)) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const id = episodeIdOf(candidate);
    const episode = streamEntries(candidate.streams).length ? candidate : await episodeById(id, opts);
    if (!episode) continue;
    const season = positiveInteger(episode.season ?? episode.season_number, true) ?? requestedSeason;
    const number = positiveInteger(episode.episode ?? episode.episode_number) ?? requestedEpisode;
    if (season !== requestedSeason || number !== requestedEpisode) continue;
    const episodeShowId = episode.id_show ?? episode.id_shows ?? episode.show_id ?? '';
    if (showId && episodeShowId && String(episodeShowId) !== String(showId)) continue;
    return mediaStreams(episode, { kind: 'series', season, episode: number, opts });
  }
  return [];
}

/** Resuelve películas y episodios de LookMovie2 mediante su API pública. */
export async function resolveLookMovie2(type, rawId, opts = {}) {
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  try {
    const parsed = parseLookMovie2Target(rawId, type);
    if (!parsed) return [];
    if (parsed.kind === 'series') return await resolveSeries(parsed, scoped);
    return await resolveMovie(parsed, scoped);
  } catch {
    return [];
  }
}

export const resolveLookMovie = resolveLookMovie2;
