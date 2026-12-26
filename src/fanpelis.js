// FanPelis (fanpelis.to) — API REST pública de fichas y reproductores.
// Cadena: /api/rest/search o /single → /episodes (series) → /player.
// Solo se extraen embeds con audio español declarado. Vimeos se habilita con
// su guard de reproducción; VideoApp sigue bloqueado por la política local.
import { parsePrefixedId } from './genericids.js';
import { extractLatinoEmbeds, mergeTitleNames, titleFromSlug, titleSearchVariants } from './latino-common.js';
import { cappedTimeoutMs, fetchJson, leftMs, providerDeadlineAt } from './provider-common.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';

const DEFAULT_BASE = 'https://fanpelis.to';
const STOPWORDS = new Set(['the', 'a', 'an', 'de', 'del', 'la', 'las', 'los', 'el', 'un', 'una']);

export function fanpelisBase(opts = {}) {
  return String(opts.fanpelisBase || process.env.FANPELIS_BASE || DEFAULT_BASE).replace(/\/+$/, '');
}

export function fanpelisApiBase(opts = {}) {
  return String(opts.fanpelisApiBase || process.env.FANPELIS_API_BASE || `${fanpelisBase(opts)}/api/rest`).replace(/\/+$/, '');
}

function pathKind(path) {
  if (/^\/(?:pelicula|peliculas)\//i.test(path)) return 'movie';
  if (/^\/(?:serie|series|anime|animes)\//i.test(path)) return 'series';
  return '';
}

/** URL de fanpelis.to → ficha/episodio; no se aceptan dominios ajenos. */
export function parseFanPelisUrl(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?fanpelis\.to\//i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'fanpelis.to') return null;
  const kind = pathKind(url.pathname);
  if (!kind || (type === 'series' ? kind !== 'series' : kind !== 'movie')) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const slugIndex = parts.findIndex((part) => /^(?:pelicula|peliculas|serie|series|anime|animes)$/i.test(part));
  if (slugIndex < 0 || !parts[slugIndex + 1]) return null;
  const slug = parts[slugIndex + 1];
  let season;
  let episode;
  for (let i = slugIndex + 2; i < parts.length; i += 1) {
    const s = parts[i].match(/^temporada[-_](\d+)$/i);
    const e = parts[i].match(/^episodio[-_](\d+)$/i);
    if (s) season = Number(s[1]);
    if (e) episode = Number(e[1]);
  }
  if (kind === 'series' && (season == null || episode == null)) return null;
  return { slug, kind, season, episode, prefixed: false, url: url.href };
}

/** Alias propio, IMDb/TMDb genérico o URL de la ficha. */
export function parseFanPelisTarget(raw, type) {
  const value = String(raw || '').trim();
  if (/^(?:https?:\/\/|(?:www\.)?fanpelis\.to\/)/i.test(value)) return parseFanPelisUrl(value, type);
  return parsePrefixedId(value, type, 'fanpelis');
}

function equivalentTitle(candidate, reference) {
  const clean = (value) => normalizeName(String(value || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, ''));
  const tokens = (value) => new Set(clean(value).split(' ').filter((word) => word && !STOPWORDS.has(word) && !/^(?:19|20)\d{2}$/.test(word)));
  const a = tokens(candidate);
  const b = tokens(reference);
  if (!a.size || !b.size || a.size !== b.size) return false;
  return [...a].every((word) => b.has(word));
}

function postYear(post) {
  return String(post?.release_date || post?.year || post?.title || '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
}

/** Coincidencia estricta: título/original y, si existe, año deben casa. */
export function fanpelisPostMatches(post, info, referenceNames = []) {
  const allowed = String(post?.type || '').toLowerCase();
  if (!['movies', 'tvshows', 'animes'].includes(allowed) || post?._id == null) return false;
  if (info?.year && postYear(post) && String(info.year) !== String(postYear(post))) return false;
  const candidates = [
    String(post.title || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, ''),
    String(post.original_title || ''),
    titleFromSlug(post.slug).names[0] || '',
  ].filter(Boolean);
  const references = [...new Set([...(info?.names || []), ...referenceNames].filter(Boolean))];
  return candidates.some((candidate) => references.some((reference) => equivalentTitle(candidate, reference)));
}

async function apiJson(api, path, opts) {
  let origin = api;
  try { origin = new URL(api).origin; } catch { /* conserva el base para tests */ }
  const deadlineAt = providerDeadlineAt(opts, 10000);
  if (leftMs(deadlineAt) <= 0) return null;
  return fetchJson(`${api}${path}`, {
    headers: { Referer: `${origin}/`, Accept: 'application/json' },
    timeoutMs: cappedTimeoutMs(opts.fanpelisTimeoutMs || 6000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).catch(() => null);
}

function postsOf(payload) {
  return payload?.data?.posts || payload?.data?.data?.posts || payload?.posts;
}

function embedsOf(payload) {
  return payload?.data?.embeds || payload?.data?.data?.embeds || payload?.embeds;
}

async function postBySlug(api, parsed, opts) {
  const types = parsed.kind === 'series' ? ['tvshows', 'animes'] : ['movies'];
  for (const postType of types) {
    const payload = await apiJson(api, `/single?${new URLSearchParams({ post_name: parsed.slug, post_type: postType })}`, opts);
    const post = payload?.data;
    if (!post || post._id == null || String(post.slug || '').replace(/\/+$/, '') !== parsed.slug) continue;
    if (String(post.type || '').toLowerCase() !== postType) continue;
    return post;
  }
  return null;
}

async function findPost(api, parsed, info, opts) {
  if (parsed.slug) {
    const own = await postBySlug(api, parsed, opts);
    if (own) return own;
  }
  const names = titleSearchVariants([...new Set([...(info?.names || []), ...(parsed.slug ? titleFromSlug(parsed.slug).names : [])].filter(Boolean))]).slice(0, 6);
  const postType = parsed.kind === 'series' ? 'tvshows,animes' : 'movies';
  for (const query of names) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const payload = await apiJson(api, `/search?${new URLSearchParams({ query, page: '1', post_type: postType, posts_per_page: '16' })}`, opts);
    const posts = Array.isArray(postsOf(payload)) ? postsOf(payload) : [];
    const matches = posts.filter((post) => {
      const kind = String(post?.type || '').toLowerCase();
      if (parsed.kind === 'movie' ? kind !== 'movies' : !['tvshows', 'animes'].includes(kind)) return false;
      return fanpelisPostMatches(post, info, [query]);
    });
    if (matches.length) return matches[0];
  }
  return null;
}

async function episodePosts(api, showId, season, episode, opts) {
  const payload = await apiJson(api, `/episodes?${new URLSearchParams({ post_id: String(showId) })}`, opts);
  const list = payload?.data?.data || payload?.data?.posts || payload?.data || payload?.episodes;
  if (!Array.isArray(list)) return [];
  return list.filter((item) => item?._id != null
    && Number(item.season_number) === Number(season)
    && Number(item.episode_number) === Number(episode));
}

/** Resuelve FanPelis y devuelve únicamente streams directos extraídos. */
export async function resolveFanPelis(type, rawId, opts = {}) {
  const parsed = parseFanPelisTarget(rawId, type);
  if (!parsed) return [];
  const kind = parsed.kind || (type === 'series' ? 'series' : 'movie');
  if (kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  let info = null;
  if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, scoped);
  else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
  else info = titleFromSlug(parsed.slug || '');
  if (!info?.names?.length && !parsed.slug) return [];

  const api = fanpelisApiBase(opts);
  let post = await findPost(api, parsed, info, scoped);
  if (!post && parsed.imdbId && scoped.nuvioFallback !== false && leftMs(scoped.deadlineAt) > 0) {
    // Cinemeta suele dar el título inglés; FanPelis indexa con frecuencia el
    // título localizado o una variante sin artículo. Solo si la primera
    // búsqueda no encontró una coincidencia pedimos los aliases de Nuvio.
    const localized = await getTitleInfo(parsed.imdbId, kind, { ...scoped, nuvioFallback: true }).catch(() => null);
    if (localized) post = await findPost(api, parsed, mergeTitleNames(info, localized), scoped);
  }
  if (!post) return [];
  let targetIds = [String(post._id)];
  if (kind === 'series') {
    const episodes = await episodePosts(api, post._id, parsed.season, parsed.episode, scoped);
    if (!episodes.length) return [];
    // El slug canónico va primero; los mirrors `-2` se conservan como fallback.
    episodes.sort((a, b) => Number(/-\d+$/.test(String(a.slug || ''))) - Number(/-\d+$/.test(String(b.slug || '')))
      || Number(a._id) - Number(b._id));
    targetIds = episodes.slice(0, 2).map((item) => String(item._id));
  }

  const embeds = [];
  const seen = new Set();
  for (const postId of targetIds) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const payload = await apiJson(api, `/player?${new URLSearchParams({ post_id: postId, _any: '1' })}`, scoped);
    for (const embed of Array.isArray(embedsOf(payload)) ? embedsOf(payload) : []) {
      const url = String(embed?.url || '').trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      embeds.push(embed);
      if (embeds.length >= 6) break;
    }
    if (embeds.length >= 6) break;
  }
  let origin = api;
  try { origin = new URL(api).origin; } catch { /* base de prueba */ }
  return extractLatinoEmbeds(embeds, {
    brand: 'FanPelis', kind, season: parsed.season, episode: parsed.episode,
    referer: `${fanpelisBase(opts)}/`, opts: scoped, allowVimeos: true,
    allowedFormats: ['HLS', 'MP4'],
  });
}
