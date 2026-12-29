// CineSrc (cinesrc.st) — extractor directo de su reproductor embebido.
// Protocolo (sin navegador):
//   1. GET /api/signature → token de telemetría;
//   2. el blob `v1.1~<clave RSA-OAEP>~<iv>~<ct>` cifra (AES-256-GCM tras XOR)
//      la telemetría [clave,valor,…] con ese token y el fingerprint del
//      reproductor;
//   3. POST al embed (/embed/movie|tv/…) como server action de Next.js
//      (`Next-Action`, descubierto en los chunks del sitio porque rota en
//      cada despliegue) con [id, tipo, temporada, episodio, blob, servidor];
//   4. la respuesta (payload Flight) trae `version.iv.ciphertext` cifrado
//      con la clave fija del reproductor → JSON con las URLs directas.
// Servidores en orden: Nebula, Storm, Frost, Breeze, Rain, Mist. Si nada
// sale no se entrega nada: el resolver descarta cualquier externalUrl
// (embeds prohibidos). Los IDs IMDb pasan por Cinemeta.
import { guardedFetch } from './http.js';
import { constants, createCipheriv, createDecipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';
import { providerDeadlineAt, publicUrl, streamOf } from './provider-common.js';

const SITE_URL = /^https?:\/\/(?:www\.)?cinesrc\.st\/(?:embed\/)?(movie|tv)\/(\d{1,10})(?:[/?#]|$)/i;
const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';
const SERVERS = ['nebula', 'storm', 'frost', 'breeze', 'rain', 'mist'];
// Último recurso si el descubrimiento en chunks no encuentra el token
// vigente (rota por despliegue; el descubrimiento manda).
const FALLBACK_ACTION_ID = '7e170c9067504bd743795f8c4d938925469d8ff269';
const RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCFplzWaLwhwOrmKuhe6Vghq4RU
NBjis9AUEl9Vw6r3CHz8aQGncnNgQ0t1oChO7I7EVs2oKcOrBNfhg+8aP4gURUoU
Xuk9M8M7OdeVvB2rTxiYIX+mvoslyTuAVRTWTvL5qQu9tZ84PfBCd6vFxku20TmF
MYYm2zpuXzCI4mmBewIDAQAB
-----END PUBLIC KEY-----`;
const RESPONSE_KEY_B64 = 'JWmlRlgGKC3MLQihZMqx/hW276z1FolQ8QRePYWhn/E=';
const FINGERPRINT = {
  tz: 'Asia/Calcutta',
  lang: 'en-GB',
  langs: 'en-GB,en-US,en',
  pf: 'Linux armv81',
  cm: true,
  dpr: 2,
  sw: 360,
  sh: 806,
  cd: 24,
  cvs: '6398717e3beb0e320556d5fb2077d04aaae6041ca9f2e8e6a2e912a156849ee1',
  wgl: 'ANGLE (ARM, Mali-G57 MC2, OpenGL ES 3.2)|Google Inc. (ARM)',
  jit: '0.5999999046325684,0.9000000953674316,0.9000000953674316,0.5999999046325684,0.2999997138977051',
};
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico)$/i;

export function cineSrcBase(opts = {}) {
  return String(opts.cineSrcBase || process.env.CINESRC_BASE || 'https://cinesrc.st').replace(/\/+$/, '');
}

/** URL del sitio (…/embed/movie/278) → { tmdbId, kind, season, episode }. */
export function parseCineSrcUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  if (!match) return null;
  const query = String(rawId).includes('?') ? String(rawId).slice(String(rawId).indexOf('?')) : '';
  const params = new URLSearchParams(query);
  // `?s=abc` produciría NaN y una URL rota («?s=NaN»): solo enteros.
  const posInt = (value) => {
    if (value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: posInt(params.get('s')),
    episode: posInt(params.get('e')),
  };
}

export function cinesrcUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/embed/tv/${tmdbId}?s=${season ?? 1}&e=${episode ?? 1}`
    : `${base}/embed/movie/${tmdbId}`;
}

// ——— Transporte POST acotado (el resto del repo corre en GET) ———

async function fetchCs(url, { method = 'GET', headers = {}, body = undefined, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const res = await guardedFetch(url, { method, body, headers, timeoutMs, capBytes: 2097152, fetchImpl, trace });
  return res && { status: res.status, ok: res.ok, text: res.text, json: res.json, headers: res.headers };
}

async function fetchTextCs(url, opts, headers) {
  const res = await fetchCs(url, { ...opts, headers });
  return res?.ok ? res.text : '';
}

// ——— Descubrimiento del token de server action en los chunks de Next.js ———

async function discoverActionIds(embedUrl, base, opts) {
  const timeoutMs = opts.cineSrcTimeoutMs || 3000;
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const html = await fetchTextCs(embedUrl, request, { 'User-Agent': UA, Referer: `${base}/` });
  if (!html) return [FALLBACK_ACTION_ID];
  const chunkPaths = [...new Set([...html.matchAll(/\/_next\/static\/chunks\/[^\s"'<>]+\.js/g)]
    .map((m) => m[0]))].slice(0, 24);
  if (!chunkPaths.length) return [FALLBACK_ACTION_ID];
  const codes = await Promise.all(chunkPaths.map((path) => (
    fetchTextCs(`${base}${path}`, request, { 'User-Agent': UA, Referer: `${base}/` })
  )));
  const found = [];
  const seen = new Set();
  for (const code of codes) {
    for (const match of code.matchAll(/createServerReference\("([a-f0-9]{32,64})"[^)]*?"([A-Za-z0-9_]+)"/g)) {
      if (seen.has(match[1])) continue;
      seen.add(match[1]);
      found.push({ id: match[1], name: match[2] });
    }
  }
  if (!found.length) return [FALLBACK_ACTION_ID];
  const rank = (entry) => (/stream/i.test(entry.name) ? 0 : /provider/i.test(entry.name) ? 1 : 2);
  found.sort((a, b) => rank(a) - rank(b));
  return found.slice(0, 8).map((entry) => entry.id);
}

// ——— Blob de telemetría (el que el reproductor manda con la petición) ———

function telemetryBlob(token, pathname) {
  const nonce = randomBytes(16);
  const salt = randomBytes(16);
  const aesKey = randomBytes(32);
  const iv = randomBytes(12);
  const fields = {
    _r: 1.1,
    _k: new Date().toISOString(),
    _m: UA,
    _n1l: 'i3Dguw==',
    _x: nonce.toString('base64'),
    _q: salt.toString('base64'),
    _j: token,
    _n25: 'mtD6yA==',
    _w: pathname,
    _f: FINGERPRINT,
  };
  const flattened = [];
  for (const [key, value] of Object.entries(fields)) flattened.push(key, value);
  const plain = Buffer.from(JSON.stringify(flattened), 'utf8');
  const xored = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i += 1) xored[i] = plain[i] ^ aesKey[i % aesKey.length];
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
  const encrypted = Buffer.concat([cipher.update(xored), cipher.final(), cipher.getAuthTag()]);
  const wrappedKey = publicEncrypt(
    { key: RSA_PUBLIC_KEY, padding: 4 /* RSA_PKCS1_OAEP_PADDING */, oaepHash: 'sha256' },
    aesKey,
  );
  return ['v1.1', wrappedKey.toString('base64'), iv.toString('base64'), encrypted.toString('base64')].join('~');
}

function decryptResponse(text) {
  const key = Buffer.from(RESPONSE_KEY_B64, 'base64');
  for (const line of String(text).split('\n').slice(0, 6)) {
    const colon = line.indexOf(':');
    if (colon < 0 || colon > 3) continue;
    const payload = line.slice(colon + 1).trim().replace(/^"|"$/g, '');
    const parts = payload.split('.');
    if (parts.length < 3) continue;
    try {
      const iv = Buffer.from(parts[1], 'base64');
      const joined = Buffer.from(parts[2], 'base64');
      if (iv.length !== 12 || joined.length <= 16) continue;
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(joined.subarray(-16));
      const plain = Buffer.concat([decipher.update(joined.subarray(0, -16)), decipher.final()]);
      return JSON.parse(plain.toString('utf8'));
    } catch { /* línea siguiente */ }
  }
  return null;
}

function extractEntries(parsed) {
  if (!parsed || typeof parsed !== 'object') return [];
  const candidates = [];
  if (Array.isArray(parsed.url)) candidates.push(...parsed.url);
  if (Array.isArray(parsed.sources)) candidates.push(...parsed.sources);
  if (Array.isArray(parsed)) candidates.push(...parsed);
  if (typeof parsed.url === 'string') candidates.push(parsed);
  if (parsed.data && typeof parsed.data === 'object') candidates.push(...extractEntries(parsed.data));
  return candidates
    .map((entry) => (typeof entry === 'string' ? { url: entry } : entry))
    .filter((entry) => entry && typeof (entry.url || entry.file || entry.src) === 'string');
}

function sourceFormat(url, type) {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  if (path.endsWith('.mp4')) return 'MP4';
  if (path.endsWith('.m4v')) return 'M4V';
  if (path.endsWith('.mkv')) return 'MKV';
  if (path.endsWith('.webm')) return 'WEBM';
  if (path.endsWith('.mov')) return 'MOV';
  if (path.endsWith('.avi')) return 'AVI';
  const declared = String(type || '').trim().toLowerCase();
  if (declared === 'mp4' || declared === 'fmp4') return 'MP4';
  if (declared === 'mkv') return 'MKV';
  if (declared === 'webm') return 'WEBM';
  if (declared === 'mpd' || declared === 'dash') return 'DASH';
  return '';
}

function cinesrcQuality(entry) {
  const raw = entry?.quality || entry?.resolution || (entry?.height ? `${entry.height}p` : '');
  const match = String(raw).match(/(\d{3,4})\s*p/i);
  if (match) return `${match[1]}p`;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 100 ? `${Math.round(n)}p` : '';
}

// El token puede venir como JSON (token/signature, plano o bajo data) o en
// texto plano: se aceptan las formas que el endpoint ha expuesto.
function signatureTokenOf(res) {
  if (!res?.ok) return null;
  const json = res.json;
  const candidates = [
    typeof json === 'string' ? json : null,
    typeof json?.data === 'string' ? json.data : null,
    json?.token, json?.data?.token, json?.signature, json?.data?.signature, json?.key, json?.data?.key,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (typeof candidate === 'number') return String(candidate);
  }
  const text = String(res.text || '').trim();
  return /^[A-Za-z0-9._~+\-/=]{8,512}$/.test(text) ? text : null;
}

async function tryCineSrcDirect(target, opts) {
  const base = cineSrcBase(opts);
  const timeoutMs = opts.cineSrcTimeoutMs || 3000;
  // Acotado al presupuesto que fijó el resolver (8,5 s por defecto): con un
  // presupuesto interno mayor el proveedor seguía trabajando cuando ya se
  // había descartado su resultado, y sus streams no llegaban nunca.
  const budgetMs = Math.max(0, Math.min(opts.cineSrcBudgetMs || 8500, providerDeadlineAt(opts, 8500) - Date.now()));
  const startedAt = Date.now();
  const embedUrl = cinesrcUrl(base, target.tmdbId, target.kind, target.season, target.episode);
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };

  // El reproductor pide la firma desde la propia página del embed: ese es
  // el Referer que el endpoint espera.
  const signature = await fetchCs(`${base}/api/signature`, {
    ...request, headers: { 'User-Agent': UA, Referer: embedUrl, Accept: 'application/json' },
  });
  const token = signatureTokenOf(signature);
  if (!token) {
    if (Array.isArray(opts.trace)) {
      const contentType = signature?.headers?.get?.('content-type') || '-';
      const keys = signature?.json && typeof signature.json === 'object'
        ? Object.keys(signature.json).slice(0, 6).join(',') || '-'
        : '-';
      opts.trace.push(`cinesrc: signature HTTP ${signature?.status ?? 'sin respuesta'} tipo=${contentType} claves=${keys} len=${String(signature?.text || '').length}`);
    }
    throw new Error('CineSrc: sin token de telemetría');
  }

  const candidates = Array.isArray(opts.cineSrcActionIds) && opts.cineSrcActionIds.length
    ? opts.cineSrcActionIds.map(String)
    : await discoverActionIds(embedUrl, base, opts);
  const blob = telemetryBlob(token, new URL(embedUrl).pathname);
  const servers = Array.isArray(opts.cineSrcServers) && opts.cineSrcServers.length
    ? opts.cineSrcServers.map((s) => String(s).toLowerCase())
    : SERVERS;
  const headersPlayback = { 'User-Agent': UA, Referer: embedUrl };

  let attempts = 0;
  for (const actionId of candidates) {
    let actionWorked = false;
    for (const server of servers) {
      if (attempts >= 20 || Date.now() - startedAt > budgetMs) throw new Error('CineSrc: presupuesto agotado');
      attempts += 1;
      const payload = [
        String(target.tmdbId),
        target.kind === 'series' ? 'show' : 'movie',
        target.kind === 'series' ? String(target.season ?? 1) : '$undefined',
        target.kind === 'series' ? String(target.episode ?? 1) : '$undefined',
        blob,
        server,
      ];
      const res = await fetchCs(embedUrl, {
        ...request,
        method: 'POST',
        headers: {
          'User-Agent': UA,
          Referer: embedUrl,
          Accept: 'text/x-component',
          'Content-Type': 'text/plain;charset=UTF-8',
          'Next-Action': actionId,
        },
        body: JSON.stringify(payload),
      });
      if (!res?.text) continue;
      const parsed = decryptResponse(res.text);
      if (!parsed) continue;
      actionWorked = true;
      const streams = [];
      const seen = new Set();
      for (const entry of extractEntries(parsed)) {
        const rawUrl = String(entry.url || entry.file || entry.src).trim();
        const url = publicUrl(rawUrl, base);
        if (!url || NON_VIDEO_RE.test(url.pathname)) continue;
        const format = sourceFormat(url, entry.type);
        const quality = cinesrcQuality(entry);
        const providerLabel = String(entry.provider || entry.name || server).trim();
        const stream = streamOf({
          site: 'cinesrc', url: url.href, format, quality,
          provider: providerLabel, kind: target.kind, season: target.season, episode: target.episode,
          headers: headersPlayback,
          language: entry.language || entry.audioLanguage || entry.audio || entry.lang || '',
        });
        stream.name = ['CineSrc', format, quality].filter(Boolean).join(' · ');
        if (seen.has(stream.url)) continue;
        seen.add(stream.url);
        streams.push(stream);
        if (streams.length >= 8) break;
      }
      if (streams.length) {
        if (Array.isArray(opts.trace)) opts.trace.push(`cinesrc: ${streams.length} directos vía ${server}`);
        return streams;
      }
    }
    if (actionWorked) break; // la acción es la buena; los servidores no dieron nada
  }
  throw new Error('CineSrc sin fuentes directas');
}

/** Extractor directo de CineSrc; sin directo no entrega nada (sin embeds). */
export async function resolveCineSrc(type, rawId, opts = {}) {
  const site = parseCineSrcUrl(rawId);
  let tmdbId = site ? site.tmdbId : '';
  let kind = site ? site.kind : (type === 'series' ? 'series' : 'movie');
  let season = site ? site.season : undefined;
  let episode = site ? site.episode : undefined;

  if (!tmdbId) {
    const generic = parseGenericId(rawId, type);
    if (!generic) return [];
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
    tmdbId = generic.tmdbId || '';
    if (!tmdbId && generic.imdbId) {
      const meta = await cinemetaMeta(kind, generic.imdbId, opts);
      tmdbId = meta ? meta.tmdbId : '';
    }
  }
  if (!tmdbId) return [];

  if (opts.cineSrcDirect !== false) {
    try {
      const direct = await tryCineSrcDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`cinesrc: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
