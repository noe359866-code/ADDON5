// Unlimplay (unlimplay.com) — extractor directo de su reproductor por ID
// IMDb (familia dooplay):
//   película: /f/embed/movie/{imdb}
//   serie:    /f/embed/tv/{imdb}/{season}/{episode}
// El embed publica un token de sesión (ULP_SESSION_TOKEN, HMAC ~5 min) y el
// mapa de proveedores (finalizePlayer). Con ese token se llama a la API de
// extracción de Unlimplay:
//   POST /f.php?_hlsextract=1  (X-ULP-Token)  {"url":"<proveedor>"}
// que devuelve los streams directos (HLS/MP4) de cada proveedor. Si nada
// sale no se entrega nada: el resolver descarta cualquier externalUrl
// (embeds prohibidos). El host bloquea datacenters, así que en CI puede
// venir vacío; en residencial funciona.
import { fetchGuarded, readTextTruncated } from './http.js';
import { parsePrefixedId } from './genericids.js';
import { publicUrl, streamOf } from './provider-common.js';
import { normalizeLanguage } from './languages.js';

const SITE_RE = /^https?:\/\/(?:www\.)?unlimplay\.com\/f\/embed\/(movie|tv)\/(tt\d{6,12})(?:\/(\d{1,4})\/(\d{1,4}))?/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico|js|css|woff2?)$/i;
const PROVIDER_HINTS = [
  'voe', 'wish', 'filemoon', 'morencius', 'fastream', 'dood', 'vibuxer',
  'streamhg', 'filelions', 'vidhide', 'luluvdo', 'streamtape', 'mixdrop',
  'upstream', 'rabbitstream', 'vimeos',
];

export function unlimplayBase(opts = {}) {
  return String(opts.unlimplayBase || process.env.UNLIMPLAY_BASE || 'https://unlimplay.com').replace(/\/+$/, '');
}

/** URL de Unlimplay → { imdbId, kind, season, episode } o null. */
export function parseUnlimplayUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_RE);
  if (!match) return null;
  return {
    imdbId: match[2].toLowerCase(),
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function unlimplayUrl(base, imdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/f/embed/tv/${imdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/f/embed/movie/${imdbId}`;
}

// ——— Token de sesión y proveedores del embed ———

export function extractUlpToken(html) {
  if (!html) return null;
  const patterns = [
    /ULP_SESSION_TOKEN\s*=\s*"([^"]+)"/i,
    /ULP_SESSION_TOKEN\s*=\s*'([^']+)'/i,
    /["']x-ulp-token["']\s*:\s*["']([^"']+)["']/i,
    /data-x-ulp-token\s*=\s*["']([^"']+)["']/i,
  ];
  for (const pattern of patterns) {
    const match = String(html).match(pattern);
    if (match && match[1].trim().length > 16) return match[1].trim();
  }
  return null;
}

/**
 * Categoría de audio de un servidor de Unlimplay según la clave del mapa
 * finalizePlayer: latino/castellano/español → es; «subtitulado» es audio
 * original (inglés) con subtítulos en español.
 */
function categoryLanguage(category) {
  const key = String(category || '').trim().toLowerCase();
  if (/subtitul|subbed|^sub$/i.test(key)) return 'en';
  return normalizeLanguage(key);
}

/**
 * Proveedores del objeto finalizePlayer({ latino: { voe: url… } }) con el
 * idioma de su categoría: [{ url, language }] en orden de aparición.
 */
export function extractFinalizePlayerEntries(html) {
  const text = String(html);
  const idx = text.indexOf('finalizePlayer(');
  if (idx < 0) return [];
  const start = text.indexOf('{', idx);
  if (start < 0) return [];
  let depth = 0;
  let end = -1;
  const limit = Math.min(start + 80000, text.length);
  for (let i = start; i < limit; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return [];
  const blob = text.slice(start, end + 1);

  // Claves de primer nivel ({ latino: {...}, subtitulado: {...} }): su
  // posición en el blob dice a qué categoría pertenece cada URL.
  const keys = [];
  let level = 0;
  for (let i = 0; i < blob.length; i += 1) {
    const ch = blob[i];
    if (ch === '{') { level += 1; continue; }
    if (ch === '}') { level -= 1; continue; }
    if (level !== 1) continue;
    // Solo el arranque de la clave (no sus sufijos: «atino», «tino»…).
    if (i > 0 && /[A-Za-z0-9_$]/.test(blob[i - 1])) continue;
    const rest = blob.slice(i);
    const quoted = rest.match(/^["']([^"']+)["']\s*:/);
    const plain = rest.match(/^([A-Za-z_$][\w$]*)\s*:/);
    const match = quoted || plain;
    if (match) keys.push({ index: i, name: match[1] });
  }

  const entries = [];
  const seen = new Set();
  for (const match of blob.matchAll(/https?:\/\/[^"\s]+/g)) {
    const raw = match[0].replace(/\\\//g, '/').replace(/&quot;.*$/, '').replace(/[",;]+$/, '');
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    let category = '';
    for (const key of keys) {
      if (key.index <= match.index) category = key.name;
      else break;
    }
    entries.push({ url: raw, language: categoryLanguage(category) });
  }
  return entries;
}

/** URLs de proveedores del objeto finalizePlayer({ latino: { voe: url… } }). */
export function extractFinalizePlayerUrls(html) {
  return extractFinalizePlayerEntries(html).map((entry) => entry.url);
}

function isProviderUrl(rawUrl) {
  if (!rawUrl) return false;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return false; }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (NON_VIDEO_RE.test(path)) return false;
  if (/unlimplay\.com$/.test(host)) return false;
  const like = path.includes('/v/') || path.includes('/e/') || path.includes('/embed')
    || path.includes('/player/') || PROVIDER_HINTS.some((hint) => host.includes(hint));
  return like;
}

/** Proveedores del embed como [{ url, language }]: primero el mapa
 * finalizePlayer (con su categoría de audio), luego el escaneo suelto. */
export function extractProviderEntries(html, embedUrl) {
  const entries = extractFinalizePlayerEntries(html);
  const seen = new Set(entries.map((entry) => entry.url));
  for (const match of String(html).matchAll(/https?:\/\/[^"'<>\\\s]+/g)) {
    const raw = match[0].replace(/\\\//g, '/');
    const clean = publicUrl(raw, embedUrl)?.href || raw;
    if (isProviderUrl(clean) && !seen.has(clean)) {
      seen.add(clean);
      entries.push({ url: clean, language: '' });
    }
  }
  return entries.slice(0, 24);
}

export function extractProviderUrls(html, embedUrl) {
  return extractProviderEntries(html, embedUrl).map((entry) => entry.url);
}

// ——— Extracción por proveedor vía /f.php?_hlsextract=1 ———

async function fetchUlp(url, { method = 'GET', headers = {}, body, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(String(url), { method, body, headers, signal: controller.signal }, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    let text = '';
    text = await readTextTruncated(res, 4194304);
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text, json: payload };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function unlimplayFormat(url) {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  if (path.endsWith('.mp4')) return 'MP4';
  if (path.endsWith('.m4v')) return 'M4V';
  if (path.endsWith('.mkv')) return 'MKV';
  if (path.endsWith('.webm')) return 'WEBM';
  if (path.endsWith('.mov')) return 'MOV';
  if (path.endsWith('.avi')) return 'AVI';
  return '';
}

async function tryUnlimplayDirect(target, opts) {
  const base = unlimplayBase(opts);
  const timeoutMs = opts.unlimplayTimeoutMs || 3000;
  const budgetMs = opts.unlimplayBudgetMs || 6500;
  const startedAt = Date.now();
  const embedUrl = unlimplayUrl(base, target.imdbId, target.kind, target.season, target.episode);
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const browserHeaders = {
    'User-Agent': UA,
    Referer: `${base}/`,
    Origin: base,
    'Sec-Fetch-Dest': 'iframe',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin',
  };

  const embed = await fetchUlp(embedUrl, { ...request, headers: browserHeaders });
  if (!embed?.ok || !embed.text) throw new Error('Unlimplay: embed no disponible');
  const html = embed.text;
  const token = extractUlpToken(html);
  if (!token) throw new Error('Unlimplay: sin token de sesión');

  const providerEntries = extractProviderEntries(html, embedUrl);
  if (!providerEntries.length) throw new Error('Unlimplay: sin proveedores en el embed');

  const headersPlayback = { 'User-Agent': UA, Referer: embedUrl, Origin: base };
  const byUrl = new Map();

  const extractOne = async (entry) => {
    const providerUrl = typeof entry === 'string' ? entry : entry.url;
    const language = typeof entry === 'string' ? '' : entry.language;
    if (Date.now() - startedAt > budgetMs) return;
    const res = await fetchUlp(`${base}/f.php?_hlsextract=1`, {
      ...request,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: '*/*',
        Referer: embedUrl,
        Origin: base,
        'User-Agent': UA,
        'X-ULP-Token': token,
      },
      body: JSON.stringify({ url: providerUrl }),
      timeoutMs: Math.max(500, Math.min(5000, budgetMs - (Date.now() - startedAt))),
    });
    const streams = res?.json?.streams;
    if (!Array.isArray(streams)) return;
    for (const rawStream of streams) {
      if (typeof rawStream !== 'string') continue;
      const url = publicUrl(rawStream.replace(/\\\//g, '/'), base);
      if (!url || NON_VIDEO_RE.test(url.pathname)) continue;
      const format = unlimplayFormat(url);
      const stream = streamOf({
        site: 'unlimplay', url: url.href, format,
        provider: url.hostname.replace(/^www\./, ''), kind: target.kind,
        season: target.season, episode: target.episode, headers: headersPlayback,
        language,
      });
      stream.name = ['Unlimplay', format].filter(Boolean).join(' · ');
      if (!byUrl.has(stream.url)) byUrl.set(stream.url, stream);
    }
  };

  // En tandas para no disparar el presupuesto con 25 peticiones lentas.
  for (let i = 0; i < providerEntries.length && byUrl.size < 8; i += 6) {
    if (Date.now() - startedAt > budgetMs) break;
    await Promise.all(providerEntries.slice(i, i + 6).map(extractOne));
  }

  const streams = [...byUrl.values()].slice(0, 8);
  if (!streams.length) throw new Error('Unlimplay sin fuentes directas');
  if (Array.isArray(opts.trace)) opts.trace.push(`unlimplay: ${streams.length} directos`);
  return streams;
}

/** Extractor directo de Unlimplay; sin directo no entrega nada (sin embeds). */
export async function resolveUnlimplay(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let imdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseUnlimplayUrl(raw);
  if (site) {
    imdbId = site.imdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'unlimplay');
    // Sin prefijo propio, un ID IMDb pelado también vale (su ruta oficial).
    const pelado = /^tt\d{6,12}$/i.test(raw) ? { imdbId: raw.toLowerCase(), kind, season, episode } : null;
    const candidate = parsed || pelado;
    if (!candidate || !candidate.imdbId) return [];
    imdbId = candidate.imdbId;
    kind = candidate.kind;
    season = candidate.season;
    episode = candidate.episode;
  }

  if (opts.unlimplayDirect !== false) {
    try {
      const direct = await tryUnlimplayDirect({ imdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`unlimplay: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
