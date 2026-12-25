// Chillflix (chillflix.lol de catálogo, chillflix.pw de reproductor) —
// extractor directo de su API de fuentes. El embed por ID TMDb
// (/embed/movie/{tmdb}, /embed/tv/{tmdb}/{s}/{e}) abre sesión y luego:
//   GET /api/stream-cache?type=movie|tv&tmdbId=&season=&episode=
//   GET /api/cinepro/sources?type=&tmdbId=&season=&episode=&provider=<p>
// devuelven { sources: [{ url, type, quality, provider{name},
//   clientPlaybackHeaders }], subtitles[] } con HLS/MP4 directos.
// Ojo con el señuelo: a clientes sin sesión válida (datacenters) la API
// responde un par de fuentes «advertise» (playbackToken con scope
// advertise); eso se descarta siempre — sin fuentes reales no se entrega
// nada (sin embeds).
import { fetchGuarded, readTextTruncated } from './http.js';
import { parseGenericId } from './genericids.js';
import { mediaFormat, publicUrl, streamOf } from './provider-common.js';

const SITE_URL = /^https?:\/\/(?:www\.)?chillflix\.(?:lol|pw)\/(?:embed\/)?(movie|tv)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CINEPRO_PROVIDERS = ['novahd', 'rivestream', 'cineverse', 'meowtv', 'vidmoly', 'cine4k', 'cno'];
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico)$/i;

export function chillflixBase(opts = {}) {
  return String(opts.chillflixBase || process.env.CHILLFLIX_BASE || 'https://www.chillflix.pw').replace(/\/+$/, '');
}

/** URL de Chillflix → { tmdbId, kind, season, episode } o null. */
export function parseChillflixUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  if (!match) return null;
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function chillflixEmbedUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/embed/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/embed/movie/${tmdbId}`;
}

function chillFormat(url, declared) {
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

function chillQuality(entry) {
  const match = String(entry?.quality || entry?.resolution || '').match(/(\d{3,4})\s*p/i);
  return match ? `${match[1]}p` : '';
}

/** ¿Es la respuesta señuelo «advertise» que se da a clientes sin sesión? */
export function isAdvertisePayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (String(payload.cineproResponseId || '').includes('advertise')) return true;
  const token = String(payload.playbackToken || '');
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const body = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return JSON.parse(body)?.scope === 'advertise';
  } catch { return false; }
}

async function fetchChill(url, { method = 'GET', headers = {}, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(String(url), { method, headers, signal: controller.signal }, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    let text = '';
    text = await readTextTruncated(res, 4194304);
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    let cookies = '';
    try {
      const setCookie = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      cookies = (Array.isArray(setCookie) ? setCookie : [])
        .map((line) => String(line).split(';')[0].trim()).filter(Boolean).join('; ');
    } catch { cookies = ''; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text, json: payload, cookies };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function cleanHeaders(value) {
  const headers = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return headers;
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === 'string' && val.trim()) headers[key] = val.trim();
  }
  return headers;
}

function payloadStreams(payload, target, base) {
  if (!payload || isAdvertisePayload(payload)) return [];
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  const subtitles = [];
  const subSeen = new Set();
  for (const sub of Array.isArray(payload.subtitles) ? payload.subtitles : []) {
    const raw = typeof sub === 'string' ? sub : (sub?.file || sub?.url || '');
    const url = publicUrl(String(raw), base);
    if (!url || subSeen.has(url.href)) continue;
    subSeen.add(url.href);
    subtitles.push({
      url: url.href,
      language: String((typeof sub === 'object' && (sub.language || sub.label)) || 'Subtítulos'),
    });
    if (subtitles.length >= 6) break;
  }

  const streams = [];
  const seen = new Set();
  for (const entry of sources) {
    if (!entry || typeof entry !== 'object') continue;
    const rawUrl = String(entry.url || entry.file || entry.src || '').trim();
    const url = publicUrl(rawUrl, base);
    if (!url || NON_VIDEO_RE.test(url.pathname) || seen.has(url.href)) continue;
    seen.add(url.href);
    const format = chillFormat(url, entry.type || entry.format);
    const quality = chillQuality(entry);
    const providerName = String(entry.provider?.name || entry.provider?.id || entry.provider || '').trim();
    const headers = { 'User-Agent': UA, ...cleanHeaders(entry.clientPlaybackHeaders || entry.headers) };
    if (!headers.Referer && !headers.referer) headers.Referer = `${base}/`;
    const stream = streamOf({
      site: 'chillflix', url: url.href, format, quality,
      provider: providerName, kind: target.kind, season: target.season, episode: target.episode,
      headers, language: entry.language || entry.audioLanguage || entry.audio || '',
    });
    stream.name = ['Chillflix', providerName, format, quality].filter(Boolean).join(' · ');
    if (subtitles.length && !stream.subtitles?.length) stream.subtitles = subtitles;
    streams.push(stream);
    if (streams.length >= 8) break;
  }
  return streams;
}

async function tryChillflixDirect(target, opts) {
  const base = chillflixBase(opts);
  const timeoutMs = opts.chillflixTimeoutMs || 3000;
  const budgetMs = opts.chillflixBudgetMs || 6500;
  const startedAt = Date.now();
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const embedUrl = chillflixEmbedUrl(base, target.tmdbId, target.kind, target.season, target.episode);
  const type = target.kind === 'series' ? 'tv' : 'movie';
  const tail = `type=${type}&tmdbId=${encodeURIComponent(target.tmdbId)}`
    + (type === 'tv' ? `&season=${target.season ?? 1}&episode=${target.episode ?? 1}` : '');

  const apiHeaders = (cookie) => ({
    'User-Agent': UA,
    Accept: 'application/json,text/plain,*/*;q=0.8',
    Referer: embedUrl,
    ...(cookie ? { Cookie: cookie } : {}),
  });

  // 1) Sesión: la página del embed fija las cookies que luego pide la API.
  const session = await fetchChill(embedUrl, {
    ...request, headers: { 'User-Agent': UA, Referer: `${base}/` },
  });
  const cookie = session?.cookies || '';

  // 2) Fuentes agregadas; si no hay nada real, proveedores de cinepro.
  const attempts = [
    `${base}/api/stream-cache?${tail}`,
    ...CINEPRO_PROVIDERS.slice(0, 4).map((provider) => `${base}/api/cinepro/sources?${tail}&provider=${provider}`),
  ];
  for (const url of attempts) {
    if (Date.now() - startedAt > budgetMs) break;
    const res = await fetchChill(url, { ...request, headers: apiHeaders(cookie) });
    if (!res?.ok || !res.json) continue;
    if (isAdvertisePayload(res.json)) continue; // señuelo sin sesión: no vale
    const streams = payloadStreams(res.json, target, base);
    if (streams.length) {
      if (Array.isArray(opts.trace)) opts.trace.push(`chillflix: ${streams.length} directos`);
      return streams;
    }
  }
  throw new Error('Chillflix sin fuentes directas');
}

/** Extractor directo de Chillflix; sin directo no entrega nada (sin embeds). */
export async function resolveChillflix(type, rawId, opts = {}) {
  const site = parseChillflixUrl(rawId);
  let tmdbId = site ? site.tmdbId : '';
  let kind = site ? site.kind : (type === 'series' ? 'series' : 'movie');
  let season = site ? site.season : undefined;
  let episode = site ? site.episode : undefined;

  if (!tmdbId) {
    const generic = parseGenericId(rawId, type);
    if (!generic?.tmdbId) return [];
    tmdbId = generic.tmdbId;
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
  }
  if (!tmdbId) return [];

  if (opts.chillflixDirect !== false) {
    try {
      const direct = await tryChillflixDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`chillflix: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
