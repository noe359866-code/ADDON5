// ZXCStream (zxcstream.com/.xyz) — extractor directo de su API.
// Protocolo público (con rotación frecuente de infraestructura):
//   - El backend cambia de origen: se descubre siguiendo la redirección
//     de los portales (zxcstream.com/.xyz, zxcprime.xyz) y verificándolo,
//     con sonda a subdominios conocidos como respaldo. La base válida se
//     cachea 10 minutos por proceso (ZXC_BASE lo fija directamente).
//   - Token: POST <base>/backend/token con campos ofuscados; el campo
//     fToken es sha512("<ts>:<salt>:<tmdbId>")[:64]. La respuesta trae el
//     token del servidor y su ts.
//   - Fuentes: GET <base>/backend_/servers/<server> con los campos
//     ofuscados (id, tipo, ts/token del paso anterior, fToken, título,
//     año, fecha, imdb, temporada/episodio) → { success, links[] }.
//     Los enlaces piden Referer/Origin del reproductor al reproducir.
// El backend rota nombres/salt: los valores de aquí son la última
// versión pública; si el token deja de validarse no se entrega nada.
import { fetchGuarded, readTextTruncated } from './http.js';
import { createHash } from 'node:crypto';
import { parseGenericId } from './genericids.js';
import { mediaFormat, publicUrl, streamOf } from './provider-common.js';

const SITE_URL = /^https?:\/\/(?:www\.)?(?:zxcstream\.(?:com|xyz)|zxcprime\.xyz)\/(?:player\/)?(movie|tv|show)\/(\d{1,10})(?:[/?#]|$)/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const PORTALS = ['https://zxcstream.com', 'https://zxcstream.xyz', 'https://zxcprime.xyz'];
const INITIAL_BASE = 'https://r1.zxcstream.xyz';
const PROBE_SUBDOMAINS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'v4', 'cdn', 'api', 'stream'];
const SALT = '3435443433';
const BASE_TTL_MS = 10 * 60 * 1000;
const SERVERS = ['icarus', 'berkas', 'orion', 'athena', 'atlas_v2', 'daedalus', 'zeus'];

// Campos ofuscados vigentes (rotan con cada despliegue del sitio).
export const ZXC_FIELDS = {
  id: 'rgrwsdsdfgwrwrwwr',
  fToken: 'xfgdfgdsffgrwgrwyjhkjt',
  ts: 'rdghhdghhfssft',
  token: 'ZDDVHJFGHYRHG',
  title: 'TUKTHFSSFGDGHJS',
  year: '53653TRFG647GF',
  season: 'adkljfhdahfladhfjahfjlahfhfljkadfdf',
  episode: '546745ygy46ytfgty',
  imdbId: '564745ygtuy5yi75yuy',
};

let cachedBase = { url: '', validatedAt: 0 };
let discoveryPromise = null;

export function _resetZxcCache() {
  cachedBase = { url: '', validatedAt: 0 };
  discoveryPromise = null;
}

export function zxcBaseOption(opts = {}) {
  return String(opts.zxcBase || process.env.ZXC_BASE || '').replace(/\/+$/, '');
}

/** URL de ZXCStream → { tmdbId, kind, season, episode } o null. */
export function parseZxcUrl(rawId) {
  const text = String(rawId ?? '').trim();
  const match = text.match(SITE_URL);
  if (!match) return null;
  const params = new URLSearchParams(text.split('?')[1] || '');
  const seasonParam = params.get('s') || params.get('season');
  const episodeParam = params.get('e') || params.get('episode');
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: seasonParam ? Number(seasonParam) : undefined,
    episode: episodeParam ? Number(episodeParam) : undefined,
  };
}

function zxcFormat(url, declared) {
  // Formato solo con evidencia: extensión/tipo/query reales (mediaFormat).
  // Sin evidencia NO se afirma HLS: etiquetar HLS un MP4 sin extensión lo
  // dejaba mal formado (nombre mentiroso y reproductor web equivocado).
  const known = mediaFormat(url.href, declared);
  if (known) return known.format;
  const type = String(declared || '').trim().toLowerCase();
  if (type === 'mp4' || type === 'mkv' || type === 'webm') return type.toUpperCase();
  if (type === 'dash' || type === 'mpd') return 'DASH';
  if (/hls|m3u8|mpegurl|playlist/.test(type)) return 'HLS';
  const path = url.pathname.toLowerCase();
  if (/\.(?:m3u8|m3u)(?:$|[?&#])/.test(`${path} ${url.search}`.toLowerCase())) return 'HLS';
  if (path.includes('/hls/') || path.includes('playlist')) return 'HLS';
  return '';
}

/** Resolución de la API (índice 0-4, píxeles o texto) → etiqueta. */
export function resolutionLabel(value) {
  const INDEX_LABELS = ['360p', '480p', '720p', '1080p', '2160p'];
  const KNOWN_HEIGHTS = new Set([144, 240, 360, 480, 540, 576, 720, 1080, 1440, 2160, 4320]);
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value) && value >= 0 && value <= 4) return INDEX_LABELS[value];
    return value >= 100 && value <= 4320 ? `${Math.round(value)}p` : '';
  }
  const text = String(value ?? '').trim().toLowerCase();
  if (!text || text === '?' || text === 'default') return '';
  if (text === '4k' || text === 'uhd') return '2160p';
  if (text === 'fhd') return '1080p';
  if (text === 'hd') return '720p';
  if (/^[0-4]$/.test(text)) return INDEX_LABELS[Number(text)];
  if (/^\d{3,4}p$/.test(text)) return text;
  // Dígitos a secas: solo alturas conocidas; un año («2024») u otros números
  // de un texto libre («server-12345») no son una calidad.
  if (/^\d{3,4}$/.test(text)) return KNOWN_HEIGHTS.has(Number(text)) ? `${text}p` : '';
  const withP = text.match(/(\d{3,4})\s*p\b/);
  return withP ? `${withP[1]}p` : '';
}

function heightOf(label) {
  const match = /^(\d+)p$/i.exec(String(label || ''));
  return match ? Number(match[1]) : 0;
}

async function fetchZxc(url, { method = 'GET', headers = {}, body, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const init = { method, headers, signal: controller.signal };
    if (body !== undefined) init.body = body;
    const res = await fetchGuarded(String(url), init, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    let text = '';
    text = await readTextTruncated(res, 4194304);
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    return {
      status: res.status, ok: res.status >= 200 && res.status < 300,
      text, json: payload, finalUrl: String(res.url || url),
    };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function sha512Slice64(data) {
  return createHash('sha512').update(data).digest('hex').slice(0, 64);
}

// Verifica una base candidata pidiendo el token de un título centinela.
async function verifyBase(base, request) {
  const rt = Date.now();
  const res = await fetchZxc(`${base}/backend/token`, {
    ...request,
    method: 'POST',
    headers: {
      'User-Agent': UA, Accept: 'application/json, text/plain, */*',
      Origin: base, 'Content-Type': 'application/json', Referer: `${base}/player/movie/550`,
    },
    body: JSON.stringify({
      [ZXC_FIELDS.id]: '550',
      [ZXC_FIELDS.fToken]: sha512Slice64(`${rt}:${SALT}:550`),
      [ZXC_FIELDS.ts]: rt,
    }),
  });
  return res?.ok && res.json?.[ZXC_FIELDS.token] ? base : null;
}

async function discoverBase(request) {
  // 1) Portales: el origen tras la redirección, verificado.
  const portalResults = await Promise.allSettled(PORTALS.map(async (portal) => {
    const res = await fetchZxc(portal, {
      ...request, timeoutMs: 2500, headers: { 'User-Agent': UA },
    });
    if (!res) throw new Error('portal sin respuesta');
    const origin = new URL(res.finalUrl).origin;
    if (origin === new URL(portal).origin) throw new Error('portal sin redirección');
    const verified = await verifyBase(origin, request);
    if (!verified) throw new Error('portal no verificado');
    return verified;
  }));
  for (const result of portalResults) {
    if (result.status === 'fulfilled') return result.value;
  }
  // 2) Sonda de subdominios conocidos.
  const probes = await Promise.allSettled(
    PROBE_SUBDOMAINS.map((sub) => verifyBase(`https://${sub}.zxcstream.xyz`, request)),
  );
  for (const probe of probes) {
    if (probe.status === 'fulfilled' && probe.value) return probe.value;
  }
  // 3) Última base conocida, verificada una vez más.
  const initial = await verifyBase(INITIAL_BASE, request);
  if (initial) return initial;
  throw new Error('ZXCStream: backend no descubierto');
}

async function getBase(opts, request) {
  const explicit = zxcBaseOption(opts);
  if (explicit) return explicit;
  if (cachedBase.url && Date.now() - cachedBase.validatedAt <= BASE_TTL_MS) return cachedBase.url;
  if (!discoveryPromise) {
    discoveryPromise = discoverBase(request)
      .then((base) => {
        cachedBase = { url: base, validatedAt: Date.now() };
        return base;
      })
      .finally(() => { discoveryPromise = null; });
  }
  return discoveryPromise;
}

function invalidateBase() {
  cachedBase = { url: '', validatedAt: 0 };
}

// Título/año desde la página del reproductor (best-effort; el backend
// puede aceptar los campos vacíos, pero con meta acierta más).
export function extractPlayerMeta(html) {
  const text = String(html || '');
  let title = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i.exec(text)?.[1]
    || /<title[^>]*>([^<]+)<\/title>/i.exec(text)?.[1]
    || '';
  title = title.replace(/&amp;/g, '&').split('|')[0].trim().replace(/^watch\s+/i, '').trim();
  const yearMatch = /\((\d{4})\)/.exec(title)
    || /["']year["']\s*:\s*(\d{4})/.exec(text)
    || /(\d{4})-\d{2}-\d{2}/.exec(text);
  const year = yearMatch ? yearMatch[1] : '';
  title = title.replace(/\s*\(\d{4}\)\s*$/, '').trim();
  return { title, year, date: year ? `${year}-01-01` : '' };
}

async function requestServerToken(base, tmdbId, referer, request) {
  const rt = Date.now();
  const res = await fetchZxc(`${base}/backend/token`, {
    ...request,
    method: 'POST',
    headers: {
      'User-Agent': UA, Accept: 'application/json, text/plain, */*',
      Origin: base, 'Content-Type': 'application/json', Referer: referer,
    },
    body: JSON.stringify({
      [ZXC_FIELDS.id]: String(tmdbId),
      [ZXC_FIELDS.fToken]: sha512Slice64(`${rt}:${SALT}:${tmdbId}`),
      [ZXC_FIELDS.ts]: rt,
    }),
  });
  const serverToken = res?.json?.[ZXC_FIELDS.token];
  if (!res?.ok || !serverToken) throw new Error(`ZXCStream token HTTP ${res?.status || 'sin respuesta'}`);
  return { serverToken, serverTs: res.json[ZXC_FIELDS.ts], xt: sha512Slice64(`${rt}:${SALT}:${tmdbId}`) };
}

async function fetchServerLinks(base, server, target, meta, tokenData, referer, request) {
  const type = target.kind === 'series' ? 'tv' : 'movie';
  const params = new URLSearchParams({
    [ZXC_FIELDS.id]: String(target.tmdbId),
    b: type,
    [ZXC_FIELDS.ts]: String(tokenData.serverTs ?? ''),
    [ZXC_FIELDS.token]: String(tokenData.serverToken),
    [ZXC_FIELDS.fToken]: tokenData.xt,
    [ZXC_FIELDS.title]: meta.title || '',
    [ZXC_FIELDS.year]: meta.year || '',
    date: meta.date || '',
    [ZXC_FIELDS.imdbId]: target.imdbId || '',
  });
  if (type === 'tv') {
    params.set(ZXC_FIELDS.season, String(target.season ?? 1));
    params.set(ZXC_FIELDS.episode, String(target.episode ?? 1));
  }
  const res = await fetchZxc(`${base}/backend_/servers/${server}?${params}`, {
    ...request,
    headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', Origin: base, Referer: referer },
  });
  if (!res?.ok || !res.json || res.json.success !== true || !Array.isArray(res.json.links)) return [];
  const entries = [];
  for (const link of res.json.links) {
    const rawUrl = String(link?.link || '').trim();
    const url = publicUrl(rawUrl, base);
    if (!url) continue;
    const format = zxcFormat(url, link.type);
    const rawResolution = link.resolution ?? (link.source && link.source !== 'default' ? link.source : undefined);
    entries.push({
      url: url.href, format,
      quality: resolutionLabel(rawResolution),
      serverName: String(server).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
      language: link.language || '',
      headers: { Referer: referer, Origin: base, 'User-Agent': UA },
    });
  }
  return entries;
}

async function tryZxcDirect(target, opts) {
  const timeoutMs = opts.zxcTimeoutMs || 3000;
  const budgetMs = opts.zxcBudgetMs || 6500;
  const startedAt = Date.now();
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const type = target.kind === 'series' ? 'tv' : 'movie';

  let base = await getBase(opts, request);
  const playerUrlFor = (value) => `${value}/player/${type}/${target.tmdbId}`
    + (type === 'tv' ? `/${target.season ?? 1}/${target.episode ?? 1}` : '');

  // Meta (título/año) desde la página del reproductor, si el presupuesto da.
  let meta = { title: '', year: '', date: '' };
  if (Date.now() - startedAt <= budgetMs) {
    const page = await fetchZxc(playerUrlFor(base), {
      ...request, headers: { 'User-Agent': UA, Accept: 'text/html,*/*;q=0.8', Referer: `${base}/` },
    });
    if (page?.ok) meta = extractPlayerMeta(page.text);
  }

  // Token; si falla, se redescubre la base una vez y se reintenta.
  let referer = playerUrlFor(base);
  let tokenData;
  try {
    tokenData = await requestServerToken(base, target.tmdbId, referer, request);
  } catch {
    if (zxcBaseOption(opts)) throw new Error('ZXCStream token rechazado');
    invalidateBase();
    base = await getBase(opts, request);
    referer = playerUrlFor(base);
    tokenData = await requestServerToken(base, target.tmdbId, referer, request);
  }

  const settled = await Promise.allSettled(
    SERVERS.map((server) => fetchServerLinks(base, server, { ...target, kind: target.kind }, meta, tokenData, referer, request)),
  );
  const entries = [];
  for (const item of settled) {
    if (item.status === 'fulfilled') entries.push(...item.value);
  }
  if (!entries.length) throw new Error('ZXCStream sin fuentes');

  entries.sort((a, b) => {
    const score = (e) => (e.format === 'MP4' ? 10000 : 0) + heightOf(e.quality);
    return score(b) - score(a);
  });
  const streams = [];
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    const stream = streamOf({
      site: 'zxcstream', url: entry.url, format: entry.format,
      quality: entry.quality || '', provider: entry.serverName, kind: target.kind,
      season: target.season, episode: target.episode,
      headers: entry.headers, language: entry.language || '',
    });
    stream.name = ['ZXCStream', entry.serverName, entry.format, entry.quality]
      .filter(Boolean).join(' · ');
    streams.push(stream);
    if (streams.length >= 12) break;
  }
  if (!streams.length) throw new Error('ZXCStream sin fuentes directas');
  if (Array.isArray(opts.trace)) opts.trace.push(`zxcstream: ${streams.length} directos`);
  return streams;
}

/** Extractor directo de ZXCStream; sin directo no entrega nada. */
export async function resolveZxcStream(type, rawId, opts = {}) {
  let tmdbId = '';
  let imdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseZxcUrl(rawId);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const generic = parseGenericId(rawId, type);
    if (!generic?.tmdbId) return [];
    tmdbId = generic.tmdbId;
    imdbId = generic.imdbId || '';
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
  }
  if (!tmdbId) return [];

  if (opts.zxcDirect !== false) {
    try {
      const direct = await tryZxcDirect({ tmdbId, imdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`zxcstream: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
