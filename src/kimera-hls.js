// HLS de Kimera (kimeraweb.com): proxy propio con descifrado de segmentos.
//
// El reproductor del sitio no sirve los segmentos en claro: los envuelve en un
// contenedor con magic `IGCF1`/`IGCF2` (cabecera de 18 bytes tras un prefijo
// de imagen —PNG, JPEG o comentario HTML— que se usa como camuflaje) y los
// cifra con AES/CTR sin relleno cuando la cabecera es `IGCF2`. La clave sale
// de `/api/content/video/<id>/key` ({s,t}) y se desofusca con un XOR:
// Base64(t) XOR SHA-256("kmr_sec_stream_v2_<id>") en hex.
//
// Aquí no hablamos el protocolo `kmr_*` del interceptor de la app (eso vive
// sólo en su OkHttp): firmamos nuestras propias URLs con HMAC y guardamos
// destino + clave + pistas de audio en el token, igual que Kaizoku. Así
// ningún cliente puede usar el add-on como proxy abierto y el master HLS con
// las pistas del sitio se reconstruye en /media/kimera/<token>/master.m3u8.
//
// Estructura IGCF (enteros de 32 bits BIG_ENDIAN, como ByteBuffer de Java):
//   [prefijo base][5 bytes magic][1 byte][4 bytes contador][4 bytes][4 bytes longitud][payload]
// El contador va a `getInt(base+6)` y la longitud a `getInt(base+10)`. El IV
// de AES/CTR son 16 bytes: `FF×12 + contador BE` cuando el contador es >= 0 y
// ceros + contador BE cuando es negativo (`fill(iv, -1, 0, 12)` sólo si no).
import { createCipheriv, createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  defaultHeaders, fetchGuarded, isPublicFetchUrl, readBytesCapped, readTextCapped,
} from './http.js';

const PROXY_PREFIX = '/media/kimera';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 16384;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const MAX_BUFFERED_BINARY_BYTES = 16 * 1024 * 1024;
const moduleSecret = randomBytes(32).toString('hex');

const HEADER_NAMES = new Map([
  ['user-agent', 'User-Agent'], ['referer', 'Referer'], ['referrer', 'Referer'],
  ['origin', 'Origin'], ['accept', 'Accept'], ['accept-language', 'Accept-Language'],
]);
const PLAYLIST_EXT = /\.m3u8?(?:$|[?#])/i;
const SEGMENT_NAME = 'seg.mp4';
const MASTER_NAME = 'master.m3u8';
const PLAYLIST_NAME = 'index.m3u8';

function headerName(name) {
  return HEADER_NAMES.get(String(name || '').toLowerCase()) || '';
}

/** Solo cabeceras de reproducción; nunca cookies, autorizaciones o Range. */
export function cleanKimeraHeaders(raw) {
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
 * `{t}` del endpoint de clave → hex de 32 caracteres ('' si no hay clave).
 * Base64(t) XOR SHA-256("kmr_sec_stream_v2_<id>"), un byte por byte con el
 * hash repetido si es más corto que el texto decodificado.
 */
export function deobfuscateKimeraKey(t, arg) {
  const raw = String(t ?? '').trim();
  if (!raw) return '';
  try {
    const bytes = Buffer.from(raw, 'base64');
    if (!bytes.length) return '';
    const mask = createHash('sha256').update(`kmr_sec_stream_v2_${String(arg ?? '')}`, 'utf8').digest();
    const out = Buffer.alloc(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ mask[i % mask.length];
    return out.toString('hex');
  } catch { return ''; }
}

/** Pistas de audio [{name,lang,default,url}] → base64url (flag 11 de Android). */
export function encodeKimeraAudio(tracks) {
  const list = Array.isArray(tracks) ? tracks : [];
  if (!list.length) return '';
  const text = list.map((track) => [
    String(track?.name ?? ''), String(track?.lang ?? ''),
    track?.default === true ? '1' : '0', String(track?.url ?? ''),
  ].join('\t')).join('\n');
  if (!text) return '';
  return Buffer.from(text, 'utf8').toString('base64url');
}

/** Inverso de encodeKimeraAudio; tolera base64 normal y base64url. */
export function decodeKimeraAudio(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  try {
    const text = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return text.split('\n').map((line) => line.split('\t'))
      .filter((cols) => cols.length >= 4 && String(cols[3]).trim())
      .map((cols) => ({ name: cols[0], lang: cols[1], default: cols[2] === '1', url: cols[3] }));
  } catch { return []; }
}

function proxySecret(opts = {}) {
  const configured = String(opts.hlsProxySecret || opts.debugToken || process.env.HLS_PROXY_SECRET || process.env.DEBUG_TOKEN || '').trim();
  return configured || moduleSecret;
}

function signature(body, opts) {
  return createHmac('sha256', `kimera-hls-v1:${proxySecret(opts)}`).update(body).digest('base64url');
}

function encodeToken(payload, opts) {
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
    const key = /^[0-9a-f]{32}$/i.test(String(payload.k || '')) ? String(payload.k).toLowerCase() : '';
    return { url, headers: cleanKimeraHeaders(payload.h), key, audio: String(payload.a || ''), kind: String(payload.m || '') };
  } catch { return null; }
}

function publicBaseUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

/**
 * URL firmada del proxy. `seg` = segmento/init (siempre `seg.mp4` para no
 * dejar extensiones de imagen que la sonda del add-on marca muertas),
 * `master` = master sintético con pistas, `index` = playlist del upstream.
 */
export function kimeraProxyUrl(target, { key = '', audio = '', headers = {}, kind = 'seg' } = {}, publicBase, opts = {}) {
  const base = publicBaseUrl(publicBase);
  const media = publicUrl(target);
  if (!base || !media) return '';
  const payload = {
    u: media.href,
    h: cleanKimeraHeaders(headers),
    k: /^[0-9a-f]{32}$/i.test(String(key || '')) ? String(key).toLowerCase() : '',
    e: Date.now() + TOKEN_TTL_MS,
  };
  if (kind === 'master') {
    payload.a = String(audio || '');
    payload.m = 'master';
  } else if (kind === 'index') {
    payload.m = 'index';
  }
  const token = encodeToken(payload, opts);
  if (!token) return '';
  const filename = kind === 'master' ? MASTER_NAME : kind === 'index' ? PLAYLIST_NAME : SEGMENT_NAME;
  return new URL(`${PROXY_PREFIX}/${token}/${filename}`, base).href;
}

/**
 * Master sintético idéntico al de serveMaster: una línea EXT-X-MEDIA por
 * pista (DEFAULT=YES la primera marcada default) y una variante con
 * `AUDIO="aud"` cuando hay pistas. Las URIs apuntan a nuestras playlists
 * (`index`) con la misma clave.
 */
export function buildKimeraMaster({ url, audio = [], key = '', headers = {}, publicBase = '', opts = {} } = {}) {
  const tracks = Array.isArray(audio) ? audio : [];
  const firstDefault = Math.max(0, tracks.findIndex((track) => track?.default === true));
  const audioValue = encodeKimeraAudio(tracks);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  tracks.forEach((track, index) => {
    const name = String(track?.name ?? '').replace(/"/g, '');
    const lang = String(track?.lang ?? '').trim();
    const uri = kimeraProxyUrl(track?.url || url, { key, kind: 'index' }, publicBase, opts);
    if (!uri) return;
    lines.push(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="${name}"${lang ? `,LANGUAGE="${lang}"` : ''},DEFAULT=${index === firstDefault ? 'YES' : 'NO'},AUTOSELECT=YES,URI="${uri}"`);
  });
  const variant = kimeraProxyUrl(url, { key, audio: audioValue, kind: 'index' }, publicBase, opts);
  if (!variant) return null;
  lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=4000000${tracks.length ? ',AUDIO="aud"' : ''}`);
  lines.push(variant);
  return `${lines.join('\n')}\n`;
}

/** ¿La línea es una URI de segmento/playlist reescribible del upstream? */
function rewriteSegmentUri(uri, base, session, publicBase, opts) {
  const value = urlText(uri);
  if (!value) return value;
  const resolved = publicUrl(value, base);
  if (!resolved) return null;
  return kimeraProxyUrl(resolved.href, { key: session.key, headers: session.headers, kind: 'seg' }, publicBase, opts) || null;
}

/**
 * Reescribe una playlist upstream como servePlaylist: descarta las líneas
 * `#EXT-X-IGCF*`, proxifica las URIs de `#EXT-X-MAP` y de cada segmento, y
 * deja intactas las demás líneas `#`. Cada URI pasa a `seg.mp4` aunque el CDN
 * la sirva con `.jpg`/`.png` (la sonda no la confunde con una imagen).
 */
export function rewriteKimeraPlaylist(text, base, session, publicBase, opts = {}) {
  const source = String(text || '');
  if (!/#EXTM3U/.test(source)) return null;
  const baseUrl = publicUrl(base);
  if (!baseUrl) return null;
  const output = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) { output.push(rawLine); continue; }
    if (/^#EXT-X-IGCF/i.test(line)) continue;
    if (line.startsWith('#')) {
      if (!/^#EXT-X-MAP:/i.test(line)) { output.push(rawLine); continue; }
      let ok = true;
      const rewritten = line.replace(/\bURI="([^"]*)"/gi, (full, uri) => {
        const next = rewriteSegmentUri(uri, baseUrl, session, publicBase, opts);
        if (next === null) { ok = false; return full; }
        return `URI="${next}"`;
      });
      if (!ok) return null;
      output.push(rewritten);
      continue;
    }
    const rewritten = rewriteSegmentUri(line, baseUrl, session, publicBase, opts);
    if (rewritten === null) return null;
    output.push(rewritten);
  }
  return output.join('\n');
}

/** Playlist con al menos una variante o un segmento (la sonda exige #EXTM3U). */
export function validKimeraPlaylist(text) {
  const source = String(text || '');
  if (!/^\s*#EXTM3U(?:\s|$)/i.test(source)) return false;
  const lines = source.split(/\r?\n/).map((line) => line.trim());
  return lines.some((line) => /^#EXT-X-STREAM-INF:/i.test(line) || /^#EXTINF:/i.test(line));
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPG_SIG = Buffer.from([0xff, 0xd8]);
const HTML_COMMENT = Buffer.from('<!--');

// `unwrap` del dex: prefijo PNG (4 bytes: 89 50 4E 47), JPEG (FF D8) o "<!--";
// si no, base 0. El resto del «camuflaje» de imagen no se salta.
function prefixLength(bytes) {
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(PNG_SIG)) return 4;
  if (bytes.length >= 2 && bytes.subarray(0, 2).equals(JPG_SIG)) return 2;
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(HTML_COMMENT)) return 4;
  return 0;
}

/**
 * Desenvuelve un segmento IGCF. `key` es la clave hex de 32 caracteres ('' o
 * null si no hay). Devuelve los bytes en claro o lanza con el motivo (igual
 * que el `unwrap` de la app: "container truncated", "bad magic …", "payload
 * truncated", "key required").
 */
export function unwrapKimeraSegment(bytes, key) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const base = prefixLength(buffer);
  if (buffer.length < base + 18) throw new Error('container truncated');
  const magic = buffer.subarray(base, base + 5).toString('ascii');
  if (magic !== 'IGCF1' && magic !== 'IGCF2') throw new Error(`bad magic ${magic}`);
  const counter = buffer.readInt32BE(base + 6);
  const payloadLen = buffer.readUInt32BE(base + 10);
  const start = base + 18;
  if (buffer.length < start + payloadLen) throw new Error('payload truncated');
  const payload = buffer.subarray(start, start + payloadLen);
  if (magic === 'IGCF1') return payload;
  if (!key) throw new Error('key required');
  const keyBytes = /^[0-9a-f]{32}$/i.test(String(key)) ? Buffer.from(key, 'hex') : Buffer.from(String(key || ''), 'utf8').subarray(0, 16);
  if (keyBytes.length !== 16) throw new Error('key required');
  const iv = Buffer.alloc(16, 0);
  if (counter >= 0) iv.fill(0xff, 0, 12);
  iv.writeInt32BE(counter, 12);
  const cipher = createCipheriv('aes-128-ctr', keyBytes, iv);
  return Buffer.concat([cipher.update(payload), cipher.final()]);
}

function placeholderBytes(bytes, contentType = '') {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const type = String(contentType || '').toLowerCase();
  if (!buffer.length) return true;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.length >= 6 && /^GIF8[79]a/.test(buffer.subarray(0, 6).toString('ascii'))) return true;
  if (type.startsWith('image/') || type.startsWith('text/') || type.includes('html') || type.includes('json')) return true;
  const start = buffer.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '').replace(/^\s+/, '');
  return /^(?:<!doctype\b|<html[\s>]|<head[\s>]|<body[\s>]|<svg[\s>]|<script[\s>]|\{|\[)/i.test(start);
}

/**
 * URL de master firmada para una opción `hls_storage`: la variante es la
 * playlist de vídeo (`url`) y las pistas salen de `audio`. Igual que la app,
 * el master se sirve sintético desde el token (sin pedir la playlist al CDN
 * durante la resolución). Sin `publicBase` no hay proxy posible: los
 * segmentos van cifrados y no se puede entregar en claro.
 */
export function kimeraMasterSource({ url, key = '', audio = [], headers = {}, publicBase = '', ...opts } = {}) {
  const original = publicUrl(url);
  const base = publicBaseUrl(publicBase);
  if (!original || !base) return null;
  const clean = cleanKimeraHeaders(headers);
  const tracks = (Array.isArray(audio) ? audio : [])
    .map((track) => (track?.url ? { ...track, url: publicUrl(track.url)?.href || '' } : null))
    .filter((track) => track && track.url);
  const master = kimeraProxyUrl(original.href, { key, audio: encodeKimeraAudio(tracks), headers: clean, kind: 'master' }, publicBase, opts);
  if (!master) return null;
  if (!buildKimeraMaster({ url: original.href, audio: tracks, key, headers: clean, publicBase, opts })) return null;
  return { url: master, proxied: true, headers: clean, key, tracks };
}

/**
 * Handler de /media/kimera/:token/<master.m3u8|index.m3u8|seg.mp4>; el HMAC del
 * token impide un proxy abierto y cada URI hija lleva su propio token con su
 * destino (no hay que reenviar rutas del CDN).
 *  - `master.m3u8` → master sintético desde el token (sin red, como la app).
 *  - `index.m3u8`  → playlist upstream reescrita (sin IGCF, URIs firmadas).
 *  - `seg.mp4`     → segmento/init desenvuelto y descifrado.
 */
export async function serveKimeraHls(req, res, opts = {}) {
  const session = decodeToken(req.params?.token, opts);
  if (!session) return res.status(400).json({ error: 'invalid Kimera HLS token' });
  const relative = String(req.params?.[0] || '');
  if (relative && (relative.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(relative))) return res.status(400).end();
  const target = session.url;
  const isMaster = relative === MASTER_NAME || session.kind === 'master';
  if (isMaster) {
    if (req.method === 'HEAD') {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      return res.status(200).end();
    }
    const body = buildKimeraMaster({
      url: session.url.href, audio: decodeKimeraAudio(session.audio), key: session.key,
      headers: session.headers, publicBase: opts.publicBase, opts,
    });
    if (!body) return res.status(400).end();
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache');
    return res.status(200).send(body);
  }
  const isPlaylist = relative === PLAYLIST_NAME || session.kind === 'index' || PLAYLIST_EXT.test(target.pathname);
  const headers = { ...defaultHeaders(), ...session.headers };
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
    const type = String(response?.headers?.get?.('content-type') || '').toLowerCase();
    if (isPlaylist || /mpegurl/i.test(type)) {
      if (req.method === 'HEAD') return res.status(response.status).end();
      const text = await readTextCapped(response, MAX_PLAYLIST_BYTES);
      if (text === null || !validKimeraPlaylist(text)) return res.status(415).end();
      const playlistBase = publicUrl(response.url || target.href) || target;
      const rewritten = rewriteKimeraPlaylist(text, playlistBase, session, opts.publicBase || '', opts);
      if (rewritten === null) return res.status(415).end();
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(response.status).send(rewritten);
    }
    if (req.method === 'HEAD') {
      if (type) res.setHeader('Content-Type', type);
      return res.status(response.status).end();
    }
    const media = await readBytesCapped(response, MAX_BUFFERED_BINARY_BYTES);
    if (!media?.length) return res.status(415).end();
    let output = media;
    try {
      output = unwrapKimeraSegment(media, session.key);
    } catch (error) {
      // Con clave, el fallo es del contenedor (502 con motivo, como el dex).
      if (session.key) {
        res.setHeader('Content-Type', 'text/plain');
        return res.status(502).send(`Kimera segment error: ${error?.message || error}`);
      }
      output = media;
    }
    if (!output.length || placeholderBytes(output)) return res.status(415).end();
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(output);
  } catch {
    if (!res.headersSent) res.status(502).end();
    return undefined;
  } finally { clearTimeout(timer); }
}
