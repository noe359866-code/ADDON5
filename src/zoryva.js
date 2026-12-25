// Zoryva (zoryva.me) — extractor directo de su API de reproducción.
// Su embed (/embed/movie|tv/{tmdbId}…) consume:
//   GET /api/extract?mediaType&externalId&title&imdbId&season&episode
// que responde { result?: { videos[], servers[], headers } } (o lo mismo en
// la raíz) con las URLs directas de medio (HLS/MP4/MKV/WebM…) y los headers
// que exigen. Se descartan los servidores rotos/desactivados y solo se
// entrega medio directo: el resolver descarta cualquier externalUrl
// (embeds prohibidos). Los IDs IMDb pasan por Cinemeta.
import { fetchGuarded, readTextTruncated } from './http.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { publicUrl, streamOf, subtitleLanguage } from './provider-common.js';
import { normalizeLanguage } from './languages.js';

const SITE_RE = /^https?:\/\/(?:www\.)?zoryva\.me\/embed\/(movie|tv)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const VIDEO_RE = /\.(?:m3u8|m3u|mp4|m4v|mkv|webm|mov|avi|mpd)(?:[?#]|$)/i;
const SUBTITLE_RE = /\.(?:vtt|srt|ass|ssa)(?:[?#]|$)/i;
const DEAD_STATUSES = new Set([
  'error', 'failed', 'failure', 'broken', 'disabled', 'offline',
  'unavailable', 'no-sources', 'no_source', 'dead', 'invalid', 'rejected',
]);

export function zoryvaBase(opts = {}) {
  return String(opts.zoryvaBase || process.env.ZORYVA_BASE || 'https://zoryva.me').replace(/\/+$/, '');
}

/** URL de Zoryva → { tmdbId, kind, season, episode } o null. */
export function parseZoryvaUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const params = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?')) : '');
  const posInt = (value) => {
    if (value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : posInt(params.get('season')),
    episode: match[4] ? Number(match[4]) : posInt(params.get('episode')),
  };
}

export function zoryvaUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/embed/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/embed/movie/${tmdbId}`;
}

function zoryvaFormat(url, declared) {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  if (path.endsWith('.mp4')) return 'MP4';
  if (path.endsWith('.m4v')) return 'M4V';
  if (path.endsWith('.mkv')) return 'MKV';
  if (path.endsWith('.webm')) return 'WEBM';
  if (path.endsWith('.mov')) return 'MOV';
  if (path.endsWith('.avi')) return 'AVI';
  const hint = String(declared || '').trim().toLowerCase();
  if (hint === 'mp4' || hint === 'fmp4') return 'MP4';
  if (hint === 'mkv') return 'MKV';
  if (hint === 'webm') return 'WEBM';
  if (hint === 'mov') return 'MOV';
  if (hint === 'avi') return 'AVI';
  if (hint === 'mpd' || hint === 'dash') return 'DASH';
  return '';
}

function zoryvaQuality(video, server) {
  const raw = video?.quality || server?.quality || video?.resolution || server?.resolution
    || (video?.height ? `${video.height}p` : '');
  const match = String(raw).match(/(\d{3,4})\s*p/i);
  if (match) return `${match[1]}p`;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 100 ? `${Math.round(n)}p` : '';
}

function cleanHeaders(value) {
  const headers = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return headers;
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === 'string' && val.trim()) headers[key] = val.trim();
  }
  return headers;
}

function isDeadServer(server) {
  if (server?.broken === true || server?.disabled === true) return true;
  const status = String(server?.status || '').trim().toLowerCase();
  return DEAD_STATUSES.has(status) || status.includes('failed')
    || status.includes('error') || status.includes('broken')
    || status.includes('disabled') || status.includes('unavailable');
}

/**
 * Parsea la respuesta de /api/extract a entradas {url, type, quality,
 * provider, headers, subtitles}. Exportado para tests.
 */
export function parseZoryvaExtract(raw, base = '') {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { data = null; }
  }
  if (!data || typeof data !== 'object') return { entries: [], subtitles: [] };
  const root = data.result && typeof data.result === 'object' ? data.result : data;
  const responseHeaders = cleanHeaders(root.headers);
  const entries = [];
  const seen = new Set();
  const subtitles = [];
  const subSeen = new Set();

  const pushSubtitle = (rawUrl, label) => {
    const url = publicUrl(String(rawUrl || ''), base || undefined);
    if (!url || subSeen.has(url.href)) return;
    subSeen.add(url.href);
    const text = String(label || '').trim();
    const lang = subtitleLanguage('', text) || subtitleLanguage(text, '') || 'und';
    const sub = { id: `zoryva-${lang}-${subtitles.length + 1}`, url: url.href, lang };
    if (text && text !== 'Subtítulos') sub.label = text;
    subtitles.push(sub);
  };

  const pushEntry = (urlRaw, { type, quality, provider, headers = {}, referer, origin, language } = {}) => {
    const url = publicUrl(String(urlRaw || '').trim(), base || undefined);
    if (!url) return;
    if (SUBTITLE_RE.test(url.href)) { pushSubtitle(url.href, 'Subtítulos'); return; }
    const merged = { ...responseHeaders, ...headers };
    if (referer && !merged.Referer && !merged.referer) merged.Referer = referer;
    if (origin && !merged.Origin && !merged.origin) merged.Origin = origin;
    const entry = {
      url, type, quality, provider: String(provider || '').trim(), headers: merged,
      language: normalizeLanguage(language),
    };
    if (seen.has(url.href)) return;
    seen.add(url.href);
    entries.push(entry);
  };

  const addVideo = (video, server = null) => {
    if (!video || typeof video !== 'object') return;
    const headers = cleanHeaders(video.headers);
    pushEntry(video.url || video.file || video.src, {
      type: video.type,
      quality: zoryvaQuality(video, server),
      provider: server?.provider || video.provider || server?.name || video.name || '',
      headers,
      referer: headers.Referer || headers.referer || video.referer || server?.referer,
      origin: headers.Origin || headers.origin || video.origin || server?.origin,
      // Idioma de audio declarado por el API (audioLabel/audioLanguage/language).
      language: video.audioLabel || video.audioLanguage || video.language
        || server?.audioLabel || server?.audioLanguage || server?.language,
    });
    const subs = video.subtitles || video.captions;
    if (Array.isArray(subs)) {
      for (const sub of subs) {
        if (typeof sub === 'string') pushSubtitle(sub);
        else if (sub && typeof sub === 'object') pushSubtitle(sub.file || sub.url, sub.label || sub.language);
      }
    }
  };

  if (Array.isArray(root.videos)) for (const video of root.videos) addVideo(video);
  if (Array.isArray(root.servers)) {
    for (const server of root.servers) {
      if (!server || typeof server !== 'object' || isDeadServer(server)) continue;
      if (server.video && typeof server.video === 'object') {
        addVideo(server.video, server);
      } else {
        pushEntry(server.url || server.src || server.link || server.file, {
          type: server.type,
          quality: zoryvaQuality({}, server),
          provider: server.name || server.provider || '',
          headers: cleanHeaders(server.headers),
          referer: server.referer,
          origin: server.origin,
        });
      }
    }
  }
  if (Array.isArray(root.sources)) for (const source of root.sources) addVideo(source);
  if (Array.isArray(root.subtitles)) {
    for (const sub of root.subtitles) {
      if (typeof sub === 'string') pushSubtitle(sub);
      else if (sub && typeof sub === 'object') pushSubtitle(sub.file || sub.url, sub.label || sub.language);
    }
  }
  return { entries, subtitles };
}

function looksDirect(url, declaredType) {
  if (VIDEO_RE.test(url.href)) return true;
  const hint = String(declaredType || '').trim().toLowerCase();
  return hint === 'mp4' || hint === 'mkv' || hint === 'webm' || hint === 'hls'
    || hint === 'dash' || hint === 'm3u8' || hint === 'mov' || hint === 'avi';
}

// ——— Petición a /api/extract ———

async function fetchZoryva(url, { timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(String(url), {
      headers: {
        'User-Agent': UA,
        Accept: 'application/json,text/plain,*/*;q=0.8',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
      signal: controller.signal,
    }, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    let text = '';
    text = await readTextTruncated(res, 4194304);
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function tryZoryvaDirect(target, opts) {
  const base = zoryvaBase(opts);
  const timeoutMs = opts.zoryvaTimeoutMs || 3500;
  const budgetMs = opts.zoryvaBudgetMs || 6500;
  const startedAt = Date.now();
  const pageUrl = zoryvaUrl(base, target.tmdbId, target.kind, target.season, target.episode);
  const mediaType = target.kind === 'series' ? 'tv' : 'movie';

  const queries = [];
  const exact = new URLSearchParams();
  exact.set('mediaType', mediaType);
  exact.set('externalId', target.tmdbId);
  if (target.title) exact.set('title', target.title);
  if (target.imdbId) exact.set('imdbId', target.imdbId);
  if (target.kind === 'series') {
    exact.set('season', String(target.season ?? 1));
    exact.set('episode', String(target.episode ?? 1));
  }
  queries.push(exact.toString());
  if (target.kind === 'series') {
    const minimal = new URLSearchParams();
    minimal.set('mediaType', 'tv');
    minimal.set('externalId', target.tmdbId);
    minimal.set('season', String(target.season ?? 1));
    minimal.set('episode', String(target.episode ?? 1));
    queries.push(minimal.toString());
  }

  const byUrl = new Map();
  const subtitleMap = new Map();
  for (const query of queries) {
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining <= 200) break;
    const res = await fetchZoryva(`${base}/api/extract?${query}`, {
      timeoutMs: Math.min(timeoutMs, remaining), fetchImpl: opts.fetchImpl, trace: opts.trace,
    });
    if (!res?.ok || !res.text) continue;
    const { entries, subtitles } = parseZoryvaExtract(res.text, base);
    for (const sub of subtitles) subtitleMap.set(sub.url, sub);
    for (const entry of entries) {
      if (!looksDirect(entry.url, entry.type)) continue;
      const format = zoryvaFormat(entry.url, entry.type);
      const label = entry.provider || entry.url.hostname.replace(/^www\./, '');
      const headers = { 'User-Agent': UA, Referer: pageUrl, ...entry.headers };
      const stream = streamOf({
        site: 'zoryva', url: entry.url.href, format, quality: entry.quality,
        provider: label, kind: target.kind, season: target.season, episode: target.episode,
        headers, language: entry.language,
      });
      stream.name = ['Zoryva', format, entry.quality].filter(Boolean).join(' · ');
      if (!byUrl.has(stream.url)) byUrl.set(stream.url, stream);
    }
    if (byUrl.size) break; // la consulta exacta manda; no gastamos más
  }

  const subtitles = [...subtitleMap.values()].slice(0, 6);
  for (const stream of byUrl.values()) {
    if (subtitles.length && !stream.subtitles?.length) stream.subtitles = subtitles;
  }

  const streams = [...byUrl.values()].slice(0, 8);
  if (!streams.length) throw new Error('Zoryva sin fuentes directas');
  if (Array.isArray(opts.trace)) opts.trace.push(`zoryva: ${streams.length} directos`);
  return streams;
}

/** Extractor directo de Zoryva; sin directo no entrega nada (sin embeds). */
export async function resolveZoryva(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;
  let imdbId = /^tt\d{6,12}$/i.test(raw) ? raw.toLowerCase() : '';

  const site = parseZoryvaUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'zoryva');
    if (!parsed && !imdbId) return [];
    if (parsed) {
      kind = parsed.kind;
      season = parsed.season;
      episode = parsed.episode;
      tmdbId = parsed.tmdbId || '';
      imdbId = parsed.imdbId || imdbId;
    }
    if (!tmdbId && imdbId) {
      const meta = await cinemetaMeta(kind, imdbId, opts);
      tmdbId = meta ? meta.tmdbId : '';
      if (meta?.title) opts = { ...opts };
    }
  }
  if (!tmdbId) return [];

  if (opts.zoryvaDirect !== false) {
    try {
      const direct = await tryZoryvaDirect(
        { tmdbId, kind, season, episode, imdbId: imdbId || undefined }, opts,
      );
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`zoryva: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
