// Utilidades compartidas por los proveedores latinos que publican embeds.
// No hay aquí ninguna fuente de medios: solo normalización, filtrado de hosts
// retirados y conversión de un embed ya extraído a un stream de Stremio.
import { extractHostStream } from './hostextract.js';
import { normalizeLanguage } from './languages.js';
import { formatOf, pathFormat, publicUrl, streamDisplayName } from './provider-common.js';
import { normalizeName } from './titleinfo.js';

const COMPATIBLE_FORMATS = new Set(['HLS', 'MP4', 'MKV', 'WEBM', 'M4V']);
const STORAGE_RE = /(?:mediafire\.com|mega\.nz|1fichier\.com|uptobox\.com|gofile\.io|pixeldrain\.com|drive\.google\.com)/i;
const DOWNLOAD_PATH_RE = /\/(?:download|descarga)\//i;
/** Hosts de vídeo: su `/d/` y `/get/` son reproductor, no descarga. */
const VIDEO_HOST_RE = /(?:filemoon|dood|ds2play|streamtape|streamwish|hlswish|voe|uqload|vidhide|filelions|mixdrop|nupload|waaw|netu|streamhub|lulustream|ok\.ru|streamlare|wolfstream|vimeos|fastream|vidmoly|embed69|xupalace)/i;

/**
 * ¿El enlace es una descarga/almacenamiento y no un reproductor? Antes se
 * descartaba cualquier `/d/`, y con ello el reproductor de FileMoon
 * (`filemoon.sx/d/<id>`): ahora la regla genérica solo aplica a hosts que no
 * son de vídeo.
 */
export function isDownloadEmbed(server, href) {
  const url = String(href || '');
  if (/download|descarga/i.test(String(server || ''))) return true;
  if (STORAGE_RE.test(url)) return true;
  if (DOWNLOAD_PATH_RE.test(url)) return true;
  if (VIDEO_HOST_RE.test(url)) return false;
  return /\/(?:d|get)\/[^/]+$/i.test(url);
}

/** Hosts retirados por defecto. FanPelis/FlixLatam pueden habilitar Vimeos
 *  explícitamente; VideoApp permanece fuera hasta tener una resolución viva. */
export function isRetiredLatinHost(value, { allowVimeos = false } = {}) {
  let host = '';
  try { host = new URL(String(value)).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return false; }
  if (/(?:^|\.)vimeos\.(?:net|com|zip|xyz|site|org)$/i.test(host)) return !allowVimeos;
  return /(?:^|\.)(?:videoapp(?:\.(?:zip|mov|lat|org|site))?|videoapi\.la)$/i.test(host);
}

/** Idioma español explícito de un embed; SUB y los idiomas desconocidos fuera. */
export function latinoLanguage(raw) {
  const value = normalizeName(raw);
  if (!value) return null;
  const dubbed = /dual|latino|castellano|espanol|spanish|\b(?:lat|latam|mex|esp|cast|spa)\b/.test(value);
  if (!dubbed) return null;
  if (/subtitulad|\bsub\b|vose|\bingles\b|\benglish\b/.test(value) && !/dual|latino|castellano|espanol|spanish/.test(value)) return null;
  if (/latino|\b(?:lat|latam|mex)\b|dual/.test(value)) return 'Latino';
  if (/castellano|espanol|spanish|\b(?:esp|cast|spa)\b/.test(value)) return 'Castellano';
  return null;
}

/** Título y año inferidos de un slug de ficha, sin confundir el año con el título. */
export function titleFromSlug(slug) {
  const raw = String(slug || '').split('/').filter(Boolean).pop() || '';
  const withoutRandomSuffix = raw.replace(/--?[A-Za-z0-9]{6}$/, '');
  const match = withoutRandomSuffix.match(/^(.*?)[-_ ]((?:19|20)\d{2})$/);
  const title = (match ? match[1] : withoutRandomSuffix).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    names: title ? [title] : [],
    ...(match ? { year: Number(match[2]) } : {}),
  };
}

/** Variantes de búsqueda sin artículos iniciales: FanPelis no indexa
 *  siempre «The Matrix», pero sí «Matrix». El emparejamiento posterior sigue
 *  siendo estricto; esta función sólo cambia la consulta, nunca la identidad. */
export function titleSearchVariants(names) {
  const out = [];
  const add = (value) => {
    const name = String(value || '').trim();
    if (!name || out.some((item) => item.toLocaleLowerCase() === name.toLocaleLowerCase())) return;
    out.push(name);
  };
  for (const name of Array.isArray(names) ? names : [names]) {
    add(name);
    add(String(name || '').replace(/^(?:the|el|la|los|las|un|una|de|del)\s+/i, ''));
  }
  return out;
}

/** Une aliases de Cinemeta/Nuvio sin perder el año o los IDs canónicos. */
export function mergeTitleNames(base, extra) {
  return {
    ...(base || {}),
    ...(extra || {}),
    names: [...new Set([...(base?.names || []), ...(extra?.names || [])].filter(Boolean))],
    year: base?.year || extra?.year,
    imdbId: base?.imdbId || extra?.imdbId,
    tmdbId: base?.tmdbId || extra?.tmdbId,
  };
}

function mediaFormatOf(url, declared) {
  return formatOf(url, declared || '') || pathFormat(url);
}

/**
 * Convierte un resultado de hostextract en un stream. Una página de embed,
 * DASH, TS o una URL sin evidencia de formato no se entrega.
 */
export function latinoDirectStream({ brand, lang, quality = '', extracted, kind, season, episode, allowVimeos = false, allowedFormats = COMPATIBLE_FORMATS }) {
  if (!extracted?.url || isRetiredLatinHost(extracted.url, { allowVimeos })) return null;
  const format = mediaFormatOf(extracted.url, extracted.format);
  const formats = allowedFormats instanceof Set ? allowedFormats : new Set(allowedFormats);
  if (!formats.has(format)) return null;
  const height = extracted.height ? String(extracted.height).replace(/p$/i, '') : '';
  const stream = {
    name: streamDisplayName([brand, lang, height ? `${height}p` : '', format]),
    title: [lang, extracted.label || '', kind === 'series' && season != null && episode != null
      ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
      .filter(Boolean).join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  const requestHeaders = extracted.headers && typeof extracted.headers === 'object' && !Array.isArray(extracted.headers)
    ? { ...extracted.headers }
    : extracted.referer ? { Referer: extracted.referer } : {};
  if (Object.keys(requestHeaders).length) {
    stream.behaviorHints.proxyHeaders = { request: requestHeaders };
  }
  const languageCode = normalizeLanguage(lang);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

/**
 * Extrae una lista de embeds en paralelo y devuelve solo medios compatibles.
 * `embeds` puede traer lang/language/video_language; el llamante conserva la
 * calidad publicada por el sitio. La política de hosts retirados se aplica
 * antes y después de extraer, por si el CDN devuelve otra URL.
 */
export async function extractLatinoEmbeds(embeds, { brand, kind, season, episode, referer, opts = {}, maxExtracts = 6, allowVimeos = false, allowedFormats = COMPATIBLE_FORMATS }) {
  const usable = [];
  const seen = new Set();
  for (const embed of Array.isArray(embeds) ? embeds : []) {
    const rawUrl = String(embed?.url || embed?.link || '').trim();
    if (!rawUrl || seen.has(rawUrl)) continue;
    const url = publicUrl(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl);
    if (!url || isRetiredLatinHost(url.href, { allowVimeos }) || isDownloadEmbed(embed?.server || embed?.servername, url.href)) continue;
    const lang = latinoLanguage(embed.lang || embed.language || embed.video_language);
    if (!lang) continue;
    seen.add(rawUrl);
    usable.push({
      url: url.href,
      lang,
      quality: String(embed.quality || ''),
      server: String(embed.server || embed.servername || ''),
    });
    if (usable.length >= maxExtracts) break;
  }
  const extracted = await Promise.all(usable.map(async (embed) => ({
    embed,
    result: await extractHostStream(embed.url, referer, { ...opts, allowVimeosGuard: allowVimeos }).catch(() => null),
  })));
  const streams = [];
  const delivered = new Set();
  for (const { embed, result } of extracted) {
    if (!result?.url || delivered.has(result.url)) continue;
    const stream = latinoDirectStream({ brand, lang: embed.lang, quality: embed.quality, extracted: result, kind, season, episode, allowVimeos, allowedFormats });
    if (!stream) continue;
    delivered.add(result.url);
    streams.push(stream);
  }
  return streams;
}
