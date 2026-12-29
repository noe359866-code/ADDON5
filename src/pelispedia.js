// PelisPedia (pelispedia.is) — WordPress/ToroFilm.
//
// Cadena pública: búsqueda /?s= → /pelicula/<slug>/ o /serie/<slug>/ →
// temporada por admin-ajax → /capitulo/<slug>/ → opciones trembed → iframe
// del reproductor → HLS/MP4. No se siguen enlaces de descarga ni se devuelve
// ningún iframe como stream. Las etiquetas de audio ambiguas (VOSE,
// «Lat / Cast / Sub»…) no se convierten en audio doblado.
//
// El HTML se parsea sin ejecutar JavaScript. Las URLs se limitan al origen del
// sitio para los wrappers y se pasan por la guarda SSRF del cliente HTTP.
import { extractHostStream } from './hostextract.js';
import { extractLatinoEmbeds, latinoDirectStream, latinoLanguage } from './latino-common.js';
import { embed69TasksFromHtml } from './flixlatam.js';
import { fetchEmbed69Page } from './embed69-page.js';
import { parsePrefixedId } from './genericids.js';
import { fetchText, postForm } from './http.js';
import {
  cappedTimeoutMs, leftMs, providerDeadlineAt, publicUrl,
} from './provider-common.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { titleSearchVariants } from './latino-common.js';

export const PELISPEDIA_DEFAULT_BASE = 'https://pelispedia.is';
export const PELISPEDIA_MOV_DEFAULT_BASE = 'https://pelispedia.mov';
const PELISPEDIA_HOSTS = new Set(['pelispedia.is', 'pelispedia.mov']);
const EMBED69_HOST_RE = /^(?:www\.)?(?:embed69\.(?:org|moe|com|net)|xupalace\.(?:org|com))$/i;
const MAX_OPTIONS = 6;
const MAX_STREAMS = 6;
const MAX_CANDIDATES = 4;
const MAX_SEARCHES = 5;
const MAX_SLUGS = 5;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };
const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'el', 'la', 'los', 'las', 'de', 'del', 'y', 'e',
  'un', 'una', 'ver', 'online', 'gratis', 'pelicula', 'serie', 'completa', 'completo',
  'temporada', 'capitulo', 'espanol', 'latino', 'castellano', 'hd', 'full', 'audio',
]);
const DOWNLOAD_RE = /(?:mediafire\.com|mega\.nz|1fichier\.com|uptobox\.com|gofile\.io|pixeldrain\.com|drive\.google\.com|dropbox\.com|trdownload|[\/](?:download|descarga)[\/])/i;
const AD_RE = /(?:google\.com\/recaptcha|googletagmanager|googlesyndication|doubleclick|facebook\.com|twitter\.com|x\.com|tiktok\.com)/i;

export function pelispediaBase(opts = {}) {
  const value = String(opts.pelispediaBase || opts.pelispediaBaseUrl || process.env.PELISPEDIA_BASE || PELISPEDIA_DEFAULT_BASE).replace(/\/+$/, '');
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || !publicUrl(url.href)) {
      return PELISPEDIA_DEFAULT_BASE;
    }
    return value;
  } catch {
    return PELISPEDIA_DEFAULT_BASE;
  }
}

/**
 * Bases que puede probar el proveedor. Sin configuración solo se prueba
 * `.mov`: `.is` responde 403 de WAF a IPs de centro de datos (sonda del
 * doctor) y quemaba peticiones en cada búsqueda. Una base concreta (o
 * PELISPEDIA_BASES) limita la resolución a las bases elegidas; una URL
 * `.is` pegada a mano sí se resuelve en su origen (ver resolvePelisPedia).
 */
export function pelispediaBases(opts = {}) {
  const configured = opts.pelispediaBases || process.env.PELISPEDIA_BASES;
  if (configured) {
    const values = Array.isArray(configured) ? configured : String(configured).split(',');
    const bases = values.map((value) => String(value || '').trim()).filter(Boolean)
      .map((value) => pelispediaBase({ ...opts, pelispediaBase: value }));
    return [...new Set(bases)];
  }
  const explicit = opts.pelispediaBase || opts.pelispediaBaseUrl || process.env.PELISPEDIA_BASE;
  if (explicit) return [pelispediaBase(opts)];
  const mov = opts.pelispediaMovBase || process.env.PELISPEDIA_MOV_BASE || PELISPEDIA_MOV_DEFAULT_BASE;
  return [pelispediaBase({ ...opts, pelispediaBase: mov })];
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/gi, '&')
    .replace(/&#x0*26;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\\\//g, '/');
}

function plain(value) {
  return decodeHtml(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function attr(tag, name) {
  const match = String(tag || '').match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function absoluteUrl(value, base) {
  const text = decodeHtml(value).trim();
  if (!text || /^(?:javascript|data|blob|file|magnet|skd):/i.test(text)) return null;
  try {
    const url = new URL(text.startsWith('//') ? `https:${text}` : text, String(base));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || !publicUrl(url.href)) return null;
    return url;
  } catch {
    return null;
  }
}

function sameSite(value, base) {
  try {
    const a = new URL(String(value));
    const b = new URL(String(base));
    const host = (url) => url.hostname.toLowerCase().replace(/^www\./, '');
    return host(a) === host(b) && /^https?:$/.test(a.protocol) && /^https?:$/.test(b.protocol);
  } catch {
    return false;
  }
}

function isDownloadUrl(value) {
  return DOWNLOAD_RE.test(String(value || ''));
}

function isAdUrl(value) {
  return AD_RE.test(String(value || ''));
}

function positiveNumber(value, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && (allowZero ? number >= 0 : number > 0) ? number : null;
}

function pathKind(pathname) {
  const path = String(pathname || '').replace(/\/+$/, '') || '/';
  let match = path.match(/^\/(pelicula|peliculas)\/([^/]+)\/?$/i);
  if (match) return { kind: 'movie', slug: match[2], section: match[1].toLowerCase() };
  match = path.match(/^\/capitulo\/([^/]+)\/?$/i);
  if (match) return { kind: 'series', slug: match[1], section: 'capitulo' };
  match = path.match(/^\/(serie|series|anime|animes)\/([^/]+)(?:\/temporada\/(\d+)\/capitulo\/(\d+))?\/?$/i);
  if (match) return {
    kind: 'series', slug: match[2], section: match[1].toLowerCase(),
    ...(match[3] ? { season: Number(match[3]), episode: Number(match[4]) } : {}),
  };
  return null;
}

function episodeNumbers(value) {
  const text = String(value || '');
  let match = text.match(/^#?s(\d{1,4})-e(\d{1,4})$/i);
  if (match) return { season: Number(match[1]), episode: Number(match[2]) };
  match = text.match(/^#?(\d{1,4})x(\d{1,4})$/i);
  if (match) return { season: Number(match[1]), episode: Number(match[2]) };
  match = text.match(/temporada[-_\/ ]+(\d+)[-_\/ ]+capitulo[-_\/ ]+(\d+)/i);
  if (match) return { season: Number(match[1]), episode: Number(match[2]) };
  match = text.match(/(\d+)\s*x\s*(\d+)/i);
  if (match) return { season: Number(match[1]), episode: Number(match[2]) };
  return null;
}

/** URL propia de `.is` o `.mov` → ficha o episodio exacto. */
export function parsePelisPediaUrl(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?pelispedia\.(?:is|mov)(?:[/?#]|$)/i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!PELISPEDIA_HOSTS.has(host)) return null;
  if (isDownloadUrl(url.href)) return null;
  const path = pathKind(url.pathname);
  if (!path || (type === 'series' ? path.kind !== 'series' : path.kind !== 'movie')) return null;
  const seasonQuery = positiveNumber(url.searchParams.get('season') ?? url.searchParams.get('s'), true);
  const episodeQuery = positiveNumber(url.searchParams.get('episode') ?? url.searchParams.get('e'));
  let season = path.season;
  let episode = path.episode;
  if (path.section === 'capitulo') {
    const numbers = episodeNumbers(url.pathname);
    if (numbers) ({ season, episode } = numbers);
  }
  if (path.kind === 'series') {
    const hashNumbers = episodeNumbers(url.hash);
    if (hashNumbers) ({ season, episode } = hashNumbers);
    if (season == null) season = seasonQuery;
    if (episode == null) episode = episodeQuery;
  } else if (episodeNumbers(url.hash)) return null;
  if (path.kind === 'series' && (season == null || episode == null)) return null;
  if (path.kind === 'movie' && (season != null || episode != null)) return null;
  return { slug: path.slug, kind: path.kind, season, episode, prefixed: false, url: url.href };
}

export function parsePelisPediaTarget(raw, type) {
  const value = String(raw || '').trim();
  if (/^(?:https?:\/\/|(?:www\.)?pelispedia\.(?:is|mov)(?:[/?#]|$))/i.test(value)) {
    return parsePelisPediaUrl(value, type);
  }
  return parsePrefixedId(value, type, 'pelispedia');
}

function cleanTitle(value) {
  let title = plain(value).replace(/^ver\s+/i, '');
  title = title
    .replace(/\s*[-|]\s*PELISPEDIA.*$/i, '')
    .replace(/\s+Temporadas?\s+Completas\b.*$/i, '')
    .replace(/\s+Temporada\s+\d+\b.*$/i, '')
    .replace(/\s+\d+x\d+\b.*$/i, '')
    .replace(/\s+(?:Serie|Pelicula|Película)\s+Completa\b.*$/i, '')
    .replace(/\s+en\s+(?:Español|Espanol|Latino|Castellano)\b.*$/i, '')
    .replace(/\s+Online\b.*$/i, '')
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/, '')
    .trim();
  return title;
}

function yearIn(value) {
  return String(value || '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
}

function yearFrom(value) {
  const text = String(value || '');
  // Cada fuente se prueba por separado: un <h1> sin año («El club de la
  // pelea») no debe tapar el «(1999)» del <title> ni el enlace /year/1999,
  // o la ficha queda sin año y la identidad no puede usarlo como evidencia.
  const sources = [
    text.match(/<span\b[^>]*class=["'][^"']*(?:year|date)[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '',
    text.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i)?.[1] || '',
    text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '',
    text.match(/href=["'][^"']*\/year\/(?:19|20)\d{2}["']/i)?.[0] || '',
    text.match(/\bAño\s*:?\s*(?:19|20)\d{2}/i)?.[0] || '',
  ];
  for (const source of sources) {
    const year = yearIn(source);
    if (year) return year;
  }
  return '';
}

function infoFromSlug(slug) {
  let raw = String(slug || '').split('/').filter(Boolean).pop() || '';
  raw = raw
    .replace(/-temporada[-_]\d+-capitulo[-_]\d+$/i, '')
    .replace(/-?\d+x\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  const match = raw.match(/^(.*?)[-_ ]((?:19|20)\d{2})$/);
  const title = cleanTitle(match ? match[1] : raw);
  return { names: title ? [title] : [], ...(match ? { year: Number(match[2]) } : {}) };
}

function pageIdentity(html, kind = 'movie') {
  const source = String(html || '');
  const heading = source.match(/<h[12]\b[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h[12]>/i)?.[1]
    || source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
    || source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  const mainArticle = source.match(/<article\b[^>]*class=["'][^"']*\bsingle\b[^"']*["'][^>]*>([\s\S]*?)<\/article>/i)?.[1]
    || source.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || '';
  const pageTitle = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  const year = yearIn(heading)
    || yearFrom(kind === 'series-page' ? mainArticle : (mainArticle || source))
    || yearIn(pageTitle);
  return { title: cleanTitle(heading), year };
}

function titleWords(value) {
  return normalizeName(cleanTitle(value)).split(' ').filter((word) => word
    && !STOPWORDS.has(word) && !/^(?:19|20)\d{2}$/.test(word));
}

export function pelispediaTitleScore(candidate, wanted) {
  const a = cleanTitle(candidate);
  const b = cleanTitle(wanted);
  if (!a || !b) return 0;
  if (normalizeName(a) === normalizeName(b)) return 1;
  const aa = titleWords(a);
  const bb = titleWords(b);
  if (!aa.length || !bb.length) return 0;
  const hits = bb.filter((word) => aa.includes(word)).length;
  const coverage = hits / bb.length;
  const precision = hits / aa.length;
  return Math.min(coverage, precision);
}

function yearsCompatible(candidateYear, infoYear, kind) {
  if (!infoYear || !candidateYear) return true;
  const candidate = Number(candidateYear);
  const wanted = Number(infoYear);
  if (!Number.isFinite(candidate) || !Number.isFinite(wanted)) return false;
  if (kind === 'movie') return Math.abs(candidate - wanted) <= 1;
  return candidate >= wanted - 1 && candidate <= new Date().getFullYear() + 1;
}

function tmdbIdOf(value) {
  const html = String(value || '');
  return html.match(/\bdata-(?:tmdb|moviedb)(?:-id)?=["'](\d+)["']/i)?.[1]
    || html.match(/["']tmdb_id["']\s*:\s*["']?(\d+)/i)?.[1] || '';
}

/** Coincidencia conservadora de título, tipo y año. */
export function pelispediaIdentityOkay(candidate, info, kind = 'movie') {
  if (!candidate?.title || !info?.names?.length) return false;
  const best = Math.max(0, ...info.names.map((name) => pelispediaTitleScore(candidate.title, name)));
  if (best < 0.75) {
    // Localizaciones distintas del mismo título («El club de la lucha» frente
    // a «Fight Club») comparten palabra distintiva pero no llegan a 0.75: con
    // el año exacto y la mitad de las palabras coincidentes se acepta.
    const exactYear = info.year && candidate.year && Number(info.year) === Number(candidate.year);
    if (!(best >= 0.5 && exactYear)) {
      // El slug de la ficha es el del título primario («/serie/game-of-thrones»)
      // aunque el titular visible esté localizado («Juego de tronos»): con el
      // año exacto, esa coincidencia identifica la obra sin nombres locales.
      const slug = candidateSlug(candidate.url || candidate.sourceUrl);
      const slugHit = Boolean(exactYear && slug && info.names.some((name) => {
        const wanted = slugify(name).toLowerCase();
        return wanted && (slug === wanted || slug === `${wanted}-${info.year}`);
      }));
      if (!slugHit) return false;
    }
  }
  if (!yearsCompatible(candidate.year, info.year, kind)) return false;
  // Sin año no se puede distinguir una película homónima. Para la ficha de
  // serie se hereda el año del episodio; para una película se exige evidencia.
  if (kind !== 'series-page' && info?.year && !candidate?.year) {
    const candidateTmdb = tmdbIdOf(candidate.html || '');
    if (!candidateTmdb || !info.tmdbId || String(candidateTmdb) !== String(info.tmdbId)) return false;
  }
  return true;
}

/** Solo audio español explícito; SUB/VOSE y etiquetas mixtas quedan fuera. */
export function pelispediaLanguage(raw) {
  const text = normalizeName(raw);
  if (!text) return null;
  const latino = /\b(?:lat|latino|latam|mx|mex|col)\b/.test(text);
  const castellano = /\b(?:cast|castellano)\b/.test(text);
  const espanol = /\b(?:esp|espanol|spanish)\b/.test(text);
  if (/\b(?:vose|sub|subtitulado|subtitles)\b/.test(text) || (latino && castellano)) return null;
  if (latino) return 'Latino';
  if (castellano) return 'Castellano';
  if (espanol) return 'Castellano';
  return null;
}

function validTrembedUrl(value, base) {
  const url = absoluteUrl(value, base);
  if (!url || !sameSite(url.href, base) || isDownloadUrl(url.href) || isAdUrl(url.href)) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  const trembed = url.searchParams.get('trembed') || '';
  const trid = url.searchParams.get('trid') || '';
  const trtype = url.searchParams.get('trtype') || '';
  if (!/^\d+$/.test(trembed) || !/^\d+$/.test(trid) || (trtype && !/^[12]$/.test(trtype))) return null;
  url.hash = '';
  return { url: url.href, trembed, trid, trtype };
}

function optionLabels(html) {
  const labels = new Map();
  for (const match of String(html || '').matchAll(/<a\b[^>]*>/gi)) {
    const href = attr(match[0], 'href');
    const id = href.match(/^#options-(\d+)$/i)?.[1];
    if (id) labels.set(id, plain(match[0].replace(/<a\b[^>]*>/i, '').replace(/<\/a>/gi, '')) || plain(match[0]));
  }
  // El texto está entre las etiquetas; el match anterior sólo ve la apertura.
  for (const match of String(html || '').matchAll(/<a\b[^>]*href=["']#options-(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    labels.set(match[1], plain(match[2]));
  }
  return labels;
}

/** Opciones reales del reproductor; data-src prevalece sobre el placeholder. */
export function parsePelisPediaOptions(html, base = PELISPEDIA_DEFAULT_BASE) {
  const source = String(html || '');
  const labels = optionLabels(source);
  const starts = [...source.matchAll(/<(?:div|section)\b[^>]*\bid=["']options-(\d+)["'][^>]*>/gi)];
  const options = [];
  const seen = new Set();
  const add = (id, iframe, block) => {
    const attrs = [...iframe.matchAll(/\b(data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)]
      .map((match) => ({ name: match[1].toLowerCase(), value: match[2] || match[3] || match[4] || '' }))
      .sort((a, b) => Number(b.name === 'data-src') - Number(a.name === 'data-src'));
    let selected = null;
    for (const item of attrs) {
      selected = validTrembedUrl(item.value, base);
      if (selected) break;
    }
    if (!selected || seen.has(selected.url)) return;
    const declared = attr(iframe, 'data-lang') || attr(iframe, 'data-language') || attr(iframe, 'data-idioma');
    const server = plain(block.match(/<span\b[^>]*class=["'][^"']*server[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const label = labels.get(id) || server || declared;
    const lang = pelispediaLanguage(declared) || pelispediaLanguage(label);
    seen.add(selected.url);
    options.push({ id, option: id, url: selected.url, label, lang, ...selected });
  };
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const block = source.slice(start.index, starts[i + 1]?.index ?? source.length);
    for (const iframe of block.matchAll(/<iframe\b[^>]*>/gi)) add(start[1], iframe[0], block);
  }
  if (!starts.length) {
    for (const iframe of source.matchAll(/<iframe\b[^>]*>/gi)) {
      const selected = validTrembedUrl(attr(iframe[0], 'data-src') || attr(iframe[0], 'src'), base);
      if (selected) add(selected.trembed, iframe[0], source.slice(Math.max(0, iframe.index - 500), iframe.index + iframe[0].length + 500));
    }
  }
  return options;
}

function languageMarkers(html) {
  const source = String(html || '');
  const markers = [];
  for (const match of source.matchAll(/\bdata-(?:lang|language|idioma)\s*=\s*["']([^"']+)["']/gi)) {
    markers.push({ index: match.index, value: match[1] });
  }
  for (const match of source.matchAll(/embed69\.(?:org|moe|com|net)\/static\/lang\/(LAT|ESP|SUB)(?:\.png)?/gi)) {
    markers.push({ index: match.index, value: match[1] });
  }
  return markers.sort((a, b) => a.index - b.index);
}

function markerLanguage(value) {
  const text = String(value || '');
  if (/\b(?:sub|vose|subtitulado)\b/i.test(text) && !/dual|latino|castellano|espanol/i.test(text)) return null;
  return pelispediaLanguage(text);
}

function pageLanguage(html) {
  const markers = languageMarkers(html);
  const languages = new Set(markers.map((marker) => markerLanguage(marker.value)).filter(Boolean));
  if (languages.size === 1 && !markers.some((marker) => /\b(?:sub|vose)\b/i.test(marker.value))) return [...languages][0];
  return null;
}

function languageNear(html, index) {
  const source = String(html || '');
  const start = Math.max(0, index - 2500);
  const context = source.slice(start, index + 500);
  const markers = languageMarkers(context);
  if (markers.length) return markerLanguage(markers.at(-1).value);
  return pageLanguage(source);
}

function isEmbed69Container(url) {
  return EMBED69_HOST_RE.test(url.hostname) || /\/vidurl\//i.test(url.pathname) || /embed\.php/i.test(url.pathname);
}

/** iframes Embed69 de una ficha; el idioma debe estar declarado cerca o en la página. */
function parsePelisPediaEmbedFrames(html, base) {
  const source = String(html || '');
  const out = [];
  const seen = new Set();
  for (const match of source.matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    const url = absoluteUrl(attr(tag, 'data-src') || attr(tag, 'src'), base);
    if (!url || !isEmbed69Container(url) || isDownloadUrl(url.href) || isAdUrl(url.href) || seen.has(url.href)) continue;
    const lang = languageNear(source, match.index);
    // En la plantilla nueva el iframe `/vidurl/` del propio sitio no declara
    // idioma cerca: el idioma vive dentro de esa página (payload LAT/SUB),
    // así que se acepta sin etiqueta y lo pone el extractor Embed69. Los
    // marcos de terceros sí siguen exigiendo idioma declarado.
    if (!lang && !sameSite(url.href, base)) continue;
    seen.add(url.href);
    out.push({ id: 'embed69', option: 'embed69', url: url.href, label: 'Embed69', lang });
  }
  return out;
}

/** Payload dataLink/go_to_player ya soportado por el extractor Embed69. */
function parsePelisPediaInlineEmbeds(html, base, deadlineAt) {
  let tasks;
  try { tasks = embed69TasksFromHtml(html, base, deadlineAt); } catch { return []; }
  return (Array.isArray(tasks) ? tasks : []).map((task) => ({
    id: 'embed69-inline', option: 'embed69', url: task.url, label: task.server || 'Embed69',
    lang: latinoLanguage(task.lang),
  })).filter((option) => option.url && option.lang);
}

function allPelisPediaOptions(html, base, deadlineAt) {
  const options = [
    ...parsePelisPediaOptions(html, base),
    ...parsePelisPediaEmbedFrames(html, base),
    ...parsePelisPediaInlineEmbeds(html, base, deadlineAt),
  ];
  const seen = new Set();
  return options.filter((option) => {
    if (!option?.url || (!option.lang && option.id !== 'embed69') || seen.has(option.url)) return false;
    seen.add(option.url);
    return true;
  });
}



/** Tarjetas de búsqueda; sólo fichas de la sección pedida, nunca episodios. */
export function parsePelisPediaSearch(html, base = PELISPEDIA_DEFAULT_BASE, kind = 'movie') {
  const source = String(html || '');
  const out = [];
  const byUrl = new Map();
  const sections = kind === 'series' ? ['serie', 'series', 'anime', 'animes'] : ['pelicula', 'peliculas'];
  // Ancla-céntrico: la plantilla nueva usa <div class="movie-card"> sin
  // <article>/<li> envolventes, así que trocear por bloques perdía las
  // tarjetas reales (y solo quedaban anclas sueltas de menús, con el <h1>
  // de la página como título y el año del pie ©). El contexto de cada
  // ancla se acota entre el ancla anterior y la siguiente: nada de la
  // tarjeta vecina ni del pie entra en título/año.
  const anchors = [...source.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)];
  // Misma ficha enlazada desde menú y tarjeta: manda la fuente más fiable
  // (encabezado propio > alt del póster > encabezado vecino > texto > slug).
  const rankOf = (title, rank) => (/[a-z]/i.test(title) && !/^\d{4}$/.test(title) ? rank : 0);
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    const href = absoluteUrl(attr(anchor[0], 'href'), base);
    if (!href || !sameSite(href.href, base)) continue;
    const path = pathKind(href.pathname);
    if (!path || path.kind !== kind || !sections.includes(path.section) || path.section === 'capitulo') continue;
    const prevEnd = i > 0 ? anchors[i - 1].index + anchors[i - 1][0].length : 0;
    const nextStart = i < anchors.length - 1 ? anchors[i + 1].index : source.length;
    const winStart = Math.max(prevEnd, anchor.index - 600);
    const winEnd = Math.min(nextStart, anchor.index + anchor[0].length + 600);
    const context = source.slice(winStart, winEnd);
    const innerHeading = anchor[0].match(/<h[1-3]\b[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1]
      || anchor[0].match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1] || '';
    const anchorImgAlt = anchor[0].match(/<img\b[^>]*\balt=["']([^"']+)["']/i)?.[1] || '';
    const windowHeading = context.match(/<h[1-3]\b[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1]
      || context.match(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/i)?.[1] || '';
    const anchorText = anchor[0].replace(/<a\b[^>]*>/i, '').replace(/<\/a>/gi, '');
    const titleRank = innerHeading ? 4 : anchorImgAlt ? 3 : windowHeading ? 2 : anchorText ? 1 : 0;
    const title = cleanTitle(innerHeading || anchorImgAlt || windowHeading || anchorText
      || href.pathname.split('/').filter(Boolean).at(-1)?.replace(/-/g, ' '));
    if (!title) continue;
    const year = yearFrom(anchor[0]) || yearIn(anchor[0]) || yearFrom(context) || yearIn(href.pathname);
    const card = { url: href.href, title, year, tmdbId: tmdbIdOf(context), html: context };
    const previous = byUrl.get(href.href);
    const rank = rankOf(title, titleRank);
    if (!previous || rank > (previous._rank || 0) || (rank === previous._rank && title.length > previous.title.length)) {
      byUrl.set(href.href, { ...(previous ? { ...card, year: card.year || previous.year } : card), _rank: rank });
    }
    if (byUrl.size >= 20 && !previous) break;
  }
  for (const { _rank, ...card } of byUrl.values()) {
    out.push(card);
    if (out.length >= 20) break;
  }
  return out;
}

/** Selectores de temporada del tema, con data-season/data-post en li o a. */
export function parsePelisPediaSeasons(html) {
  const source = String(html || '');
  const blocks = [...source.matchAll(/<li\b[^>]*class=["'][^"']*\bsel-temp\b[^"']*["'][^>]*>[\s\S]*?<\/li>/gi)].map((match) => match[0]);
  const containers = blocks.length ? blocks : [source];
  const out = [];
  const seen = new Set();
  for (const container of containers) {
    const start = container.match(/<li\b[^>]*>/i)?.[0] || '';
    const tags = [start, ...[...container.matchAll(/<a\b[^>]*>/gi)].map((match) => match[0])];
    for (const tag of tags) {
      const season = positiveNumber(attr(tag, 'data-season') || attr(start, 'data-season'), true);
      const post = attr(tag, 'data-post') || attr(start, 'data-post');
      if (season == null || !/^\d+$/.test(post)) continue;
      const key = `${season}:${post}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ season, post });
    }
  }
  return out;
}

/** Episodios estáticos (/capitulo/) y enlaces `.mov` `/serie|anime/#s1-e7`. */
export function parsePelisPediaEpisodes(html, base = PELISPEDIA_DEFAULT_BASE) {
  const source = String(html || '');
  const articles = [...source.matchAll(/<article\b[^>]*class=["'][^"']*\bepisodes\b[^"']*["'][^>]*>[\s\S]*?<\/article>/gi)].map((match) => match[0]);
  const blocks = articles.length ? articles : [source];
  const out = [];
  const seen = new Set();
  for (const block of blocks) {
    for (const anchor of block.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)) {
      const href = absoluteUrl(attr(anchor[0], 'href'), base);
      if (!href || !sameSite(href.href, base) || seen.has(href.href)) continue;
      const path = pathKind(href.pathname);
      const chapter = /\/capitulo\//i.test(href.pathname);
      const fromHash = !chapter && path?.kind === 'series' ? episodeNumbers(href.hash) : null;
      if (!chapter && !fromHash) continue;
      const label = plain(block.match(/<span\b[^>]*class=["'][^"']*num-epi[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
      const fromLabel = episodeNumbers(label);
      const fromUrl = chapter ? episodeNumbers(href.pathname) : fromHash;
      if (fromLabel && fromUrl && (fromLabel.season !== fromUrl.season || fromLabel.episode !== fromUrl.episode)) continue;
      const numbers = fromLabel || fromUrl;
      if (!numbers) continue;
      const title = cleanTitle(block.match(/<h[1-3]\b[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1]
        || anchor[0].replace(/<a\b[^>]*>/i, '').replace(/<\/a>/gi, '') || href.pathname);
      seen.add(href.href);
      out.push({ url: href.href, title, season: numbers.season, episode: numbers.episode, html: block });
    }
  }
  return out;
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

function candidateSlug(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).pathname.split('/').filter(Boolean).pop()?.toLowerCase() || '';
  } catch {
    return raw.split(/[?#]/)[0].split('/').filter(Boolean).pop()?.toLowerCase() || '';
  }
}

function slugify(value) {
  return normalizeName(value).replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function detailUrl(base, slug, kind) {
  return `${base}/${kind === 'series' ? 'serie' : 'pelicula'}/${slugify(slug)}/`;
}

async function requestPage(url, scoped, referer) {
  if (leftMs(scoped.deadlineAt) <= 0) return null;
  return fetchText(url, {
    referer,
    timeoutMs: cappedTimeoutMs(scoped.pelispediaTimeoutMs || 3500, scoped.deadlineAt),
    fetchImpl: scoped.fetchImpl,
    signal: scoped.signal,
    trace: scoped.trace,
  });
}

async function requestSitePage(url, scoped, referer) {
  const page = await requestPage(url, scoped, referer);
  if (!page || !sameSite(page.url || url, pelispediaBase(scoped))) return null;
  return page;
}

async function loadDetail(candidate, info, kind, scoped) {
  const base = pelispediaBase(scoped);
  if (!candidate?.url || !sameSite(candidate.url, base) || leftMs(scoped.deadlineAt) <= 0) return null;
  const page = await requestSitePage(candidate.url, scoped, `${base}/`);
  if (!page) return null;
  const identity = pageIdentity(page.text, kind === 'series' ? 'series-page' : kind);
  const checked = {
    ...candidate,
    title: identity.title,
    year: identity.year || candidate.year || '',
  };
  if (!candidate.explicit && !pelispediaIdentityOkay(checked, info, kind === 'series' ? 'series-page' : kind)) return null;
  const options = allPelisPediaOptions(page.text, base, scoped.deadlineAt);
  if (kind === 'movie' && !options.length) return null;
  const seasons = parsePelisPediaSeasons(page.text);
  const episodes = parsePelisPediaEpisodes(page.text, base);
  const postId = page.text.match(/\bpostid-(\d+)\b/i)?.[1] || '';
  const hasEpisodeHash = /#s\d+-e\d+/i.test(`${page.text} ${candidate.sourceUrl || ''}`);
  if (kind === 'series' && !seasons.length && !episodes.length && !postId && !hasEpisodeHash) return null;
  return {
    page, pageUrl: page.url, sourceUrl: candidate.sourceUrl || page.url,
    identity: { title: checked.title, year: checked.year },
    options, seasons, episodes, postId,
  };
}

function candidateScore(candidate, info) {
  return Math.max(0, ...info.names.map((name) => pelispediaTitleScore(candidate.title, name)));
}

async function findDetail(info, kind, parsed, scoped, seen) {
  const base = pelispediaBase(scoped);
  const tryCandidate = async (candidate) => {
    if (!candidate?.url || seen.has(candidate.url) || leftMs(scoped.deadlineAt) <= 0) return null;
    seen.add(candidate.url);
    return loadDetail(candidate, info, kind, scoped);
  };

  // Un slug/URL propio se prueba primero, sin convertirlo en una búsqueda.
  if (parsed.slug || parsed.url) {
    let url = parsed.url || detailUrl(base, parsed.slug, kind);
    try {
      const parsedUrl = new URL(url);
      parsedUrl.search = '';
      parsedUrl.hash = '';
      url = parsedUrl.href;
    } catch { /* loadDetail lo rechaza */ }
    const direct = await tryCandidate({
      url, sourceUrl: parsed.url || url, explicit: Boolean(parsed.url),
      title: info.names[0] || '', year: info.year || infoFromSlug(parsed.slug || '').year || '',
    });
    if (direct) return direct;
  }

  const queries = titleSearchVariants(uniqueNames(info.names)).slice(0, MAX_SEARCHES);
  for (const query of queries) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    // La plantilla nueva (.mov) busca en `/search?s=` (la raíz `/?s=` devuelve
    // la home); la clásica (.is) sigue en `/?s=`. Se prueba la nueva primero
    // y se cae a la clásica cuando no devuelve tarjetas.
    const searchUrls = [
      `${base}/search?s=${encodeURIComponent(query)}`,
      `${base}/?s=${encodeURIComponent(query)}`,
    ];
    for (const searchUrl of searchUrls) {
      if (leftMs(scoped.deadlineAt) <= 0) break;
      const search = await requestSitePage(searchUrl, scoped, `${base}/`);
      if (!search) continue;
      const cards = parsePelisPediaSearch(search.text, base, kind)
        .map((card) => ({
          ...card,
          score: candidateScore(card, info),
          exactYear: Boolean(info.year && card.year && Number(info.year) === Number(card.year)),
        }))
        // Una tarjeta localizada («Juego de tronos») puede puntuar 0 contra
        // los nombres primarios: con el año exacto se prueba igual y la
        // identidad decide (slug + año). El resto se descarta sin coste.
        .filter((card) => card.score >= 0.35 || card.exactYear)
        .sort((a, b) => (b.score + (b.exactYear ? 0.4 : 0)) - (a.score + (a.exactYear ? 0.4 : 0)))
        .slice(0, MAX_CANDIDATES);
      for (const card of cards) {
        const detail = await tryCandidate(card);
        if (detail) return detail;
      }
      if (cards.length) break;
    }
  }

  // Respaldo acotado para buscadores que no devuelven el slug esperado.
  let probes = 0;
  for (const name of uniqueNames(info.names).slice(0, 3)) {
    const slug = slugify(name);
    if (!slug) continue;
    const variants = info.year && !slug.endsWith(`-${info.year}`) ? [slug, `${slug}-${info.year}`] : [slug];
    for (const variant of variants) {
      if (probes >= MAX_SLUGS || leftMs(scoped.deadlineAt) <= 0) break;
      probes += 1;
      const detail = await tryCandidate({ url: detailUrl(base, variant, kind), title: name, year: info.year || '' });
      if (detail) return detail;
    }
    if (probes >= MAX_SLUGS || leftMs(scoped.deadlineAt) <= 0) break;
  }
  return null;
}

async function loadEpisodePage(url, series, info, parsed, scoped) {
  const base = pelispediaBase(scoped);
  if (!url || !sameSite(url, base) || leftMs(scoped.deadlineAt) <= 0) return null;
  const page = await requestSitePage(url, scoped, series?.pageUrl || `${base}/`);
  if (!page) return null;
  const identity = pageIdentity(page.text, 'series');
  const label = plain(page.text.match(/<span\b[^>]*class=["'][^"']*num-epi[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
  const heading = page.text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '';
  let pageNumbers = null;
  try {
    const pageUrl = new URL(page.url);
    pageNumbers = episodeNumbers(pageUrl.hash) || episodeNumbers(pageUrl.pathname);
  } catch { /* loadEpisodePage ya validó la URL */ }
  const numbers = episodeNumbers(label) || episodeNumbers(heading) || pageNumbers;
  if (numbers && (numbers.season !== Number(parsed.season) || numbers.episode !== Number(parsed.episode))) return null;
  const checked = {
    title: identity.title,
    year: identity.year || series?.identity?.year || info.year || '',
  };
  const explicit = Boolean(parsed.url && sameSite(parsed.url, base));
  if (!explicit && !pelispediaIdentityOkay(checked, info, 'series')) return null;
  const options = allPelisPediaOptions(page.text, base, scoped.deadlineAt);
  if (!options.length) return null;
  return { page, pageUrl: page.url, identity: checked, options };
}

async function episodeDetail(series, info, parsed, scoped) {
  const base = pelispediaBase(scoped);
  const season = Number(parsed.season);
  const episode = Number(parsed.episode);
  let ajaxEpisodes = [];
  const selectedSeason = series.seasons.find((item) => item.season === season);
  let post = selectedSeason?.post || '';
  if (!post && !series.seasons.length && season === 1) {
    // ToroFilm permite fichas de una sola temporada sin selector; postid es el
    // único respaldo que no inventa una temporada inexistente.
    post = series.postId || '';
  }
  if (post && leftMs(scoped.deadlineAt) > 0) {
    const ajax = await postForm(`${base}/wp-admin/admin-ajax.php`, new URLSearchParams({
      action: 'action_select_season', post, season: String(season),
    }).toString(), {
      referer: series.pageUrl,
      headers: {
        Accept: 'text/html, */*; q=0.01',
        Origin: new URL(base).origin,
        'X-Requested-With': 'XMLHttpRequest',
      },
      timeoutMs: cappedTimeoutMs(scoped.pelispediaTimeoutMs || 3500, scoped.deadlineAt),
      fetchImpl: scoped.fetchImpl,
      signal: scoped.signal,
    }).catch(() => null);
    if (ajax && sameSite(ajax.url || `${base}/wp-admin/admin-ajax.php`, base)) {
      ajaxEpisodes = parsePelisPediaEpisodes(ajax.text, base);
    }
  }
  const exact = [...ajaxEpisodes, ...series.episodes]
    .find((item) => item.season === season && item.episode === episode);
  if (exact) return loadEpisodePage(exact.url, series, info, parsed, scoped);
  // En `.mov`, la propia ficha puede llevar el episodio en el hash y no tener
  // una lista de episodios separada. Se usa sólo si el hash coincide exacto.
  const sourceUrl = series.sourceUrl || parsed.url;
  if (sourceUrl && sameSite(sourceUrl, base)) {
    try {
      const source = new URL(sourceUrl);
      const numbers = episodeNumbers(source.hash) || episodeNumbers(source.pathname);
      if (numbers?.season === season && numbers?.episode === episode) {
        return loadEpisodePage(sourceUrl, series, info, parsed, scoped);
      }
    } catch { /* URL inválida */ }
  }
  return null;
}

function playerFrames(html, base) {
  const frames = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    const attrs = [...tag.matchAll(/\b(data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)]
      .map((item) => ({ name: item[1].toLowerCase(), value: item[2] || item[3] || item[4] || '' }))
      .sort((a, b) => Number(b.name === 'data-src') - Number(a.name === 'data-src'));
    for (const item of attrs) {
      const url = absoluteUrl(item.value, base);
      if (!url || seen.has(url.href) || isDownloadUrl(url.href) || isAdUrl(url.href)) continue;
      seen.add(url.href);
      frames.push(url.href);
      break;
    }
    if (frames.length >= 3) break;
  }
  return frames;
}

function directMediaFromHtml(html, pageUrl) {
  const source = decodeHtml(html);
  const out = [];
  const seen = new Set();
  const patterns = [
    /\bfile\s*:\s*(["'])((?:https?:)?\/\/[^"']+)\1/gi,
    /\bhls\s*[:=]\s*(["'])((?:https?:)?\/\/[^"']+)\1/gi,
    /<source\b[^>]*\bsrc\s*=\s*(["'])((?:https?:)?\/\/[^"']+)\1[^>]*>/gi,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const url = absoluteUrl(match[2], pageUrl);
      if (!url || seen.has(url.href) || isDownloadUrl(url.href) || isAdUrl(url.href)) continue;
      if (/\b(?:trailer|preview|sample|teaser|advertisement)\b/i.test(url.href)) continue;
      const format = url.pathname.match(/\.m3u8?$/i) ? 'HLS' : url.pathname.match(/\.mp4$/i) ? 'MP4' : '';
      if (!format) continue;
      seen.add(url.href);
      out.push({ url: url.href, format, label: 'PelisPedia', referer: pageUrl });
      if (out.length >= 4) return out;
    }
  }
  return out;
}

function streamFor(option, result, target, parsed) {
  if (!result?.url || isDownloadUrl(result.url) || isAdUrl(result.url)) return null;
  const stream = latinoDirectStream({
    brand: 'PelisPedia', lang: option.lang, extracted: result,
    kind: parsed.kind, season: parsed.season, episode: parsed.episode, allowVimeos: true,
  });
  if (stream?.behaviorHints?.proxyHeaders?.request) {
    const headers = stream.behaviorHints.proxyHeaders.request;
    if (!headers['Accept-Language']) headers['Accept-Language'] = 'es-ES,es;q=0.9,en;q=0.5';
  }
  return stream;
}

async function resolvePlayerUrl(rawUrl, referer, option, target, parsed, scoped, depth = 0) {
  if (depth > 2 || leftMs(scoped.deadlineAt) <= 0) return [];
  const base = pelispediaBase(scoped);
  const url = absoluteUrl(rawUrl, referer || target.pageUrl);
  if (!url || isDownloadUrl(url.href) || isAdUrl(url.href)) return [];
  const extractionOpts = {
    ...scoped,
    allowVimeosGuard: true,
    hostTimeoutMs: cappedTimeoutMs(scoped.pelispediaHostTimeoutMs || 3000, scoped.deadlineAt),
    hlsMasterTimeoutMs: cappedTimeoutMs(scoped.pelispediaHlsTimeoutMs || 3000, scoped.deadlineAt),
  };

  if (sameSite(url.href, base)) {
    if (validTrembedUrl(url.href, base)) {
      const wrapper = await requestSitePage(url.href, scoped, referer || target.pageUrl);
      if (!wrapper) return [];
      const streams = [];
      for (const frame of playerFrames(wrapper.text, wrapper.url)) {
        streams.push(...await resolvePlayerUrl(frame, wrapper.url, option, target, parsed, scoped, depth + 1));
      }
      if (!streams.length) {
        for (const media of directMediaFromHtml(wrapper.text, wrapper.url)) {
          const stream = streamFor(option, media, target, parsed);
          if (stream) streams.push(stream);
        }
      }
      return streams;
    }
    // `/vidurl/` y embed.php son contenedores, no fichas arbitrarias del sitio.
    if (!isEmbed69Container(url)) return [];
  }

  if (isEmbed69Container(url)) {
    const player = await fetchEmbed69Page(url.href, {
      referer: referer || target.pageUrl,
      timeoutMs: cappedTimeoutMs(scoped.pelispediaTimeoutMs || 5000, scoped.deadlineAt),
      fetchImpl: scoped.fetchImpl,
      signal: scoped.signal,
    }).catch(() => null);
    if (player?.ok && player.text) {
      const wanted = latinoLanguage(option.lang);
      const tasks = embed69TasksFromHtml(player.text, player.url || url.href, scoped.deadlineAt)
        .filter((task) => !wanted || latinoLanguage(task.lang) === wanted)
        .map((task) => ({ url: task.url, lang: task.lang, server: task.server }));
      const streams = await extractLatinoEmbeds(tasks, {
        brand: 'PelisPedia', kind: parsed.kind, season: parsed.season, episode: parsed.episode,
        referer: player.url || url.href, opts: extractionOpts, allowVimeos: true,
      });
      if (streams.length) return streams;
    }
  }

  // Los hosts conocidos se resuelven con sus extractores; si no hay medio,
  // se revisa sólo el HTML del iframe y sus iframes hijos, nunca enlaces.
  const extracted = await extractHostStream(url.href, referer || target.pageUrl, extractionOpts).catch(() => null);
  if (extracted?.url) {
    const stream = streamFor(option, extracted, target, parsed);
    if (stream) return [stream];
  }
  if (/\.(?:m3u8?|mp4)(?:[?#]|$)/i.test(url.pathname)) return [];
  const page = await requestPage(url.href, scoped, referer || target.pageUrl);
  if (!page) return [];
  const streams = [];
  for (const frame of playerFrames(page.text, page.url)) {
    streams.push(...await resolvePlayerUrl(frame, page.url, option, target, parsed, scoped, depth + 1));
  }
  if (!streams.length) {
    for (const media of directMediaFromHtml(page.text, page.url)) {
      const stream = streamFor(option, media, target, parsed);
      if (stream) streams.push(stream);
    }
  }
  return streams;
}

async function extractOptions(target, parsed, scoped) {
  const options = (target.options || allPelisPediaOptions(target.page.text, pelispediaBase(scoped), scoped.deadlineAt))
    .filter((option) => option.lang || option.id === 'embed69')
    .sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3))
    .slice(0, MAX_OPTIONS);
  if (!options.length || leftMs(scoped.deadlineAt) <= 0) return [];
  const streams = [];
  const seen = new Set();
  for (let i = 0; i < options.length; i += 2) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const batch = await Promise.all(options.slice(i, i + 2).map(async (option) => (
      resolvePlayerUrl(option.url, target.pageUrl, option, target, parsed, scoped).catch(() => [])
    )));
    for (const found of batch) {
      for (const stream of found) {
        if (!stream?.url || seen.has(stream.url) || streams.length >= MAX_STREAMS) continue;
        seen.add(stream.url);
        streams.push(stream);
      }
    }
  }
  return streams;
}

/**
 * Título/año para buscar, una sola vez por resolución (no por base): primero
 * Cinemeta/TMDb; el fallback localizado de Nuvio es lento y solo se pide si
 * el primario no dio ningún nombre. Antes se pedía siempre con
 * `nuvioFallback: true` dentro de cada base y consumía el presupuesto del
 * proveedor antes de llegar al sitio (visto en el doctor 2026-12-28).
 */
async function pelispediaTitleInfo(parsed, kind, scoped, localized = false) {
  let info = parsed.slug ? infoFromSlug(parsed.slug) : null;
  const primary = parsed.imdbId
    ? () => getTitleInfo(parsed.imdbId, kind, scoped)
    : parsed.tmdbId ? () => getTitleInfoByTmdb(parsed.tmdbId, kind, scoped) : null;
  if (!primary) return info;
  if (localized) {
    // Solo tras un fallo de búsqueda: nombres localizados (Nuvio) para que
    // las tarjetas en español superen la identidad sin pagar el coste en
    // el camino feliz (antes se pedía siempre y quemaba el presupuesto).
    const fetched = await (parsed.imdbId
      ? getTitleInfo(parsed.imdbId, kind, { ...scoped, nuvioFallback: true })
      : getTitleInfoByTmdb(parsed.tmdbId, kind, { ...scoped, nuvioFallback: true })).catch(() => null);
    if (!fetched) return info;
    return {
      ...(info || {}), ...fetched,
      names: uniqueNames([...(info?.names || []), ...(fetched.names || [])]),
      year: fetched.year || info?.year,
    };
  }
  let fetched = await primary().catch(() => null);
  if (!fetched?.names?.length && leftMs(scoped.deadlineAt) > 0) {
    fetched = await (parsed.imdbId
      ? getTitleInfo(parsed.imdbId, kind, { ...scoped, nuvioFallback: true })
      : getTitleInfoByTmdb(parsed.tmdbId, kind, { ...scoped, nuvioFallback: true })).catch(() => null);
  }
  if (!fetched) return info;
  return {
    ...(info || {}), ...fetched,
    names: uniqueNames([...(info?.names || []), ...(fetched.names || [])]),
    year: fetched.year || info?.year,
  };
}

/** Resuelve una base concreta de PelisPedia y entrega sólo HLS/MP4 directos. */
async function resolvePelisPediaAtBase(type, rawId, opts = {}) {
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  try {
    const parsed = parsePelisPediaTarget(String(rawId ?? '').trim(), type);
    if (!parsed) return [];
    const kind = parsed.kind || (type === 'series' ? 'series' : 'movie');
    if (kind === 'movie' && (parsed.season != null || parsed.episode != null)) return [];
    if (kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];
    if (parsed.url && isDownloadUrl(parsed.url)) return [];

    let info = opts._pelispediaInfo || await pelispediaTitleInfo(parsed, kind, scoped);
    if (!info?.names?.length && !parsed.slug) return [];
    if (!info?.names?.length) info = infoFromSlug(parsed.slug || '');

    const base = pelispediaBase(scoped);
    const directEpisode = parsed.url && /\/capitulo\//i.test(new URL(parsed.url).pathname)
      || (!parsed.url && /temporada[-_]\d+-capitulo[-_]\d+/i.test(parsed.slug || ''));
    if (directEpisode) {
      const url = parsed.url || `${base}/capitulo/${slugify(parsed.slug)}/`;
      const target = await loadEpisodePage(url, null, info, { ...parsed, kind }, scoped);
      return target ? extractOptions(target, { ...parsed, kind }, scoped) : [];
    }

    let detail = await findDetail(info, kind, { ...parsed, kind }, scoped, new Set());
    if (!detail && !parsed.slug && leftMs(scoped.deadlineAt) > 0) {
      const localized = await pelispediaTitleInfo(parsed, kind, scoped, true).catch(() => null);
      const mergedNames = uniqueNames([...(info.names || []), ...(localized?.names || [])]);
      if (localized && mergedNames.length > (info.names || []).length) {
        info = { ...info, ...localized, names: mergedNames, year: localized.year || info.year };
        detail = await findDetail(info, kind, { ...parsed, kind }, scoped, new Set());
      }
    }
    if (!detail) return [];
    const target = kind === 'series'
      ? await episodeDetail(detail, info, { ...parsed, kind }, scoped)
      : detail;
    return target ? extractOptions(target, { ...parsed, kind }, scoped) : [];
  } catch {
    return [];
  }
}

/** Resuelve `.is` y `.mov` sin duplicar streams ni reiniciar el deadline. */
export async function resolvePelisPedia(type, rawId, opts = {}) {
  const parsed = parsePelisPediaTarget(String(rawId ?? '').trim(), type);
  if (!parsed) return [];
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  const bases = pelispediaBases(scoped);
  if (parsed.url) {
    let origin = '';
    let hostname = '';
    try { const u = new URL(parsed.url); origin = u.origin; hostname = u.hostname.toLowerCase(); } catch { return []; }
    // Una URL pegada a mano manda sobre las bases por defecto: vale también
    // para `.is` aunque ya no se busque en ella desde datacenter.
    const known = bases.some((base) => {
      try { return new URL(base).origin === origin; } catch { return false; }
    }) || PELISPEDIA_HOSTS.has(hostname);
    if (!known) return [];
    return resolvePelisPediaAtBase(type, rawId, { ...scoped, pelispediaBase: origin });
  }
  // El título se resuelve una sola vez para todas las bases (antes cada
  // base repetía Cinemeta + el fallback lento de Nuvio).
  const kind = parsed.kind || (type === 'series' ? 'series' : 'movie');
  const info = await pelispediaTitleInfo(parsed, kind, scoped).catch(() => null);
  const streams = [];
  const seen = new Set();
  for (const base of bases) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const found = await resolvePelisPediaAtBase(type, rawId, { ...scoped, pelispediaBase: base, _pelispediaInfo: info });
    for (const stream of found) {
      if (!stream?.url || seen.has(stream.url)) continue;
      seen.add(stream.url);
      streams.push(stream);
    }
  }
  return streams;
}
