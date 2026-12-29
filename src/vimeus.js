// Vimeus (vimeus.net) — familia Vimeus, una petición por título.
//
// /e/movie|serie?(imdb|tmdb)=…&view_key=… devuelve una página cuyo bloque
// <script type="text/json" id="data"> trae embeds[{url, lang, server}]. Los
// embeds son vimeos (StreamWish/JWPlayer empaquetado) y otros hosts que
// extractHostStream ya sabe llevar a directo. Mismo flujo en los repos de la
// familia (juampi20/providers, InkaPelis, vimeus-streamer del usuario).
//
// Reglas de entrega:
//   · Solo audio Latino o Castellano (lamovieLanguage); los subtitulados se descartan.
//   · Solo medios que Stremio reproduce: HLS, MP4, MKV, WEBM y M4V. DASH (.mpd),
//     TS, enlaces sin extensión o páginas se descartan.
import { fetchText } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { parsePrefixedId } from './genericids.js';
import { lamovieLanguage } from './lamovie.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, formatOf, heightLabel, leftMs, mediaFormat, providerDeadlineAt, publicUrl, extractedProxyHeaders, streamDisplayName } from './provider-common.js';

// Clave pública de embed de vimeus-streamer (repo del usuario). Sobrescribible
// con VIMEUS_VIEW_KEY: Vimeus la trata como parámetro de embed, no como secreto.
export const VIMEUS_DEFAULT_VIEW_KEY = 'WPYQGojygcZENZk2bEPj7QzCQZOeDxYykIETbzZ2NUU';

export const VIMEUS_COMPATIBLE_FORMATS = new Set(['HLS', 'MP4', 'MKV', 'WEBM', 'M4V']);
const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };

export function vimeusBase(opts = {}) {
  return String(opts.vimeusBase || process.env.VIMEUS_BASE || 'https://vimeus.net').replace(/\/+$/, '');
}

export function vimeusViewKey(opts = {}) {
  return String(opts.vimeusViewKey || process.env.VIMEUS_VIEW_KEY || VIMEUS_DEFAULT_VIEW_KEY).trim();
}

/** URL de la página de Vimeus para una película o un episodio (IMDb o TMDB). */
export function vimeusEmbedUrl(base, ids, kind, season, episode, viewKey) {
  const idParam = ids.imdbId ? `imdb=${encodeURIComponent(ids.imdbId)}` : `tmdb=${encodeURIComponent(ids.tmdbId)}`;
  const path = kind === 'series' ? '/e/serie' : '/e/movie';
  const episodeParams = kind === 'series' ? `&se=${encodeURIComponent(season)}&ep=${encodeURIComponent(episode)}` : '';
  return `${base}${path}?${idParam}${episodeParams}&view_key=${encodeURIComponent(viewKey)}`;
}

/** Objeto JSON del bloque <script type="text/json" id="data">, o null. */
export function parseVimeusData(html) {
  const text = String(html || '');
  for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1];
    if (!/\bid=["']data["']/i.test(attrs) || !/type=["']text\/json["']/i.test(attrs)) continue;
    try {
      return JSON.parse(match[2].trim());
    } catch {
      return null;
    }
  }
  return null;
}

/** Embeds Latino/Castellano con URL absoluta, ordenados Latino primero. */
export function vimeusSpanishEmbeds(payload) {
  const list = Array.isArray(payload?.embeds) ? payload.embeds : [];
  const out = [];
  for (const embed of list) {
    let url = String(embed?.url || '');
    if (url.startsWith('//')) url = `https:${url}`;
    if (!/^https?:\/\//i.test(url)) continue;
    const lang = lamovieLanguage(String(embed?.lang || ''));
    if (!lang) continue;
    out.push({ url, lang, quality: String(embed?.quality || '') });
  }
  return out.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));
}

/** Solo entrega medios que Stremio reproduce; sin evidencia de formato, no. */
export function isStremioCompatibleUrl(url) {
  const media = mediaFormat(url);
  return !!media && VIMEUS_COMPATIBLE_FORMATS.has(media.format);
}

function embedHeight(quality) {
  const m = String(quality || '').match(/(\d{3,4})\s*p/i);
  return m ? heightLabel(Number(m[1])) : '';
}

function vimeusStream(embed, extracted, kind, season, episode) {
  const label = extracted.label || hostLabelOf(extracted.url);
  const stream = {
    name: streamDisplayName(['Vimeus', embed.lang, heightLabel(extracted.height) || embedHeight(embed.quality), formatOf(extracted.url)]),
    title: [embed.lang, label, kind === 'series' && season != null && episode != null
      ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
      : '']
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  const proxyHeaders = extractedProxyHeaders(extracted);
  if (proxyHeaders) stream.behaviorHints.proxyHeaders = { request: proxyHeaders };
  const languageCode = normalizeLanguage(embed.lang);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

export async function resolveVimeus(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'vimeus');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];
  const ids = parsed.imdbId ? { imdbId: parsed.imdbId } : parsed.tmdbId ? { tmdbId: parsed.tmdbId } : null;
  if (!ids) return [];

  const base = vimeusBase(opts);
  if (leftMs(deadlineAt) <= 0) return [];
  const page = await fetchText(vimeusEmbedUrl(base, ids, kind, season, episode, vimeusViewKey(opts)), {
    referer: `${base}/`,
    timeoutMs: cappedTimeoutMs(scoped.vimeusTimeoutMs || 7000, deadlineAt),
    fetchImpl: scoped.fetchImpl,
    trace: scoped.trace,
  });
  // fetchText devuelve { text, status, url, headers } (o null si falla la red).
  if (!page || page.status < 200 || page.status >= 300) {
    if (Array.isArray(scoped.trace)) scoped.trace.push(`vimeus: página ${page ? `HTTP ${page.status}` : 'sin respuesta'}`);
    return [];
  }
  const embeds = vimeusSpanishEmbeds(parseVimeusData(page.text)).slice(0, MAX_EXTRACTS);
  if (!embeds.length) return [];

  const origin = `${base}/`;
  const extracted = await Promise.all(embeds.map(async (embed) => ({
    embed,
    result: await extractHostStream(embed.url, origin, { ...scoped, allowVimeosGuard: true }).catch(() => null),
  })));

  const streams = [];
  const seen = new Set();
  for (const { embed, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    if (!isStremioCompatibleUrl(result.url)) continue;
    seen.add(result.url);
    streams.push(vimeusStream(embed, result, kind, season, episode));
  }
  return streams;
}
