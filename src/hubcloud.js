// Cadena HubCloud de HDHub4u/4KHDHub: de la ficha al fichero directo.
//
// Una ficha de estos sitios enlaza cada calidad/episodio a un «puente»:
// hubdrive.blog/file/<id>, greenmotors.club/?id=<token>, hubcloud en sus
// espejos, hblinks… La cadena pública (portada de dos resolutores abiertos
// que la verifican a diario, simplificada a lo que el add-on entrega):
//
//   linksdrive ─► vcloud/fastdl · greenmotors ─► token s('o',…) descifrado
//   hblinks ─► espejo hubcloud/hubdrive · hubdrive ─► hubcloud /drive|box
//   hubcloud ─► (?t= en /box/) ─► gamerxyt.com/hubcloud.php (o <a id=download>)
//   gamerxyt/vcloud ─► página con los espejos directos:
//     FSL (Cloudflare R2), FSL v2 (FastDL…), PixelDrain (api/file) y
//     «Server 10Gbps» (Google CDN vía pixel.hubcloud/gpdl, que se desenvuelve
//     siguiendo su redirección o el dl.php?link= de destino).
//
// Aquí solo se devuelve el medio directo ya desenvuelto; si la cadena se
// corta en cualquier salto, el puente no aporta nada (nunca una página).
import { decodeEntities, guardedFetch, USER_AGENT } from './http.js';
import { normalizeLanguage } from './languages.js';
import {
  cappedTimeoutMs, leftMs, mediaFormat, plain, providerDeadlineAt, publicUrl,
} from './provider-common.js';

const UA = USER_AGENT;
// Hosts «puente» que aparecen en las fichas (sufijo de host, no subcadena).
const BRIDGE_HOST = /(?:^|\.)(?:hubdrive\.[a-z]+|hubcloud\.[a-z]+|hubcdn\.[a-z]+|greenmounts?\.[a-z]+|greenmotors\.[a-z]+|homelander\.[a-z]+|gamerxyt\.com|hblinks\.[a-z]+|hburl\.[a-z]+|linkstumble\.[a-z]+|linksdrive\.[a-z]+|vcloud\.[a-z]+|fastdl\.[a-z]+|fastdrive\.[a-z]+|gdflix\.[a-z]+)$/i;
const OWN_SITE_HOST = /(?:^|\.)(?:hdhub4u\.[a-z]+|4khdhub\.[a-z]+)$/i;
const ZIP_RE = /\.(?:zip|rar|7z)(?:[?#]|$)/i;
const PRECEDING_CHARS = 1500;

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

function isBridgeUrl(url) {
  const host = hostOf(url);
  if (!host || OWN_SITE_HOST.test(host) || host === 'hdplay4u.net' || host === 'hdplay4u.tv') return false;
  if (/google\.(?:com|co\.[a-z]{2})$/.test(host) || host.endsWith('googleusercontent.com')) return false;
  return BRIDGE_HOST.test(host);
}

/** Anclas de una página: { url (absoluta), text (limpio), index }. */
export function hubAnchors(html, base) {
  const text = String(html || '');
  const out = [];
  for (const match of text.matchAll(/<a\s+[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = publicUrl(decodeEntities(match[1].trim()), base);
    if (!url) continue;
    out.push({ url: url.href, text: plain(match[2]), index: match.index });
  }
  return out;
}

function lastMatch(re, text) {
  let last = null;
  for (const match of String(text || '').matchAll(re)) last = match;
  return last;
}

function qualityIn(text) {
  const value = String(text || '');
  if (/\b(?:2160p|2160|4k\s*uhd|4k\s*hdr|uhd)\b/i.test(value) || /\b4k\b/i.test(value)) return '4K';
  if (/\b(?:1080p|1080|fhd)\b/i.test(value)) return '1080p';
  if (/\b(?:720p|720)\b/i.test(value) || /(?:^|\s)hd(?:\s|$)/i.test(value)) return '720p';
  if (/\b(?:480p|480|sd)\b/i.test(value)) return '480p';
  return '';
}

/** Calidad por la mención más cercana en el contexto previo (sin inventar). */
function qualityFromContext(linkText, preceding, combined) {
  const own = qualityIn(linkText);
  if (own) return own;
  const probes = [
    ['4K', /\b(?:2160p|2160|4k\s*uhd|4k\s*hdr|uhd)\b|\b4k\b/gi],
    ['1080p', /\b(?:1080p|1080|fhd)\b/gi],
    ['720p', /\b(?:720p|720)\b|\bhd\b(?!\s*hub|\s*stream)/gi],
    ['480p', /\b480p\b|\b480\b|\bsd\b/gi],
  ];
  let best = '';
  let bestPos = -1;
  for (const [label, re] of probes) {
    const last = lastMatch(re, preceding);
    if (last && last.index > bestPos) { best = label; bestPos = last.index; }
  }
  if (best) return best;
  return qualityIn(combined);
}

function sizeIn(text) {
  // La mención vigente es la más cercana al enlace: la última del contexto.
  const match = lastMatch(/(\d+(?:[.,]\d+)?)\s*(GB|MB|TB)/gi, text);
  if (!match) return { label: '', mb: 0 };
  const value = Number(match[1].replace(',', '.'));
  const unit = match[2].toUpperCase();
  const mb = unit === 'GB' ? value * 1024 : unit === 'TB' ? value * 1024 * 1024 : value;
  return { label: `${match[1]} ${unit}`, mb };
}

function languagesIn(text) {
  const codes = [];
  for (const word of String(text || '').split(/[^A-Za-z]+/)) {
    const code = normalizeLanguage(word);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

function seasonOf(text) {
  const match = String(text || '').match(/\bSeason\s*0*(\d{1,2})\b/i) || String(text || '').match(/\bS0*(\d{1,2})\b/);
  return match ? Number(match[1]) : null;
}

/**
 * Puentes de una ficha: enlaces a los hosts de la familia HubCloud con su
 * calidad/peso/audio declarados en el texto del enlace o en el contexto
 * inmediatamente anterior (así van etiquetadas las fichas reales: cada
 * opción anuncia calidad, peso y audios antes del botón de descarga).
 * Devuelve { movie: [bridge], episodes: Map<"s-e", [bridge]> } donde bridge
 * es { url, label, quality, sizeLabel, sizeMB, languages, season, episode }.
 */
export function parseHubBridges(html, pageTitle = '') {
  const clean = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  const defaultSeason = seasonOf(pageTitle) ?? 1;
  const movie = [];
  const episodes = new Map();
  for (const anchor of hubAnchors(clean)) {
    const url = anchor.url;
    const label = anchor.text;
    const lowerUrl = url.toLowerCase();
    const lowerText = label.toLowerCase();
    if (!isBridgeUrl(url)) continue;
    if (ZIP_RE.test(url) || ZIP_RE.test(label) || /\bzip\s*pack\b|all in one|batch/i.test(label)) continue;
    if (/watch\s+online|player[-\s]?\d|play$|how to download|tutorial/i.test(label)) continue;
    if (/hdstream4u|hubstream|streamhub|m4uplay/i.test(lowerUrl)) continue;

    const preceding = plain(clean.slice(Math.max(0, anchor.index - PRECEDING_CHARS), anchor.index));
    const following = plain(clean.slice(anchor.index, anchor.index + 120));
    const combined = `${label} ${preceding} ${following}`;
    const contextForQuality = preceding
      .replace(/4khdhub\.[a-z0-9]+/gi, '')
      .replace(/hdhub4u\.[a-z0-9]+/gi, '')
      .replace(/\b4khdhub\b|\bhdhub4u\b/gi, '');

    let season = defaultSeason;
    let episode = null;
    const se = label.match(/\bS0*(\d{1,2})[\s._-]*E(?:P|isode)?0*(\d{1,2})\b/i)
      || label.match(/\bSeason\s*0*(\d{1,2})[\s._-]*Episode\s*0*(\d{1,2})\b/i);
    if (se) {
      season = Number(se[1]);
      episode = Number(se[2]);
    } else {
      const seCtx = lastMatch(/\bS0*(\d{1,2})[\s._-]*E(?:P|isode)?0*(\d{1,2})\b|\bSeason\s*0*(\d{1,2})[\s._-]*Episode\s*0*(\d{1,2})\b/gi, preceding);
      const epLabel = label.match(/\b(?:Episode|EP|Ep)[\s._-]*0*(\d{1,2})\b/i) || label.match(/\bE[\s._-]*0*(\d{1,2})\b/);
      const epCtx = lastMatch(/\b(?:Episode|EP|Ep)[\s._-]*0*(\d{1,2})\b/gi, preceding);
      if (seCtx) {
        season = Number(seCtx[1] || seCtx[3]);
        episode = Number(seCtx[2] || seCtx[4]);
      } else if (epLabel || epCtx) {
        episode = Number((epLabel || epCtx)[1]);
        const header = seasonOf(preceding);
        if (header != null) season = header;
      }
    }

    const quality = qualityFromContext(label, contextForQuality, combined);
    const size = sizeIn(label).mb ? sizeIn(label) : sizeIn(preceding);
    const bridge = {
      url,
      label,
      quality,
      sizeLabel: size.label,
      sizeMB: size.mb,
      languages: languagesIn(combined),
      season,
      episode,
    };
    if (episode != null) {
      const key = `${season}-${episode}`;
      if (!episodes.has(key)) episodes.set(key, []);
      episodes.get(key).push(bridge);
    } else {
      movie.push(bridge);
    }
  }
  const byScore = (a, b) => {
    const rank = (q) => (q === '4K' ? 4 : q === '1080p' ? 3 : q === '720p' ? 2 : q === '480p' ? 1 : 0);
    return (rank(b.quality) - rank(a.quality)) || (b.sizeMB - a.sizeMB);
  };
  movie.sort(byScore);
  for (const list of episodes.values()) list.sort(byScore);
  return { movie, episodes, defaultSeason };
}

function safeB64Decode(value) {
  try { return Buffer.from(String(value || ''), 'base64').toString('utf8'); } catch { return ''; }
}

function rot13(text) {
  return String(text || '').replace(/[a-zA-Z]/g, (c) => {
    const code = c.charCodeAt(0) + 13;
    const base = c <= 'Z' ? 90 : 122;
    return String.fromCharCode(code <= base ? code : code - 26);
  });
}

/**
 * Token de greenmotors/greenmount: base64 → base64 → rot13 → base64 →
 * JSON {o} → base64 → URL del puente siguiente. Exportado para pruebas.
 */
export function decodeGreenmotorsToken(token) {
  try {
    const d1 = safeB64Decode(token);
    const d2 = safeB64Decode(d1);
    const d3 = rot13(d2);
    const d4 = safeB64Decode(d3);
    const json = JSON.parse(d4);
    if (json && typeof json.o === 'string') {
      const out = safeB64Decode(json.o);
      return /^https?:\/\//i.test(out) ? out : '';
    }
  } catch { /* token ilegible */ }
  return '';
}

async function getText(url, referer, ctx, capBytes) {
  const timeoutMs = cappedTimeoutMs(ctx.opts.hubTimeoutMs || 7000, ctx.deadlineAt);
  if (timeoutMs <= 0) return null;
  const res = await guardedFetch(url, {
    headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}), Accept: 'text/html,*/*' },
    timeoutMs,
    capBytes,
    fetchImpl: ctx.opts.fetchImpl,
    trace: ctx.opts.trace,
    signal: ctx.opts.signal,
    deadlineAt: ctx.deadlineAt,
    json: false,
  }).catch(() => null);
  if (!res?.ok) {
    if (Array.isArray(ctx.opts.trace)) ctx.opts.trace.push(`hubcloud ${res?.status || 'sin respuesta'} ${url}`);
    return null;
  }
  return res;
}

function pickByQuality(anchors, qualityHint) {
  if (!anchors.length) return null;
  const wanted = qualityHint === '4K' || /2160|^4k$/i.test(qualityHint || '') ? ['4K', '2160p', 'uhd']
    : /1080/i.test(qualityHint || '') ? ['1080p']
    : /720/i.test(qualityHint || '') ? ['720p']
    : /480/i.test(qualityHint || '') ? ['480p'] : [];
  const scored = anchors.map((anchor) => ({ anchor, text: `${anchor.text} ${anchor.context || ''}` }));
  for (const w of wanted) {
    const hit = scored.find((s) => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(s.text));
    if (hit) return hit.anchor;
  }
  return scored[0]?.anchor || null;
}

function withContext(anchors, html) {
  return anchors.map((anchor) => ({
    ...anchor,
    context: plain(String(html || '').slice(Math.max(0, anchor.index - 200), anchor.index)),
  }));
}

/** Quita el envoltorio ?link=/?url=/?file= si el destino ya es el fichero. */
export function hubDirectFromWrapper(url) {
  const parsed = publicUrl(String(url || ''));
  if (!parsed) return '';
  const param = parsed.searchParams.get('link') || parsed.searchParams.get('url') || parsed.searchParams.get('file');
  if (param && /^https?:\/\//i.test(param)) return hubDirectFromWrapper(param);
  return parsed.href;
}

function isKnownFileHost(url) {
  const host = hostOf(url);
  return /(?:^|\.)r2\.cloudflarestorage\.com$/.test(host)
    || /(?:^|\.)r2\.dev$/.test(host)
    || host === 'video-downloads.googleusercontent.com'
    || host.endsWith('.googleusercontent.com');
}

/**
 * ¿Es la URL el medio directo (no una página)? Evidencia: extensión de medio
 * en la ruta, o host de ficheros conocido (R2/Google) con nombre de fichero.
 */
export function hubDirectMedia(url) {
  const parsed = publicUrl(String(url || ''));
  if (!parsed) return null;
  const format = mediaFormat(parsed.href)?.format || '';
  if (format) return { url: parsed.href, format };
  const filename = parsed.searchParams.get('filename') || '';
  const fromName = mediaFormat(filename)?.format || '';
  if (fromName) return { url: parsed.href, format: fromName };
  if (isKnownFileHost(parsed.href) && /[^/]+\.[a-z0-9]{2,5}(?:[?#]|$)/i.test(parsed.pathname)) {
    return { url: parsed.href, format: '' };
  }
  if (isKnownFileHost(parsed.href) || /\.workers\.dev$/i.test(parsed.hostname)) {
    return { url: parsed.href, format: '' };
  }
  return null;
}

function pixelDrainApi(htmlOrUrl) {
  const match = String(htmlOrUrl || '').match(/pixeldrain\.(?:dev|com|net)\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
  if (!match) return '';
  const id = match[1].replace(/\/+$/, '');
  if (id.toLowerCase() === 'negn6f' || id.length < 6) return '';
  return `https://pixeldrain.dev/api/file/${id}`;
}

async function resolveGpdl(url, referer, ctx) {
  const direct = hubDirectFromWrapper(url);
  if (direct && hubDirectMedia(direct)) return hubDirectMedia(direct);
  const res = await getText(direct || url, referer || 'https://gamerxyt.com/', ctx, 1024 * 1024);
  if (!res) return null;
  // La redirección pudo acabar directamente en el fichero.
  if (res.url && res.url !== (direct || url)) {
    const landed = hubDirectMedia(res.url);
    if (landed) return landed;
  }
  const html = res.text || '';
  const linkParam = html.match(/(?:dl\.php\?link|link\.php\?link|[?&](?:url|link|file)=)(https?%3A%2F%2F[^\s"'<>]+|https?:\/\/[^\s"'<>]+)/i)?.[1];
  if (linkParam) {
    let decoded = linkParam;
    try { decoded = decodeURIComponent(linkParam); } catch { /* tal cual */ }
    const again = hubDirectFromWrapper(decoded);
    const media = hubDirectMedia(again);
    if (media) return media;
  }
  for (const anchor of hubAnchors(html, res.url)) {
    const media = hubDirectMedia(anchor.url);
    if (media) return media;
  }
  const pixel = pixelDrainApi(html);
  return pixel ? { url: pixel, format: '' } : null;
}

/**
 * Resuelve UN puente de la ficha hasta los espejos directos del fichero:
 * [{ url, format, label, priority }] ordenados por prioridad (R2/gamerxyt
 * primero). Exportado para pruebas.
 */
export async function resolveHubBridge(startUrl, { quality = '', opts = {}, deadlineAt } = {}) {
  const ctx = { opts, deadlineAt: providerDeadlineAt({ ...opts, deadlineAt }, 20000) };
  let current = String(startUrl || '');
  if (!current || leftMs(ctx.deadlineAt) <= 0) return [];

  // 0. linksdrive/…/c2c/ → vcloud/fastdl (eligiendo por la calidad pedida).
  if (/linksdrive\.|\/c2c\//i.test(current)) {
    const res = await getText(current, current, ctx);
    if (res) {
      const anchors = withContext(hubAnchors(res.text, res.url).filter((a) => /vcloud\.|fastdl\./i.test(a.url)), res.text);
      const picked = pickByQuality(anchors, quality);
      current = (picked?.url || current)
        .replace(/\bvcloud\.zip\b/gi, 'vcloud.beer')
        .replace(/\bfastdl\.zip\b/gi, 'fastdl.beer');
    }
  }

  // 1. greenmotors/greenmount/homelander → token s('o',…) → URL siguiente.
  if (/greenmo(?:tors|unt)|homelander/i.test(current)) {
    const res = await getText(current, current, ctx);
    if (res) {
      const token = res.text.match(/s\(\s*['"]o['"]\s*,\s*['"]([^'"]+)['"]/i)?.[1]
        || res.text.match(/["']o["']\s*[,:]?\s*["']([A-Za-z0-9+/=]{20,})["']/)?.[1]
        || res.text.match(/\(\s*['"]([A-Za-z0-9+/=]{80,})['"]\s*\)/)?.[1]
        || '';
      const decoded = decodeGreenmotorsToken(token);
      if (decoded) current = decoded;
    }
  }

  // 2. hblinks → espejo hubcloud/hubdrive/hubcdn/drive.
  if (/hblinks\./i.test(current)) {
    const res = await getText(current, current, ctx);
    if (res) {
      const anchors = withContext(
        hubAnchors(res.text, res.url).filter((a) => /(?:hubcloud|hubdrive|hubcdn|gdflix)\./i.test(a.url) || /\/drive\//i.test(a.url)),
        res.text,
      );
      const picked = pickByQuality(anchors, quality);
      if (picked) current = picked.url;
    }
  }

  // 3. hubdrive/hubcdn → hubcloud.
  let hubcloudText = '';
  let hubcloudUrl = '';
  if (/hubdrive\.|hubcdn\./i.test(current)) {
    const res = await getText(current, current, ctx);
    if (res) {
      const next = hubAnchors(res.text, res.url).find((a) => /hubcloud\./i.test(a.url))?.url;
      if (next) current = next;
      hubcloudText = res.text;
      hubcloudUrl = res.url;
    }
  }

  // 4. hubcloud /drive|box → (?t=) → gamerxyt / <a id=download> / var url=.
  let landing = '';
  if (/hubcloud\.|\/drive\/|\/box\//i.test(current)) {
    let res = await getText(current, current, ctx);
    if (res) forthcoming: {
      hubcloudText = res.text;
      hubcloudUrl = res.url;
      if (/\/box\//i.test(res.url) && !/[?&]t=/i.test(res.url)) {
        const tokenHref = res.text.match(/href\s*=\s*["']([^"']*(?:\/box\/[^"']*[?&]|[?])t=[^"']+)["']/i)?.[1];
        if (tokenHref) {
          const tok = await getText(new URL(decodeEntities(tokenHref), res.url).href, res.url, ctx);
          if (tok) {
            hubcloudText = tok.text;
            hubcloudUrl = tok.url;
            current = tok.url;
          }
          break forthcoming;
        }
      }
    }
    landing = hubcloudText.match(/href\s*=\s*["'](https?:\/\/[^"']*(?:gamerxyt\.com\/hubcloud\.php|sportverse|hubcloud\.php)[^"'\s]*)["']/i)?.[1]
      || hubcloudText.match(/<a[^>]*\bid\s*=\s*["']download["'][^>]*href\s*=\s*["']([^"']+)["']/i)?.[1]
      || hubcloudText.match(/<a[^>]*href\s*=\s*["']([^"']+)["'][^>]*\bid\s*=\s*["']download["']/i)?.[1]
      || hubcloudText.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i)?.[1]
      || '';
    if (landing) {
      try { landing = new URL(decodeEntities(landing), hubcloudUrl).href; } catch { landing = ''; }
    }
  }

  // 5. Página de espejos (gamerxyt/vcloud/fastdl o el propio hubcloud).
  const pageUrl = landing && /^https?:\/\//i.test(landing)
    ? landing
    : (/vcloud\.|fastdl\.|gamerxyt\./i.test(current) ? current : '');
  let pageText = hubcloudText;
  let pageFinalUrl = hubcloudUrl || current;
  if (pageUrl) {
    const res = await getText(pageUrl, hubcloudUrl || pageUrl, ctx);
    if (res) {
      pageText = res.text;
      pageFinalUrl = res.url;
      // vcloud a veces envuelve la URL real en atob(atob('…')).
      const b64 = res.text.match(/atob\(\s*atob\(\s*['"]([^'"]+)['"]\s*\)\s*\)/)?.[1];
      if (b64) {
        const once = safeB64Decode(b64);
        const twice = safeB64Decode(once);
        if (/^https?:\/\//i.test(twice)) {
          const tok = await getText(twice, pageUrl, ctx);
          if (tok?.text) pageText = `${tok.text}\n${pageText}`;
        }
      }
    }
  }
  if (!pageText) return [];

  const out = [];
  const seen = new Set();
  const push = (media, label, priority, headers) => {
    if (!media?.url || seen.has(media.url)) return;
    seen.add(media.url);
    out.push({ url: media.url, format: media.format || '', label, priority, ...(headers ? { headers } : {}) });
  };

  for (const anchor of hubAnchors(pageText, pageFinalUrl)) {
    const href = anchor.url;
    const text = anchor.text;
    const lowerHref = href.toLowerCase();
    const lowerText = text.toLowerCase();
    if (href.startsWith('#') || /google\.com\/search|tinyurl|t\.me\//i.test(href)) continue;
    if (ZIP_RE.test(href) || /\.zip$|batch/i.test(text)) continue;

    const isFsl = /r2\.cloudflarestorage\.com|\.r2\.dev/i.test(href) || /\bfsl\b/i.test(text);
    const isFast = /fastdl\.|fsl\.v|bunker\.monster|valentine\.guru|pongala\.life|lenin\.buzz/i.test(href) || /fsl\s?v2|fastdl/i.test(text);
    const isPixelRef = /pixeldrain|pixelserver/i.test(href) || /pixel/i.test(text);
    const isGoogle = /googleusercontent\.com|video-downloads/i.test(href)
      || /pixel\.hubcloud|gamerxyt\.com\/dl\.php|gpdl|dl\.php\?link=/i.test(href)
      || /10\s*gbps|google cdn/i.test(text);

    if (isFsl) {
      push(hubDirectMedia(href), 'FSL', 1);
    } else if (isFast) {
      push(hubDirectMedia(href), 'FSL v2', 2);
    } else if (isPixelRef) {
      const pixel = pixelDrainApi(href) || pixelDrainApi(pageText);
      if (pixel) push({ url: pixel, format: '' }, 'PixelServer', 3);
    } else if (isGoogle) {
      const media = hubDirectMedia(href);
      if (media) push(media, '10Gbps', 2);
      else {
        const resolved = await resolveGpdl(href, pageFinalUrl, ctx).catch(() => null);
        if (resolved) push(resolved, '10Gbps', 2);
      }
    }
  }

  // R2 también puede venir en un <script> sin ancla.
  for (const match of String(pageText).matchAll(/https?:\/\/[^\s"'<>]+\.r2\.cloudflarestorage\.com\/[^\s"'<>]+/gi)) {
    push(hubDirectMedia(match[0]), 'FSL', 1);
  }
  const pixel = pixelDrainApi(pageText);
  if (pixel) push({ url: pixel, format: '' }, 'PixelServer', 3);

  out.sort((a, b) => a.priority - b.priority);
  return out;
}
