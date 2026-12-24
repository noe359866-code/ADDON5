// Kaizoku (kaizoku.site) — catálogo de cine y series por ID TMDb:
//   película: /watch/movie/{tmdbId}   (página del reproductor, verificada)
//   serie:    /show/{tmdbId}          (ficha con selector de episodios)
// No hay deep-link de episodio en sus páginas SSR (probe de
// /watch/tv/{id}/{s}/{e}, /watch/show/… y /watch/{id}/{s}/{e}: 404), así
// que la serie enlaza a su ficha. Su sección de anime usa slugs derivados
// de AniList (/anime/{slug}-{código}), no derivables desde IDs TMDb/IMDb:
// no se sirve. El reproductor vive en la propia página (sin endpoint de
// medios directos): se entrega como enlace externo. IMDb vía Cinemeta.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';

const SITE_RE = /^https?:\/\/(?:www\.)?kaizoku\.site\/(?:watch\/)?(movie|show)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;

export function kaizokuBase(opts = {}) {
  return String(opts.kaizokuBase || process.env.KAIZOKU_BASE || 'https://kaizoku.site').replace(/\/+$/, '');
}

/** URL de Kaizoku (ficha o watch de película) → { tmdbId, kind, season, episode }. */
export function parseKaizokuUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function kaizokuUrl(base, tmdbId, kind) {
  return kind === 'series' ? `${base}/show/${tmdbId}` : `${base}/watch/movie/${tmdbId}`;
}

export async function resolveKaizoku(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseKaizokuUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'kaizoku');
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
    name: 'Kaizoku',
    title,
    externalUrl: kaizokuUrl(kaizokuBase(opts), tmdbId, kind),
  }];
}
