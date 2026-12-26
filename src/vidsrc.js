// VidSrc (familia vidsrcme/vidsrc.to/…) — embed por ID TMDb.
//
// A diferencia del reproductor web, la cadena clásica de VidSrc se puede
// seguir sin navegador: la página /embed/{movie|tv}/… referencia un script
// /rcp/{hash} cuyo JS (empaquetado P.A.C.K.E.R.) contiene el m3u8. Se
// desempaqueta con hostextract.unpackEval y se extrae la URL; si ningún
// espejo responde así, se devuelve [] (embeds prohibidos).
import { fetchText } from './http.js';
import { unpackEval } from './hostextract.js';
import { unpackPacker } from './packer.js';
import { tmdbIdFor } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { cappedTimeoutMs, leftMs, normalizeSubtitles, mediaFormat, providerDeadlineAt, streamDisplayName } from './provider-common.js';

// vidsrc.pm fuera: 404 en la raiz y 500 en /embed (auditoria 2026-12-26).
const DEFAULT_MIRRORS = ['vidsrcme.ru', 'vidsrc.to'];
const SITE_RE = /^https?:\/\/(?:www\.)?(?:vidsrc[\w.-]*\.(?:to|pm|me|ru|su|io|xyz|cc|top|in|nl)|vid-src\.top)\/(?:embed\/)?(movie|tv|series)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?/i;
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

async function getText(url, referer, opts) {
  const res = await fetchText(url, {
    referer,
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

/**
 * Intenta la cadena RCP de un espejo: embed → /rcp/{hash} → m3u8.
 * Devuelve { url, subtitles } o null.
 */
async function scrapeMirror(mirror, tmdbId, kind, season, episode, opts) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const embedUrl = vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode);
  const embed = await getText(embedUrl, undefined, opts);
  if (!embed) return null;

  const direct = findM3u8(embed.text);
  if (direct) return { url: direct, subtitles: findSubtitles(embed.text) };

  const rcpMatch = embed.text.match(/(?:src|href)\s*=\s*["'](\/[^"']*rcp[^"']*)["']/i)
    || embed.text.match(/["'](\/rcp\/[A-Za-z0-9_\-/%]+)["']/i);
  if (!rcpMatch) return null;

  let rcpUrl;
  try {
    rcpUrl = new URL(rcpMatch[1], embed.url).href;
  } catch {
    return null;
  }
  if (leftMs(deadlineAt) <= 0) return null;
  const rcp = await getText(rcpUrl, embed.url, opts);
  if (!rcp) return null;

  const unpacked = unpackEval(rcp.text) || unpackPacker(rcp.text) || '';
  const url = findM3u8(unpacked, rcp.text);
  if (!url) return null;
  return { url, subtitles: findSubtitles(unpacked, rcp.text) };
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
  for (const mirror of mirrors) {
    if (leftMs(deadlineAt) <= 0) break;
    const found = await scrapeMirror(mirror, tmdbId, kind, season, episode, scoped);
    if (found) {
      const stream = {
        name: streamDisplayName(['VidSrc', mediaFormat(found.url)?.format || '']),
        title,
        url: found.url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: { request: { Referer: vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode) } },
        },
      };
      if (found.subtitles.length) stream.subtitles = found.subtitles;
      return [stream];
    }
  }

  return [];
}
