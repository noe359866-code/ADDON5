// Vestroia Kreskówki 2.0 (vestroiakr.blogspot.com) — blog de Blogspot con
// series, películas y dibujos en polaco. Cada entrada es un título y lleva sus
// reproductores como enlaces: los antiguos, FileMoon y Veev; los nuevos, Byse
// (`bysewihe.com/d/<code>`, el mismo vídeo que `/e/<code>`). Las series traen
// una tabla «ODCINEK n» por temporada, con «SEZON k» como cabecera.
//
// Flujo:
//   1. Título del IMDb/TMDb pedido (Cinemeta o TMDB) o del slug propio.
//   2. Búsqueda en el feed JSON de Blogger (`/feeds/posts/summary?q=…&alt=json`),
//      que devuelve el enlace del post; se puntúa título+año.
//   3. El post se parsea a enlaces de reproductor con su «odcinek N» /
//      «sezon K» más cercano.
//   4. Cada embed se lleva a directo: Byse con `extractByse` y el resto con
//      `extractHostStream` (FileMoon y compañía). Veev no tiene extractor
//      público verificado, así que se ignora (nunca se devuelve el embed).
import { fetchText, USER_AGENT } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { byseEmbedUrl, extractByse, isByseHost } from './byse.js';
import { parsePrefixedId } from './genericids.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { cappedTimeoutMs, dedupeStreams, fetchJson, leftMs, providerDeadlineAt, streamDisplayName, streamOf } from './provider-common.js';

export const VESTROIAKR_DEFAULT_BASE = 'https://vestroiakr.blogspot.com';
const DEFAULT_TIMEOUT = 9000;
const MAX_EXTRACTS = 4;
const MAX_RESULTS = 15;
const MIN_SCORE = 55;
// Hosts con extractor verificado en hostextract (FileMoon y sus clones).
const EXTRACTABLE = /(?:^|\.)(?:filemoon\.[a-z]{2,}|1azayf9w\.xyz|222i8x\.lol|bf0skv\.org|c1z39\.com|kerapoxy\.cc|smdfs40r\.skin)$/i;
const POST_URL = /^https?:\/\/(?:www\.)?vestroiakr\.blogspot\.com\/.+/i;

export function vestroiakrBase(opts = {}) {
  return String(opts.vestroiakrBase || process.env.VESTROIAKR_BASE || VESTROIAKR_DEFAULT_BASE).replace(/\/+$/, '');
}

function hostOf(rawUrl) {
  try { return new URL(String(rawUrl)).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

/** ¿El enlace es de un reproductor que sabemos llevar a directo? */
export function isVestroiakrEmbed(rawUrl) {
  const host = hostOf(rawUrl);
  if (!host) return false;
  if (isByseHost(host)) return byseEmbedUrl(rawUrl) !== '';
  return EXTRACTABLE.test(host);
}

/**
 * Entradas del feed de Blogger: [{ title, url, year }]. `q` busca en el texto
 * de los posts, así que el título internacional también aparece (los posts
 * repiten el nombre original).
 */
export async function vestroiakrSearch(query, opts = {}) {
  const url = `${vestroiakrBase(opts)}/feeds/posts/summary?alt=json&max-results=${MAX_RESULTS}&q=${encodeURIComponent(query)}`;
  const data = await fetchJson(url, {
    timeoutMs: cappedTimeoutMs(opts.vestroiakrTimeoutMs || DEFAULT_TIMEOUT, providerDeadlineAt(opts, DEFAULT_TIMEOUT)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  const entries = Array.isArray(data?.feed?.entry) ? data.feed.entry : [];
  const out = [];
  for (const entry of entries) {
    const title = String(entry?.title?.$t || '').trim();
    const link = (Array.isArray(entry?.link) ? entry.link : []).find((item) => item?.rel === 'alternate' && item?.type === 'text/html');
    const href = String(link?.href || '').trim();
    if (!title || !/^https?:\/\//.test(href)) continue;
    const summary = String(entry?.summary?.$t || entry?.content?.$t || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 800);
    out.push({ title, url: href, year: title.match(/\((\d{4})\)/)?.[1] || '', summary });
  }
  return out;
}

/**
 * Entrada del blog que corresponde al título pedido. El título del post suele
 * estar en polaco («Kevin sam w domu (1990)»), así que la puntuación por
 * título falla con el nombre internacional; el feed de Blogger busca en el
 * TEXTO de los posts y devuelve el resumen, así que se acepta la entrada cuyo
 * resumen nombra el título pedido y no contradice el año. Sin esa prueba no se
 * devuelve nada (mejor [] que la película equivocada).
 */
export function pickVestroiakrPost(results, wanted) {
  const list = Array.isArray(results) ? results : [];
  const ranked = list
    .map((entry) => ({ entry, score: vestroiakrScore(entry, wanted) }))
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  if (ranked[0].score >= MIN_SCORE) return ranked[0].entry;
  const words = normalizeName(wanted?.title).split(' ').filter((word) => word.length > 2);
  if (words.length < 2) return null;
  for (const { entry } of ranked) {
    const summary = normalizeName(entry.summary || '');
    if (!summary) continue;
    const hits = words.filter((word) => summary.includes(word)).length / words.length;
    if (hits < 0.6) continue;
    // El año manda cuando ambos lo dicen; si el post no lo trae, el resumen ya
    // es la prueba.
    if (wanted?.year && entry.year && String(wanted.year) !== String(entry.year)) continue;
    return entry;
  }
  return null;
}

/** Puntuación título+año del post (bajo `MIN_SCORE` no se acepta). */
export function vestroiakrScore(candidate, wanted) {
  const a = normalizeName(candidate?.title);
  const b = normalizeName(wanted?.title);
  if (!a || !b) return 0;
  const words = b.split(' ').filter((word) => word.length > 2);
  const tokens = new Set(a.split(' '));
  const coverage = words.length ? words.filter((word) => tokens.has(word)).length / words.length : 0;
  let score = coverage * 100;
  if (a === b) score += 25;
  if (wanted?.year && candidate?.year) score += String(wanted.year) === String(candidate.year) ? 20 : -35;
  // Secuelas y remakes: «… 2» solo casa con «… 2».
  const sequel = (text) => Number(text.match(/\b(?:parte|part|czesc|czesc)?\s*(\d)$/)?.[1] || 0);
  if (sequel(a) !== sequel(b)) score -= 30;
  return score;
}

/**
 * Enlaces de reproductor del post con su temporada/episodio: la marca
 * «odcinek N» / «sezon K» más cercana por encima del enlace. `episode: null`
 * son los de película (nada los numera).
 */
export function parseVestroiakrPost(html) {
  const source = String(html || '');
  const items = [];
  const seen = new Set();
  const anchors = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,160}?)<\/a>/gi;
  for (const match of source.matchAll(anchors)) {
    const raw = String(match[1]).replace(/&amp;/g, '&').trim();
    if (!/^https?:\/\//.test(raw) || !isVestroiakrEmbed(raw)) continue;
    const index = match.index || 0;
    const before = source.slice(Math.max(0, index - 1200), index);
    const last = (pattern) => [...before.matchAll(pattern)].map((item) => Number(item[1])).pop() ?? null;
    const episode = last(/\bodcinek\s*(\d{1,4})/gi);
    const season = last(/\bsezon\s*(\d{1,3})/gi);
    const url = isByseHost(hostOf(raw)) ? byseEmbedUrl(raw) : raw;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    items.push({ url, label: hostLabelOf(url), season, episode });
  }
  return items;
}

/** Enlaces del post que corresponden al título pedido (película o episodio). */
export function pickVestroiakrEmbeds(items, kind, season, episode) {
  const list = Array.isArray(items) ? items : [];
  if (kind !== 'series') {
    const movies = list.filter((item) => item.episode == null);
    return movies.length ? movies : list;
  }
  const wantedEpisode = Number(episode) || 1;
  const wantedSeason = Number(season ?? 1);
  const exact = list.filter((item) => item.episode === wantedEpisode
    && (item.season == null ? wantedSeason === 1 : item.season === wantedSeason));
  if (exact.length) return exact;
  // Post sin cabeceras «SEZON k»: sus episodios son de la primera temporada.
  return list.filter((item) => item.episode === wantedEpisode && item.season == null && wantedSeason === 1);
}

// Temporada y episodio pedidos: sufijo `:S:E` del id o, cuando se pega la URL
// de una ficha de serie, los dos últimos tramos de su ruta.
function seasonEpisodeOf(rawId) {
  const value = String(rawId ?? '');
  const match = value.match(/:(\d{1,4}):(\d{1,4})$/)
    || value.match(/^https?:\/\/[^?#]+?\/(\d{1,4})\/(\d{1,4})\/?(?:[?#].*)?$/);
  return { season: match ? Number(match[1]) : 1, episode: match ? Number(match[2]) : 1 };
}

/** Títulos candidatos para buscar en el blog (nombre preferido y original). */
async function wantedTitles(kind, rawId, opts) {
  const parsed = parsePrefixedId(rawId, kind, 'vestroiakr');
  if (!parsed) return null;
  if (parsed.imdbId) {
    const info = await getTitleInfo(parsed.imdbId, kind, opts);
    if (info) return { titles: info.names.filter(Boolean), year: info.year };
  }
  if (parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, opts);
    if (info) return { titles: info.names.filter(Boolean), year: info.year };
  }
  if (parsed.slug) return { titles: [parsed.slug.replace(/[-_]+/g, ' ')], year: undefined };
  return null;
}

async function postUrlFor(kind, rawId, opts) {
  const raw = String(rawId ?? '').trim();
  if (POST_URL.test(raw)) return raw.split('#')[0];
  const wanted = await wantedTitles(kind, raw, opts);
  if (!wanted || !wanted.titles.length) return '';
  for (const title of wanted.titles.slice(0, 2)) {
    const results = await vestroiakrSearch(title, opts);
    const best = pickVestroiakrPost(results, { title, year: wanted.year });
    if (best) return best.url;
  }
  return '';
}

function buildStream(media, kind, season, episode) {
  const format = media.format || 'HLS';
  const stream = streamOf({
    site: 'vestroiakr',
    url: media.url,
    format,
    quality: media.quality || '',
    provider: media.label || '',
    kind,
    season: kind === 'series' ? season : undefined,
    episode: kind === 'series' ? episode : undefined,
  });
  return { ...stream, name: streamDisplayName(['Vestroia', format, media.quality || '']) };
}

/** Resuelve un título o un ID propio (`vestroiakr:<slug>` / URL del post). */
export async function resolveVestroiakr(type, rawId, opts = {}) {
  const kind = type === 'series' ? 'series' : 'movie';
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_TIMEOUT);
  const remaining = () => cappedTimeoutMs(Math.min(DEFAULT_TIMEOUT, Math.max(400, leftMs(deadlineAt))), deadlineAt);
  const trace = opts.trace;
  const { season, episode } = seasonEpisodeOf(rawId);
  const postUrl = await postUrlFor(kind, rawId, opts);
  if (!postUrl) {
    if (Array.isArray(trace)) trace.push('vestroiakr: sin entrada para ese título');
    return [];
  }
  if (Array.isArray(trace)) trace.push(`vestroiakr: post ${postUrl}`);
  const page = await fetchText(postUrl, { headers: { 'User-Agent': USER_AGENT }, timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace });
  if (!page) return [];
  const items = parseVestroiakrPost(page.text);
  const picked = pickVestroiakrEmbeds(items, kind, season, episode).slice(0, MAX_EXTRACTS);
  if (!picked.length) {
    if (Array.isArray(trace)) trace.push(`vestroiakr: ${items.length} enlaces, ninguno para ese episodio`);
    return [];
  }
  const streams = [];
  for (const item of picked) {
    if (leftMs(deadlineAt) < 800) break;
    if (isByseHost(hostOf(item.url))) {
      const sources = await extractByse(item.url, postUrl, { ...opts, deadlineAt });
      for (const source of sources) streams.push(buildStream({ ...source, label: source.label || item.label }, kind, season, episode));
      continue;
    }
    const direct = await extractHostStream(item.url, postUrl, { ...opts, timeoutMs: remaining() });
    if (!direct?.url) continue;
    streams.push(buildStream({
      url: direct.url,
      format: direct.format || 'HLS',
      quality: direct.height ? `${direct.height}p` : '',
      label: direct.label || item.label,
    }, kind, season, episode));
  }
  return dedupeStreams(streams);
}
