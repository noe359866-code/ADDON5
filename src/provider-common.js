import { currentProviderSignal, decodeEntities, fetchGuarded, readTextCapped, USER_AGENT } from './http.js';
import { normalizeLanguage } from './languages.js';

export const PROVIDER_SITES = {
  ghostflix: { host: 'ghostflix.st', base: 'https://ghostflix.st', label: 'Ghostflix' },
  svstream: { host: 'svstream.cc', base: 'https://svstream.cc', label: 'SvStream' },
  cyneva: { host: 'cyneva.space', base: 'https://cyneva.space', label: 'Cyneva' },
  youplex: { host: 'youplex.site', base: 'https://youplex.site', label: 'Youplex' },
  uniquestream: { host: 'anime.uniquestream.net', base: 'https://anime.uniquestream.net', label: 'UniqueStream' },
};

const FORMATS = {
  m3u8: 'HLS', m3u: 'HLS', mpd: 'DASH', mp4: 'MP4', m4v: 'M4V', mkv: 'MKV', webm: 'WEBM',
  mov: 'MOV', avi: 'AVI', mpg: 'MPEG', mpeg: 'MPEG', m2ts: 'M2TS', mts: 'MTS', ts: 'TS',
  ogv: 'OGV', wmv: 'WMV', flv: 'FLV', f4v: 'F4V',
};
const NON_VIDEO = /\.(?:html?|js|css|json|xml|jpe?g|png|gif|webp|svg|ico|vtt|srt|ass|ssa|ttml|zip|rar|7z|pdf|mp3|aac|wav|flac|m4a)(?:$|[/?#])/i;
const PAGE_PATH = /\/(?:embed|player|watch|play)(?:\/|$)/i;
const HEADER_NAMES = { referer: 'Referer', referrer: 'Referer', origin: 'Origin', 'user-agent': 'User-Agent', accept: 'Accept', 'x-am-media-id': 'x-am-media-id', 'sec-fetch-dest': 'Sec-Fetch-Dest', 'sec-fetch-mode': 'Sec-Fetch-Mode', 'sec-fetch-site': 'Sec-Fetch-Site' };

export function plain(value) {
  return decodeEntities(String(value ?? '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function publicUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = decodeEntities(value.trim()).replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=');
  if (/^(?:javascript|data|blob|file|magnet|skd):/i.test(text)) return null;
  // Una base inválida haría lanzar al constructor URL incluso con entradas
  // absolutas; en ese caso se ignora y manda la propia entrada.
  let safeBase = base;
  if (typeof base === 'string' && base.trim()) {
    try { new URL(base); } catch { safeBase = undefined; }
  }
  try {
    const url = new URL(text.startsWith('//') ? `https:${text}` : text, safeBase);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') return null;
    if (/^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || /^\[?(?:::1|fc|fd|fe80)/i.test(host)) return null;
    return url;
  } catch { return null; }
}

/**
 * Cabeceras para `behaviorHints.proxyHeaders.request` desde un resultado de
 * extractor: las suyas propias (p. ej. X-XVS-Playback de Vimeos) mandan y el
 * Referer solo se añade si el extractor no trajo cabeceras. Null si no hay.
 */
export function extractedProxyHeaders(extracted) {
  if (extracted?.headers && typeof extracted.headers === 'object' && !Array.isArray(extracted.headers)) {
    const headers = { ...extracted.headers };
    if (extracted.referer && !headers.Referer) headers.Referer = extracted.referer;
    return Object.keys(headers).length ? headers : null;
  }
  return extracted?.referer ? { Referer: extracted.referer } : null;
}

export function cleanMediaUrl(value, base) {
  const url = publicUrl(value, base);
  if (!url || url.protocol !== 'https:' || url.pathname === '/' || NON_VIDEO.test(url.pathname) || PAGE_PATH.test(url.pathname)) return null;
  if (/\/api\//i.test(url.pathname) && !/\/api\/v1\/proxy\/hls\//i.test(url.pathname) && !/\.(?:m3u8|m3u|mpd|mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)$/i.test(url.pathname)) return null;
  return url;
}

/** Formato que declara el propio extractor (su `type`), o '' si no declara. */
function declaredMediaFormat(type) {
  const kind = String(type || '').toLowerCase();
  if (/mpegurl|m3u8|\bhls\b/.test(kind)) return 'HLS';
  if (/\bdash\b|mpd/.test(kind)) return 'DASH';
  const match = kind.match(/\b(mp4|m4v|mkv|webm|mov|avi|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)\b/);
  if (match) return FORMATS[match[1]];
  if (/\bfmp4\b|fragmented/.test(kind)) return 'MP4';
  if (/video\/(?:mp4|m4v|webm|matroska|quicktime|ogg)/.test(kind)) {
    const mime = kind.match(/video\/(mp4|m4v|webm|matroska|quicktime|ogg)/)[1];
    return ({ mp4: 'MP4', m4v: 'M4V', webm: 'WEBM', matroska: 'MKV', quicktime: 'MOV', ogg: 'OGV' })[mime];
  }
  return '';
}

export function mediaFormat(value, type = '', base) {
  const url = cleanMediaUrl(value, base);
  if (!url) {
    // Rescate acotado: con tipo de medio declarado, una ruta CDN de playlists
    // sin extensión puede acabar en /play (HDPlay4u: /range/<token>/play) y
    // cleanMediaUrl la rechaza como página. Solo se rescata si la ruta trae
    // un segmento típico de medio (/range/, /hls/, /playlist/); /embed/,
    // /player/, /watch/ y /api/ jamás se rescatan (serían embeds o resolvers).
    const declared = declaredMediaFormat(type);
    if (!declared) return null;
    const fallback = publicUrl(value, base);
    if (!fallback || fallback.protocol !== 'https:' || fallback.pathname === '/' || NON_VIDEO.test(fallback.pathname)) return null;
    const path = fallback.pathname;
    if (!/\/(?:range|hls|playlist)(?:\/|$)/i.test(path)) return null;
    if (/\/(?:embed|player|watch)(?:\/|$)/i.test(path) || /\/api\//i.test(path)) return null;
    return { url: fallback.href, format: declared };
  }
  const ext = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (FORMATS[ext]) return { url: url.href, format: FORMATS[ext] };
  const query = [...url.searchParams.values()].join(' ').match(/\.(m3u8|m3u|mpd|mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)(?:$|[?&#\s])/i);
  if (query) return { url: url.href, format: FORMATS[query[1].toLowerCase()] };
  const declared = declaredMediaFormat(type);
  return declared ? { url: url.href, format: declared } : null;
}

/**
 * Formato por la extensión del pathname, sin las exclusiones de página de
 * cleanMediaUrl. Sirve para decidir si una URL «es» un medio aunque viva bajo
 * /watch/ o /embed/ (algunos CDN sirven ahí la playlist real).
 */
export function pathFormat(value) {
  let pathname = '';
  try { pathname = new URL(String(value)).pathname; } catch { return ''; }
  const ext = pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() || '';
  return FORMATS[ext] || '';
}

/** Formato con evidencia (extensión/query/tipo declarado) o ''. */
export function formatOf(value, declared = '') {
  return mediaFormat(value, declared)?.format || '';
}

export function mediaIsTrailer(value, label = '') {
  return /\b(?:trailer|preview|sample|teaser|advertisement|commercial|sponsor|ad)\b/i.test(String(label || ''))
    || /(?:^|[/_.-])(?:trailer|preview|sample|teaser|advertisement|commercial|sponsor|bumper|ad)(?:$|[/_.-])/i.test(String(value || ''));
}

export function qualityOf(value) {
  const text = String(value ?? '');
  const match = text.match(/(?:\b(2160|1440|1080|720|576|540|480|360|240)p?\b|\b(4k|uhd|fhd|hd|sd)\b)/i);
  if (!match) return '';
  if (match[1]) return match[1] === '2160' ? '4K' : `${match[1]}p`;
  return ({ '4k': '4K', uhd: '4K', fhd: '1080p', hd: '720p', sd: '480p' })[match[2].toLowerCase()] || '';
}

export function hlsInfo(text) {
  const source = String(text || '');
  let height = 0;
  let width = 0;
  const audios = [];
  const subtitles = [];
  for (const match of source.matchAll(/\bRESOLUTION\s*=\s*(\d+)\s*[xX]\s*(\d+)/g)) {
    width = Math.max(width, Number(match[1]));
    height = Math.max(height, Number(match[2]));
  }
  for (const line of source.split(/\r?\n/)) {
    if (!/^#EXT-X-MEDIA:/i.test(line)) continue;
    const attr = (key) => line.match(new RegExp(`(?:^|[,:])${key}="([^"]*)"`, 'i'))?.[1] || '';
    const name = attr('NAME');
    if (/TYPE=AUDIO/i.test(line) && name && !audios.includes(name)) audios.push(name);
    if (/TYPE=SUBTITLES/i.test(line) && attr('URI')) subtitles.push({ url: attr('URI'), lang: attr('LANGUAGE'), label: name });
  }
  const normalized = width >= 3840 ? Math.max(height, 2160) : width >= 1920 ? Math.max(height, 1080) : width >= 1280 ? Math.max(height, 720) : height;
  return { height: normalized, width, audios, subtitles };
}

export function headersOf(value, fallback = {}, base) {
  const result = {};
  const add = (source) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    for (const [key, val] of Object.entries(source)) {
      const name = HEADER_NAMES[String(key).toLowerCase()];
      if (!name || typeof val !== 'string' || !val.trim()) continue;
      if (name === 'Referer' || name === 'Origin') {
        const url = publicUrl(val, base);
        if (url) result[name] = name === 'Origin' ? url.origin : url.href;
      } else if (name === 'x-am-media-id') {
        if (/^[a-f\d]{32}$/i.test(val)) result[name] = val.toLowerCase();
      } else result[name] = val.trim().slice(0, 400);
    }
  };
  add(fallback);
  add(value);
  return result;
}

export function subtitleLanguage(value, label = '') {
  const named = String(label || '').trim().toLowerCase();
  const names = { english: 'en', spanish: 'es', español: 'es', castellano: 'es', latino: 'es', portuguese: 'pt', português: 'pt', french: 'fr', français: 'fr', german: 'de', deutsch: 'de', italian: 'it', italiano: 'it', japanese: 'ja', japonés: 'ja', korean: 'ko', chinese: 'zh', arabic: 'ar', hindi: 'hi', russian: 'ru', bulgarian: 'bg', croatian: 'hr', czech: 'cs', danish: 'da', filipino: 'tl', finnish: 'fi', dutch: 'nl', polish: 'pl', swedish: 'sv', vietnamese: 'vi', indonesian: 'id', turkish: 'tr', romanian: 'ro', greek: 'el', hungarian: 'hu', ukrainian: 'uk' };
  if (names[named]) return names[named];
  if (/spanish|español|castellano|latino/i.test(named)) return 'es';
  const text = String(value || '').trim().toLowerCase();
  if (names[text]) return names[text];
  const short = text.match(/^([a-z]{2,3})(?:[-_]|$)/);
  return short ? short[1] : '';
}

function collectSubtitles(items, site, base, max, requireFile) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item) continue;
    const raw = typeof item === 'string' ? item : item.url || item.file || item.src;
    const url = publicUrl(raw, base);
    if (!url) continue;
    if (requireFile && !/\.(?:vtt|srt|ass|ssa|ttml)$/i.test(url.pathname) && !/\/proxy\/subtitle(?:\/|$)/i.test(url.pathname)) continue;
    const label = typeof item === 'object' ? plain(item.label || item.name || item.display || '') : '';
    const lang = subtitleLanguage((typeof item === 'object' && (item.lang || item.language)) || '', label) || 'und';
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const result = { id: `${site}-${lang}-${out.length + 1}`, url: url.href, lang };
    if (label) result.label = label;
    out.push(result);
    if (out.length >= max) break;
  }
  return out;
}

export function normalizeSubtitles(items, site, base, max = 16) {
  return collectSubtitles(items, site, base, max, true);
}

/** Igual que normalizeSubtitles, pero acepta cualquier URL pública (hay APIs
 *  que sirven subtítulos sin extensión de fichero). La forma emitida siempre
 *  es la de Stremio: { id, url, lang, label? }. */
export function subtitleList(items, site, base, max = 16) {
  return collectSubtitles(items, site, base, max, false);
}

// Origen de un stream (qué proveedor lo entregó): clave Symbol no enumerable,
// así nunca se serializa a la API de Stremio pero validate.js puede agrupar por
// proveedor para el rescate de los bloqueados por IP.
const SOURCE_KEY = Symbol.for('addon5.streamSource');

export function annotateSource(stream, source) {
  if (!stream || typeof stream !== 'object' || !source) return stream;
  try {
    Object.defineProperty(stream, SOURCE_KEY, { value: String(source), enumerable: false, configurable: true });
  } catch {
    /* objeto congelado: se ignora, sin romper la entrega */
  }
  return stream;
}

// Marca de «el servidor no pudo comprobarlo» (403/timeout al sondear). Viaja
// como propiedad ENUMERABLE (`unverified: true`) por dos razones: el halo
// reescribe nombre y título —un texto pegado a mano se perdería— y la caché
// serializa la lista final a JSON, así que un símbolo no enumerable
// desaparecería al guardarla. Stremio ignora los campos que no conoce, igual
// que ya hace con `provider` y `audioLanguage`.
/** Etiqueta visible del stream rescatado (la pinta el halo o el pipeline). */
export const UNVERIFIED_CHIP = '⚠️ sin verificar';

export const UNVERIFIED_NOTE = '⚠️ el servidor no pudo comprobarlo (bloqueo por IP): suele reproducir en tu equipo';

export function markUnverifiedStream(stream) {
  if (!stream || typeof stream !== 'object') return stream;
  stream.unverified = true;
  return stream;
}

export function isUnverifiedStream(stream) {
  return Boolean(stream && typeof stream === 'object' && stream.unverified === true);
}

/** Nombre del proveedor que entregó el stream ('' si no se anotó). */
export function streamSourceOf(stream) {
  const tagged = stream && typeof stream === 'object' ? stream[SOURCE_KEY] : '';
  if (tagged) return String(tagged);
  // Respaldo: la etiqueta del servidor (`provider`) o el nombre sin adornos.
  const fallback = stream?.provider || stream?.name || '';
  return String(fallback).split('\n')[0].trim();
}

export function streamOf({ site, url, format, quality = '', title = '', provider = '', kind, season, episode, headers = {}, subtitles = [], language = '' }) {
  const name = [PROVIDER_SITES[site]?.label || site, format !== 'VIDEO' ? format : '', quality].filter(Boolean).join(' · ');
  const detail = [title, provider].filter(Boolean);
  if (kind === 'series' && season != null && episode != null) detail.push(`S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`);
  // notWebReady solo cuando el navegador de verdad no puede reproducirlo:
  // Stremio Web oculta estos streams, así que marcar todo el HLS dejaba la
  // lista vacía aunque el enlace fuera directo y reproducible en web. Un
  // User-Agent/Accept propio no bloquea al navegador (los ignora); un
  // Referer/Origin o cabecera a medida sí exigen el cliente nativo.
  const needsNativeHeaders = Object.keys(headers).some((headerName) => !/^(?:user-agent|accept)$/i.test(headerName));
  const stream = { name, title: detail.join('\n') || name, url, behaviorHints: { notWebReady: format === 'DASH' || needsNativeHeaders } };
  if (Object.keys(headers).length) stream.behaviorHints.proxyHeaders = { request: headers, response: {} };
  if (subtitles.length) stream.subtitles = subtitles;
  // Idioma de audio declarado por el proveedor (código o nombre): el
  // resolver lo usa para etiquetar el nombre y ordenar/filtrar (src/languages.js).
  const languageCode = normalizeLanguage(language);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

function number(value, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && (allowZero ? n >= 0 : n > 0) ? n : null;
}

export function kindOf(value) {
  return /^(?:tv|series|show)$/i.test(String(value || '')) ? 'series' : 'movie';
}

function tmdb(value) {
  const text = String(value ?? '').trim();
  return /^\d{1,12}$/.test(text) && Number(text) > 0 ? text : '';
}

function target(site, kind, id, season, episode, url) {
  const tmdbId = tmdb(id);
  if (!tmdbId) return null;
  const out = { site, kind, tmdbId };
  if (kind === 'series') {
    if (season == null && episode == null) { season = 1; episode = 1; }
    const s = number(season, true);
    const e = number(episode);
    if (s === null || e === null) return null;
    out.season = s; out.episode = e;
  } else if (season != null || episode != null) return null;
  if (url) out.url = url;
  return out;
}

export function parseProviderId(site, value, type = 'movie') {
  if (!PROVIDER_SITES[site]) return null;
  const text = String(value || '');
  const prefix = `${site}:`;
  if (!text.toLowerCase().startsWith(prefix)) return null;
  const parts = text.slice(prefix.length).split(':');
  let kind = kindOf(type);
  let explicitKind = false;
  if (/^(movie|tv|series|show)$/i.test(parts[0] || '')) { kind = kindOf(parts.shift()); explicitKind = true; }
  if (/^tmdb$/i.test(parts[0] || '')) parts.shift();
  if (parts.length === 3 && kind === 'movie' && !explicitKind) kind = 'series';
  if (parts.length > 3 || parts.length === 2 || !parts.length) return null;
  return target(site, kind, parts[0], parts[1], parts[2]);
}

export function parseProviderUrl(site, url, type = 'movie') {
  const config = PROVIDER_SITES[site];
  if (!config || !url || !/^https?:$/.test(url.protocol) || url.hostname.toLowerCase().replace(/^www\./, '') !== config.host) return null;
  const hash = url.hash.startsWith('#/') ? url.hash.slice(1) : '';
  const path = (hash ? hash.split('?')[0] : url.pathname).replace(/\/+$/, '');
  const query = new URLSearchParams(hash && hash.includes('?') ? hash.split('?').slice(1).join('?') : url.search);
  let match = path.match(/^\/(?:watch|embed|player|play\/?)?\/?(movie|tv|series|show)\/(\d{1,12})(?:\/(\d{1,6})\/(\d{1,6}))?$/i);
  if (match) {
    const kind = kindOf(match[1]);
    return target(site, kind, match[2], match[3] ?? (kind === 'series' ? query.get('season') ?? query.get('s') : null),
      match[4] ?? (kind === 'series' ? query.get('episode') ?? query.get('e') : null), url.href);
  }
  if (/^\/(?:play|watch|embed|player)$/i.test(path) || /^\/(?:watch|embed|player)\/\d+$/i.test(path)) {
    const kind = kindOf(query.get('type') || type);
    const id = query.get('tmdbId') || query.get('tmdb') || query.get('id') || path.match(/\/(\d+)$/)?.[1];
    return target(site, kind, id, kind === 'series' ? query.get('season') ?? query.get('s') : null,
      kind === 'series' ? query.get('episode') ?? query.get('e') : null, url.href);
  }
  return null;
}

export function providerByUrl(url) {
  if (!url) return '';
  const host = String(url.hostname || '').toLowerCase().replace(/^www\./, '');
  return Object.keys(PROVIDER_SITES).find((site) => host === PROVIDER_SITES[site].host) || '';
}

/** Deadline absoluto (epoch ms) para las rondas de un proveedor: el que
 *  baja del resolver (`opts.deadlineAt`) o ahora + presupuesto. */
export function providerDeadlineAt(opts = {}, fallbackMs = 10000) {
  if (Number.isFinite(opts?.deadlineAt)) return opts.deadlineAt;
  return Date.now() + budgetOf(opts?.providerBudgetMs, fallbackMs);
}

export function leftMs(deadlineAt) {
  return deadlineAt - Date.now();
}

/** timeoutMs recortado a lo que queda hasta el deadline (mínimo 1). */
export function cappedTimeoutMs(timeoutMs, deadlineAt) {
  return Math.max(1, Math.min(timeoutMs, deadlineAt - Date.now()));
}

export function budgetOf(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 30000) : fallback;
}

async function fetchResource(url, { headers = {}, timeoutMs = 6000, fetchImpl = globalThis.fetch, signal, trace, accept } = {}) {
  // Sin señal explícita manda la del contexto del resolver (si la hay): el
  // fetch se corta en cuanto vence el presupuesto aunque el llamante no la
  // pase (la mayoría de proveedores usa fetchJson/fetchPage sin signal).
  const externalSignal = signal || currentProviderSignal();
  if (typeof fetchImpl !== 'function' || externalSignal?.aborted) return null;
  const controller = new AbortController();
  let onAbort;
  const canceled = new Promise((resolve) => { onAbort = resolve; });
  const relay = () => { controller.abort(); onAbort(null); };
  if (externalSignal) externalSignal.addEventListener('abort', relay, { once: true });
  const timer = setTimeout(relay, Math.max(1, timeoutMs));
  const work = (async () => {
    // Guarda SSRF (http.js): cada salto de redirección se revalida, y el
    // cuerpo se lee con el tope global de 8 MB en streaming (antes aquí se
    // leía response.text() entero, sin límite).
    const response = await fetchGuarded(url, { method: 'GET', headers: { 'User-Agent': USER_AGENT, Accept: accept, ...headers }, signal: controller.signal }, { fetchImpl });
    if (!response || !response.ok && !(response.status >= 200 && response.status < 300)) {
      if (trace) trace.push(`fetch ${response?.status || 'sin respuesta'} ${url}`);
      return null;
    }
    const text = await readTextCapped(response);
    if (text === null && trace) trace.push(`fetch cuerpo demasiado grande ${url}`);
    return text;
  })();
  try {
    const result = await Promise.race([work, canceled]);
    if (result === null && controller.signal.aborted && trace) trace.push(`fetch tiempo agotado/cancelado ${url}`);
    return result;
  } catch (error) {
    if (trace) trace.push(`fetch ${controller.signal.aborted ? 'tiempo agotado/cancelado' : String(error?.message || error)} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', relay);
  }
}

export async function fetchJson(url, opts = {}) {
  const text = await fetchResource(url, { ...opts, accept: 'application/json' });
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { return null; }
}

export async function fetchPage(url, opts = {}) {
  return (await fetchResource(url, { ...opts, accept: 'text/html' })) || '';
}

export function dedupeStreams(streams) {
  const seen = new Set();
  return streams.filter((stream) => {
    if (!stream?.url || seen.has(stream.url)) return false;
    seen.add(stream.url);
    return true;
  });
}

// Etiquetas de calidad y nombres siempre con evidencia: una altura solo se
// muestra si es una altura plausible (100-4320) y, para las etiquetas que
// salen de texto libre (claves de API, segmentos de URL), si es una altura
// real conocida; así un año (2024) o un número suelto nunca se imprimen
// como «2024p». streamDisplayNameune las partes no vacías con « · ».
const KNOWN_HEIGHTS = new Set([144, 240, 360, 480, 540, 576, 720, 900, 1080, 1440, 2160, 4320]);

function heightNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  const match = String(value ?? '').match(/(\d{3,4})/);
  return match ? Number(match[1]) : 0;
}

export function heightLabel(value) {
  const n = heightNumber(value);
  return n >= 100 && n <= 4320 ? `${n}p` : '';
}

export function knownHeightLabel(value) {
  const n = heightNumber(value);
  return KNOWN_HEIGHTS.has(n) ? `${n}p` : '';
}

export function streamDisplayName(parts) {
  return (Array.isArray(parts) ? parts : [])
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join(' · ');
}
