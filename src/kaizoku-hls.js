// HLS de Kaizoku/Neptune: selección explícita del audio inglés y proxy propio.
//
// El proxy que devuelve la API Kaizoku reescribe los segmentos y, en algunos
// servidores, les pone una extensión de imagen aunque los bytes sean AAC. No
// usamos esa segunda capa: desenvuelve su payload para recuperar el origen y
// sus cabeceras. Las playlists se sirven desde este add-on; las URIs
// relativas conservan su estructura y las absolutas se firman y proxifican.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  defaultHeaders, fetchGuarded, isPublicFetchUrl, readBytesCapped, readTextCapped,
} from './http.js';

const PROXY_PREFIX = '/media/kaizoku';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 16384;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const MAX_BUFFERED_BINARY_BYTES = 8 * 1024 * 1024;
const moduleSecret = randomBytes(32).toString('hex');

const HEADER_NAMES = new Map([
  ['user-agent', 'User-Agent'], ['referer', 'Referer'], ['referrer', 'Referer'],
  ['origin', 'Origin'], ['accept', 'Accept'], ['accept-language', 'Accept-Language'],
]);
const KAIZOKU_PROXY_HOST = /(?:^|\.)oppai\.raildock\.dev$/i;
const NON_MEDIA_URI = /\.(?:html?|php\d?|aspx?|jsp|cgi|json|xml|txt|css|js|jpe?g|png|gif|webp|svg|ico|pdf|zip|rar|7z|vtt|srt|ass|ssa|ttml)(?:$|[?#])/i;
const SUBTITLE_URI = /\.(?:vtt|srt|ass|ssa|ttml)(?:$|[?#])/i;
const PLAYLIST_EXT = /\.m3u8?(?:$|[?#])/i;

function headerName(name) {
  return HEADER_NAMES.get(String(name || '').toLowerCase()) || '';
}

/** Solo cabeceras de reproducción; nunca cookies, autorizaciones o Range. */
export function cleanKaizokuHeaders(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [name, value] of Object.entries(raw)) {
    const canonical = headerName(name);
    if (!canonical || typeof value !== 'string') continue;
    const clean = value.replace(/[\r\n]/g, '').trim().slice(0, 500);
    if (clean && !out[canonical]) out[canonical] = clean;
  }
  return out;
}

function urlText(value) {
  return String(value ?? '').trim()
    .replace(/&amp;/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=');
}

function publicUrl(value, base) {
  try {
    const url = new URL(urlText(value), base);
    return isPublicFetchUrl(url.href) ? url : null;
  } catch { return null; }
}

/**
 * Desenvuelve `https://proxy/<base64url>.m3u8` cuando el payload es el
 * formato `{url,headers}` de Kaizoku. Si no es ese formato, conserva la URL.
 * Una URL firmada que contenga un destino interno se rechaza, no se proxifica.
 */
export function unwrapKaizokuProxy(value, fallbackHeaders = {}) {
  const outer = publicUrl(value);
  if (!outer) return null;
  if (outer.pathname === PROXY_PREFIX || outer.pathname.startsWith(`${PROXY_PREFIX}/`)) return null;
  const fallback = cleanKaizokuHeaders(fallbackHeaders);
  const knownProxy = KAIZOKU_PROXY_HOST.test(outer.hostname);
  const unchanged = () => knownProxy ? null : { url: outer, headers: fallback };
  const queryInner = outer.searchParams.get('url');
  if (queryInner && /hls-proxy/i.test(outer.pathname)) {
    const inner = publicUrl(queryInner, outer);
    if (!inner || inner.href === outer.href) return null;
    const headers = { ...fallback };
    const referer = outer.searchParams.get('referer');
    if (referer) headers.Referer = referer;
    return { url: inner, headers };
  }
  const match = outer.pathname.match(/(?:^|\/)([A-Za-z0-9_+=-]+)\.[a-z0-9]+$/i);
  if (!match) return unchanged();
  let payload;
  try {
    payload = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
  } catch {
    return unchanged();
  }
  if (!payload || typeof payload.url !== 'string' || !payload.headers || typeof payload.headers !== 'object' || Array.isArray(payload.headers)) {
    return unchanged();
  }
  const inner = publicUrl(payload.url, outer);
  if (!inner || inner.href === outer.href) return null;
  return { url: inner, headers: { ...fallback, ...cleanKaizokuHeaders(payload.headers) } };
}

function proxySecret(opts = {}) {
  const configured = String(opts.hlsProxySecret || opts.debugToken || process.env.HLS_PROXY_SECRET || process.env.DEBUG_TOKEN || '').trim();
  // En un proceso normal se comparte el secreto de /debug; en clúster el
  // primario ya lo propaga a los workers. El fallback evita que createApp
  // aislado genere tokens ilegibles entre la resolución y el proxy.
  return configured || moduleSecret;
}

function signature(body, opts) {
  return createHmac('sha256', `kaizoku-hls-v1:${proxySecret(opts)}`).update(body).digest('base64url');
}

function encodeToken(target, headers, opts) {
  const url = publicUrl(target);
  if (!url) return '';
  const payload = {
    u: url.href,
    h: cleanKaizokuHeaders(headers),
    e: Date.now() + TOKEN_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const token = `${body}.${signature(body, opts)}`;
  return token.length <= MAX_TOKEN_LENGTH ? token : '';
}

function decodeToken(token, opts) {
  const value = String(token || '');
  if (!value || value.length > MAX_TOKEN_LENGTH) return null;
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const body = value.slice(0, dot);
  const supplied = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(signature(body, opts));
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || typeof payload.u !== 'string' || !Number.isFinite(payload.e) || payload.e < Date.now()) return null;
    const url = publicUrl(payload.u);
    if (!url) return null;
    return { url, headers: cleanKaizokuHeaders(payload.h) };
  } catch { return null; }
}

function publicBaseUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

/** URL inicial del proxy; `playlist.m3u8` también hace reconocible el HLS. */
export function kaizokuProxyUrl(target, headers, publicBase, opts = {}) {
  const base = publicBaseUrl(publicBase);
  const media = publicUrl(target);
  if (!base || !media) return '';
  const token = encodeToken(media, headers, opts);
  if (!token) return '';
  const extension = media.pathname.match(/\.[a-z0-9]{2,5}$/i)?.[0]?.toLowerCase() || '';
  const playlistHint = opts.playlist === true || opts.format === 'HLS';
  const filename = playlistHint && extension !== '.m3u8' && extension !== '.m3u'
    ? 'playlist.m3u8'
    : extension === '.m3u8' || extension === '.m3u'
      ? `playlist${extension}`
      : extension ? `media${extension}` : 'media';
  const url = new URL(`${PROXY_PREFIX}/${token}/${filename}`, base);
  url.searchParams.set('root', '1');
  return url.href;
}

function attributes(line) {
  const out = {};
  const source = String(line || '').replace(/^#EXT-X-MEDIA:/i, '');
  for (const match of source.matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi)) {
    const value = match[3] !== undefined ? match[3] : match[2];
    out[match[1].toUpperCase()] = String(value || '').trim();
  }
  return out;
}

function setAttribute(line, name, value) {
  const pattern = new RegExp(`\\b${name}=("[^"]*"|[^,\\s]+)`, 'i');
  if (pattern.test(line)) return line.replace(pattern, `${name}=${value}`);
  const colon = line.indexOf(':');
  return colon >= 0 ? `${line.slice(0, colon + 1)}${name}=${value},${line.slice(colon + 1)}` : line;
}

function englishTrack(track) {
  const language = String(track.LANGUAGE || '').trim().toLowerCase().replace(/_/g, '-');
  const name = String(track.NAME || '').trim();
  return /^(?:en|eng)(?:-|$)/i.test(language) || /\benglish\b/i.test(name) || /^(?:en|eng)$/i.test(name);
}

/**
 * Marca la primera pista inglesa como predeterminada y desactiva las demás.
 * No se elige por DEFAULT: en Neptune el francés viene marcado YES.
 */
export function selectEnglishAudio(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim());
  const tracks = lines.map((line, index) => ({ line, index, attrs: attributes(line) }))
    .filter((entry) => /^#EXT-X-MEDIA:/i.test(entry.line) && entry.attrs.TYPE?.toUpperCase() === 'AUDIO');
  const selected = tracks.find((entry) => englishTrack(entry.attrs) && entry.attrs.URI)
    || tracks.find((entry) => englishTrack(entry.attrs));
  if (!selected) return null;
  const selectedIndex = selected.index;
  const rewritten = lines.map((line, index) => {
    if (!tracks.some((entry) => entry.index === index)) return line;
    return index === selectedIndex
      ? setAttribute(setAttribute(line, 'DEFAULT', 'YES'), 'AUTOSELECT', 'YES')
      : setAttribute(setAttribute(line, 'DEFAULT', 'NO'), 'AUTOSELECT', 'NO');
  });
  // hls.js respeta estos flags, pero algunos demuxers (incluido ffmpeg)
  // eligen la primera pista aunque DEFAULT diga lo contrario. Poner English
  // primero hace que la selección sea efectiva también en esos clientes.
  const firstAudioIndex = tracks[0].index;
  const reordered = rewritten.filter((_, index) => index !== selectedIndex);
  const insertionIndex = firstAudioIndex > selectedIndex ? firstAudioIndex - 1 : firstAudioIndex;
  reordered.splice(insertionIndex, 0, rewritten[selectedIndex]);
  return { text: reordered.join('\n'), selected, tracks };
}

function firstUriAfter(lines, marker) {
  for (let i = marker + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line && !line.startsWith('#')) return line;
  }
  return '';
}

function obviousPlaceholderUri(uri, { allowSubtitles = false } = {}) {
  const value = urlText(uri);
  if (!value) return false;
  try {
    const absolute = new URL(value, 'https://cdn.example/');
    const unwrapped = unwrapKaizokuProxy(absolute.href);
    if (KAIZOKU_PROXY_HOST.test(absolute.hostname) && !unwrapped) return true;
    const target = unwrapped?.url || absolute;
    if (allowSubtitles && SUBTITLE_URI.test(target.pathname)) return false;
    return NON_MEDIA_URI.test(target.pathname) || NON_MEDIA_URI.test(target.search);
  } catch {
    return NON_MEDIA_URI.test(value);
  }
}

/** Rechaza playlists sin medio o con URIs claramente no audiovisuales. */
export function validKaizokuPlaylist(text) {
  const source = String(text || '');
  if (!/^\s*#EXTM3U(?:\s|$)/i.test(source)) return false;
  const lines = source.split(/\r?\n/).map((line) => line.trim());
  const hasVariant = lines.some((line) => /^#EXT-X-STREAM-INF:/i.test(line));
  const hasSegment = lines.some((line) => /^#EXTINF:/i.test(line));
  if (!hasVariant && !hasSegment) return false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line.startsWith('#')) {
      const attrs = attributes(line);
      const type = String(attrs.TYPE || '').toUpperCase();
      const allowSubtitles = type === 'SUBTITLES' || type === 'CLOSED-CAPTIONS';
      const uri = attrs.URI || line.match(/\bURI="([^"]*)"/i)?.[1] || '';
      if (uri && obviousPlaceholderUri(uri, { allowSubtitles })) return false;
      if (!/^#EXT-X-STREAM-INF:/i.test(line) && !/^#EXTINF:/i.test(line)) continue;
      const following = firstUriAfter(lines, i);
      if (following && obviousPlaceholderUri(following)) return false;
      continue;
    }
    // Toda línea no comentario es una URI de variante o segmento, incluso
    // en playlists de baja latencia sin una línea EXTINF inmediatamente anterior.
    if (line && obviousPlaceholderUri(line)) return false;
  }
  return true;
}

function rewriteUri(uri, base, headers, publicBase, opts, forceAbsolute = false) {
  const value = urlText(uri);
  if (!value) return value;
  const rootRelative = value.startsWith('/') && !value.startsWith('//');
  const relative = !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('//') && !rootRelative;
  const parent = /(?:^|\/)\.\.(?:\/|$)/.test(value);
  const queryOrFragment = value.startsWith('?') || value.startsWith('#');
  if (relative && !rootRelative && !parent && !queryOrFragment && !forceAbsolute) return value;
  const resolved = publicUrl(value, base);
  if (!resolved) return null;
  const unwrapped = unwrapKaizokuProxy(resolved.href, headers);
  if (!unwrapped) return null;
  return kaizokuProxyUrl(unwrapped.url, unwrapped.headers, publicBase, opts) || null;
}

/**
 * Reescribe URIs absolute/parent y aplica la selección inglesa. Las rutas
 * relativas normales se dejan intactas: el proxy las resuelve contra el
 * origen real cuando recibe la siguiente petición.
 */
export function rewriteKaizokuPlaylist(text, base, headers, publicBase, opts = {}, forceAbsolute = false) {
  const source = String(text || '');
  if (!validKaizokuPlaylist(source)) return null;
  const selected = selectEnglishAudio(source);
  const input = selected ? selected.text : source;
  const baseUrl = publicUrl(base);
  if (!baseUrl) return null;
  const output = [];
  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('#')) {
      let valid = true;
      const rewritten = line.replace(/\bURI="([^"]*)"/gi, (full, uri) => {
        const next = rewriteUri(uri, baseUrl, headers, publicBase, opts, forceAbsolute);
        if (next === null) { valid = false; return full; }
        return `URI="${next}"`;
      });
      if (!valid) return null;
      output.push(rewritten);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) { output.push(line); continue; }
    const rewritten = rewriteUri(trimmed, baseUrl, headers, publicBase, opts, forceAbsolute);
    if (rewritten === null) return null;
    output.push(rewritten);
  }
  return output.join('\n');
}

async function fetchPlaylist(url, headers, opts) {
  const controller = new AbortController();
  const external = opts.signal;
  const relay = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', relay, { once: true });
  }
  const timer = setTimeout(relay, Math.max(1, Number(opts.timeoutMs) || 2500));
  try {
    const response = await fetchGuarded(url.href, {
      headers: { ...defaultHeaders(), ...headers, Accept: 'application/vnd.apple.mpegurl,application/x-mpegURL,*/*' },
      signal: controller.signal,
    }, { fetchImpl: opts.fetchImpl || globalThis.fetch });
    if (!response || !response.ok) return null;
    const text = await readTextCapped(response, MAX_PLAYLIST_BYTES);
    if (text === null || !validKaizokuPlaylist(text)) return null;
    return { text, response, base: publicUrl(response.url || url.href) || url };
  } catch { return null; }
  finally {
    clearTimeout(timer);
    if (external) external.removeEventListener?.('abort', relay);
  }
}

/**
 * Prepara una fuente HLS de Kaizoku. Devuelve null cuando Neptune no declara
 * inglés o cuando el master es claramente un placeholder. Sin publicBase no
 * se puede emitir un proxy absoluto: Neptune se omite y los demás conservan
 * su comportamiento histórico.
 */
export async function prepareKaizokuHls({ url, server = '', headers = {}, publicBase = '', ...opts } = {}) {
  const original = publicUrl(url);
  if (!original) return null;
  const unwrapped = unwrapKaizokuProxy(original.href, headers);
  if (!unwrapped) return null;
  const neptune = String(server || '').toLowerCase() === 'neptune';
  const direct = { url: unwrapped.url.href, proxied: false, audioLanguage: '', headers: unwrapped.headers };
  if (!publicBase) return neptune ? null : direct;
  const fetched = await fetchPlaylist(unwrapped.url, unwrapped.headers, { ...opts, headers: unwrapped.headers });
  if (!fetched) return neptune ? null : direct;
  const selection = selectEnglishAudio(fetched.text);
  if (neptune && (!selection || !selection.selected.attrs.URI)) return null;
  const rewritten = rewriteKaizokuPlaylist(selection ? selection.text : fetched.text, fetched.base, unwrapped.headers, publicBase, opts);
  if (rewritten === null) return null;
  const playback = kaizokuProxyUrl(unwrapped.url, unwrapped.headers, publicBase, { ...opts, playlist: true });
  if (!playback) return null;
  return { url: playback, proxied: true, audioLanguage: selection ? 'en' : '', headers: unwrapped.headers };
}

function contentTypeOf(response) {
  return String(response?.headers?.get?.('content-type') || '').toLowerCase();
}

function hasMediaMagic(buffer) {
  if (!buffer.length) return false;
  if (buffer[0] === 0x47 || buffer.subarray(0, 3).toString('ascii') === 'ID3') return true;
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0) return true;
  if (buffer.length >= 8 && ['ftyp', 'styp', 'moof', 'mdat'].includes(buffer.subarray(4, 8).toString('ascii'))) return true;
  if (buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return true;
  return false;
}

function isAacBytes(buffer) {
  return buffer.subarray(0, 3).toString('ascii') === 'ID3'
    || buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0;
}

function textDocumentBytes(buffer) {
  const start = buffer.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '').replace(/^\s+/, '');
  return /^(?:<!doctype\b|<html[\s>]|<head[\s>]|<body[\s>]|<svg[\s>]|<script[\s>]|<(?!MPD[\s>])[a-z][^>]*>)/i.test(start)
    || /^(?:\{|\[)/.test(start);
}

function placeholderBytes(bytes, contentType = '', segment = false) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const type = String(contentType || '').toLowerCase();
  if (!buffer.length) return true;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.length >= 6 && /^GIF8[79]a/.test(buffer.subarray(0, 6).toString('ascii'))) return true;
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return true;
  if (buffer.length >= 2 && buffer.subarray(0, 2).toString('ascii') === 'BM') return true;
  if (buffer.length >= 4 && (buffer.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00]))
    || buffer.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])))) return true;
  if (segment && (type.startsWith('image/') || type.startsWith('text/') || type.includes('html') || type.includes('json')) && !hasMediaMagic(buffer)) return true;
  return textDocumentBytes(buffer);
}

function mediaContentType(target, type, bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const path = target.pathname.toLowerCase();
  const wrongTextType = !type || type.startsWith('image/') || type.startsWith('text/') || type.includes('json');
  if (isAacBytes(buffer) && (/\.aac$/.test(path) || wrongTextType)) return 'audio/aac';
  if (buffer[0] === 0x47 && (/\.(?:ts|m2ts|mts)$/.test(path) || wrongTextType)) return 'video/mp2t';
  if (buffer.length >= 8 && ['ftyp', 'styp', 'moof', 'mdat'].includes(buffer.subarray(4, 8).toString('ascii'))
    && (/\.(?:mp4|m4v|mov)$/.test(path) || wrongTextType)) return 'video/mp4';
  return type;
}

function copyResponseHeaders(response, res) {
  for (const name of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const value = response?.headers?.get?.(name);
    if (value) res.setHeader(name, value);
  }
}

async function pipeBinary(response, res, target, segment = true) {
  const type = contentTypeOf(response);
  if (segment && NON_MEDIA_URI.test(target.pathname)) {
    try { await response.body?.cancel?.(); } catch { /* ya cancelado */ }
    return res.status(415).end();
  }
  const canPipe = typeof res.write === 'function' && typeof res.on === 'function';
  if (!response.body?.getReader || !canPipe) {
    const bytes = await readBytesCapped(response, MAX_BUFFERED_BINARY_BYTES);
    if (!bytes?.length || placeholderBytes(bytes, type, segment)) return res.status(415).end();
    copyResponseHeaders(response, res);
    const mediaType = mediaContentType(target, type, bytes);
    if (mediaType) res.setHeader('Content-Type', mediaType);
    return res.status(response.status).send(bytes);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (length < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      chunks.push(chunk); length += chunk.length;
    }
  } catch {
    try { await reader.cancel(); } catch { /* ya cancelado */ }
    return res.status(502).end();
  }
  const first = Buffer.concat(chunks, length);
  if (!first.length || placeholderBytes(first, type, segment)) {
    try { await reader.cancel(); } catch { /* ya cancelado */ }
    return res.status(415).end();
  }
  copyResponseHeaders(response, res);
  const mediaType = mediaContentType(target, type, first);
  if (mediaType) res.setHeader('Content-Type', mediaType);
  res.status(response.status);
  const body = (async function* () {
    try {
      if (first.length) yield first;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        yield Buffer.from(value);
      }
    } finally {
      try { reader.releaseLock(); } catch { /* ya liberado */ }
    }
  })();
  const output = Readable.from(body);
  output.on('error', () => {
    if (!res.headersSent) res.status(502).end();
    else res.destroy?.();
  });
  output.pipe(res);
}

/** Handler de /media/kaizoku/:token/*; los tokens impiden un proxy abierto. */
export async function serveKaizokuHls(req, res, opts = {}) {
  const session = decodeToken(req.params?.token, opts);
  if (!session) return res.status(400).json({ error: 'invalid Kaizoku HLS token' });
  const root = req.query?.root === '1';
  let target;
  if (root) {
    target = session.url;
  } else {
    const relative = String(req.params?.[0] || '');
    if (!relative || relative.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(relative)) return res.status(400).end();
    const rawUrl = String(req.originalUrl || req.url || '');
    const queryAt = rawUrl.indexOf('?');
    const query = queryAt >= 0 ? rawUrl.slice(queryAt) : '';
    target = publicUrl(relative + query, session.url);
    if (!target || target.origin !== session.url.origin) return res.status(400).end();
  }
  const unwrapped = unwrapKaizokuProxy(target.href, session.headers);
  if (!unwrapped) return res.status(400).end();
  target = unwrapped.url;
  const headers = { ...defaultHeaders(), ...unwrapped.headers };
  const isPlaylist = PLAYLIST_EXT.test(target.pathname);
  const subtitle = /\.(?:vtt|srt|ass|ssa|ttml)$/i.test(target.pathname);
  if (!isPlaylist && !subtitle && NON_MEDIA_URI.test(target.pathname)) return res.status(415).end();
  const range = String(req.get?.('range') || req.headers?.range || '');
  if (/^bytes=\d*-\d*$/.test(range)) headers.Range = range;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetchGuarded(target.href, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: { ...headers, Accept: isPlaylist ? 'application/vnd.apple.mpegurl,application/x-mpegURL,*/*' : '*/*' },
      signal: controller.signal,
    }, { fetchImpl: opts.fetchImpl || globalThis.fetch });
    if (!response) return res.status(502).end();
    if (!response.ok) return res.status(response.status).end();
    const type = contentTypeOf(response);
    const playlist = isPlaylist || /mpegurl/i.test(type);
    if (playlist) {
      if (req.method === 'HEAD') return res.status(response.status).end();
      const text = await readTextCapped(response, MAX_PLAYLIST_BYTES);
      if (text === null || !validKaizokuPlaylist(text)) return res.status(415).end();
      const base = publicUrl(response.url || target.href) || target;
      const rewritten = rewriteKaizokuPlaylist(text, base, unwrapped.headers, opts.publicBase || '', opts, base.href !== target.href);
      if (rewritten === null) return res.status(415).end();
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(response.status).send(rewritten);
    }
    if (req.method === 'HEAD') {
      if (!isPlaylist && !subtitle && !/\.(?:aac|ts|m2ts|mts|mp4|m4v|mov|m4s|webm|mkv)$/i.test(target.pathname)
        && (type.startsWith('image/') || type.startsWith('text/') || type.includes('json'))) return res.status(415).end();
      copyResponseHeaders(response, res);
      if (type) res.setHeader('Content-Type', type);
      return res.status(response.status).end();
    }
    return await pipeBinary(response, res, target, !subtitle);
  } catch {
    if (!res.headersSent) res.status(502).end();
  } finally { clearTimeout(timer); }
}
