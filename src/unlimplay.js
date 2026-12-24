// Unlimplay (unlimplay.com) — embed latino por ID IMDb, de la familia
// dooplay que usan CineHDPlus y muchos sitios en español:
//   película: /f/embed/movie/{imdb}
//   serie:    /f/embed/tv/{imdb}/{season}/{episode}
//
// El host bloquea el tráfico de datacenters (no se puede extraer el medio
// desde el servidor), así que —como en el addon de referencia— el embed se
// entrega como enlace externo para que el dispositivo del usuario lo abra
// directamente. Sin red: se construye la URL y listo.
import { parsePrefixedId } from './genericids.js';

const SITE_RE = /^https?:\/\/(?:www\.)?unlimplay\.com\/f\/embed\/(movie|tv)\/(tt\d{6,12})(?:\/(\d{1,4})\/(\d{1,4}))?/i;

export function unlimplayBase(opts = {}) {
  return String(opts.unlimplayBase || process.env.UNLIMPLAY_BASE || 'https://unlimplay.com').replace(/\/+$/, '');
}

/** URL de Unlimplay → { imdbId, kind, season, episode } o null. */
export function parseUnlimplayUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_RE);
  if (!match) return null;
  return {
    imdbId: match[2].toLowerCase(),
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function unlimplayUrl(base, imdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/f/embed/tv/${imdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/f/embed/movie/${imdbId}`;
}

export async function resolveUnlimplay(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let imdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseUnlimplayUrl(raw);
  if (site) {
    imdbId = site.imdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'unlimplay');
    if (!parsed || !parsed.imdbId) return [];
    imdbId = parsed.imdbId;
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;
  }

  const title = kind === 'series'
    ? `Serie · ${imdbId.toUpperCase()} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : `Película · ${imdbId.toUpperCase()}`;

  return [{
    name: 'Unlimplay',
    title,
    externalUrl: unlimplayUrl(unlimplayBase(opts), imdbId, kind, season, episode),
  }];
}
