// HDPlay4u (play4u.org / hdplay4u.tv / hdplay4u.net) — catálogo por IMDb, sin buscador.
//
//   Película: /watch/<imdb>            Serie: /series/<imdb>/s-XX/ep-YY
//
// La página trae en el HTML `window.__PA_PLAY__` (y `window.__PA_SERIES__` en
// series) con los streams del título; cada `m3u8_url` viene **sellada**:
// «pa!~» + base64url XOR con `window.__PA_SEAL_KEY__` (por defecto
// «pa4u-stream-seal-v1»). Algunos payloads llegan con un desafío `k`
// `{v:2,s,c,m,b}`: se resuelve el nonce n (SHA-256(s+n) === c), se deriva la
// clave SHA-256(s:n:pepper), se descifra `b` con un flujo XOR SHA-256 de
// contador y se aplican los parches JSON sobre el propio payload.
//
// Los CDN (furiosamedia.vip, neopulse.vip…) devuelven 302 a google.com sin
// `Referer: <sitio>/`, así que los streams salen con esa cabecera. El audio es
// multi-idioma (English, Hindi, Tamil, Telugu, Malayalam, Kannada…) y el
// catálogo es sobre todo cine indio y doblajes: es la fuente que cubre
// hindi/tamil/telugu del add-on.
import { createHash } from 'node:crypto';
import { fetchText } from './http.js';
import { LANGUAGE_LABELS, normalizeLanguage } from './languages.js';
import { parsePrefixedId } from './genericids.js';
import { getTitleInfoByTmdb } from './titleinfo.js';
import { cappedTimeoutMs, leftMs, mediaFormat, mediaIsTrailer, providerDeadlineAt, publicUrl, heightLabel, streamDisplayName } from './provider-common.js';

export const HDPLAY4U_SEAL_KEY = 'pa4u-stream-seal-v1';
// Pimienta del desafío v2; va en el cliente del sitio (no es un secreto).
export const HDPLAY4U_UNLOCK_PEPPER = 'f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926';

const MAX_STREAMS = 12;
const LANG_PRIORITY = { en: 0, hi: 1, ta: 2, te: 3, ml: 4, kn: 5, es: 6, pl: 7 };

/** Bases del sitio, en orden de intento (`hdplay4u.tv` y su espejo `.net`). */
export function hdplay4uBases(opts = {}) {
  const configured = String(opts.hdplay4uBase || process.env.HDPLAY4U_BASE || '').trim();
  // play4u.org es hoy el origen canónico de la familia (hdplay4u.tv redirige
  // la raíz a .net y el catálogo vive en .org); se prueban todos en orden.
  const bases = [configured, 'https://play4u.org', 'https://hdplay4u.tv', 'https://hdplay4u.net']
    .filter(Boolean)
    .map((base) => base.replace(/\/+$/, ''));
  return [...new Set(bases)];
}

/** URL de la ficha para una película o un episodio. */
export function hdplay4uPageUrl(base, kind, imdbId, season, episode) {
  const id = String(imdbId || '').toLowerCase();
  if (!/^tt\d{6,12}$/.test(id)) return '';
  if (kind === 'series') {
    const s = String(season).padStart(2, '0');
    const e = String(episode).padStart(2, '0');
    return `${base}/series/${id}/s-${s}/ep-${e}`;
  }
  return `${base}/watch/${id}`;
}

/** Deshace el sellado «pa!~»: base64url + XOR con la clave de la página. */
export function unsealHdplay4uUrl(sealed, key = HDPLAY4U_SEAL_KEY) {
  if (!sealed || typeof sealed !== 'string') return '';
  const raw = sealed.trim();
  if (!raw.startsWith('pa!~')) return /^https?:\/\//i.test(raw) ? raw : '';
  const pass = String(key || HDPLAY4U_SEAL_KEY);
  let b64 = raw.slice(4).replace(/-/g, '+').replace(/_/g, '/');
  if (b64.length % 4) b64 += '='.repeat(4 - (b64.length % 4));
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch { return ''; }
  let out = '';
  for (let i = 0; i < buf.length; i += 1) out += String.fromCharCode(buf[i] ^ pass.charCodeAt(i % pass.length));
  return /^https?:\/\//i.test(out) ? out : '';
}

/** Clave de sello de la página (o la de por defecto). */
export function hdplay4uSealKey(html) {
  const match = String(html || '').match(/__PA_SEAL_KEY__\s*[:=]\s*["']([^"']+)["']/);
  return match?.[1] || HDPLAY4U_SEAL_KEY;
}

/** Objeto de `window.<nombre> = {…}` con llaves balanceadas (o null). */
export function extractWindowJson(html, name) {
  const text = String(html || '');
  const token = `window.${name}`;
  const idx = text.indexOf(token);
  if (idx < 0) return null;
  const eq = text.indexOf('=', idx + token.length);
  if (eq < 0) return null;
  const start = text.indexOf('{', eq);
  if (start < 0 || start - eq > 32) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/**
 * Abre un payload bloqueado `k: {v:2,s,c,m,b}` aplicando sus parches JSON
 * sobre `target`. Devuelve true si lo consiguió.
 */
export function unlockHdplay4uPayload(target, challenge) {
  if (!target || !challenge || Number(challenge.v) !== 2 || !challenge.c || !challenge.b) return false;
  try {
    const digest = Buffer.from(String(challenge.c), 'hex');
    if (digest.length !== 32) return false;
    const salt = String(challenge.s || '');
    const maxNonce = Math.max(0, Math.min(2_000_000, Number(challenge.m) || 0));
    let nonce = -1;
    for (let n = 0; n <= maxNonce; n += 1) {
      if (createHash('sha256').update(`${salt}${n}`).digest().equals(digest)) { nonce = n; break; }
    }
    if (nonce < 0) return false;
    const key = createHash('sha256').update(`${salt}:${nonce}:${HDPLAY4U_UNLOCK_PEPPER}`).digest();
    const cipher = Buffer.from(String(challenge.b), 'base64');
    const plain = Buffer.allocUnsafe(cipher.length);
    const counter = Buffer.allocUnsafe(4);
    for (let offset = 0, block = 0; offset < cipher.length; offset += 32, block += 1) {
      counter.writeUInt32BE(block >>> 0, 0);
      const pad = createHash('sha256').update(key).update(counter).digest();
      const end = Math.min(32, cipher.length - offset);
      for (let j = 0; j < end; j += 1) plain[offset + j] = cipher[offset + j] ^ pad[j];
    }
    const patches = JSON.parse(plain.toString('utf8'));
    if (!Array.isArray(patches)) return false;
    for (const entry of patches) {
      if (!Array.isArray(entry) || entry.length < 2 || !Array.isArray(entry[0]) || !entry[0].length) continue;
      const [path, value] = entry;
      let cursor = target[path[0]];
      if (!cursor || typeof cursor !== 'object') continue;
      for (let i = 1; i < path.length - 1; i += 1) {
        const step = path[i];
        if (cursor[step] == null || typeof cursor[step] !== 'object') {
          cursor[step] = typeof path[i + 1] === 'number' ? [] : {};
        }
        cursor = cursor[step];
      }
      cursor[path[path.length - 1]] = value;
    }
    return true;
  } catch {
    return false;
  }
}

/** Idiomas de audio de un stream (nombres del sitio → códigos). */
export function hdplay4uLanguages(list) {
  const codes = [];
  for (const item of Array.isArray(list) ? list : []) {
    const label = typeof item === 'string' ? item : item?.name || item?.label || item?.code || '';
    const code = normalizeLanguage(String(label));
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

function qualityLabel(qualities) {
  const list = (Array.isArray(qualities) ? qualities : [])
    .map((q) => String(typeof q === 'string' ? q : q?.name || q?.label || '').match(/(\d{3,4})\s*p/i)?.[1])
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => b - a);
  return list.length ? heightLabel(list[0]) : '';
}

function absolutize(value, base) {
  if (!value) return '';
  try { return new URL(value, base).href; } catch { return ''; }
}

// Formato de una candidata del payload: manda la evidencia de la URL; las
// rutas de playlist de la familia (/range/, /hls/) son HLS aunque el token
// no lleve extensión.
function playlistFormatHint(url) {
  const value = String(url || '');
  return mediaFormat(value)?.format
    || (/\/(?:range|hls|playlist)(?:\/|$)|\.m3u8(?:[?#]|$)/i.test(value) ? 'HLS' : '');
}

function episodeHls(series, season, episode, sealKey) {
  const record = series?.seasons?.[String(season)]?.episodes?.[String(episode)];
  return record?.hls ? unsealHdplay4uUrl(record.hls, sealKey) : '';
}

/** Streams utilizables de un payload ya desbloqueado. */
export function hdplay4uStreams(play, series, kind, season, episode, sealKey, pageUrl) {
  const item = play?.item;
  if (!item) return [];
  const inlineMatches = kind !== 'series'
    || (Number(item.season) === Number(season) && Number(item.episode) === Number(episode));
  const fallbackHls = kind === 'series' ? episodeHls(series, season, episode, sealKey) : '';
  const out = [];
  const inline = inlineMatches && Array.isArray(play?.streams) ? play.streams : [];
  for (const stream of inline) {
    const master = unsealHdplay4uUrl(stream?.m3u8_url || stream?.url || stream?.src || stream?.hls, sealKey);
    if (!master) continue;
    const absolute = absolutize(master, pageUrl);
    out.push({
      url: absolute,
      format: playlistFormatHint(absolute),
      languages: hdplay4uLanguages(Array.isArray(stream?.languages) ? stream.languages : item.languages),
      quality: qualityLabel(Array.isArray(stream?.qualities) ? stream.qualities : item.qualities),
    });
  }
  // El desafío puede rellenar la URL directa en el propio ítem (video_url)
  // en vez de en streams[]: se acepta como candidata más.
  const itemUrl = unsealHdplay4uUrl(item?.video_url || item?.hls || item?.stream_url || item?.m3u8_url, sealKey);
  if (itemUrl) {
    const absolute = absolutize(itemUrl, pageUrl);
    if (!out.some((entry) => entry.url === absolute)) {
      out.push({
        url: absolute,
        format: playlistFormatHint(absolute),
        languages: hdplay4uLanguages(Array.isArray(item?.languages) ? item.languages : []),
        quality: qualityLabel(Array.isArray(item?.qualities) ? item.qualities : []),
      });
    }
  }
  if (!out.length && fallbackHls) {
    const record = series?.seasons?.[String(season)]?.episodes?.[String(episode)];
    const absolute = absolutize(fallbackHls, pageUrl);
    out.push({
      url: absolute,
      format: playlistFormatHint(absolute),
      languages: hdplay4uLanguages(Array.isArray(record?.languages) ? record.languages : []),
      quality: qualityLabel(Array.isArray(record?.qualities) ? record.qualities : []),
    });
  }
  return out;
}

function buildStream(entry, base, kind, season, episode) {
  const url = publicUrl(entry.url);
  if (!url) return null;
  const languages = entry.languages.length ? entry.languages : [];
  const langLabel = languages.map((code) => LANGUAGE_LABELS[normalizeLanguage(code) || code] || code).filter(Boolean).join('+');
  const format = entry.format || playlistFormatHint(url.href);
  const stream = {
    name: streamDisplayName(['HDPlay4u', langLabel, entry.quality, format || 'HLS']),
    title: [
      langLabel,
      entry.quality,
      kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '',
    ].filter(Boolean).join(' · '),
    url: url.href,
    // El CDN compara el Referer con el sitio: sin él responde 302 a google.com.
    behaviorHints: { notWebReady: true, proxyHeaders: { request: { Referer: `${base}/` }, response: {} } },
  };
  if (format) {
    stream.format = format;
    stream.behaviorHints.format = format;
  }
  if (languages.length) stream.audioLanguage = languages[0];
  return stream;
}

export async function resolveHdplay4u(type, rawId, opts = {}) {
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'hdplay4u');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  const deadlineAt = providerDeadlineAt(opts, 12000);
  const scoped = { ...opts, deadlineAt };
  let imdbId = parsed.imdbId ? String(parsed.imdbId).toLowerCase() : '';
  if (!imdbId && parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
    imdbId = info?.imdbId ? String(info.imdbId).toLowerCase() : '';
  }
  if (!imdbId && parsed.slug) {
    // Columna del sitio con un slug/URL: se usa tal cual con la base del sitio.
    const base = hdplay4uBases(opts)[0];
    const pageUrl = /^https?:\/\//i.test(parsed.slug) ? parsed.slug : `${base}/watch/${parsed.slug.replace(/^\/+/, '')}`;
    return resolvePage(pageUrl, base, kind, season, episode, scoped, deadlineAt);
  }
  if (!imdbId) return [];

  for (const base of hdplay4uBases(opts)) {
    if (leftMs(deadlineAt) <= 0) break;
    const pageUrl = hdplay4uPageUrl(base, kind, imdbId, season, episode);
    if (!pageUrl) return [];
    const streams = await resolvePage(pageUrl, base, kind, season, episode, scoped, deadlineAt);
    if (streams.length) return streams;
  }
  return [];
}

async function resolvePage(pageUrl, base, kind, season, episode, opts, deadlineAt) {
  const page = await fetchText(pageUrl, {
    referer: `${base}/`,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    timeoutMs: cappedTimeoutMs(opts.hdplay4uTimeoutMs || 8000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!page || !page.text.includes('__PA_PLAY__')) return [];

  const sealKey = hdplay4uSealKey(page.text);
  const play = extractWindowJson(page.text, '__PA_PLAY__');
  const series = extractWindowJson(page.text, '__PA_SERIES__');
  if (!play?.item) return [];
  if (play.k) {
    unlockHdplay4uPayload({ p: play, c: series || {} }, play.k);
    delete play.k;
  }

  const entries = hdplay4uStreams(play, series, kind, season, episode, sealKey, page.url || pageUrl);
  if (entries.length && Array.isArray(opts.trace)) {
    const desc = entries.slice(0, 3).map((entry) => {
      try {
        const u = new URL(entry.url);
        const segs = u.pathname.split('/').filter(Boolean).slice(0, 2).map((seg) => seg.slice(0, 24)).join('/');
        return `${u.hostname}/${segs} ext=${/\.[a-z0-9]+$/i.test(u.pathname)} fmt=${entry.format || '-'}`;
      } catch { return '?'; }
    }).join(' | ');
    opts.trace.push(`hdplay4u: ${entries.length} candidatas (${desc})`);
  }
  if (!entries.length) {
    // Último recurso: másteres en claro en el HTML (las variantes /range/ son
    // las que reproduce el reproductor de la familia play4u).
    const urls = [...page.text.matchAll(/https?:\/\/[^\s"'<>\\]+?\.m3u8(?:\?[^\s"'<>\\]*)?/gi)]
      .map((m) => m[0].replace(/&amp;/g, '&'));
    const ordered = [...urls.filter((u) => /\/range\//i.test(u)), ...urls];
    const seenFallback = new Set();
    const streams = [];
    for (const url of ordered) {
      if (seenFallback.has(url) || mediaIsTrailer(url, '')) continue;
      seenFallback.add(url);
      const stream = buildStream({ url, languages: [], quality: '' }, base, kind, season, episode);
      if (stream) streams.push(stream);
      if (streams.length >= 4) break;
    }
    return streams;
  }

  entries.sort((a, b) => {
    const rank = (entry) => Math.min(...(entry.languages.length ? entry.languages : ['zz']).map((code) => LANG_PRIORITY[code] ?? 2));
    return rank(a) - rank(b);
  });

  const streams = [];
  const seen = new Set();
  for (const entry of entries) {
    if (streams.length >= MAX_STREAMS) break;
    if (seen.has(entry.url)) continue;
    const stream = buildStream(entry, base, kind, season, episode);
    if (!stream) continue;
    seen.add(entry.url);
    streams.push(stream);
  }
  return streams;
}
