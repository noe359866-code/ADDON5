// 2Embed (2embed.cc) — embed por ID IMDb (movie: /embed/{imdb};
// series: /embedtv/{imdb}/{s}/{e}).
//
// Es una SPA de cliente: el HTML del servidor casi nunca trae el medio, así
// que el flujo es intentar una extracción directa del markup (algunos
// espejos sí lo sirven) y, si no, devolver [] (embeds prohibidos).
//
// Reglas de entrega (las mismas que el resto de proveedores):
//   · el candidato pasa por mediaFormat: extensión o query con evidencia de
//     HLS/MP4 y URL pública — antes se entregaba el primer .m3u8 del regex
//     sin comprobar host ni formato;
//   · nombre/título con streamDisplayName («2Embed · HLS»), cabeceras de
//     reproducción en proxyHeaders y notWebReady calculado por streamOf;
//   · el timeout se acota al deadline del resolver (cappedTimeoutMs) para no
//     seguir pidiendo cuando el presupuesto ya venció.
import { fetchText } from './http.js';
import { parsePrefixedId } from './genericids.js';
import { cappedTimeoutMs, mediaFormat, providerDeadlineAt, streamDisplayName, streamOf } from './provider-common.js';

const SITE_RE = /^https?:\/\/(?:www\.)?2embed\.(?:cc|skin|online|org)\/(embedtv?|embed)\/(tt\d{6,12})(?:\/(\d{1,4})\/(\d{1,4}))?/i;
// Candidatos de medio en el markup: playlist HLS, MP4/MKV/WebM directos y los
// `sources: [{file: "…"}]` de los reproductores JWPlayer/Video.js.
const CANDIDATE_RE = /(?:https?:)?\/\/[^"'\\\s]+?\.(?:m3u8|mp4|m4v|mkv|webm|mov)(?:\?[^"'\\\s]*)?/gi;
const MAX_CANDIDATES = 8;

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

/** Candidatos de medio del markup, normalizados y sin repetir. */
export function extractTwoEmbedCandidates(html, base) {
  const text = String(html || '');
  const found = [];
  const seen = new Set();
  for (const match of text.matchAll(CANDIDATE_RE)) {
    const media = mediaFormat(match[0], '', base);
    if (!media || seen.has(media.url)) continue;
    seen.add(media.url);
    found.push(media);
    if (found.length >= MAX_CANDIDATES) break;
  }
  return found;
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
    timeoutMs: cappedTimeoutMs(opts.twoEmbedTimeoutMs || 5000, providerDeadlineAt(opts, 10000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).catch(() => null);
  if (!res?.text) return [];

  // El Referer del embed es lo único que exigen estos CDN; streamOf lo
  // publica en proxyHeaders y marca notWebReady (es cabecera nativa).
  return extractTwoEmbedCandidates(res.text, embedUrl)
    .map((media) => buildStream(media, title, embedUrl, kind, season, episode));
}

// streamOf nombra con PROVIDER_SITES[site] (no hay entrada para 2embed y el
// nombre saldría en minúsculas): se construye el stream con el nombre y el
// título del proveedor y el mismo criterio de notWebReady (Referer nativo).
function buildStream(media, title, embedUrl, kind, season, episode) {
  const stream = streamOf({
    site: '2embed',
    url: media.url,
    format: media.format,
    title,
    kind,
    season,
    episode,
    headers: { Referer: embedUrl },
  });
  return {
    ...stream,
    name: streamDisplayName(['2Embed', media.format]),
  };
}
