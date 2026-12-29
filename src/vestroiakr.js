// Vestroia Kreskówki 2.0 (vestroiakr.blogspot.com) — blog de Blogspot con
// series, películas y dibujos en polaco. Cada entrada es un título y lleva sus
// reproductores como enlaces: los antiguos, FileMoon y Veev; los nuevos, Byse
// (`bysewihe.com/d/<code>` y también `/d/<code>/<titulo>`, el mismo vídeo que
// `/e/<code>`). Las series traen
// una tabla «ODCINEK n» por temporada, con «SEZON k» como cabecera.
//
// Flujo:
//   1. Título del IMDb/TMDb pedido (Cinemeta o TMDB) o del slug propio.
//   2. Búsqueda en el feed JSON de Blogger (`/feeds/posts/default?q=…&alt=json`),
//      que devuelve el enlace **y el HTML completo del post**; se puntúa
//      título+año y, si el título del post está en polaco, decide la prueba
//      del texto. Así no se pide la página del post: Blogspot responde 429 a
//      las IPs de centro de datos (comprobado desde GitHub Actions), mientras
//      que el feed JSON sí contesta. Solo si el feed viniera sin contenido se
//      pide la página como respaldo.
//   3. El HTML se parsea a enlaces de reproductor con su «odcinek N» /
//      «sezon K» más cercano.
//   4. Cada embed se lleva a directo: Byse con `extractByse` y el resto con
//      `extractHostStream` (FileMoon, Veev y compañía). Sin medio directo
//      verificado no se devuelve el embed pelado.
import { fetchText, USER_AGENT } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { byseEmbedUrl, extractByse, isByseHost } from './byse.js';
import { parsePrefixedId } from './genericids.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { cappedTimeoutMs, dedupeStreams, fetchJson, leftMs, providerDeadlineAt, streamDisplayName, streamOf } from './provider-common.js';

export const VESTROIAKR_DEFAULT_BASE = 'https://vestroiakr.blogspot.com';
const DEFAULT_TIMEOUT = 9000;
const MAX_EXTRACTS = 4;
const MAX_RESULTS = 15;
// El feed trae el HTML del post; se acota para no arrastrar entradas gigantes.
const MAX_CONTENT = 200000;
const MIN_SCORE = 55;
// Hosts con extractor en hostextract: FileMoon y clones, y Veev (los posts
// antiguos lo publican como respaldo junto a Byse).
const EXTRACTABLE = /(?:^|\.)(?:filemoon\.[a-z]{2,}|1azayf9w\.xyz|222i8x\.lol|bf0skv\.org|c1z39\.com|kerapoxy\.cc|smdfs40r\.skin|veev\.(?:to|pro|com)|poophq\.com|doods\.to)$/i;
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
 * Entradas del feed de Blogger: [{ title, url, year, summary, content }]. `q`
 * busca en el texto de los posts, así que el título internacional también
 * aparece (los posts repiten el nombre original), y el feed `default` trae el
 * HTML del post, que es de donde salen los enlaces de reproductor.
 */
export async function vestroiakrSearch(query, opts = {}) {
  const url = `${vestroiakrBase(opts)}/feeds/posts/default?alt=json&max-results=${MAX_RESULTS}&q=${encodeURIComponent(query)}`;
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
    const content = String(entry?.content?.$t || entry?.summary?.$t || '').slice(0, MAX_CONTENT);
    const summary = content
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 800);
    out.push({ title, url: href, year: title.match(/\((\d{4})\)/)?.[1] || '', summary, content });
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
    const text = normalizeName(`${entry.summary || ''} ${String(entry.content || '').replace(/<[^>]*>/g, ' ').slice(0, 4000)}`);
    if (!text) continue;
    const hits = words.filter((word) => text.includes(word)).length / words.length;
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
  const sequel = (text) => Number(text.match(/\b(?:parte|part|czesc)?\s*(\d)$/)?.[1] || 0);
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
    if (info) return { titles: info.names.filter(Boolean), year: info.year, info };
  }
  if (parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, opts);
    if (info) return { titles: info.names.filter(Boolean), year: info.year, info };
  }
  if (parsed.slug) return { titles: [parsed.slug.replace(/[-_]+/g, ' ')], year: undefined };
  return null;
}

// Slug legible de una URL de post de Blogspot: «/2022/12/kevin-sam-w-domu-1990.html»
// → «kevin sam w domu 1990».
function slugOfPostUrl(rawUrl) {
  const path = String(rawUrl).replace(/[?#].*$/, '').replace(/\.html?$/i, '');
  return (path.split('/').filter(Boolean).pop() || '').replace(/[-_]+/g, ' ').trim();
}

async function postFor(kind, rawId, opts) {
  const raw = String(rawId ?? '').trim();
  if (POST_URL.test(raw)) {
    const url = raw.split('#')[0];
    // La página del post responde 429 a IPs de centro de datos, así que se
    // busca el post en el feed por su slug y se usa el HTML que ya trae.
    const wanted = slugOfPostUrl(url);
    if (wanted) {
      for (const entry of await vestroiakrSearch(wanted, opts)) {
        if (String(entry.url).split('#')[0].replace(/\/$/, '') === url.replace(/\/$/, '')) {
          return { url, content: entry.content || '' };
        }
      }
    }
    return { url, content: '' };
  }
  const wanted = await wantedTitles(kind, raw, opts);
  if (!wanted || !wanted.titles.length) return null;
  const searchTitles = async (titles, year) => {
    for (const title of titles.slice(0, 3)) {
      const results = await vestroiakrSearch(title, opts);
      const best = pickVestroiakrPost(results, { title, year });
      if (best) return { url: best.url, content: best.content || '' };
    }
    return null;
  };
  const found = await searchTitles(wanted.titles, wanted.year);
  if (found) return found;
  // Los posts están en polaco («Kevin sam w domu») y Cinemeta solo da el
  // título internacional: si el post no nombra ese título, la prueba del
  // texto tampoco lo acepta. Reintento con el título polaco de TMDB/Nuvio
  // (titleLanguage pl-PL), que pasa a ser el título principal al puntuar.
  if (wanted.info) {
    const localized = await withLocalizedTitleInfo(wanted.info, kind, {
      ...opts,
      titleLanguage: 'pl-PL',
      deadlineAt: providerDeadlineAt(opts, DEFAULT_TIMEOUT),
    }).catch(() => null);
    if (localized && localized !== wanted.info) {
      const tried = new Set(wanted.titles.map((title) => normalizeName(title)));
      const fresh = (localized.names || []).filter((title) => !tried.has(normalizeName(title)));
      if (fresh.length) {
        return searchTitles(fresh, localized.year || wanted.year);
      }
    }
  }
  return null;
}

function buildStream(media, kind, season, episode) {
  const format = media.format || 'HLS';
  const stream = streamOf({
    site: 'vestroiakr',
    url: media.url,
    format,
    quality: media.quality || '',
    provider: media.label || '',
    language: 'pl',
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
  const post = await postFor(kind, rawId, opts);
  if (!post) {
    if (Array.isArray(trace)) trace.push('vestroiakr: sin entrada para ese título');
    return [];
  }
  const postUrl = post.url;
  if (Array.isArray(trace)) trace.push(`vestroiakr: post ${postUrl}`);
  let items = post.content ? parseVestroiakrPost(post.content) : [];
  if (!items.length) {
    // Respaldo: la página del post (Blogspot puede responder 429 aquí).
    const page = await fetchText(postUrl, { headers: { 'User-Agent': USER_AGENT }, timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace });
    if (!page) return [];
    items = parseVestroiakrPost(page.text);
  }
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
    if (!direct?.url) {
      // El extractor de host no deja traza propia: se anota aquí para que un
      // vacío se pueda explicar (cambió la página del host, bloqueo por IP…).
      if (Array.isArray(trace)) trace.push(`vestroiakr: ${item.label || 'host'} sin medio directo`);
      continue;
    }
    streams.push(buildStream({
      url: direct.url,
      format: direct.format || 'HLS',
      quality: direct.height ? `${direct.height}p` : '',
      label: direct.label || item.label,
    }, kind, season, episode));
  }
  return dedupeStreams(streams);
}
