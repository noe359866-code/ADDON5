// PelisJuanita (pelisjuanita.org) — API REST pública /api/rest/v1.
//
// Cadena: search? q → content/movie|series/<slug> → episodes (series) →
// player_url. El adaptador es condicional porque el player_url observado
// actualmente apunta a VideoApp, host retirado por la política local. Solo se
// entregan HLS/MP4 directos extraídos con los motores ya existentes; un
// player_url directo se acepta, pero un embed o wrapper nunca como stream.
// No se ejecutan scripts de la página.
import { parsePrefixedId } from './genericids.js';
import { extractLatinoEmbeds, latinoDirectStream, latinoLanguage, titleFromSlug, titleSearchVariants } from './latino-common.js';
import { cappedTimeoutMs, fetchJson, formatOf, leftMs, providerDeadlineAt, publicUrl } from './provider-common.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';

export const PELISJUANITA_DEFAULT_BASE = 'https://pelisjuanita.org';
const MAX_SEARCHES = 5;
const STOPWORDS = new Set(['the', 'a', 'an', 'de', 'del', 'la', 'las', 'los', 'el', 'un', 'una', 'y', 'e']);

export function pelisJuanitaBase(opts = {}) {
  return String(opts.pelisJuanitaBase || opts.pelisjuanitaBase || process.env.PELISJUANITA_BASE || PELISJUANITA_DEFAULT_BASE).replace(/\/+$/, '');
}

export function pelisJuanitaApiBase(opts = {}) {
  const configured = opts.pelisJuanitaApiBase || opts.pelisjuanitaApiBase || process.env.PELISJUANITA_API_BASE;
  return String(configured || `${pelisJuanitaBase(opts)}/api/rest/v1`).replace(/\/+$/, '');
}

function ownUrl(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?pelisjuanita\.org(?:[/?#]|$)/i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.hostname.toLowerCase().replace(/^www\./, '') !== 'pelisjuanita.org') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const section = parts[0]?.toLowerCase() || '';
  const kind = ['pelicula', 'peliculas'].includes(section)
    ? 'movie'
    : ['serie', 'series', 'anime', 'animes'].includes(section) ? 'series' : '';
  if (!kind || (type === 'series' ? kind !== 'series' : kind !== 'movie') || !parts[1]) return null;
  let season;
  let episode;
  const pathEpisode = url.pathname.match(/(\d{1,4})\s*x\s*(\d{1,4})(?:\/|$)/i)
    || url.pathname.match(/temporada[-_\/ ]+(\d{1,4})[-_\/ ]+(?:episodio|capitulo)[-_\/ ]+(\d{1,4})/i);
  const hashEpisode = url.hash.match(/^#s(\d{1,4})-e(\d{1,4})$/i);
  const numbers = pathEpisode || hashEpisode;
  if (numbers) {
    season = Number(numbers[1]);
    episode = Number(numbers[2]);
  } else {
    season = Number(url.searchParams.get('season') || url.searchParams.get('s')) || undefined;
    episode = Number(url.searchParams.get('episode') || url.searchParams.get('e')) || undefined;
  }
  return { slug: parts[1], kind, season, episode, prefixed: false, url: url.href };
}

export function parsePelisJuanitaTarget(raw, type) {
  const value = String(raw || '').trim();
  if (/^(?:https?:\/\/|(?:www\.)?pelisjuanita\.org\/)/i.test(value)) return ownUrl(value, type);
  return parsePrefixedId(value, type, 'pelisjuanita');
}

function siteKind(value) {
  const text = String(value || '').toLowerCase();
  return /^(?:serie|series|tv|show|anime|animes)/.test(text) ? 'series' : 'movie';
}

function entryYear(item) {
  return String(item?.release_date || item?.first_air_date || item?.year || item?.title || '')
    .match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
}

function entryOf(item, fallbackKind = '') {
  if (!item || !item.slug) return null;
  const kind = siteKind(item.kind || item.type || fallbackKind);
  return {
    ...item,
    kind,
    slug: String(item.slug),
    id: item.catalog_item_id || item._id || item.id || '',
    tmdbId: item.tmdb_id || item.tmdbId || '',
    year: entryYear(item),
  };
}

function itemsOf(payload) {
  const items = payload?.items || payload?.data?.items || payload?.data?.data?.items || payload?.data || [];
  return Array.isArray(items) ? items : [];
}

function titleTokens(value) {
  const clean = normalizeName(String(value || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, ''));
  return new Set(clean.split(' ').filter((word) => word && !STOPWORDS.has(word) && !/^(?:19|20)\d{2}$/.test(word)));
}

function sameTitle(candidate, reference) {
  const a = titleTokens(candidate);
  const b = titleTokens(reference);
  if (!a.size || !b.size || a.size !== b.size) return false;
  return [...a].every((word) => b.has(word));
}

function entryMatches(entry, info, kind, query = '') {
  if (!entry || entry.kind !== kind) return false;
  if (info?.year && entry.year && String(info.year) !== String(entry.year)) return false;
  if (info?.tmdbId && entry.tmdbId && String(info.tmdbId) !== String(entry.tmdbId)) return false;
  const candidates = [entry.title, entry.name, entry.original_title, titleFromSlug(entry.slug).names[0] || ''].filter(Boolean);
  const references = [...new Set([...(info?.names || []), query].filter(Boolean))];
  return candidates.some((candidate) => references.some((reference) => sameTitle(candidate, reference)));
}

async function apiJson(api, path, opts) {
  let origin = api;
  try { origin = new URL(api).origin; } catch { /* conserva la base de prueba */ }
  const deadlineAt = providerDeadlineAt(opts, 10000);
  if (leftMs(deadlineAt) <= 0) return null;
  return fetchJson(`${api}${path}`, {
    headers: { Referer: `${origin}/`, Accept: 'application/json' },
    timeoutMs: cappedTimeoutMs(opts.pelisJuanitaTimeoutMs || opts.pelisjuanitaTimeoutMs || 6000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  }).catch(() => null);
}

async function findEntry(parsed, info, kind, scoped) {
  if (parsed.slug) return { slug: parsed.slug, kind, id: parsed.id || '' };
  const names = titleSearchVariants([...new Set([...(info?.names || []), ...(parsed.slug ? titleFromSlug(parsed.slug).names : [])].filter(Boolean))]).slice(0, MAX_SEARCHES);
  const api = pelisJuanitaApiBase(scoped);
  for (const query of names) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const payload = await apiJson(api, `/search?${new URLSearchParams({ q: query })}`, scoped);
    const entries = itemsOf(payload).map((item) => entryOf(item, kind)).filter(Boolean);
    const exactTmdb = info?.tmdbId
      ? entries.find((entry) => entry.kind === kind && String(entry.tmdbId) === String(info.tmdbId))
      : null;
    const match = exactTmdb || entries.find((entry) => entryMatches(entry, info, kind, query));
    if (match) return match;
  }
  return null;
}

async function fetchContent(entry, kind, scoped) {
  const api = pelisJuanitaApiBase(scoped);
  const payload = await apiJson(api, `/content/${kind === 'series' ? 'series' : 'movie'}/${encodeURIComponent(entry.slug)}`, scoped);
  const item = payload?.item || payload?.data?.item || payload?.data || payload;
  if (!item || !item.slug || String(item.slug) !== String(entry.slug)) return null;
  if (infoMismatch(item, entry)) return null;
  return { ...item, kind, id: item.catalog_item_id || item._id || item.id || entry.id || '' };
}

function infoMismatch(item, entry) {
  if (entry.tmdbId && (item.tmdb_id || item.tmdbId) && String(entry.tmdbId) !== String(item.tmdb_id || item.tmdbId)) return true;
  return false;
}

async function episodePlayer(content, season, episode, scoped) {
  const itemId = content.catalog_item_id || content.id || content._id;
  if (!itemId) return null;
  const api = pelisJuanitaApiBase(scoped);
  const matches = (item) => item?.player_url && item.playable !== false
    && Number(item.season ?? item.season_number) === Number(season)
    && Number(item.episode ?? item.episode_number) === Number(episode);
  // El endpoint pagina por temporada. No confundimos el primer episodio de la
  // página con el pedido y seguimos sólo mientras el API marque otra página.
  for (let page = 1; page <= 3; page += 1) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const query = new URLSearchParams({ item_id: String(itemId), season: String(season), limit: '60', page: String(page) });
    const payload = await apiJson(api, `/episodes?${query}`, scoped);
    if (!payload) break;
    const payloadList = payload?.episodes || payload?.data?.episodes || payload?.data?.data?.episodes
      || (Array.isArray(payload?.data) ? payload.data : null);
    const exact = (Array.isArray(payloadList) ? payloadList : []).find(matches);
    if (exact) return exact;
    if (!payload?.pagination?.has_next && !payload?.next_cursor) break;
  }
  return (Array.isArray(content.episodes) ? content.episodes : []).find(matches) || null;
}

function absolutePlayer(value, base) {
  const url = publicUrl(String(value || '').trim(), `${base}/`);
  return url?.href || '';
}

function directPlayerStream(url, lang, quality, kind, season, episode, referer) {
  const format = formatOf(url);
  if (!['HLS', 'MP4'].includes(format)) return null;
  return latinoDirectStream({
    brand: 'PelisJuanita', lang, quality,
    extracted: { url, format, label: 'Directo', referer },
    kind, season, episode, allowedFormats: ['HLS', 'MP4'],
  });
}

export async function resolvePelisJuanita(type, rawId, opts = {}) {
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  try {
    const parsed = parsePelisJuanitaTarget(String(rawId ?? '').trim(), type);
    if (!parsed) return [];
    const kind = parsed.kind || (type === 'series' ? 'series' : 'movie');
    if (kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];
    let info = parsed.slug ? titleFromSlug(parsed.slug) : null;
    // Primero Cinemeta/TMDb; el fallback localizado de Nuvio (lento) solo si
    // el primario no dio nombres — antes se pedía siempre y consumía el
    // presupuesto del proveedor (doctor 2026-12-28).
    if (parsed.imdbId || parsed.tmdbId) {
      const lookup = (localized) => (parsed.imdbId
        ? getTitleInfo(parsed.imdbId, kind, localized ? { ...scoped, nuvioFallback: true } : scoped)
        : getTitleInfoByTmdb(parsed.tmdbId, kind, localized ? { ...scoped, nuvioFallback: true } : scoped));
      let fetched = await lookup(false).catch(() => null);
      if (!fetched?.names?.length && leftMs(scoped.deadlineAt) > 0) {
        fetched = await lookup(true).catch(() => null);
      }
      if (fetched?.names?.length) info = fetched;
    }
    if (!info?.names?.length && !parsed.slug) return [];
    const entry = await findEntry(parsed, info, kind, scoped);
    if (!entry) return [];
    const content = await fetchContent(entry, kind, scoped);
    if (!content) return [];
    let player = content;
    let playerUrl = content.player_url || content.embed_url || content.player?.url || '';
    if (kind === 'series') {
      const episode = await episodePlayer(content, parsed.season, parsed.episode, scoped);
      if (!episode) return [];
      player = { ...content, ...episode };
      playerUrl = episode.player_url;
    }
    const url = absolutePlayer(playerUrl, pelisJuanitaBase(scoped));
    if (!url) return [];
    const metadata = player.playback_metadata || {};
    const lang = latinoLanguage(metadata.language || player.language || player.lang || content.playback_metadata?.language);
    if (!lang) return [];
    const quality = metadata.quality || player.quality || content.playback_metadata?.quality || '';
    const referer = `${pelisJuanitaBase(scoped)}/`;
    const direct = directPlayerStream(url, lang, quality, kind, parsed.season, parsed.episode, referer);
    if (direct) return [direct];
    return extractLatinoEmbeds([{ url, lang, quality }], {
      brand: 'PelisJuanita', kind, season: parsed.season, episode: parsed.episode,
      referer, opts: scoped, allowVimeos: true,
      allowedFormats: ['HLS', 'MP4'],
    });
  } catch {
    return [];
  }
}
