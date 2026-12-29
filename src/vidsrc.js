// VidSrc (familia vidsrcme/vidsrc.to/vidsrc.sbs/…) — embed por ID TMDb.
//
// A diferencia del reproductor web, la cadena de VidSrc se puede seguir sin
// navegador. Hoy la página /embed/{movie|tv}/… incrusta el reproductor por
// iframe; su HTML lista servidores con data-hash y cada /rcp/{hash} declara
// un `src:'…'` que termina en /prorcp/… con el máster en claro (`file:'…'`) o
// en un payload descifrable (src/vidsrc-decoder.js). Se conserva además la
// cadena clásica (/rcp/ empaquetado P.A.C.K.E.R.). Si ningún espejo da un
// HLS directo, se devuelve [] (embeds prohibidos).
import { fetchText } from './http.js';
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

function iframePlayerUrl(text, baseUrl) {
  const src = String(text || '').match(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
  return src ? absoluteUrl(src, baseUrl) : null;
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

/**
 * Intenta un espejo: primero la cadena clásica (/rcp/ empaquetado) y luego
 * la actual (iframe → hashes → /rcp/ → src → /prorcp/). Devuelve
 * { url, subtitles, referer } o null.
 */
async function scrapeMirror(mirror, tmdbId, kind, season, episode, opts) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const embedUrl = vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode);
  const embed = await getText(embedUrl, undefined, opts);
  if (!embed) return null;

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

  const playerUrl = iframePlayerUrl(embed.text, embed.url);
  if (!playerUrl || leftMs(deadlineAt) <= 0) return null;
  const player = await getText(playerUrl, embed.url, opts);
  if (!player) return null;
  let playerOrigin = '';
  try { playerOrigin = new URL(player.url).origin; } catch { playerOrigin = ''; }
  if (!playerOrigin) return null;
  const playerReferer = `${playerOrigin}/`;

  const immediate = mediaUrlOf(player.text, player.url);
  if (immediate) return { url: immediate, subtitles: findSubtitles(player.text), referer: playerReferer };

  for (const hash of serverHashesOf(player.text)) {
    if (leftMs(deadlineAt) <= 0) break;
    const rcp = await getText(`${playerOrigin}/rcp/${encodeURIComponent(hash)}`, playerUrl, opts);
    if (!rcp) continue;
    const sourcePath = extractQuotedValue(rcp.text, 'src');
    if (!sourcePath) continue;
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
    const terminalUrl = mediaUrlOf(terminal.text, terminal.url)
      || await decryptProrcp(terminal.text, terminal.url, opts);
    if (terminalUrl) {
      return { url: terminalUrl, subtitles: findSubtitles(terminal.text), referer: playerReferer };
    }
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
          proxyHeaders: { request: { Referer: found.referer || vidSrcEmbedUrl(mirror, tmdbId, kind, season, episode) } },
        },
      };
      if (found.subtitles.length) stream.subtitles = found.subtitles;
      return [stream];
    }
  }

  return [];
}
