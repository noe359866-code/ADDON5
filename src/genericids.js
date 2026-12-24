// IDs genéricos que cualquier proveedor nuevo puede resolver: IMDb (tt…) o
// TMDb (tmdb:/4movie:/cinemaos:/svstream:/cyneva:) con el sufijo de episodio
// `:temporada:episodio` que Stremio añade a las series. Las URLs de sitio se
// parsean en cada proveedor (cada uno con su propio patrón).

const TMDB_PREFIX = /^(?:tmdb|4movie|cinemaos|svstream|cyneva|movy|cinesrc|1flow|oneflow|sevenmovies|7movies|tungtube|moviebox):(?:(?:movie|tv|series|show|tmdb):)?(\d{1,10})$/i;
const SITE_TMDB_URL = /^https?:\/\/(?:www\.)?4movie\.in\/(?:movie|tv|embed(?:\/(?:movie|tv))?)\/(\d{1,10})(?:[/?#]|$)/i;

/**
 * Devuelve { imdbId } o { tmdbId } + kind/season/episode, o null si el ID no
 * es genérico (slugs, URLs de otros sitios, IDs apagados…).
 */
export function parseGenericId(rawId, type) {
  let id = String(rawId ?? '').trim();
  let season;
  let episode;
  const withEpisode = id.match(/^(.*):(\d{1,4}):(\d{1,4})$/);
  if (withEpisode) {
    id = withEpisode[1];
    season = Number(withEpisode[2]);
    episode = Number(withEpisode[3]);
  }
  const kind = type === 'series' ? 'series' : 'movie';
  const tt = id.match(/^tt(\d{6,12})$/i);
  if (tt) return { imdbId: `tt${tt[1]}`, kind, season, episode };
  const tmdb = id.match(TMDB_PREFIX);
  if (tmdb) return { tmdbId: tmdb[1], kind, season, episode };
  const url = id.match(SITE_TMDB_URL);
  if (url) return { tmdbId: url[1], kind, season, episode };
  return null;
}
