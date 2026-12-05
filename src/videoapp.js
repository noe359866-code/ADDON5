// Extractor del reproductor VideoApp (videoapp.zip).
// Acepta un enlace de reproducción /e/movie|tv|anime/... y sigue su iframe
// de Vimeos hasta encontrar una URL HLS. No consulta catálogos externos.
import { fetchText, originOf, USER_AGENT } from './http.js';
import { unpackPacker } from './packer.js';

const VIDEOAPP_HOST = 'videoapp.zip';
const VIMEOS_HOST = 'vimeos.net';
const PLAYER_HEADERS = {
  'User-Agent': USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

function hostOf(value) {
  try { return new URL(value).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return ''; }
}

function allowedPageUrl(value) {
  const host = hostOf(value);
  return /^https:\/\//i.test(value)
    && (host === VIDEOAPP_HOST || host.endsWith(`.${VIDEOAPP_HOST}`)
      || host === VIMEOS_HOST || host.endsWith(`.${VIMEOS_HOST}`));
}

function decodeHtml(value) {
  return String(value || '').replace(/&amp;/gi, '&').replace(/&#x2f;/gi, '/')
    .replace(/&#47;/g, '/').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
}

export function extractVideoAppFrame(html, pageUrl) {
  const text = String(html || '').replace(/\\\//g, '/');
  const re = /<iframe\b[^>]*>/gi;
  let match;
  while ((match = re.exec(text))) {
    const tag = match[0];
    const src = (tag.match(/\bsrc\s*=\s*(["'])(.*?)\1/i) || [])[2];
    if (!src) continue;
    let url;
    try { url = new URL(decodeHtml(src), pageUrl).href; } catch { continue; }
    if (allowedPageUrl(url)) return url;
  }
  const raw = text.match(/(?:https?:)?\\?\/?\\?\/?(?:[\w-]+\.)*vimeos\.net\/[\w./?=&%-]+/i);
  if (raw) {
    let url;
    try { url = new URL(decodeHtml(raw[0].replace(/\\/g, '')), pageUrl).href; } catch { return null; }
    return allowedPageUrl(url) ? url : null;
  }
  return null;
}

export function extractVideoAppHls(html) {
  const source = String(html || '').replace(/\\\//g, '/');
  const unpacked = unpackPacker(source) || '';
  const candidates = `${unpacked}\n${source}`;
  const urls = candidates.match(/https?:\/\/[^\s"'\\<>]+?\.m3u8(?:\?[^\s"'\\<>]*)?/gi) || [];
  for (const candidate of urls) {
    try {
      const url = new URL(decodeHtml(candidate.replace(/\\/g, '')));
      if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* intenta el siguiente candidato */ }
  }
  const sourceProp = candidates.match(/["'](?:file|src|source)["']?\s*[:=]\s*["']([^"']+)["']/i);
  if (sourceProp) {
    try {
      const url = new URL(decodeHtml(sourceProp[1]));
      if (url.protocol === 'https:' && /\.m3u8(?:$|\?)/i.test(url.href)) return url.href;
    } catch { /* URL inválida */ }
  }
  return null;
}

function titleOf(html) {
  const title = (String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  return title ? decodeHtml(title.replace(/<[^>]+>/g, '').trim()) : '';
}

function safePageLabel(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch { return 'URL inválida'; }
}

function buildVideoAppUrl(target) {
  if (target.url) return target.url;
  const id = String(target.tmdbId || '');
  if (!/^\d{1,12}$/.test(id)) return null;
  const kind = target.kind === 'series' ? (target.routeKind || 'tv') : 'movie';
  if (kind === 'movie') return `https://${VIDEOAPP_HOST}/e/movie/${id}`;
  const season = Number(target.season);
  const episode = Number(target.episode);
  if (!(Number.isInteger(season) && season > 0 && Number.isInteger(episode) && episode > 0)) return null;
  return `https://${VIDEOAPP_HOST}/e/${kind}/${id}/${season}/${episode}`;
}

export async function resolveVideoApp(target, opts = {}) {
  const playerUrl = buildVideoAppUrl(target);
  if (!playerUrl || !allowedPageUrl(playerUrl) || hostOf(playerUrl) !== VIDEOAPP_HOST) return [];
  const trace = opts.trace;
  const log = (line) => { if (trace) trace.push(`videoapp: ${line}`); };
  const visited = new Set();
  let currentUrl = playerUrl;
  let currentReferer = `${originOf(playerUrl)}/`;
  let lastTitle = '';

  for (let depth = 0; depth < 3; depth += 1) {
    if (visited.has(currentUrl)) break;
    visited.add(currentUrl);
    const page = await fetchText(currentUrl, {
      ...opts,
      referer: currentReferer,
      headers: PLAYER_HEADERS,
      timeoutMs: opts.timeoutMs || 15000,
    });
    if (!page) {
      log(`sin respuesta ${safePageLabel(currentUrl)}`);
      return [];
    }
    lastTitle ||= titleOf(page.text);
    const media = extractVideoAppHls(page.text);
    if (media) {
      log(`HLS encontrado desde ${safePageLabel(currentUrl)}`);
      return [{
        name: 'VideoApp · HLS',
        title: lastTitle || 'VideoApp',
        url: media,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: { 'User-Agent': USER_AGENT, Referer: currentReferer },
            response: {},
          },
        },
      }];
    }
    const frame = extractVideoAppFrame(page.text, page.url || currentUrl);
    if (!frame) {
      log(`sin iframe de Vimeos en ${safePageLabel(currentUrl)}`);
      return [];
    }
    currentReferer = page.url || currentUrl;
    currentUrl = frame;
  }
  log('se alcanzó el límite de wrappers');
  return [];
}

export { buildVideoAppUrl };
