// 7movies.mn — resolución nativa vía la cadena VidLink del propio sitio.
//
// Flujo (verificado contra el sitio y el proveedor open-source equivalente):
// 1. enc-dec.app cifra el ID de TMDb → hash de VidLink.
// 2. vidlink.pro/api/b/{movie|tv}/hash[/s/e] devuelve JSON con calidades
//    MP4 directas, playlist HLS y subtítulos.
// 3. Si VidLink no responde,7movies.mn/api/downloads ofrece ficheros
//    directos por token (hasta 3 calidades por episodio).
//
// La página de reproducción del sitio es 100 % JavaScript: no se puede
// scrapear el HTML, por eso se usa la cadena de APIs del proveedor.
import { cappedTimeoutMs, fetchJson, leftMs, normalizeSubtitles, heightLabel, knownHeightLabel, mediaFormat, providerDeadlineAt, publicUrl, streamDisplayName } from './provider-common.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const MEDIA_UA = 'okhttp/4.12.0'; // VidLink devuelve 428 sin un UA de reproductor
const ENC_API = 'https://enc-dec.app/api/enc-vidlink';
const VIDLINK_API = 'https://vidlink.pro/api/b';
const VIDLINK_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://vidlink.pro/',
  Origin: 'https://vidlink.pro',
};
const SITE_URL = /^https?:\/\/(?:www\.)?7movies\.(?:mn|la|fyi)\/(movie|tv)\/(\d{1,10})(?:[/?#]|$)/i;

export function sevenmoviesBase(opts = {}) {
  return String(opts.sevenmoviesBase || process.env.SEVENMOVIES_BASE || 'https://7movies.mn').replace(/\/+$/, '');
}

/** ID del sitio (7movies.mn/tv/1399/…) o ID genérico → TMDb + episodio. */
export function parseSevenMoviesId(rawId, type) {
  const site = String(rawId ?? '').trim().match(SITE_URL);
  if (site) {
    const kind = site[1].toLowerCase() === 'tv' ? 'series' : 'movie';
    return { tmdbId: site[2], kind, season: undefined, episode: undefined };
  }
  return parseGenericId(rawId, type);
}

function qualityLabel(key, url) {
  const match = String(key || '').match(/^(\d{3,4})/);
  if (match) return match[1];
  const fromUrl = String(url || '').match(/\/(\d{3,4})p?\//);
  return fromUrl ? fromUrl[1] : '';
}

function prefixFor(kind, type, season, episode) {
  if (kind === 'series' || type === 'series') {
    const pad = (n) => String(n ?? 1).padStart(2, '0');
    return `S${pad(season)}E${pad(episode)}`;
  }
  return 'Película';
}

/** Cabeceras de reproducción de VidLink: UA okhttp + referer/origin. */
function playbackHeaders(data, qualityData) {
  const source = { ...(data && data.headers), ...((qualityData && qualityData.headers) || {}) };
  const headers = { 'User-Agent': MEDIA_UA };
  for (const [key, value] of Object.entries(source)) {
    if (!value) continue;
    const lower = key.toLowerCase();
    if (lower === 'referer') headers.Referer = String(value);
    else if (lower === 'origin') headers.Origin = String(value);
    else if (lower === 'user-agent') headers['User-Agent'] = String(value).includes('Mozilla') ? MEDIA_UA : String(value);
    else headers[key] = value;
  }
  return headers;
}

async function fromVidLink(tmdbId, kind, season, episode, opts) {
  const timeoutMs = opts.sevenmoviesTimeoutMs || 8000;
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const enc = await fetchJson(`${ENC_API}?text=${encodeURIComponent(tmdbId)}`, {
    headers: { 'User-Agent': UA },
    timeoutMs: cappedTimeoutMs(Math.min(timeoutMs, 5000), deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!enc || !enc.result || typeof enc.result !== 'string') return null;
  if (leftMs(deadlineAt) <= 0) return null;
  const path = kind === 'series'
    ? `/tv/${enc.result}/${season ?? 1}/${episode ?? 1}`
    : `/movie/${enc.result}`;
  const data = await fetchJson(`${VIDLINK_API}${path}`, {
    headers: VIDLINK_HEADERS,
    timeoutMs: cappedTimeoutMs(timeoutMs, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!data || !data.stream || typeof data.stream !== 'object') return null;

  const stream = data.stream;
  const prefix = prefixFor(kind, kind, season, episode);
  const subtitles = normalizeSubtitles(
    (Array.isArray(stream.captions) ? stream.captions : [])
      .filter((caption) => caption && typeof caption.url === 'string')
      .map((caption) => ({
        url: caption.url,
        label: caption.label || caption.name || caption.language,
        lang: caption.language,
      })),
    'sevenmovies'
  );

  const streams = [];
  const qualities = stream.qualities && typeof stream.qualities === 'object' ? stream.qualities : {};
  for (const [key, qualityData] of Object.entries(qualities)) {
    if (!qualityData || typeof qualityData.url !== 'string') continue;
    const parsed = publicUrl(qualityData.url);
    if (!parsed) continue;
    const rawLabel = qualityLabel(key, qualityData.url);
    const label = knownHeightLabel(rawLabel) ? rawLabel : '';
    const fmt = mediaFormat(parsed.href)?.format || '';
    streams.push({
      name: streamDisplayName(['7Movies', label || fmt]),
      title: streamDisplayName([prefix, label || fmt, qualityData.file || '']),
      url: parsed.href,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: { request: playbackHeaders(data, qualityData) },
      },
      subtitles,
    });
  }
  const playlistParsed = typeof stream.playlist === 'string' ? publicUrl(stream.playlist) : null;
  if (playlistParsed) {
    const playlistFormat = mediaFormat(playlistParsed.href, 'hls')?.format || 'HLS';
    streams.push({
      name: streamDisplayName(['7Movies', playlistFormat === 'HLS' ? 'HLS Auto' : playlistFormat]),
      title: streamDisplayName([prefix, playlistFormat]),
      url: playlistParsed.href,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: { request: playbackHeaders(data, null) },
      },
      subtitles,
    });
  }
  return streams;
}

async function fromDownloads(tmdbId, kind, season, episode, opts) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const base = sevenmoviesBase(opts);
  const type = kind === 'series' ? 'tv' : 'movie';
  const headers = {
    'User-Agent': UA,
    Referer: `${base}/${type}/${tmdbId}/watch`,
    Accept: 'application/json',
  };
  let query = `type=${type}&id=${encodeURIComponent(tmdbId)}`;
  if (type === 'tv') query += `&season=${season ?? 1}&episode=${episode ?? 1}`;
  const list = await fetchJson(`${base}/api/downloads?${query}`, {
    headers,
    timeoutMs: cappedTimeoutMs(6000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  const rows = Array.isArray(list && list.rows)
    ? list.rows.filter((row) => row && typeof row.token === 'string' && row.token && row.quality)
    : [];
  if (!rows.length) return [];

  // Hasta 3 calidades distintas, preferiendo ficheros en inglés.
  const byQuality = new Map();
  for (const row of rows) {
    const key = String(row.quality);
    const languages = Array.isArray(row.languages) ? row.languages : [];
    const english = languages.some((lang) => /^en/i.test(String(lang)));
    const current = byQuality.get(key);
    if (!current || (english && !current.english)) byQuality.set(key, { row, english });
  }
  const picks = [...byQuality.values()].slice(0, 3);
  if (leftMs(deadlineAt) <= 0) return [];
  const fileTimeout = cappedTimeoutMs(6000, deadlineAt);
  const resolved = await Promise.all(picks.map(async ({ row }) => {
    const file = await fetchJson(`${base}/api/downloads/file?t=${encodeURIComponent(row.token)}`, {
      headers,
      timeoutMs: fileTimeout,
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    const url = file && typeof file.url === 'string' ? file.url.trim() : '';
    const parsed = publicUrl(url);
    return parsed ? { url: parsed.href, quality: row.quality, file: row.file, size: row.size } : null;
  }));
  const prefix = prefixFor(kind, kind, season, episode);
  return resolved
    .filter(Boolean)
    .map((pick) => ({
      name: streamDisplayName(['7Movies Direct', heightLabel(pick.quality) || pick.quality]),
      title: `${prefix} · ${pick.quality}${pick.file ? ` · ${pick.file}` : ''}${pick.size ? ` · ${pick.size}` : ''}`,
      url: pick.url,
      behaviorHints: { notWebReady: !/\.mp4([?#]|$)/i.test(pick.url) },
      subtitles: [],
    }));
}

/**
 * Resuelve streams de 7movies.mn. IDs admitidos: tmdb:/4movie:/…, tt… con
 * Cinemeta, y las URLs del propio sitio (7movies.mn/movie/{tmdb}/…).
 */
export async function resolveSevenMovies(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parseSevenMoviesId(rawId, type);
  if (!parsed) return [];
  let tmdbId = parsed.tmdbId || '';
  if (!tmdbId && parsed.imdbId) {
    const meta = await cinemetaMeta(parsed.kind, parsed.imdbId, scoped);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];

  const kind = parsed.kind;
  const season = parsed.season ?? (kind === 'series' ? 1 : undefined);
  const episode = parsed.episode ?? (kind === 'series' ? 1 : undefined);

  let streams = [];
  try {
    streams = (await fromVidLink(tmdbId, kind, season, episode, scoped)) || [];
  } catch { /* VidLink no disponible → descargas */ }
  if (streams.length || leftMs(deadlineAt) <= 0) return streams;
  try {
    return (await fromDownloads(tmdbId, kind, season, episode, scoped)) || [];
  } catch { /* sin descargas */ }
  return [];
}
