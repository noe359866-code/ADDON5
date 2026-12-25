// IDs genéricos que cualquier proveedor nuevo puede resolver: IMDb (tt…) o
// TMDb (tmdb:/4movie:/cinemaos:/svstream:/cyneva:) con el sufijo de episodio
// `:temporada:episodio` que Stremio añade a las series. Las URLs de sitio se
// parsean en cada proveedor (cada uno con su propio patrón).

const TMDB_PREFIX = /^(?:tmdb|4movie|cinemaos|svstream|cyneva|movy|cinesrc|1flow|oneflow|sevenmovies|7movies|tungtube|moviebox|cuevana3k|cuevana|homecine|vidsrc|vidlink|2embed|unlimplay|cinejoy|zoryva|kaizoku|framextv|mapple|moanatv|chillflix|kissbae|bingebox|zxcstream|bikiniflix|movienerds|dramahq|vixsrc|vidprime|vidspark|vidnest|poseidonhd|pelisplus|lamovie|entrepeliculas|megadede|sololatino|cinecalidad|pelis182|seriesflix|hackstore|vimeus):(?:(?:movie|tv|series|show|tmdb):)?(\d{1,10})$/i;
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

/**
 * Variante para proveedores extra con prefijo propio («cuevana3k:tt…»,
 * «vidsrc:550», «2embed:tt…:1:2»): quita el prefijo si está, acepta IMDb o
 * TMDb numérico (también vía los alias de parseGenericId) y, solo cuando
 * venía con el prefijo, un slug propio sin espacios ni «:» (un slug pelado
 * pertenece al primario GnulaHD, no a estos proveedores).
 * Devuelve { imdbId } | { tmdbId } | { slug } + kind/season/episode/prefixed,
 * o null si el ID no es de este proveedor.
 */
export function parsePrefixedId(rawId, type, prefix) {
  const kind = type === 'series' ? 'series' : 'movie';
  let value = String(rawId ?? '').trim();
  let prefixed = false;
  const own = new RegExp(`^${prefix}:`, 'i');
  if (own.test(value)) {
    value = value.slice(value.match(own)[0].length);
    prefixed = true;
  }
  let season;
  let episode;
  const ep = value.match(/^(.*):(\d{1,4}):(\d{1,4})$/);
  if (ep) {
    value = ep[1];
    season = Number(ep[2]);
    episode = Number(ep[3]);
  }
  const tt = value.match(/^tt(\d{6,12})$/i);
  if (tt) return { imdbId: `tt${tt[1]}`, kind, season, episode, prefixed };
  if (/^\d{1,10}$/.test(value)) return { tmdbId: value, kind, season, episode, prefixed };
  const generic = parseGenericId(value, type);
  if (generic) return { ...generic, prefixed };
  if (prefixed && value && !/[\s:]/.test(value)) {
    return { slug: value, kind, season, episode, prefixed };
  }
  return null;
}
