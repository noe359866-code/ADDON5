// FrameXTV (framextv.app) — reproductor propio por ID TMDb:
//   película: /watch/{tmdbId}
//   episodio: /watch/{tmdbId}/{season}/{episode}
// Las fichas son /movie/{tmdbId} y /tv/{tmdbId}. El reproductor y su API
// viven en la propia app (sin endpoint de medios directos extraíble desde
// el servidor): se entrega como enlace externo. En las URLs /watch/ sin
// segmentos el tipo es ambiguo (película o serie sin episodio): manda el
// `type` de la petición. Los IDs IMDb pasan por Cinemeta.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';

const SITE_RE = /^https?:\/\/(?:www\.)?framextv\.app\/(watch|movie|tv)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;

export function framextvBase(opts = {}) {
  return String(opts.framextvBase || process.env.FRAME_XTV_BASE || 'https://framextv.app').replace(/\/+$/, '');
}

/** URL de FrameXTV (ficha o watch) → { tmdbId, kind, season, episode }. */
export function parseFramextvUrl(rawId, type = 'movie') {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const section = match[1].toLowerCase();
  const season = match[3] ? Number(match[3]) : undefined;
  const episode = match[4] ? Number(match[4]) : undefined;
  const kind = section === 'movie' || (section === 'watch' && season === undefined)
    ? (section === 'watch' && type === 'series' ? 'series' : 'movie')
    : 'series';
  return { tmdbId: match[2], kind, season, episode };
}

export function framextvUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/watch/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/watch/${tmdbId}`;
}

export async function resolveFrameXTV(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseFramextvUrl(raw, type);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'framextv');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;
    tmdbId = parsed.tmdbId || '';
    if (!tmdbId && parsed.imdbId) {
      const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
      tmdbId = meta ? meta.tmdbId : '';
    }
  }
  if (!tmdbId) return [];

  const title = kind === 'series'
    ? `Serie · TMDb ${tmdbId} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : `Película · TMDb ${tmdbId}`;

  return [{
    name: 'FrameXTV',
    title,
    externalUrl: framextvUrl(framextvBase(opts), tmdbId, kind, season, episode),
  }];
}
