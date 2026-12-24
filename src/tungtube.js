// TungTube (media.tung.download) — frontend TMDB con API interna de streams.
// El sitio es una SPA (robots.txt: Disallow: /) cuyo endpoint documentado es:
//   GET {base}/api/streams?type=movie|series&imdb=tt…[&season=&episode=]
//   Accept: application/json  (+ Referer/Origin del propio sitio)
// y responde {"streams":[{url,name,title,behaviorHints,subtitles?}]} con
// enlaces HLS/MP4 públicos (contrato también usado en streamflix-web123 #71).
// Solo se consultan IDs IMDb (Stremio envía tt…); los IDs TMDb se ignoran sin
// tocar la red. Cualquier fallo o respuesta inválida devuelve [].
import { fetchText } from './http.js';
import { normalizeSubtitles } from './provider-common.js';
import { parseGenericId } from './genericids.js';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAX_STREAMS = 5;
const REQUEST_TIMEOUT_MS = 6000;
// Claves de behaviorHints que Stremio entiende: el resto se descarta.
const HINT_KEYS = ['notWebReady', 'bingeGroup', 'videoSize', 'filename'];
const MEDIA_URL = /^https:\/\/\S+\.(?:m3u8|mp4)(?:\?\S*)?$/i;

export function tungBase(opts = {}) {
  return String(opts.tungBase || process.env.TUNGTUBE_BASE || 'https://media.tung.download')
    .replace(/\/+$/, '');
}

export function tungEnabled(opts = {}) {
  if (opts.tungEnabled === false) return false;
  return process.env.TUNGTUBE_DISABLED !== '1';
}

/** Texto de título/etiqueta: sin HTML, espacios colapsados, tope de largo. */
function cleanText(value, max) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function qualityLabel(...values) {
  for (const value of values) {
    const text = String(value || '');
    const match = text.match(/(\d{3,4})\s*p\b/i);
    if (match) return `${Number(match[1])}p`;
    if (/\b(?:4k|uhd)\b/i.test(text)) return '4K';
  }
  return '';
}

function sanitizeHints(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const hints = {};
  for (const key of HINT_KEYS) {
    const value = raw[key];
    if (key === 'notWebReady' && typeof value === 'boolean') hints[key] = value;
    else if (key === 'videoSize' && Number.isFinite(value) && value >= 0) hints[key] = value;
    else if ((key === 'bingeGroup' || key === 'filename') && typeof value === 'string' && value) {
      hints[key] = cleanText(value, key === 'filename' ? 200 : 120);
    }
  }
  return Object.keys(hints).length ? hints : undefined;
}

/**
 * Resuelve streams de TungTube. IDs admitidos: IMDb tt… (con sufijo
 * `:temporada:episodio` para series). Devuelve [] sin red para cualquier
 * otro ID o si el proveedor está desactivado.
 */
export async function resolveTungTube(type, rawId, opts = {}) {
  if (!tungEnabled(opts)) return [];
  const parsed = parseGenericId(rawId, type);
  if (!parsed || !parsed.imdbId) return [];

  const kind = parsed.kind === 'series' ? 'series' : 'movie';
  const base = tungBase(opts);
  const params = new URLSearchParams({ type: kind, imdb: parsed.imdbId });
  if (kind === 'series') {
    params.set('season', String(parsed.season ?? 1));
    params.set('episode', String(parsed.episode ?? 1));
  }
  const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, opts.providerBudgetMs || REQUEST_TIMEOUT_MS);

  // fetchText nunca lanza y anota el estado en el trace (fetch <status> …);
  // el cuerpo se parsea aparte para poder mostrarlo si no es JSON.
  const response = await fetchText(`${base}/api/streams?${params}`, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
      Referer: `${base}/`,
      Origin: base,
    },
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!response) {
    if (opts.trace) opts.trace.push('tungtube: 0 streams sin respuesta');
    return [];
  }
  let data = null;
  try {
    data = JSON.parse(response.text);
  } catch {
    if (opts.trace) opts.trace.push(`tungtube: 0 streams no-JSON=${String(response.text).slice(0, 200)}`);
    return [];
  }
  const list = data && Array.isArray(data.streams) ? data.streams : [];
  const seen = new Set();
  const streams = [];
  for (const entry of list) {
    if (!entry || typeof entry.url !== 'string' || !MEDIA_URL.test(entry.url)) continue;
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);

    const rawTitle = cleanText(entry.title || entry.name || '', 140);
    const quality = qualityLabel(entry.name, entry.title, entry.url);
    const label = quality || rawTitle || 'HLS';
    const stream = {
      name: `TungTube · ${label}`,
      title: rawTitle || `TungTube · ${label}`,
      url: entry.url,
    };
    const hints = sanitizeHints(entry.behaviorHints);
    if (hints) stream.behaviorHints = hints;
    if (Array.isArray(entry.subtitles) && entry.subtitles.length) {
      const subs = entry.subtitles
        .filter((sub) => sub && (sub.url || sub.file))
        .map((sub) => ({
          url: sub.url || sub.file,
          label: sub.display || sub.label || sub.language || 'Subtitle',
          lang: sub.language || sub.lang || 'und',
        }));
      const normalized = normalizeSubtitles(subs, 'tungtube');
      if (normalized.length) stream.subtitles = normalized;
    }
    streams.push(stream);
    if (streams.length >= MAX_STREAMS) break;
  }
  if (opts.trace) {
    // Si no aporta nada, se deja constancia de qué devolvió la API para
    // poder diagnosticar cambios de contrato desde el reporte en vivo.
    opts.trace.push(streams.length
      ? `tungtube: ${streams.length} streams`
      : `tungtube: 0 streams respuesta=${String(JSON.stringify(data) || String(data)).slice(0, 300)}`);
  }
  return streams;
}
