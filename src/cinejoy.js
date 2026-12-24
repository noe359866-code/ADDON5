// Cinejoy (cinejoy.pk) — catálogo y reproductor propio por ID TMDb:
//   película: /watch/movie/{tmdbId}
//   serie:    /watch/tv/{tmdbId}/{season}/{episode}
// Su API de streams está protegida con un handshake WASM y la página
// deniega iframes (X-Frame-Options), así que sin navegador no hay medio
// extraíble desde el servidor: se entrega la propia página de
// reproducción como enlace externo (como CineSrc/Unlimplay). Las fichas
// /movie/{tmdbId}-{slug}-{año} y /series/{tmdbId}-{slug}-{año} del catálogo
// enlazan al mismo reproductor. Los IDs IMDb pasan por Cinemeta.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';

const SITE_RE = /^https?:\/\/(?:www\.)?cinejoy\.pk\/(?:watch\/)?(movie|tv|series)\/(\d{1,10})(?:-[^/?#]*)?(?:\/(\d{1,4})(?:\/(\d{1,4}))?)?(?:[/?#]|$)/i;

export function cinejoyBase(opts = {}) {
  return String(opts.cinejoyBase || process.env.CINEJOY_BASE || 'https://cinejoy.pk').replace(/\/+$/, '');
}

/** URL de Cinejoy (ficha o watch) → { tmdbId, kind, season, episode }. */
export function parseCinejoyUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const params = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?')) : '');
  const posInt = (value) => {
    if (value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: match[3] ? Number(match[3]) : posInt(params.get('s') ?? params.get('season')),
    episode: match[4] ? Number(match[4]) : posInt(params.get('e') ?? params.get('episode')),
  };
}

export function cinejoyUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/watch/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/watch/movie/${tmdbId}`;
}

export async function resolveCinejoy(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseCinejoyUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'cinejoy');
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
    name: 'Cinejoy',
    title,
    externalUrl: cinejoyUrl(cinejoyBase(opts), tmdbId, kind, season, episode),
  }];
}
