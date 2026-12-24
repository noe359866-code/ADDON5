import { createDecipheriv, createHash } from 'node:crypto';
import { USER_AGENT } from './http.js';
import { budgetOf, dedupeStreams, fetchJson, fetchPage, headersOf, hlsInfo, kindOf, mediaFormat, mediaIsTrailer, normalizeSubtitles, plain, publicUrl, qualityOf, streamOf } from './provider-common.js';

export const UNIQUE_BASE = 'https://anime.uniquestream.net';
const DEFAULT_TIMEOUT = 8000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const LOCALE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i;
const MEDIA_ID = /^[a-f\d]{32}$/i;

function locale(value) { return LOCALE.test(String(value || '')) ? String(value) : 'ja-JP'; }
function idOf(value) { return ID.test(String(value || '')) ? String(value) : ''; }
function target(item, id, kind, season, episode, audio, url) {
  if (!idOf(id)) return null;
  const out = { site: 'uniquestream', item, contentId: id, kind: kind === 'series' ? 'series' : 'movie', audio: locale(audio) };
  if (item === 'series') {
    const s = season == null && episode == null ? 1 : Number(season);
    const e = season == null && episode == null ? 1 : Number(episode);
    if (!Number.isInteger(s) || s < 0 || s > 999999 || !Number.isInteger(e) || e < 1 || e > 999999) return null;
    out.season = s; out.episode = e;
  }
  if (url) out.url = url;
  return out;
}

export function parseUniqueStreamId(value, type = 'movie') {
  const match = String(value || '').match(/^(?:uniquestream|uniquestreamanime|animeuniquestream):(.+)$/i);
  if (!match) return null;
  const parts = match[1].split(':');
  let item = 'watch';
  if (/^(watch|episode|movie|movies|series|show)$/i.test(parts[0] || '')) item = parts.shift().toLowerCase();
  if (item === 'show') item = 'series';
  if (item === 'movies') item = 'movie';
  if (item === 'episode') item = 'watch';
  if (item === 'series' && parts.length >= 3) return target(item, parts[0], 'series', parts[1], parts[2], parts[3]);
  if (item === 'series' && parts.length <= 2) return target(item, parts[0], 'series', null, null, parts[1]);
  if (item !== 'series' && parts.length <= 2) return target(item, parts[0], item === 'movie' ? 'movie' : kindOf(type), null, null, parts[1]);
  return null;
}

export function parseUniqueStreamUrl(url, type = 'movie') {
  if (!url || !/^https?:$/.test(url.protocol) || !/^(?:www\.)?anime\.uniquestream\.net$/i.test(url.hostname)) return null;
  const match = url.pathname.match(/^\/(watch|series|movies|movie)\/([A-Za-z0-9_-]{1,128})(?:\/[^/]*)?\/?$/i);
  if (!match) return null;
  const item = match[1].toLowerCase() === 'movies' ? 'movie' : match[1].toLowerCase();
  const query = url.searchParams;
  return target(item, match[2], item === 'series' ? 'series' : item === 'movie' ? 'movie' : kindOf(query.get('type') || type),
    item === 'series' ? query.get('season') || query.get('s') : null,
    item === 'series' ? query.get('episode') || query.get('e') : null,
    query.get('audio') || query.get('locale'), url.href);
}

function api(base, path) { return new URL(`/api/v1/${path}`, base || UNIQUE_BASE).href; }
function requestHeaders() { return headersOf({}, { 'User-Agent': USER_AGENT, Referer: `${UNIQUE_BASE}/`, Origin: UNIQUE_BASE }); }
function cdnHeaders(mediaId) { return { ...requestHeaders(), 'x-am-media-id': mediaId, Accept: 'application/vnd.apple.mpegurl,application/x-mpegURL,*/*', 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'cross-site' }; }

function mediaIdOf(playlist, fallback) {
  const url = publicUrl(playlist);
  const folder = url?.pathname.split('/').filter(Boolean).slice(-2)[0] || '';
  const match = folder.match(/^([a-f\d]{32})_/i);
  return match?.[1] || (MEDIA_ID.test(String(fallback || '')) ? String(fallback) : '');
}

export function isUniqueCdn(value) {
  const url = typeof value === 'string' ? publicUrl(value) : value;
  if (!url || url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return /^get\d*\.mediacache\.cc$/.test(host) || host === 'media.uniquestream.net';
}

export function cleanUniquePlaylist(text) {
  const source = String(text || '');
  if (!/^\s*#EXTM3U(?:\s|$)/i.test(source) || !/^#EXT(?:-X-STREAM-INF|INF):/m.test(source)) return '';
  if (/^#EXT-X-(?:SESSION-)?KEY:.*(?:SAMPLE-AES|skd:|widevine|fairplay)/mi.test(source)) return '';
  if (/^#EXT-X-CUE-OUT|^#EXT-X-DATERANGE:.*(?:X-ASSET-URI|CLASS="(?:ad|com\.apple\.hls\.interstitial))/mi.test(source)) return '';
  return source;
}

export function uniqueProxyUrl(target, mediaId, publicBase) {
  const url = publicUrl(target);
  if (!url || !isUniqueCdn(url) || !MEDIA_ID.test(String(mediaId || '')) || !publicBase) return '';
  let base = publicUrl(publicBase);
  if (!base) {
    try { const local = new URL(publicBase); if (/^(?:localhost|127\.0\.0\.1)$/.test(local.hostname) && /^https?:$/.test(local.protocol)) base = local; } catch { return ''; }
  }
  if (!base || base.protocol !== 'https:' && !/^(?:localhost|127\.0\.0\.1)$/.test(base.hostname)) return '';
  const result = new URL('/media/uniquestream/' + mediaId.toLowerCase(), base);
  result.searchParams.set('u', Buffer.from(url.href).toString('base64url'));
  return result.href;
}

function transformUri(value, base, mediaId, publicBase) {
  const resolved = publicUrl(value, base);
  if (!resolved || !isUniqueCdn(resolved)) return value;
  return uniqueProxyUrl(resolved.href, mediaId, publicBase) || value;
}

export function rewriteUniquePlaylist(text, base, mediaId, publicBase) {
  if (!publicBase) return text;
  return String(text || '').split(/\r?\n/).map((line) => {
    if (line.startsWith('#')) return line.replace(/\bURI="([^"]+)"/gi, (full, uri) => `URI="${transformUri(uri, base, mediaId, publicBase)}"`);
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    return transformUri(trimmed, base, mediaId, publicBase);
  }).join('\n');
}

export function unwrapUniqueKey(body, mediaId) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (bytes.length === 16) return bytes;
  if (!MEDIA_ID.test(String(mediaId || ''))) throw new Error('Invalid UniqueStream media ID');
  const encoded = bytes.toString('utf8').trim();
  if (!/^[A-Za-z0-9+/=_-]+$/.test(encoded) || encoded.length > 1024) throw new Error('Invalid UniqueStream key response');
  const digest = (prefix) => createHash('sha256').update(prefix + mediaId).digest().subarray(0, 16);
  const decipher = createDecipheriv('aes-128-cbc', digest('key'), digest('iv'));
  const result = Buffer.concat([decipher.update(Buffer.from(encoded, 'base64')), decipher.final()]);
  if (result.length !== 16) throw new Error('Invalid UniqueStream key length');
  return result;
}

function validVersions(data, requested) {
  if (!data || data.coming_soon || data.maintenance_mode) return [];
  const primary = data.hls && typeof data.hls === 'object' ? data.hls : null;
  const versions = Array.isArray(data.versions?.hls) ? data.versions.hls : [];
  const all = [primary, ...versions].filter(Boolean);
  if (requested) return all.filter((version) => String(version.locale || '').toLowerCase() === String(requested).toLowerCase());
  return primary ? [primary] : all.slice(0, 1);
}

async function episodeTarget(target, opts, remaining) {
  if (target.item !== 'series') return target;
  const series = await fetchJson(api(opts.uniqueStreamBase, `series/${target.contentId}`), { headers: requestHeaders(), timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace: opts.trace });
  if (!Array.isArray(series?.seasons)) return null;
  const season = series.seasons.find((row) => Number(row.season_seq_number) === target.season)
    || series.seasons.find((row) => Number(row.season_number) === target.season);
  if (!idOf(season?.content_id)) return null;
  const page = Math.floor((target.episode - 1) / 20) + 1;
  const episodes = await fetchJson(api(opts.uniqueStreamBase, `season/${season.content_id}/episodes?page=${page}&limit=20&order_by=asc`), { headers: requestHeaders(), timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace: opts.trace });
  const list = Array.isArray(episodes) ? episodes : Array.isArray(episodes?.data) ? episodes.data : [];
  const episode = list.find((row) => Number(row.episode_number ?? row.episode) === target.episode && !row.is_clip);
  return idOf(episode?.content_id) ? { ...target, item: 'watch', contentId: episode.content_id } : null;
}

export async function resolveUniqueStream(target, opts = {}) {
  if (target?.site !== 'uniquestream' || !target.contentId || !opts.publicBase) return [];
  const start = Date.now();
  const budget = budgetOf(opts.uniqueStreamTimeoutMs, DEFAULT_TIMEOUT);
  const remaining = () => Math.max(1, budget - (Date.now() - start));
  const episode = await episodeTarget(target, opts, remaining);
  if (!episode) return [];
  const item = episode.item === 'movie' ? 'movie' : 'watch';
  let contentId = episode.contentId;
  let contentType = item === 'movie' ? 'movie' : 'episode';
  if (item === 'watch') {
    const content = await fetchJson(api(opts.uniqueStreamBase, `content/${contentId}`), { headers: requestHeaders(), timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace: opts.trace });
    if (!content || !['episode', 'movie'].includes(content.content_type)) return [];
    contentType = content.content_type;
    if (idOf(content.content_id)) contentId = content.content_id;
  }
  const requested = episode.audio || 'ja-JP';
  const data = await fetchJson(api(opts.uniqueStreamBase, `${contentType}/${contentId}/media/hls/${requested}`), { headers: requestHeaders(), timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace: opts.trace });
  const versions = validVersions(data, requested);
  const candidates = [];
  for (const version of versions.slice(0, 3)) {
    const raw = version.playlist || version.url;
    if (mediaIsTrailer(raw, version.label || '')) continue;
    const media = mediaFormat(raw, 'hls');
    if (!media) continue;
    const mediaId = mediaIdOf(raw, data.media_id);
    if (!mediaId || !isUniqueCdn(raw)) continue;
    candidates.push({ version, media, mediaId });
  }
  if (!candidates.length) return [];
  const verified = await Promise.all(candidates.map(async (candidate) => {
    const headers = cdnHeaders(candidate.mediaId);
    const body = await fetchPage(candidate.media.url, { headers, timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace: opts.trace });
    const playlist = cleanUniquePlaylist(body);
    if (!playlist) return null;
    const info = hlsInfo(playlist);
    let playback = candidate.media.url;
    if (!opts.publicBase) return null;
    playback = uniqueProxyUrl(playback, candidate.mediaId, opts.publicBase) || '';
    if (!playback) return null;
    const subtitles = normalizeSubtitles(candidate.version.subtitles, 'uniquestream', UNIQUE_BASE);
    const language = plain(candidate.version.locale || requested);
    const quality = info.height ? qualityOf(info.height) : qualityOf(candidate.version.quality || '');
    const details = [language, info.audios.length > 1 ? `${info.audios.length} audios` : ''].filter(Boolean).join(' · ');
    return streamOf({ site: 'uniquestream', url: playback, format: 'HLS', quality, title: plain(data.title), provider: details, kind: target.kind, season: target.season, episode: target.episode, headers: opts.publicBase ? {} : headers, subtitles });
  }));
  return dedupeStreams(verified.filter(Boolean));
}

export function uniqueProxyTarget(value, mediaId) {
  if (!MEDIA_ID.test(String(mediaId || '')) || typeof value !== 'string' || value.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const url = publicUrl(Buffer.from(value, 'base64url').toString('utf8'));
    return url && isUniqueCdn(url) ? url : null;
  } catch { return null; }
}
