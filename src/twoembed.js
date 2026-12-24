// 2Embed (2embed.cc) — embed por ID IMDb (movie: /embed/{imdb};
// series: /embedtv/{imdb}/{s}/{e}).
//
// Es una SPA de cliente: el HTML del servidor casi nunca trae el medio, así
// que el flujo es intentar una extracción directa del markup (algunos
// espejos sí lo sirven) y, si no, servir el embed como enlace externo —
// el mismo criterio que CineSrc. El espejo .skin se usa solo como respaldo
// de la URL externa cuando la petición al .cc falla del todo.
import { fetchText } from './http.js';
import { parsePrefixedId } from './genericids.js';

const SITE_RE = /^https?:\/\/(?:www\.)?2embed\.(?:cc|skin|online|org)\/(embedtv?|embed)\/(tt\d{6,12})(?:\/(\d{1,4})\/(\d{1,4}))?/i;
const M3U8_RE = /https?:\/\/[^"'\\\s]+\.m3u8(?:\?[^"'\\\s]*)?/i;

export function twoEmbedBase(opts = {}) {
  return String(opts.twoEmbedBase || opts['2embedBase'] || process.env.TWOEMBED_BASE || 'https://2embed.cc').replace(/\/+$/, '');
}

/** URL de 2Embed → { imdbId, kind, season, episode } o null. */
export function parseTwoEmbedUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_RE);
  if (!match) return null;
  return {
    imdbId: match[2].toLowerCase(),
    kind: /tv/i.test(match[1]) ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function twoEmbedUrl(base, imdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/embedtv/${imdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/embed/${imdbId}`;
}

export async function resolveTwoEmbed(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let imdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseTwoEmbedUrl(raw);
  if (site) {
    imdbId = site.imdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, '2embed');
    if (!parsed || !parsed.imdbId) return [];
    imdbId = parsed.imdbId;
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;
  }

  const title = kind === 'series'
    ? `Serie · ${imdbId.toUpperCase()} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : `Película · ${imdbId.toUpperCase()}`;

  const base = twoEmbedBase(opts);
  const embedUrl = twoEmbedUrl(base, imdbId, kind, season, episode);

  // Intento de extracción directa; la SPA suele no traer el medio.
  const res = await fetchText(embedUrl, {
    referer: `${base}/`,
    timeoutMs: opts.twoEmbedTimeoutMs || 5000,
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).catch(() => null);
  const direct = res && res.text.match(M3U8_RE);
  if (direct) {
    return [{
      name: '2Embed · HLS',
      title,
      url: direct[0],
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: { request: { Referer: embedUrl } },
      },
    }];
  }

  return [{ name: '2Embed', title, externalUrl: embedUrl }];
}
