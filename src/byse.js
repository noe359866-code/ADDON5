// Byse — reproductor SPA de hosts rotativos (bysewihe.com, byseraguci.com,
// bysesayeveum.com, gn1r5n.org…) que usan, entre otros, los sitios polacos
// Vestroia Kreskówki (Blogspot) y Bajeczki24.
//
// La página `/e/<code>` no lleva el vídeo: hay que pedir las fuentes a su API
// y descifrarlas. El navegador hace cinco pasos y aquí se repiten:
//   1. GET  /api/videos/<code>/embed/details  → `embed_frame_url` (el host del
//      reproductor rota; la API vive en el host del frame, no en el del embed).
//   2. GET  …/embed/settings                  → dice si el vídeo exige captcha.
//   3. POST …/embed/captcha                   → reto proof-of-work.
//   4. POST …/embed/captcha/verify            → cambia la solución por un token.
//   5. POST …/embed/playback                  → payload AES-256-GCM con el .m3u8.
//
// Detalles que costaron encontrar y están comprobados con capturas reales del
// 2026-12-11 (fixtures de Rep4ir/AniREST):
//   · Sin `X-Embed-Origin`/`X-Embed-Referer`/`X-Embed-Parent` la API responde
//     403 («embedding from this domain is not allowed for this video»).
//   · `playback` exige body `{"fingerprint":{}}` (sin body responde 405) y el
//     token del captcha va en `X-Captcha-Token`.
//   · El payload trae 30 trozos de clave; `version` decide cuáles dos se
//     concatenan: `parts[version-1]` + `parts[32-version-1]`. Los trozos vienen
//     en base64url SIN relleno (por eso algunos miden 24 caracteres).
//   · El reto se anuncia como «sha256-leading-zero-bits», pero el bundle del
//     reproductor usa un hash propio de 512 rondas. Se prueban los dos y manda
//     la respuesta del servidor: si `verify` rechaza, se repite con el otro.
//
//   · La API vive en el origen del EMBED, no en el del frame: comprobado en
//     vivo con un vídeo cuyo frame está en otro dominio (`settings` responde
//     200 en el origen del embed y 403 «embedding from this domain is not
//     allowed» en el del frame).
//   · Desde IPs de centro de datos (GitHub Actions, 2026-12-26) los POST de
//     `captcha` y `playback` los corta el WAF del sitio con un 403 de nginx;
//     el protocolo está completo y probado sin red, pero ahí no hay medio.
//
// Sin medios verificados no se entrega nada (prohibido devolver el embed).
import { createDecipheriv, createHash, generateKeyPairSync, sign } from 'node:crypto';
import { USER_AGENT, guardedFetch } from './http.js';
import { cappedTimeoutMs, leftMs, mediaFormat, providerDeadlineAt, publicUrl, qualityOf } from './provider-common.js';

const DEFAULT_TIMEOUT = 12000;
const POW_DEFAULT_BUDGET = 6000;
// Hosts que sirven Byse con otro nombre (el frame rota por dominios raros).
const ALIAS_HOSTS = new Set(['gn1r5n.org']);
const MAX_SOURCES = 8;

/** ¿El host es un reproductor Byse? (los byse* rotan el sufijo). */
export function isByseHost(host) {
  const name = String(host || '').toLowerCase().replace(/^www\./, '');
  return /^byse[a-z0-9-]*\.[a-z0-9-]+\.[a-z]{2,}$/.test(name)
    || /^byse[a-z0-9-]*\.[a-z]{2,}$/.test(name)
    || ALIAS_HOSTS.has(name);
}

/** Código del vídeo en una URL de Byse (`/e/<code>` o `/d/<code>`) o ''.
 * Algunos enlaces de los blogs añaden un slug después del código
 * (`/d/<code>/<titulo>`); el código sigue identificando el mismo vídeo. */
export function byseCodeOf(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl)); } catch { return ''; }
  if (!isByseHost(url.hostname)) return '';
  return url.pathname.match(/^\/(?:e|d)\/([A-Za-z0-9_-]{4,64})(?:\/[A-Za-z0-9._~-]+)?\/?$/)?.[1] || '';
}

/**
 * URL de embed (`/e/<code>`) para una URL de Byse. Los enlaces de descarga
 * `/d/<code>` que publican los blogs son el mismo vídeo.
 */
export function byseEmbedUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl)); } catch { return ''; }
  const code = byseCodeOf(url.href);
  if (!code) return '';
  return `${url.origin}/e/${code}`;
}

/** URLs de Byse dentro de un HTML (absolutas, escapadas o con //). */
export function findByseEmbeds(html, base) {
  const out = [];
  const seen = new Set();
  const text = String(html || '').replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  const re = /(?:https?:)?\/\/(?:[\w-]+\.)*byse[\w-]*\.[a-z0-9-]+(?:\.[a-z]{2,})?\/(?:e|d)\/[A-Za-z0-9_-]{4,64}/gi;
  for (const match of text.matchAll(re)) {
    let url;
    try { url = new URL(match[0].startsWith('//') ? `https:${match[0]}` : match[0], base); } catch { continue; }
    const normalized = byseEmbedUrl(url.href);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

/* ------------------------- Proof of work (captcha) ------------------------ */

const BLOCKS = 512;
const MASK = BLOCKS - 1;
const ROUNDS = 2;
const MUL_A = 2654435761;
const MUL_B = 2246822519;

function rot(value, shift) {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function mul(value, factor) {
  return Math.imul(value, factor) >>> 0;
}

// Buffers por solución: se crean una vez por intento y se reutilizan en sus
// ~65 000 hashes. NUNCA de módulo: solveBysePow cede el hilo cada 2048
// intentos, y dos proveedores (Vestroia + Bajeczki24) resolviendo a la vez
// compartirían estado y se devolverían soluciones falsas el uno al otro.
function freshPowBuffers() {
  return { state: new Uint32Array(4), table: new Uint32Array(BLOCKS), words: new Uint32Array(8) };
}

function mixInto(state) {
  state[0] = (state[0] + state[1]) >>> 0;
  state[3] = rot(state[3] ^ state[0], 16);
  state[2] = (state[2] + state[3]) >>> 0;
  state[1] = rot(state[1] ^ state[2], 12);
  state[0] = (state[0] + state[1]) >>> 0;
  state[3] = rot(state[3] ^ state[0], 8);
  state[2] = (state[2] + state[3]) >>> 0;
  state[1] = rot(state[1] ^ state[2], 7);
}

/** Hash propio del bundle `pow-*.js` de Byse (no es SHA-256). */
function byseDigest(input, buffers = freshPowBuffers()) {
  const { state, table } = buffers;
  state[0] = 1779033703; state[1] = 3144134277; state[2] = 1013904242; state[3] = 2773480762;
  for (let i = 0; i < input.length; i += 1) {
    state[0] = (state[0] + (input.charCodeAt(i) & 255)) >>> 0;
    state[0] = rot(state[0], 7);
    mixInto(state);
  }
  for (let i = 0; i < 8; i += 1) mixInto(state);
  for (let i = 0; i < BLOCKS; i += 1) {
    mixInto(state);
    table[i] = (state[0] ^ state[2]) >>> 0;
  }
  for (let round = 0; round < ROUNDS; round += 1) {
    for (let i = 0; i < BLOCKS; i += 1) {
      let value = (table[i] + table[table[i] & MASK]) >>> 0;
      value = rot(value, 13);
      value = (value ^ mul(table[(i + 1) & MASK], MUL_A)) >>> 0;
      table[i] = value;
      state[0] = (state[0] ^ value) >>> 0;
      mixInto(state);
    }
  }
  const { words } = buffers;
  const width = BLOCKS / 8;
  for (let i = 0; i < 8; i += 1) {
    mixInto(state);
    let acc = state[0];
    const base = i * width;
    for (let j = 0; j < width; j += 1) {
      const value = table[base + j];
      acc = (acc + value) >>> 0;
      acc = rot(acc, 5);
      acc = (acc ^ mul(value, MUL_B)) >>> 0;
    }
    words[i] = (acc ^ state[2]) >>> 0;
  }
  return words;
}

function zeroBits(words) {
  let total = 0;
  for (let i = 0; i < words.length; i += 1) {
    if (words[i] === 0) { total += 32; continue; }
    return total + Math.clz32(words[i]);
  }
  return total;
}

function sha256LeadingZeroBits(input) {
  const digest = createHash('sha256').update(input, 'utf8').digest();
  let total = 0;
  for (const byte of digest) {
    if (byte === 0) { total += 8; continue; }
    return total + Math.clz32(byte) - 24;
  }
  return total;
}



/**
 * Solución del reto: el contador cuyo hash tiene `difficulty` bits a cero.
 * Cede el hilo cada 2048 intentos: 16 bits son ~65 000 hashes y bloquear el
 * event loop varios segundos dejaría sin responder a los demás clientes.
 */
export async function solveBysePow(nonce, difficulty, { budgetMs = POW_DEFAULT_BUDGET, signal, algorithm = 'byse' } = {}) {
  const buffers = algorithm === 'sha256' ? null : freshPowBuffers();
  const leading = buffers ? (input) => zeroBits(byseDigest(input, buffers)) : sha256LeadingZeroBits;
  const prefix = `${nonce}:`;
  const startedAt = Date.now();
  const bits = Math.max(0, Number(difficulty) || 0);
  for (let counter = 0; ; counter += 1) {
    if (leading(prefix + counter) >= bits) return String(counter);
    if ((counter & 2047) === 2047) {
      if (signal?.aborted) return '';
      if (Date.now() - startedAt > budgetMs) return '';
      await new Promise((resolve) => { setImmediate(resolve); });
    }
  }
}

/* ------------------------------ Descifrado ------------------------------- */

function b64urlBytes(value) {
  return Buffer.from(String(value ?? ''), 'base64url');
}

/** Clave AES-256: dos trozos de `key_parts`, elegidos por `version`. */
export function byseKey(payload) {
  const parts = Array.isArray(payload?.key_parts) ? payload.key_parts : [];
  const version = Number(payload?.version || 1);
  // `version` cuenta desde el principio y su espejo desde el final: con 30
  // trozos y version 17 salen el 17.º y el 14.º (índices 16 y 13).
  const mirror = 31 - version;
  if (!Number.isInteger(version) || version < 1 || version > 20) return null;
  if (mirror < 1 || mirror === version || mirror > parts.length) return null;
  const key = Buffer.concat([b64urlBytes(parts[version - 1]), b64urlBytes(parts[mirror - 1])]);
  return key.length === 32 ? key : null;
}

/** JSON descifrado del payload de playback, o null. */
export function decryptBysePlayback(payload) {
  if (!payload || String(payload.algorithm || '').toUpperCase() !== 'AES-256-GCM') return null;
  const key = byseKey(payload);
  if (!key) return null;
  try {
    const raw = b64urlBytes(payload.payload);
    if (raw.length <= 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, b64urlBytes(payload.iv));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const clear = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString('utf8');
    return JSON.parse(clear);
  } catch {
    return null;
  }
}

/** Fuentes utilizables del JSON descifrado (HLS/MP4/MKV…), sin duplicados. */
export function byseSources(playbackJson) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(playbackJson?.sources) ? playbackJson.sources : []) {
    const url = publicUrl(item?.url);
    if (!url) continue;
    const media = mediaFormat(url.href, item?.mime_type);
    if (!media || seen.has(media.url)) continue;
    seen.add(media.url);
    const height = Number(item?.height || 0) || 0;
    const label = String(item?.label || '').trim();
    out.push({
      url: media.url,
      format: media.format,
      quality: height ? qualityOf(height) : qualityOf(label),
      label,
    });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

/* -------------------------------- Cadena --------------------------------- */

function embedHeaders(pageUrl, referer) {
  let parent;
  try { parent = new URL(referer || pageUrl); } catch { parent = new URL(pageUrl); }
  return {
    'X-Embed-Origin': parent.host,
    'X-Embed-Referer': parent.href,
    'X-Embed-Parent': pageUrl,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'pl,en-US;q=0.9,en;q=0.8',
  };
}

async function jsonRequest(url, { method = 'GET', headers = {}, body, timeoutMs, fetchImpl, trace, signal, deadlineAt } = {}) {
  const res = await guardedFetch(url, {
    method,
    headers: { 'User-Agent': USER_AGENT, ...headers },
    body,
    timeoutMs,
    fetchImpl,
    trace,
    signal,
    deadlineAt,
  });
  if (!res) return null;
  if (!res.ok) {
    if (Array.isArray(trace)) trace.push(`byse ${res.status} ${url}`);
    return null;
  }
  return res.json && typeof res.json === 'object' ? res.json : null;
}

/**
 * Resuelve un embed de Byse (`/e/<code>`, o `/d/<code>` de los blogs) a sus
 * fuentes directas. Devuelve [{url, format, quality, label}] o [].
 */
export async function extractByse(rawUrl, referer, opts = {}) {
  const pageUrl = byseEmbedUrl(rawUrl);
  if (!pageUrl) return [];
  const code = byseCodeOf(pageUrl);
  if (!code) return [];
  const origin = new URL(pageUrl).origin;
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_TIMEOUT);
  const budget = Math.max(1000, Math.min(Number(opts.byseTimeoutMs) || DEFAULT_TIMEOUT, 30000));
  const timeout = () => cappedTimeoutMs(Math.min(budget, Math.max(500, leftMs(deadlineAt))), deadlineAt);
  const trace = opts.trace;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const headers = embedHeaders(pageUrl, referer);
  const log = (line) => { if (Array.isArray(trace)) trace.push(`byse: ${line}`); };

  // 1. Detalles: dan el host real del reproductor (rota).
  const details = await jsonRequest(`${origin}/api/videos/${code}/embed/details`, { headers, timeoutMs: timeout(), fetchImpl, trace, signal: opts.signal, deadlineAt });
  if (!details) { log('sin detalles'); return []; }
  let frameUrl = String(details.embed_frame_url || '');
  if (!/^https?:\/\//.test(frameUrl)) frameUrl = pageUrl;
  let frameOrigin;
  try { frameOrigin = new URL(frameUrl).origin; } catch { log('frame inválido'); return []; }
  const frameHeaders = { ...embedHeaders(pageUrl, referer), Origin: frameOrigin, Referer: frameUrl };

  // 2. Ajustes: si el vídeo no pide captcha, se salta el reto. La API vive en
  // el origen del EMBED: comprobado en vivo (2026-12-26) contra Byse con frame
  // en otro dominio, `settings` responde 200 ahí y 403 «embedding from this
  // domain is not allowed» en el del frame. Se prueban los dos por si el sitio
  // cambia de forma, empezando por el del embed.
  let api = '';
  let apiHeaders = frameHeaders;
  let settings = null;
  for (const candidate of [origin, frameOrigin]) {
    if (!candidate || (api && candidate === api)) continue;
    const headers = candidate === origin ? embedHeaders(pageUrl, referer) : frameHeaders;
    const response = await jsonRequest(`${candidate}/api/videos/${code}/embed/settings`, {
      headers, timeoutMs: timeout(), fetchImpl, trace, signal: opts.signal, deadlineAt,
    });
    if (!response) continue;
    api = `${candidate}/api/videos/${code}/embed`;
    apiHeaders = headers;
    settings = response;
    break;
  }
  if (!api) { log('sin ajustes'); return []; }
  const needsCaptcha = settings ? settings.captcha_required !== false : true;

  // 3. (Opcional) atestación: el navegador nuevo genera una clave ECDSA, firma
  // el nonce y recibe un viewer/device id con el que pide el captcha.
  let cookie = '';
  let fingerprint = {};
  const challengeOrigin = new URL(api).origin;
  const challenge = await jsonRequest(`${challengeOrigin}/api/videos/access/challenge`, {
    method: 'POST', headers: { ...apiHeaders, 'Content-Length': '0' }, timeoutMs: timeout(), fetchImpl, signal: opts.signal, deadlineAt,
  }).catch(() => null);
  if (challenge && challenge.nonce && challenge.challenge_id) {
    const attest = await attestAccess(challengeOrigin, frameUrl, challenge, { timeoutMs: timeout(), fetchImpl, signal: opts.signal, trace, deadlineAt });
    if (attest) {
      cookie = `byse_viewer_id=${attest.viewer_id}; byse_device_id=${attest.device_id}`;
      fingerprint = { token: attest.token, viewer_id: attest.viewer_id, device_id: attest.device_id, confidence: attest.confidence };
    }
  }

  // 4. Captcha: reto + solución + token.
  let captchaToken = '';
  if (needsCaptcha) {
    captchaToken = await solveCaptcha(api, apiHeaders, { cookie, fingerprint, timeout, fetchImpl, signal: opts.signal, deadlineAt, log, powBudgetMs: Number(opts.bysePowBudgetMs) || POW_DEFAULT_BUDGET });
    if (!captchaToken) { log('captcha sin resolver'); return []; }
  }

  // 5. Playback: payload cifrado → JSON → fuentes.
  const playback = await jsonRequest(`${api}/playback`, {
    method: 'POST',
    headers: { ...apiHeaders, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(captchaToken ? { 'X-Captcha-Token': captchaToken } : {}) },
    body: JSON.stringify({ fingerprint }),
    timeoutMs: timeout(),
    fetchImpl,
    trace,
    signal: opts.signal,
    deadlineAt,
  });
  if (!playback || !playback.playback) { log('sin playback'); return []; }
  const clear = decryptBysePlayback(playback.playback);
  if (!clear) { log('payload ilegible'); return []; }
  const sources = byseSources(clear);
  log(`fuentes=${sources.length}`);
  return sources;
}

async function attestAccess(frameOrigin, frameUrl, challenge, { timeoutMs, fetchImpl, signal, trace, deadlineAt }) {
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const signature = sign('sha256', Buffer.from(String(challenge.nonce), 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    const attest = await jsonRequest(`${frameOrigin}/api/videos/access/attest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: frameOrigin, Referer: frameUrl },
      body: JSON.stringify({
        nonce: challenge.nonce,
        challenge_id: challenge.challenge_id,
        public_key: jwk,
        signature: signature.toString('base64url'),
      }),
      timeoutMs,
      fetchImpl,
      trace,
      signal,
      deadlineAt,
    });
    return attest && attest.viewer_id ? attest : null;
  } catch {
    return null;
  }
}

async function solveCaptcha(api, headers, { cookie, fingerprint, timeout, fetchImpl, signal, deadlineAt, log, powBudgetMs }) {
  const base = { ...headers, ...(cookie ? { Cookie: cookie } : {}) };
  const challenge = await jsonRequest(`${api}/captcha`, {
    method: 'POST',
    headers: { ...base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fingerprint }),
    timeoutMs: timeout(),
    fetchImpl,
    signal,
    deadlineAt,
  });
  if (!challenge || !challenge.pow_nonce || !challenge.pow_token) { log('reto incompleto'); return ''; }
  const difficulty = Number(challenge.pow_difficulty) || 0;
  // El reto se anuncia como «sha256-leading-zero-bits» y el bundle del
  // reproductor trae además un hash propio: se prueban los dos (SHA-256
  // primero, que resuelve 16 bits en ~50 ms; el propio tarda ~4 s) y decide el
  // servidor con la respuesta de `verify`.
  for (const algorithm of ['sha256', 'byse']) {
    const startedAt = Date.now();
    const solution = await solveBysePow(challenge.pow_nonce, difficulty, { budgetMs: powBudgetMs, signal, algorithm });
    if (!solution) { log(`pow ${algorithm} sin solución`); continue; }
    const verified = await jsonRequest(`${api}/captcha/verify`, {
      method: 'POST',
      headers: { ...base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pow_token: challenge.pow_token, solution, fingerprint }),
      timeoutMs: timeout(),
      fetchImpl,
      signal,
      deadlineAt,
    });
    if (verified && verified.token) {
      log(`pow ${algorithm} ok en ${Date.now() - startedAt} ms`);
      return String(verified.token);
    }
    log(`pow ${algorithm} rechazado`);
  }
  return '';
}
