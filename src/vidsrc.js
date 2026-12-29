// VidSrc (familia vidsrcme/vidsrc.to/vidsrc.sbs/…) — embed por ID TMDb.
//
// A diferencia del reproductor web, la cadena de VidSrc se puede seguir sin
// navegador. La página /embed/{movie|tv}/… incrusta el reproductor por
// iframe y hoy ofrece tres vías: (1) data-api — el atributo data-api del
// iframe devuelve JSON con el reproductor; de su CONFIG se lee `api` (o
// `streamBase`+temporada/episodio) y ese endpoint da `stream_urls` en claro
// o cifradas con un WASM adjunto; (2) hashes — el reproductor lista
// servidores con data-hash y cada /rcp/{hash} declara un `src:'…'` que
// termina en /prorcp/… con el máster en claro (`file:'…'`) o en un payload
// descifrable (src/vidsrc-decoder.js); (3) la clásica /rcp/ empaquetada
// P.A.C.K.E.R. Si ningún espejo da un HLS directo, se intenta el respaldo
// NXSHA (web.nxsha.app) y, en última instancia, se devuelve [] (embeds
// prohibidos).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { fetchGuarded, fetchText, readBytesCapped } from './http.js';
import { unpackEval } from './hostextract.js';
import { unpackPacker } from './packer.js';
import { decryptVidSrc, VID_SRC_DECRYPTORS } from './vidsrc-decoder.js';
import { tmdbIdFor } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { cappedTimeoutMs, leftMs, normalizeSubtitles, mediaFormat, providerDeadlineAt, streamDisplayName } from './provider-common.js';

// vidsrc.pm fuera: 404 en la raiz y 500 en /embed (auditoria 2026-12-26).
// Primero los espejos medidos en el doctor; detrás, la familia completa que
// usan los clientes públicos actuales (los proxies rotan de dominio).
const DEFAULT_MIRRORS = [
  'vidsrcme.ru', 'vidsrc.to', 'vidsrcme.su', 'vidsrc.sbs', 'vidsrc.me',
  'vidsrc2.ru', 'vidsrc-me.ru', 'vidsrc-me.su', 'vidsrc-embed.ru',
  'vidsrc-embed.su', 'vsrc.su',
];
const SITE_RE = /^https?:\/\/(?:www\.)?(?:vidsrc[\w.-]*\.(?:to|pm|me|ru|su|io|xyz|cc|top|in|nl)|vid-src\.top|vsrc\.su)\/(?:embed\/)?(movie|tv|series)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?/i;
const MIRROR_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;
const M3U8_RE = /https?:\/\/[^"'\\\s]+\.m3u8(?:\?[^"'\\\s]*)?/i;

export function vidSrcMirrors(opts = {}) {
  const list = opts.vidsrcMirrors
    || String(process.env.VIDSRC_MIRRORS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const valid = (Array.isArray(list) ? list : [])
    .map((m) => String(m).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, ''))
    .filter((m) => MIRROR_RE.test(m));
  return valid.length ? valid : DEFAULT_MIRRORS;
}

/** URL de embed VidSrc → { tmdbId, kind, season, episode } o null. */
export function parseVidSrcUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_RE);
  if (!match) return null;
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `https://${mirror}/embed/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `https://${mirror}/embed/movie/${tmdbId}`;
}

function timeoutOf(opts) {
  return opts.vidsrcTimeoutMs || 6000;
}

async function getText(url, referer, opts, headers = {}) {
  const res = await fetchText(url, {
    referer,
    headers,
    timeoutMs: cappedTimeoutMs(timeoutOf(opts), providerDeadlineAt(opts, 10000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return res ? { text: res.text, url: res.url } : null;
}

function findM3u8(...texts) {
  for (const text of texts) {
    if (!text) continue;
    const match = String(text).match(M3U8_RE);
    if (match) return match[0].replace(/&amp;/g, '&');
  }
  return null;
}

function findSubtitles(...texts) {
  const items = [];
  const seen = new Set();
  for (const text of texts) {
    if (!text) continue;
    for (const m of String(text).matchAll(/https?:\/\/[^"'\\\s]+\.vtt(?:\?[^"'\\\s]*)?/gi)) {
      if (!seen.has(m[0])) {
        seen.add(m[0]);
        items.push({ url: m[0] });
      }
    }
  }
  return normalizeSubtitles(items, 'vidsrc');
}

function extractQuotedValue(text, key) {
  const patterns = [
    new RegExp(`${key}\\s*:\\s*["']([^"']+)["']`, 'i'),
    new RegExp(`["']${key}["']\\s*:\\s*["']([^"']+)["']`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = String(text || '').match(pattern)?.[1];
    if (match) return match.replace(/\\\//g, '/');
  }
  return null;
}

function absoluteUrl(value, base) {
  const cleaned = String(value || '').trim().replace(/&amp;/g, '&');
  if (!cleaned) return null;
  try {
    return new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned, base).href;
  } catch { return null; }
}

function iframeAttrsOf(text) {
  for (const match of String(text || '').matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] || '';
    const api = tag.match(/\bdata-api\s*=\s*["']([^"']+)["']/i)?.[1] || '';
    if (src || api) return { src, api };
  }
  return { src: '', api: '' };
}

function originOfUrl(value) {
  try { return new URL(String(value)).origin; } catch { return ''; }
}

/** Valor de una clave en el CONFIG del reproductor (o suelto como "clave":"valor"). */
function extractConfigValue(text, key) {
  const cleaned = String(text || '').replace(/\bCFG\b/g, 'CONFIG');
  const inConfig = cleaned.match(new RegExp(`(?:window\\.)?CONFIG\\s*=\\s*\\{[\\s\\S]*?"${key}"\\s*:\\s*"([^"]+)"`, 'i'))?.[1];
  const generic = cleaned.match(new RegExp(`["']${key}["']\\s*:\\s*["']([^"']+)["']`, 'i'))?.[1]
    || cleaned.match(new RegExp(`["']${key}["']\\s*:\\s*(\\d+)`, 'i'))?.[1];
  const value = inConfig || generic;
  return value ? value.replace(/\\u0026/g, '&').replace(/&amp;/g, '&').replace(/\\\//g, '/') : null;
}

// ——— Respaldo NXSHA (web.nxsha.app): payload OpenSSL «Salted__» con la clave
// pública del reproductor SBS/Pro. ———

const NXSHA_ORIGIN = 'https://web.nxsha.app';
const NXSHA_DATA_KEY = 'S8x!Jk4ZP1uG8$my';

function deriveOpenSslKey(password, salt, keyLength, ivLength) {
  const chunks = [];
  let previous = Buffer.alloc(0);
  while (Buffer.concat(chunks).length < keyLength + ivLength) {
    previous = createHash('md5').update(Buffer.concat([previous, Buffer.from(password, 'utf8'), salt])).digest();
    chunks.push(previous);
  }
  const material = Buffer.concat(chunks);
  return { key: material.subarray(0, keyLength), iv: material.subarray(keyLength, keyLength + ivLength) };
}

export function encodeNxshaData(value) {
  const enriched = { ...value, _req_ts: Date.now(), _req_salt: Math.random().toString(36).substring(2, 12) };
  const salt = randomBytes(8);
  const { key, iv } = deriveOpenSslKey(NXSHA_DATA_KEY, salt, 32, 16);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(enriched), 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from('Salted__'), salt, encrypted])
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

export function decodeNxshaPayload(value) {
  try {
    const text = String(value || '');
    const normalized = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
    const encrypted = Buffer.from(normalized, 'base64');
    if (encrypted.subarray(0, 8).toString('ascii') !== 'Salted__') return null;
    const { key, iv } = deriveOpenSslKey(NXSHA_DATA_KEY, encrypted.subarray(8, 16), 32, 16);
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    const plain = Buffer.concat([decipher.update(encrypted.subarray(16)), decipher.final()]).toString('utf8');
    const decoded = JSON.parse(plain);
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : null;
  } catch { return null; }
}

function serverHashesOf(text) {
  const out = [];
  const seen = new Set();
  for (const match of String(text || '').matchAll(/\bdata-hash\s*=\s*["']([^"']+)["']/gi)) {
    const hash = match[1].trim();
    if (!hash || seen.has(hash)) continue;
    seen.add(hash);
    out.push(hash);
    if (out.length >= 8) break;
  }
  return out;
}

/** Máster en claro de un texto: URL .m3u8 directa o declarada como file:. */
function mediaUrlOf(text, base) {
  const direct = findM3u8(text);
  if (direct) return direct;
  const file = extractQuotedValue(text, 'file');
  if (!file) return null;
  const url = absoluteUrl(file, base);
  if (!url) return null;
  return mediaFormat(url)?.format === 'HLS' || /\.m3u8(?:[?#]|$)/i.test(url) ? url : null;
}

/**
 * Cadena prorcp cifrada: el <script> expone window["<fn>"]("<arg>"); con esa
 * función se deriva el id del elemento que guarda el payload y se descifra.
 * Nunca se evalúa el JS de la página.
 */
async function decryptProrcp(text, prorcpUrl, opts) {
  const scripts = [...String(text || '').matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']+\.js(?:\?[^"']*)?)["']/gi)]
    .map((m) => m[1]);
  const usable = scripts.filter((src) => !/cpt\.js/i.test(src));
  const scriptPath = usable[usable.length - 1] || scripts[scripts.length - 2] || scripts[0];
  if (!scriptPath) return null;
  const scriptUrl = absoluteUrl(scriptPath, prorcpUrl);
  if (!scriptUrl || leftMs(providerDeadlineAt(opts, 10000)) <= 0) return null;
  const script = await getText(scriptUrl, prorcpUrl, opts);
  if (!script) return null;
  const call = script.text.match(/window\s*\[\s*["']([A-Za-z0-9_$]+)["']\s*\]\s*\(\s*["']([^"']+)["']\s*\)/)
    || script.text.match(/window\[([^\s"'\\]+)\]\("([^"]+)"\)/);
  if (!call) return null;
  const [, fnName, arg] = call;
  const candidates = [];
  const id = decryptVidSrc(fnName, arg);
  if (id) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const el = String(text).match(new RegExp(`\\bid\\s*=\\s*["']${esc}["'][^>]*>([^<]*)<`, 'i'));
    if (el?.[1]?.trim()) candidates.push(el[1].trim());
  }
  candidates.push(arg);
  for (const candidate of candidates) {
    const out = decryptVidSrc(fnName, candidate);
    const url = out ? findM3u8(out) : null;
    if (url) return url;
  }
  for (const candidate of candidates) {
    for (const name of Object.keys(VID_SRC_DECRYPTORS)) {
      const out = decryptVidSrc(name, candidate);
      const url = out ? findM3u8(out) : null;
      if (url) return url;
    }
  }
  return null;
}

async function fetchWasmBytes(url, opts, deadlineAt) {
  const timeoutMs = cappedTimeoutMs(timeoutOf(opts), deadlineAt);
  if (!(timeoutMs > 0) || typeof opts.fetchImpl !== 'function' && typeof globalThis.fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchGuarded(url, { headers: { Accept: '*/*' }, signal: controller.signal }, { fetchImpl: opts.fetchImpl });
    if (!res || res.status < 200 || res.status >= 300) {
      if (Array.isArray(opts.trace)) opts.trace.push(`fetch ${res ? res.status : 'sin respuesta'} ${url}`);
      return null;
    }
    return await readBytesCapped(res, 4 * 1024 * 1024);
  } catch (err) {
    if (Array.isArray(opts.trace)) opts.trace.push(`fetch error ${url} ${String(err?.message || err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * URLs del endpoint de streams de la cadena data-api: en claro
 * (`data.stream_urls[]`) o cifradas con el WASM que adjunta la propia
 * respuesta (`vs.wasm_url`, ABI alloc/decrypt del reproductor).
 */
async function extractApiStreams(apiText, opts, deadlineAt) {
  let payload;
  try { payload = JSON.parse(String(apiText || '')); } catch { return []; }
  const raw = payload?.data?.stream_urls;
  if (Array.isArray(raw)) return raw.filter((v) => typeof v === 'string' && v.trim());
  if (typeof raw !== 'string' || !payload?.vs?.wasm_url) return [];
  try {
    if (typeof WebAssembly === 'undefined') return [];
    const bytes = await fetchWasmBytes(String(payload.vs.wasm_url), opts, deadlineAt);
    if (!bytes?.length) return [];
    const module = await WebAssembly.compile(bytes);
    const instance = await WebAssembly.instantiate(module, {});
    const exp = instance.exports;
    if (typeof exp.alloc !== 'function' || typeof exp.decrypt !== 'function' || !exp.memory) return [];
    const encrypted = Buffer.from(raw, 'base64');
    const ptr = Number(exp.alloc(encrypted.length));
    new Uint8Array(exp.memory.buffer, ptr, encrypted.length).set(encrypted);
    const outLen = Number(exp.decrypt(ptr, encrypted.length)) || 0;
    const out = new Uint8Array(exp.memory.buffer, ptr + 12, outLen);
    return new TextDecoder().decode(out).split('\n').map((v) => v.trim()).filter(Boolean);
  } catch { return []; }
}

/**
 * Cadena data-api: GET del atributo → JSON {src} → reproductor anidado →
 * CONFIG (`playerUrl` a un segundo reproductor, `api` o
 * `streamBase`+season/episode) → stream_urls → HLS firmado vía
 * generate.php del CDN cuando éste lo ofrece.
 */
async function resolveDataApiChain(apiUrl, landingOrigin, opts, deadlineAt) {
  if (leftMs(deadlineAt) <= 0) return null;
  const apiRes = await getText(apiUrl, `${landingOrigin}/`, opts, { 'Sec-Fetch-Dest': 'empty' });
  if (!apiRes) return null;
  let apiPlayer = '';
  try {
    const payload = JSON.parse(apiRes.text);
    apiPlayer = typeof payload?.src === 'string' ? payload.src : '';
  } catch { return null; }
  const resolvedApiPlayer = absoluteUrl(apiPlayer, apiRes.url);
  if (!resolvedApiPlayer || leftMs(deadlineAt) <= 0) return null;
  const nested = await getText(resolvedApiPlayer, `${landingOrigin}/`, opts, {
    'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe',
  });
  if (!nested) return null;
  let playerText = nested.text;
  let playerFinalUrl = nested.url;
  const nestedStreamPlayer = extractConfigValue(nested.text, 'playerUrl');
  if (nestedStreamPlayer && leftMs(deadlineAt) > 0) {
    const streamPlayerUrl = absoluteUrl(nestedStreamPlayer, nested.url);
    if (streamPlayerUrl) {
      const streamPlayer = await getText(streamPlayerUrl, `${originOfUrl(resolvedApiPlayer)}/`, opts, {
        'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe',
      });
      if (streamPlayer) {
        playerText = streamPlayer.text;
        playerFinalUrl = streamPlayer.url;
      }
    }
  }
  let streamApi = extractConfigValue(playerText, 'api');
  if (!streamApi) {
    const streamBase = extractConfigValue(playerText, 'streamBase');
    const season = extractConfigValue(playerText, 'season');
    const episode = extractConfigValue(playerText, 'episode');
    if (streamBase && season && episode) {
      streamApi = `${streamBase}&season=${encodeURIComponent(season)}&episode=${encodeURIComponent(episode)}&stream_urls`;
    }
  }
  if (!streamApi || leftMs(deadlineAt) <= 0) return null;
  const streamApiUrl = absoluteUrl(streamApi, playerFinalUrl);
  if (!streamApiUrl) return null;
  const streamRes = await getText(streamApiUrl, `${originOfUrl(playerFinalUrl)}/`, opts, {
    Accept: 'application/json', 'Sec-Fetch-Dest': 'empty',
  });
  if (!streamRes) return null;
  const urls = await extractApiStreams(streamRes.text, opts, deadlineAt);
  const candidate = urls
    .map((u) => absoluteUrl(u, streamRes.url))
    .find((u) => u && (mediaFormat(u)?.format === 'HLS' || /\.m3u8(?:[?#]|$)/i.test(u)));
  if (!candidate) return null;
  let signed = candidate;
  if (leftMs(deadlineAt) > 600) {
    const origin = originOfUrl(candidate);
    if (origin) {
      const tokenRes = await getText(`${origin}/generate.php`, playerFinalUrl, opts, { 'Sec-Fetch-Dest': 'empty' });
      if (tokenRes) {
        let token = String(tokenRes.text || '').trim();
        try {
          const parsed = JSON.parse(token);
          token = typeof parsed === 'string' ? parsed : String(parsed?.token || parsed?.data || parsed?.result || '');
        } catch { /* token en texto plano */ }
        token = String(token || '').trim();
        if (token && token.length <= 512 && !/\s/.test(token)) {
          signed = `${candidate}${candidate.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
        }
      }
    }
  }
  return { url: signed, subtitles: findSubtitles(streamRes.text, playerText), referer: playerFinalUrl };
}

/**
 * Respaldo NXSHA: pide los servidores del título y su primer HLS directo.
 * El `q` viaja cifrado (OpenSSL) como en el reproductor SBS/Pro.
 */
async function resolveNxsha(tmdbId, kind, season, episode, opts, deadlineAt) {
  if (leftMs(deadlineAt) <= 1200) return null;
  const isTv = kind === 'series';
  const type = isTv ? 'tv' : 'movie';
  const numberId = Number(tmdbId);
  const idPart = Number.isInteger(numberId) && numberId > 0 ? numberId : tmdbId;
  const playerUrl = isTv
    ? `${NXSHA_ORIGIN}/embed/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}?server=AwsPly-[Multi-Lang]`
    : `${NXSHA_ORIGIN}/embed/movie/${tmdbId}?server=AwsPly-[Multi-Lang]`;
  const headers = {
    Accept: 'application/json', Referer: playerUrl,
    'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty',
  };
  const mediaQuery = {
    tmdbId: idPart, type,
    ...(isTv ? { season: Number(season ?? 1), episode: Number(episode ?? 1) } : {}),
  };
  const serversRes = await getText(`${NXSHA_ORIGIN}/api/servers?q=${encodeURIComponent(encodeNxshaData(mediaQuery))}`, playerUrl, opts, headers);
  if (!serversRes) return null;
  let serversPayload;
  try { serversPayload = JSON.parse(serversRes.text); } catch { return null; }
  const serverData = typeof serversPayload?._hash === 'string' ? decodeNxshaPayload(serversPayload._hash) : null;
  const servers = (Array.isArray(serverData?.servers) ? serverData.servers : [])
    .filter((server) => server && server.web_support !== false && server.isDisable !== true
      && typeof server.scraper === 'string' && server.scraper);
  const rank = (server) => {
    const name = String(server.name || '').toLowerCase();
    return (name.includes('nitro') ? 200 : 0) + (name.includes('multi-lang') ? 100 : 0)
      + (server.default ? 20 : 0) + Number(server.high_priority || 0);
  };
  servers.sort((a, b) => rank(b) - rank(a));

  for (const server of servers.slice(0, 8)) {
    if (leftMs(deadlineAt) <= 800) break;
    const sourceQuery = {
      ex_lang: false, provider: server.scraper, tmdbId: idPart, imdb_id: '', type,
      ...(isTv ? { season: Number(season ?? 1), episode: Number(episode ?? 1) } : {}),
    };
    const sourceRes = await getText(`${NXSHA_ORIGIN}/api/sources?q=${encodeURIComponent(encodeNxshaData(sourceQuery))}`, playerUrl, opts, headers);
    if (!sourceRes) continue;
    let sourcePayload;
    try { sourcePayload = JSON.parse(sourceRes.text); } catch { continue; }
    const sourceData = typeof sourcePayload?._hash === 'string' ? decodeNxshaPayload(sourcePayload._hash) : null;
    const sources = (Array.isArray(sourceData?.sources) ? sourceData.sources : [])
      .map((source) => ({ url: String(source?.url || '').trim(), type: source?.type || '', label: String(source?.label || source?.quality || '') }))
      .filter((source) => source.url);
    const preferred = sources
      .map((source, index) => ({ source, index, boost: /\benglish\b|multi/i.test(source.label) ? 1 : 0 }))
      .sort((a, b) => (b.boost - a.boost) || (a.index - b.index))
      .map((entry) => entry.source);
    const hit = preferred.find((source) =>
      mediaFormat(source.url, source.type)?.format === 'HLS' || /\.m3u8(?:[?#]|$)/i.test(source.url));
    if (hit) return { url: hit.url, subtitles: [], referer: playerUrl };
  }
  return null;
}

/**
 * Intenta un espejo: primero la cadena clásica (/rcp/ empaquetado), luego
 * la de hashes (iframe → data-hash → /rcp/ → src → /prorcp/) y por último
 * la data-api (iframe[data-api] → JSON → CONFIG.api → stream_urls).
 * Devuelve { url, subtitles, referer } o null.
 */
async function scrapeMirror(mirror, tmdbId, kind, season, episode, opts) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const embedUrl = vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode);
  const embed = await getText(embedUrl, undefined, opts);
  if (!embed) return null;
  const trace = Array.isArray(opts.trace) ? opts.trace : null;
  const fail = (stage) => { if (trace) trace.push(`vidsrc: ${mirror} ${stage}`); };

  const direct = findM3u8(embed.text);
  if (direct) return { url: direct, subtitles: findSubtitles(embed.text), referer: embed.url };

  const rcpMatch = embed.text.match(/(?:src|href)\s*=\s*["']((?:https?:)?\/\/[^"']*rcp[^"']*|\/[^"']*rcp[^"']*)["']/i)
    || embed.text.match(/["'](\/rcp\/[A-Za-z0-9_\-/%]+)["']/i);
  if (rcpMatch) {
    let rcpUrl = null;
    try { rcpUrl = new URL(rcpMatch[1].startsWith('//') ? `https:${rcpMatch[1]}` : rcpMatch[1], embed.url).href; } catch { rcpUrl = null; }
    if (rcpUrl && leftMs(deadlineAt) > 0) {
      const rcp = await getText(rcpUrl, embed.url, opts);
      if (rcp) {
        const unpacked = unpackEval(rcp.text) || unpackPacker(rcp.text) || '';
        const url = findM3u8(unpacked, rcp.text);
        if (url) return { url, subtitles: findSubtitles(unpacked, rcp.text), referer: embed.url };
      }
    }
  }
  const packedEmbed = unpackEval(embed.text) || unpackPacker(embed.text) || '';
  const packedUrl = findM3u8(packedEmbed);
  if (packedUrl) return { url: packedUrl, subtitles: findSubtitles(packedEmbed, embed.text), referer: embed.url };

  const { src: playerSrc, api: apiSrc } = iframeAttrsOf(embed.text);
  const playerUrl = playerSrc ? absoluteUrl(playerSrc, embed.url) : null;
  const apiUrl = apiSrc ? absoluteUrl(apiSrc, embed.url) : null;
  const landingOrigin = originOfUrl(embed.url);

  if (!playerUrl && apiUrl) {
    const viaApi = await resolveDataApiChain(apiUrl, landingOrigin, opts, deadlineAt);
    if (viaApi) return viaApi;
    fail('data-api sin stream');
    return null;
  }
  if (!playerUrl) {
    fail('sin iframe');
    return null;
  }
  if (leftMs(deadlineAt) <= 0) return null;
  const playerOrigin = originOfUrl(playerUrl);
  if (!playerOrigin) return null;
  const player = await getText(playerUrl, `${playerOrigin}/`, opts, {
    'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe',
  });
  if (!player) return null;
  const playerReferer = `${playerOrigin}/`;

  const immediate = mediaUrlOf(player.text, player.url);
  if (immediate) return { url: immediate, subtitles: findSubtitles(player.text), referer: playerReferer };

  const hashes = serverHashesOf(player.text);
  if (!hashes.length) {
    fail('sin hashes ni file');
    if (apiUrl) {
      const viaApi = await resolveDataApiChain(apiUrl, landingOrigin, opts, deadlineAt);
      if (viaApi) return viaApi;
    }
    return null;
  }

  let rcpSrcCount = 0;
  let terminalCount = 0;
  for (const hash of hashes) {
    if (leftMs(deadlineAt) <= 0) break;
    const rcp = await getText(`${playerOrigin}/rcp/${encodeURIComponent(hash)}`, playerUrl, opts);
    if (!rcp) continue;
    const sourcePath = extractQuotedValue(rcp.text, 'src');
    if (!sourcePath) continue;
    rcpSrcCount += 1;
    const sourceUrl = absoluteUrl(sourcePath, rcp.url);
    if (!sourceUrl) continue;
    if (/\.m3u8(?:[?#]|$)/i.test(sourceUrl)) {
      return { url: sourceUrl, subtitles: findSubtitles(rcp.text), referer: playerReferer };
    }
    let pathname = '';
    try { pathname = new URL(sourceUrl).pathname; } catch { continue; }
    if (!pathname.startsWith('/prorcp/')) continue;
    if (leftMs(deadlineAt) <= 0) break;
    const terminal = await getText(sourceUrl, playerUrl, opts);
    if (!terminal) continue;
    terminalCount += 1;
    const terminalUrl = mediaUrlOf(terminal.text, terminal.url)
      || await decryptProrcp(terminal.text, terminal.url, opts);
    if (terminalUrl) {
      return { url: terminalUrl, subtitles: findSubtitles(terminal.text), referer: playerReferer };
    }
  }
  fail(`hashes=${hashes.length} rcpSrc=${rcpSrcCount} terminal=${terminalCount}`);
  if (apiUrl && leftMs(deadlineAt) > 0) {
    const viaApi = await resolveDataApiChain(apiUrl, landingOrigin, opts, deadlineAt);
    if (viaApi) return viaApi;
  }
  return null;
}

export async function resolveVidSrc(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseVidSrcUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'vidsrc');
    if (!parsed || parsed.slug) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;
    if (parsed.tmdbId) tmdbId = parsed.tmdbId;
    else if (parsed.imdbId) tmdbId = await tmdbIdFor(kind, parsed.imdbId, scoped);
  }
  if (!tmdbId) return [];

  const title = kind === 'series'
    ? `Serie · TMDb ${tmdbId} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : `Película · TMDb ${tmdbId}`;

  const mirrors = vidSrcMirrors(opts);
  const toStream = (found, mirror) => {
    const stream = {
      name: streamDisplayName(['VidSrc', mediaFormat(found.url)?.format || '']),
      title,
      url: found.url,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: { request: { Referer: found.referer || vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode) } },
      },
    };
    if (found.subtitles?.length) stream.subtitles = found.subtitles;
    return stream;
  };

  // Espejos en tandas concurrentes: se equivalen y la primera cadena que
  // complete un HLS manda (en serie la lista agotaba el presupuesto).
  for (let i = 0; i < mirrors.length; i += 4) {
    if (leftMs(deadlineAt) <= 0) break;
    const batch = mirrors.slice(i, i + 4);
    const settled = await Promise.allSettled(
      batch.map((mirror) => scrapeMirror(mirror, tmdbId, kind, season, episode, scoped)),
    );
    for (let j = 0; j < settled.length; j += 1) {
      const result = settled[j];
      const found = result.status === 'fulfilled' ? result.value : null;
      if (found) return [toStream(found, batch[j])];
    }
  }

  // Respaldo NXSHA (web.nxsha.app): cuando ningún espejo trae reproductor,
  // su API de servidores/fuentes resuelve el mismo título por TMDb.
  const nxsha = await resolveNxsha(tmdbId, kind, season, episode, scoped, deadlineAt).catch(() => null);
  if (nxsha) return [toStream(nxsha, mirrors[0] || '')];

  return [];
}
