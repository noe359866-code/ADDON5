// HDHub4u (new19.hdhub4u.cl y espejos) y 4KHDHub (4khdhub.lol y espejos):
// catálogos WordPress en inglés/hindi con descargas por HubCloud.
//
// Lo que se comprobó a mano el 2026-12-28 (fetch real):
// - La ficha HDHub4u enlaza cada calidad a hubdrive.blog/file/<id> o a
//   greenmotors.club/?id=<token> con el texto «1080p x264 [2.8GB]».
// - La ficha 4KHDHub lista opciones por calidad (peso y audios delante) con
//   botones «Download HubCloud» (greenmotors) y su buscador WP `?s=` funciona.
// - En HDHub4u el `?s=` de cara al bot redirige a la portada, pero su
//   buscador real es Typesense vía Pingora (search.pingora.fyi, el mismo que
//   usa su search.html): se consulta primero ahí y el `?s=` queda de respaldo.
//
// La cadena puente→fichero (hubdrive/greenmotors/hubcloud→gamerxyt→R2/
// FastDL/PixelDrain/Google) vive en src/hubcloud.js. Aquí se busca la ficha
// por título/año (Cinemeta/TMDB) con casado estricto, se extraen los puentes
// de la película o del episodio exacto y se resuelven a directo.
//
// Ambos sitios quedan CONDICIONALES (opt-in): los dominios rotan (new19,
// .lol/.one/.dad…) y la cadena depende de hosts de terceros; el doctor de CI
// los mide en vivo antes de pasarlos a la lista por defecto.
import { parsePrefixedId } from './genericids.js';
import { decodeEntities } from './http.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import {
  cappedTimeoutMs, fetchJson, fetchPage, leftMs, plain, providerDeadlineAt,
  publicUrl, streamDisplayName, streamOf,
} from './provider-common.js';
import { parseHubBridges, resolveHubBridge } from './hubcloud.js';

const PINGORA_SEARCH = 'https://search.pingora.fyi/collections/post/documents/search';
const MAX_POSTS = 3;
const MAX_BRIDGES_MOVIE = 4;
const MAX_BRIDGES_EPISODE = 3;
const MAX_STREAMS = 10;
const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'on', 'for', 'from', 'with']);

const SITES = {
  hdhub4u: {
    id: 'hdhub4u',
    label: 'HDHub4u',
    optKey: 'hdhub4uBase',
    envKey: 'HDHUB4U_BASE',
    bases: ['https://new19.hdhub4u.cl', 'https://hdhub4u.skin', 'https://hdhub4u.pro'],
    hostRe: /(?:^|\.)hdhub4u\.[a-z]+$/i,
    searchOrder: ['pingora', 'wp'],
  },
  '4khdhub': {
    id: '4khdhub',
    label: '4KHDHub',
    optKey: 'fourkhdhubBase',
    envKey: 'FOURKHDHUB_BASE',
    bases: ['https://4khdhub.lol', 'https://4khdhub.one', 'https://4khdhub.dad'],
    hostRe: /(?:^|\.)4khdhub\.[a-z]+$/i,
    searchOrder: ['wp', 'pingora'],
  },
};

export function hubSiteBases(siteId, opts = {}) {
  const site = SITES[siteId];
  if (!site) return [];
  const configured = String(opts[site.optKey] || process.env[site.envKey] || '').trim().replace(/\/+$/, '');
  return [...new Set([configured, ...site.bases].filter(Boolean))];
}

export function hdhub4uBases(opts = {}) {
  return hubSiteBases('hdhub4u', opts);
}

export function fourkhdhubBases(opts = {}) {
  return hubSiteBases('4khdhub', opts);
}

/**
 * ID propio («hdhub4u:tt…», «4khdhub:<slug>»), URL de la ficha en cualquier
 * espejo del sitio, o ID genérico (tt…/tmdb:…) → parseo común.
 */
export function parseHubSiteTarget(rawId, type, siteId) {
  const site = SITES[siteId];
  if (!site) return null;
  const raw = String(rawId ?? '').trim();
  const urlMatch = raw.match(/^(?:https?:\/\/)?((?:[a-z0-9-]+\.)?(?:hdhub4u|4khdhub)\.[a-z]+)(\/.*)?$/i);
  if (urlMatch && site.hostRe.test(urlMatch[1].toLowerCase())) {
    const pathname = urlMatch[2] || '/';
    const slug = pathname.split('/').filter(Boolean)[0] || '';
    const parsed = parsePrefixedId(raw, type, siteId);
    if (parsed && slug && !/^(?:category|tag|page)$/i.test(slug)) {
      return { ...parsed, slug, kind: parsed.kind, url: /^https?:\/\//i.test(raw) ? raw : `https://${raw}` };
    }
    if (slug && !/^(?:category|tag|page)$/i.test(slug)) {
      return { slug, kind: type === 'series' ? 'series' : 'movie' };
    }
    return null;
  }
  const parsed = parsePrefixedId(raw, type, siteId);
  if (!parsed) return null;
  if (parsed.slug && /^https?:\/\//i.test(parsed.slug)) return { ...parsed, url: parsed.slug };
  return parsed;
}

export function parseHdhub4uTarget(rawId, type) {
  return parseHubSiteTarget(rawId, type, 'hdhub4u');
}

export function parseFourKhdHubTarget(rawId, type) {
  return parseHubSiteTarget(rawId, type, '4khdhub');
}

// ── Casado título/año ──────────────────────────────────────────────────────

function slugOf(pathname) {
  return String(pathname || '').split('/').filter(Boolean)[0] || '';
}

function referenceWords(norm) {
  const words = norm.split(' ').filter((w) => w && (w.length > 2 || /^\d+$/.test(w)) && !STOPWORDS.has(w));
  return words.length ? [...new Set(words)] : [...new Set(norm.split(' ').filter(Boolean))];
}

function coverage(candidateNorm, referenceNorm) {
  const words = referenceWords(referenceNorm);
  if (!words.length) return 0;
  const tokens = new Set(candidateNorm.split(' '));
  return words.filter((w) => tokens.has(w)).length / words.length;
}

/** Temporadas mencionadas en un título/slug («Season 2», «s02», «season-2»). */
export function hubCandidateSeasons(text) {
  const found = new Set();
  for (const match of String(text || '').matchAll(/\bseason\s*0*(\d{1,2})\b|\bs0*(\d{1,2})\b/gi)) {
    const n = Number(match[1] || match[2]);
    if (n > 0) found.add(n);
  }
  return [...found];
}

/**
 * Puntuación de una ficha candidata contra el título buscado; -Infinity si
 * no puede ser el contenido pedido (otro año, serie para una película,
 * otra temporada, cobertura escasa). Exportado para pruebas.
 */
export function scoreHubPost(candidate, info, kind, season) {
  const title = String(candidate?.title || '');
  const slug = slugOf(candidate?.path || candidate?.slug || '');
  const slugWords = normalizeName(slug.replace(/[-_]+/g, ' '));
  const titleNorm = normalizeName(title);
  const both = `${slugWords} ${titleNorm}`;
  const seriesish = /\b(?:season|series|episodes)\b/.test(slugWords) || /\bseason\s*\d|\bseries\b|all episodes/.test(titleNorm);
  const movieish = /\bfull movie\b/.test(slugWords) || /(?:^| )movie(?: |$)/.test(slugWords);
  if (kind === 'movie' && seriesish) return -Infinity;
  if (kind === 'series' && movieish && !seriesish) return -Infinity;

  const year = String(info?.year || '');
  const candYear = both.match(/\b(?:19|20)\d{2}\b/)?.[0] || '';
  if (kind === 'movie' && year && candYear && candYear !== year) return -Infinity;

  const seasons = hubCandidateSeasons(` ${both} `);
  if (kind === 'series' && season != null && seasons.length && !seasons.includes(Number(season))) {
    return -Infinity;
  }

  let bestCoverage = 0;
  for (const name of info?.names || []) {
    const ref = normalizeName(name);
    if (!ref) continue;
    bestCoverage = Math.max(bestCoverage, coverage(titleNorm, ref), coverage(slugWords, ref));
  }
  if (bestCoverage < 0.6) return -Infinity;

  let score = bestCoverage * 100;
  if (year && candYear === year) score += 40;
  if (kind === 'series' && season != null && seasons.includes(Number(season))) score += 30;
  if (kind === 'movie' && movieish) score += 10;
  if (kind === 'series' && seriesish) score += 10;
  return score;
}

// ── Búsqueda ───────────────────────────────────────────────────────────────

function uniqueQueries(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const q = String(value || '').replace(/\s+/g, ' ').trim();
    const key = q.toLowerCase();
    if (!q || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }
  return out.slice(0, 3);
}

async function pingoraSearch(site, info, bases, opts, deadlineAt) {
  const queries = uniqueQueries([
    info.imdbId,
    ...(info.names || []).flatMap((name) => [info.year ? `${name} ${info.year}` : '', name]),
  ]);
  const out = [];
  for (const q of queries) {
    if (leftMs(deadlineAt) <= 0) break;
    const url = new URL(PINGORA_SEARCH);
    url.searchParams.set('q', q);
    url.searchParams.set('query_by', 'post_title,category,stars,director,imdb_id');
    url.searchParams.set('query_by_weights', '4,2,2,2,4');
    url.searchParams.set('sort_by', 'sort_by_date:desc');
    url.searchParams.set('limit', '15');
    url.searchParams.set('highlight_fields', 'none');
    url.searchParams.set('use_cache', 'true');
    url.searchParams.set('page', '1');
    const data = await fetchJson(url.href, {
      headers: { Referer: `${bases[0]}/`, Accept: 'application/json' },
      timeoutMs: cappedTimeoutMs(opts.hubTimeoutMs || 7000, deadlineAt),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
      signal: opts.signal,
    }).catch(() => null);
    const hits = Array.isArray(data?.hits) ? data.hits : [];
    for (const hit of hits) {
      const doc = hit?.document;
      if (!doc?.permalink) continue;
      let path = '';
      try { path = new URL(doc.permalink).pathname; } catch { path = String(doc.permalink); }
      if (!path.startsWith('/')) path = `/${path}`;
      if (!path.endsWith('/')) path += '/';
      out.push({ path, title: plain(decodeEntities(String(doc.post_title || ''))) });
    }
    if (out.length) break;
  }
  return out;
}

const WP_IGNORE_SLUGS = new Set([
  'category', 'tag', 'page', 'search', 'how-to-download', 'disclaimer', 'dmca', 'faq',
  'about', 'about-us', 'contact', 'contact-us', 'request-a-movie', 'join-our-group',
  'feed', 'wp-json', 'xmlrpc.php', 'watch', 'movies', 'series', 'home',
]);

async function wpSearch(site, info, bases, opts, deadlineAt) {
  const queries = uniqueQueries([
    ...(info.names || []).flatMap((name) => [info.year ? `${name} ${info.year}` : '', name]),
  ]);
  const out = [];
  for (const base of bases) {
    for (const q of queries) {
      if (leftMs(deadlineAt) <= 0) return out;
      const html = await fetchPage(`${base}/?s=${encodeURIComponent(q)}`, {
        headers: { Referer: `${base}/`, Accept: 'text/html,*/*' },
        timeoutMs: cappedTimeoutMs(opts.hubTimeoutMs || 7000, deadlineAt),
        fetchImpl: opts.fetchImpl,
        trace: opts.trace,
        signal: opts.signal,
      }).catch(() => '');
      if (!html || html.includes('<title>Just a moment')) continue;
      for (const match of html.matchAll(/<a\s+[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        const url = publicUrl(decodeEntities(match[1].trim()), base);
        if (!url) continue;
        const segments = url.pathname.split('/').filter(Boolean);
        if (segments.length !== 1) continue;
        const slug = segments[0].toLowerCase();
        if (WP_IGNORE_SLUGS.has(slug) || slug.includes('feed') || /^\d+$/.test(slug)) continue;
        out.push({ path: `/${segments[0]}/`, title: plain(match[2]) });
      }
      if (out.length) return out;
    }
  }
  return out;
}

async function findPosts(site, info, bases, opts, deadlineAt) {
  const merged = new Map();
  for (const strategy of site.searchOrder) {
    if (leftMs(deadlineAt) <= 0) break;
    const found = strategy === 'pingora'
      ? await pingoraSearch(site, info, bases, opts, deadlineAt)
      : await wpSearch(site, info, bases, opts, deadlineAt);
    for (const candidate of found) {
      if (!merged.has(candidate.path)) merged.set(candidate.path, candidate);
    }
    // El primer buscador que responde manda; el segundo solo es respaldo.
    if (merged.size) break;
  }
  return [...merged.values()];
}

// ── Resolución ─────────────────────────────────────────────────────────────

async function fetchPost(bases, path, opts, deadlineAt) {
  for (const base of bases) {
    if (leftMs(deadlineAt) <= 0) return '';
    const html = await fetchPage(`${base}${path}`, {
      headers: { Referer: `${base}/`, Accept: 'text/html,*/*' },
      timeoutMs: cappedTimeoutMs(opts.hubTimeoutMs || 8000, deadlineAt),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
      signal: opts.signal,
    }).catch(() => '');
    if (html && html.length > 200) return html;
  }
  return '';
}

async function resolveBridges(bridges, site, kind, season, episode, opts, deadlineAt) {
  const resolved = await Promise.all(bridges.map((bridge) => resolveHubBridge(bridge.url, {
    quality: bridge.quality,
    opts,
    deadlineAt,
  }).catch(() => [])));
  const streams = [];
  const seen = new Set();
  bridges.forEach((bridge, index) => {
    for (const mirror of resolved[index] || []) {
      if (!mirror?.url || seen.has(mirror.url) || streams.length >= MAX_STREAMS) continue;
      seen.add(mirror.url);
      const stream = streamOf({
        site: site.id,
        url: mirror.url,
        format: mirror.format,
        quality: bridge.quality,
        provider: mirror.label,
        kind,
        season,
        episode,
        title: bridge.sizeLabel || '',
        language: bridge.languages?.[0] || '',
      });
      stream.name = streamDisplayName([site.label, mirror.label, bridge.quality, mirror.format]);
      streams.push(stream);
    }
  });
  return streams;
}

async function resolvePostHtml(html, site, kind, season, episode, opts, deadlineAt) {
  const title = plain(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '')
    || plain(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const { movie, episodes } = parseHubBridges(html, title);
  let bridges = [];
  if (kind === 'series') {
    bridges = episodes.get(`${season}-${episode}`) || [];
    if (!bridges.length && episodes.size) {
      const sameEpisode = [...episodes.entries()].filter(([key]) => key.endsWith(`-${episode}`));
      if (sameEpisode.length === 1) bridges = sameEpisode[0][1];
    }
    if (!bridges.length && !episodes.size) bridges = movie;
  } else {
    bridges = movie;
  }
  const cap = kind === 'series' ? MAX_BRIDGES_EPISODE : MAX_BRIDGES_MOVIE;
  return resolveBridges(bridges.slice(0, cap), site, kind, season, episode, opts, deadlineAt);
}

async function resolveHubSite(type, rawId, opts, siteId) {
  const site = SITES[siteId];
  const parsed = parseHubSiteTarget(rawId, type, siteId);
  if (!parsed) return [];
  const kind = parsed.kind === 'series' ? 'series' : 'movie';
  const season = kind === 'series' ? (parsed.season ?? 1) : parsed.season;
  const episode = kind === 'series' ? (parsed.episode ?? 1) : parsed.episode;
  if (kind === 'series' && (season == null || episode == null)) return [];

  const deadlineAt = providerDeadlineAt(opts, 20000);
  const scoped = { ...opts, deadlineAt };
  const bases = hubSiteBases(siteId, opts);
  if (!bases.length) return [];

  // Slug o URL propia: la ficha va directa, sin buscador.
  if (parsed.slug) {
    const path = `/${String(parsed.slug).replace(/^\/+|\/+$/g, '')}/`;
    const html = await fetchPost(bases, path, scoped, deadlineAt);
    return html ? resolvePostHtml(html, site, kind, season, episode, scoped, deadlineAt) : [];
  }

  let info = null;
  if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, scoped).catch(() => null);
  else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped).catch(() => null);
  info = {
    names: [...new Set((info?.names || []).filter(Boolean))],
    year: info?.year,
    imdbId: info?.imdbId || parsed.imdbId || '',
  };
  if (!info.names.length) return [];

  const candidates = await findPosts(site, info, bases, scoped, deadlineAt);
  const scored = candidates
    .map((candidate, index) => ({ candidate, index, score: scoreHubPost(candidate, info, kind, season) }))
    .filter((row) => row.score > -Infinity)
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .slice(0, MAX_POSTS);

  for (const { candidate } of scored) {
    if (leftMs(deadlineAt) <= 0) break;
    const html = await fetchPost(bases, candidate.path, scoped, deadlineAt);
    if (!html) continue;
    const streams = await resolvePostHtml(html, site, kind, season, episode, scoped, deadlineAt);
    if (streams.length) return streams;
  }
  return [];
}

export async function resolveHdhub4u(type, rawId, opts = {}) {
  return resolveHubSite(type, rawId, opts, 'hdhub4u');
}

export async function resolveFourKhdHub(type, rawId, opts = {}) {
  return resolveHubSite(type, rawId, opts, '4khdhub');
}
