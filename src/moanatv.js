// MoanaTV (moanatv.live) — extractor directo de su API de reproducción.
// Protocolo (documentado por extractores públicos de la comunidad):
//   1. GET https://stream.lfmx.app/api/v/l?t=movie|tv&i=<TMDB>&se=&ep=&h=<pass>
//      → { servers: { <código>: <token de un solo uso> }, … }
//      (Origin/Referer del sitio obligatorios; `h` es un pase anti-bot de
//      ~2 h: sin pase válido cada token resuelve al clip señuelo
//      watch-on-moanatv.mp4, que aquí se descarta siempre. El pase puede
//      fijarse con MOANATV_PASS.)
//   2. GET /api/v/<token> por servidor
//      → { sources: [{ url, alternates[], quality, type }], subtitles[] }
//      El servidor «Armin» entrega una página HTML (kaembed) con la .m3u8
//      firmada dentro. Las URL de relay.lfmx.app necesitan Origin/Referer
//      del sitio en cada petición (van como proxyHeaders).
// Extra propio del sitio: Levi vía scrapper.rivestream.app (provider
// «citadel»), con doblajes Hindi/Tamil/Kannada etiquetados en la calidad
// («720p | Hindi») — se conservan con su idioma para el filtro de idiomas.
// Sin pase solo responde Levi; sin fuentes no se entrega nada (sin embeds).
import { fetchGuarded, readTextTruncated } from './http.js';
import { parseGenericId } from './genericids.js';
import { mediaFormat, publicUrl, streamOf } from './provider-common.js';
import { normalizeLanguage } from './languages.js';

const SITE_URL = /^https?:\/\/(?:www\.)?moanatv\.live\/(?:beta\/)?(?:movie|tv|title)\/(\d{1,10})(?:[-/?#]|$)/i;
const API_BASE_DEFAULT = 'https://stream.lfmx.app/api/v';
const RIVE_DEFAULT = 'https://scrapper.rivestream.app/api/provider';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DECOY_RE = /\/watch-on-moanatv\.mp4(?:[?#]|$)/i;
const SITE_HOST_RE = /(^|\.)(?:lfmx\.app|moanatv\.live|anigato\.lol)$/i;

// Tabla de servidores del sitio (código → nombre y prioridad). `off`/`skip`
// son servidores que el propio sitio tiene apagados o no servibles.
export const MOANA_SERVERS = {
  fDpLwL: { name: 'Mikasa', rank: 90 },
  i7My6U: { name: 'Hange 4K', rank: 95 },
  SbSj3c: { name: 'Pieck 4K', rank: 88 },
  tK4wQe: { name: 'Armin', rank: 80 },
  KHJIBw: { name: 'Kenny', rank: 76 },
  tpClz3: { name: 'Porco', rank: 74 },
  '9OIuCO': { name: 'Hannes', rank: 72 },
  jU4vvZ: { name: 'Ymir', rank: 70 },
  cdyFJW: { name: 'Grisha', rank: 68 },
  wmbOJV: { name: 'Erwin', rank: 60 },
  '0ROiNP': { name: 'Zeke', off: true, rank: 70 },
  KNQkyN: { name: 'Reiner', off: true, rank: 50 },
  drgYQh: { name: 'Jean', off: true, rank: 40 },
  ufebLW: { name: 'Historia', off: true, rank: 40 },
  Xhya9t: { name: 'Bertholdt', off: true, rank: 40 },
  '2Ap3RH': { name: 'Connie', off: true, rank: 40 },
  XbNlZQ: { name: 'Sasha', off: true, rank: 40 },
  dQC6qO: { name: 'Falco', off: true, rank: 40 },
  YiFgBx: { name: 'Gabi', off: true, rank: 40 },
  UMYmXX: { name: 'Annie (Multilang)', off: true, rank: 35 },
  mnfG0Y: { name: 'Marco (Vietsub)', off: true, rank: 30 },
  UGIJKM: { name: 'Thomas', off: true, rank: 35 },
  Franz: { name: 'Franz', off: true, rank: 35 },
  '0S1JAV': { name: 'Colt', off: true, rank: 35 },
  C0GV84: { name: 'Abel', off: true, rank: 35 },
  y6E5PR: { name: 'Lynne (films)', off: true, rank: 35 },
  JRBS27: { name: 'Niccolo', off: true, rank: 35 },
  EAINmT: { name: 'Boris', off: true, rank: 35 },
  OwzfJU: { name: 'Anka', off: true, rank: 35 },
  aTd2e7: { name: 'Onyankopon (Hindi)', off: true, rank: 30 },
  MEPVZl: { name: 'Yelena (Hindi)', off: true, rank: 30 },
  L2XXTD: { name: 'Jotaro (Sub)', rank: 85 },
  vyE84U: { name: 'Jotaro (Dub)', rank: 84 },
  oG0TBO: { name: 'Gyro (Sub)', skip: true, rank: 0 },
  cIAjgV: { name: 'Gyro (Dub)', skip: true, rank: 0 },
  HlJsop: { name: 'Jonathan (Sub)', rank: 65 },
  SnrcZH: { name: 'Jonathan (Dub)', rank: 64 },
  '8n07rh': { name: 'Jodio (Sub)', rank: 62 },
  '2RAHBL': { name: 'Jodio (Dub)', rank: 61 },
  '6WGRdx': { name: 'Dimo (Sub)', rank: 60 },
  kCGGQF: { name: 'Dimo (Dub)', rank: 59 },
  Qm7rTz: { name: 'Jolyne (Sub)', rank: 58 },
  bW3nXe: { name: 'Jolyne (Dub)', rank: 57 },
  thhnOK: { name: 'Kiyomi (Sub)', off: true, rank: 40 },
  PNSNtX: { name: 'Kiyomi (Dub)', off: true, rank: 40 },
};

export function moanatvBase(opts = {}) {
  return String(opts.moanatvBase || process.env.MOANATV_BASE || 'https://moanatv.live').replace(/\/+$/, '');
}

function moanaApiBase(opts = {}) {
  return String(opts.moanatvApiBase || process.env.MOANATV_API_BASE || API_BASE_DEFAULT).replace(/\/+$/, '');
}

function riveBase(opts = {}) {
  return String(opts.moanatvRiveBase || process.env.MOANATV_RIVE_BASE || RIVE_DEFAULT).replace(/\/+$/, '');
}

/** URL del sitio → { tmdbId } básico o null. */
export function parseMoanaUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  return match ? { tmdbId: match[1] } : null;
}

function siteHeadersFor(url, site) {
  let host = '';
  try { host = new URL(url).hostname; } catch { return {}; }
  return SITE_HOST_RE.test(host) ? { Origin: site, Referer: `${site}/` } : {};
}

function qualityLabel(value) {
  const match = String(value || '').match(/(\d{3,4})\s*p/i);
  return match ? `${match[1]}p` : '';
}

function heightOf(label) {
  const match = /^(\d+)p$/i.exec(String(label || ''));
  return match ? Number(match[1]) : 0;
}

function moanaFormat(url, declared) {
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

function languageFromServerName(name) {
  const text = String(name || '');
  if (/hindi/i.test(text)) return 'hi';
  if (/\btamil\b/i.test(text)) return 'ta';
  if (/telugu/i.test(text)) return 'te';
  if (/malayalam/i.test(text)) return 'ml';
  if (/kannada/i.test(text)) return 'kn';
  return '';
}

async function fetchMoana(url, { headers = {}, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(String(url), { headers, signal: controller.signal }, { fetchImpl: doFetch });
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

function cleanSubtitles(list, site) {
  const out = [];
  const seen = new Set();
  for (const sub of list || []) {
    if (!sub || typeof sub !== 'object') continue;
    const raw = String(sub.url || sub.file || '').trim();
    if (!/^https?:\/\//i.test(raw)) continue;
    // qqqcdn.cloud (subtítulos de Armin) está tras un desafío de Cloudflare.
    if (/qqqcdn\.cloud/i.test(raw)) continue;
    const url = publicUrl(raw, site);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    const language = String(sub.language || sub.lang || sub.label || 'Subtítulos').trim() || 'Subtítulos';
    out.push({ url: url.href, language });
    if (out.length >= 6) break;
  }
  return out;
}

function sourceCandidates(source) {
  const list = [source.url, ...(Array.isArray(source.alternates) ? source.alternates : [])]
    .filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url) && !DECOY_RE.test(url));
  const direct = list.filter((url) => {
    try { return !SITE_HOST_RE.test(new URL(url).hostname); } catch { return false; }
  });
  const proxied = list.filter((url) => !direct.includes(url));
  return direct.concat(proxied).slice(0, 3);
}

function looksLikeEmbed(url) {
  return /\/embed-[a-z0-9]+\.html/i.test(String(url || ''));
}

function extractM3u8(html) {
  // La playlist firmada puede venir escapada en JSON (\/ y \u0026): la
  // clase admite barras invertidas y la limpieza real la hace publicUrl
  // al construir el stream; aquí solo se recorta la basura de cierre.
  const match = String(html || '').match(/https?:[\\\/]+[^\s"'<>]+\.m3u8[^\s"'<>]*/i);
  if (!match) return null;
  return match[0].replace(/\\+$/, '').replace(/[,;}\]]+$/, '');
}

function unwrapProxy(url) {
  const match = /^https:\/\/proxy\.valhallastream\.com\/[^?]*\?(.*)$/.exec(String(url || ''));
  if (!match) return url;
  try {
    const params = new URLSearchParams(match[1]);
    return params.get('url') || params.get('url1') || url;
  } catch { return url; }
}

async function tryMoanaDirect(target, opts) {
  const site = moanatvBase(opts);
  const api = moanaApiBase(opts);
  const timeoutMs = opts.moanatvTimeoutMs || 3000;
  const budgetMs = opts.moanatvBudgetMs || 6500;
  const startedAt = Date.now();
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const siteHeaders = { 'User-Agent': UA, Origin: site, Referer: `${site}/` };
  const pass = String(opts.moanatvPass || process.env.MOANATV_PASS || '').replace(/\s+/g, '');
  const kind = target.kind === 'series' ? 'tv' : 'movie';
  const entries = [];

  const pushStream = ({ url, format, quality, serverName, rank, language, subtitles }) => {
    const parsed = publicUrl(url, site);
    if (!parsed) return;
    const headers = { ...siteHeadersFor(parsed.href, site) };
    const stream = streamOf({
      site: 'moanatv', url: parsed.href, format: format || moanaFormat(parsed),
      quality: quality || '', provider: serverName, kind: target.kind,
      season: target.season, episode: target.episode,
      headers: Object.keys(headers).length ? headers : {}, language,
    });
    stream.name = ['MoanaTV', serverName, streamOfFormat(format || moanaFormat(parsed)), quality]
      .filter(Boolean).join(' · ');
    if (subtitles?.length && !stream.subtitles?.length) stream.subtitles = subtitles;
    entries.push({ stream, rank: rank || 0, quality: quality || '' });
  };

  function streamOfFormat(format) { return format; }

  // 1) Lista de servidores con tokens de un solo uso.
  const season = kind === 'tv' ? (target.season ?? 1) : '';
  const episode = kind === 'tv' ? (target.episode ?? 1) : '';
  const listUrl = `${api}/l?t=${kind}&i=${encodeURIComponent(target.tmdbId)}&se=${season}&ep=${episode}&h=${encodeURIComponent(pass || 'none')}`;
  const [list, rive] = await Promise.all([
    fetchMoana(listUrl, { ...request, headers: siteHeaders }),
    fetchMoana(`${riveBase(opts)}?provider=citadel&id=${encodeURIComponent(target.tmdbId)}${kind === 'tv' ? `&season=${season}&episode=${episode}` : ''}`, {
      ...request, headers: { 'User-Agent': UA },
    }),
  ]);

  // 2) Levi (Rivestream): doblajes etiquetados en la calidad («720p | Hindi»).
  const riveData = rive?.json?.data;
  if (Array.isArray(riveData?.sources) && riveData.sources.length) {
    const subs = cleanSubtitles(
      (riveData.captions || []).map((c) => ({ url: unwrapProxy(c.file || c.url || ''), language: c.language || c.label || '' })),
      site,
    );
    const byLanguage = new Map();
    const englishOnes = [];
    for (const source of riveData.sources.slice(0, 8)) {
      const rawUrl = unwrapProxy(String(source?.url || ''));
      if (!rawUrl || DECOY_RE.test(rawUrl)) continue;
      const url = publicUrl(rawUrl, site);
      if (!url) continue;
      const qualityText = String(source.quality || '');
      const langMatch = /\|\s*([^|]+)$/.exec(qualityText);
      const languageName = langMatch ? langMatch[1].trim() : '';
      const code = normalizeLanguage(languageName) || (languageName ? '' : 'en');
      const candidate = {
        url: url.href, format: moanaFormat(url, source.format || source.type),
        quality: qualityLabel(qualityText), serverName: 'Levi', rank: 60,
        language: code || undefined, subtitles: subs,
        langKey: code || languageName || 'en',
      };
      if (candidate.langKey === 'en') {
        englishOnes.push(candidate); // en inglés se conservan todas las calidades
      } else {
        const current = byLanguage.get(candidate.langKey);
        if (!current || heightOf(candidate.quality) > heightOf(current.quality)) {
          byLanguage.set(candidate.langKey, candidate); // resto: la mejor por idioma
        }
      }
    }
    for (const candidate of [...englishOnes, ...byLanguage.values()]) pushStream(candidate);
  }

  // 3) Servidores propios: un token por servidor, todos en paralelo.
  const servers = list?.json?.servers;
  if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
    const codes = Object.keys(servers).filter((code) => {
      const info = MOANA_SERVERS[code];
      return !(info?.off || info?.skip);
    }).slice(0, 14);
    const jobs = codes.map(async (code) => {
      if (Date.now() - startedAt > budgetMs) return;
      const info = MOANA_SERVERS[code] || { name: `Server ${code}`, rank: 30 };
      const res = await fetchMoana(`${api}/${encodeURIComponent(String(servers[code]))}`, {
        ...request, headers: siteHeaders,
      });
      const payload = res?.json;
      if (!payload || !Array.isArray(payload.sources)) return;
      const subs = cleanSubtitles(payload.subtitles, site);
      const language = languageFromServerName(info.name);
      for (const source of payload.sources.slice(0, 4)) {
        if (!source || typeof source.url !== 'string' || DECOY_RE.test(source.url)) continue;
        const quality = qualityLabel(source.quality);
        const declaredType = String(source.type || '').toLowerCase();
        if (declaredType === 'mp4') {
          const [candidate] = sourceCandidates(source);
          if (candidate) pushStream({
            url: candidate, format: mediaFormat(candidate, declaredType)?.format || '', quality, serverName: info.name,
            rank: info.rank, language, subtitles: subs,
          });
          continue;
        }
        if (looksLikeEmbed(source.url)) {
          // «Armin»: página HTML con la playlist firmada dentro.
          const page = await fetchMoana(source.url, { ...request, headers: { 'User-Agent': UA } });
          const signed = page?.ok ? extractM3u8(page.text) : null;
          if (signed) pushStream({
            url: signed, format: mediaFormat(signed, 'hls')?.format || '', quality, serverName: info.name,
            rank: info.rank, language, subtitles: subs,
          });
          continue;
        }
        const [candidate] = sourceCandidates(source);
        if (candidate) pushStream({
          url: candidate, format: moanaFormat(publicUrl(candidate, site) || new URL(candidate), declaredType),
          quality, serverName: info.name, rank: info.rank, language, subtitles: subs,
        });
      }
    });
    await Promise.allSettled(jobs);
  }

  // 4) Ordenación por calidad y rango del servidor; sin duplicados.
  entries.sort((a, b) => (heightOf(b.quality) - heightOf(a.quality)) || (b.rank - a.rank));
  const streams = [];
  const seen = new Set();
  for (const entry of entries) {
    if (!entry?.stream || seen.has(entry.stream.url)) continue;
    seen.add(entry.stream.url);
    streams.push(entry.stream);
    if (streams.length >= 12) break;
  }
  if (!streams.length) throw new Error(pass ? 'MoanaTV sin fuentes directas' : 'MoanaTV sin fuentes directas (sin pase anti-bot)');
  if (Array.isArray(opts.trace)) opts.trace.push(`moanatv: ${streams.length} directos`);
  return streams;
}

/** Extractor directo de MoanaTV; sin directo no entrega nada (sin embeds). */
export async function resolveMoanaTV(type, rawId, opts = {}) {
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseMoanaUrl(rawId);
  if (site) {
    tmdbId = site.tmdbId;
  } else {
    const generic = parseGenericId(rawId, type);
    if (!generic?.tmdbId) return [];
    tmdbId = generic.tmdbId;
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
  }
  if (!tmdbId) return [];

  if (opts.moanaDirect !== false) {
    try {
      const direct = await tryMoanaDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`moanatv: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
