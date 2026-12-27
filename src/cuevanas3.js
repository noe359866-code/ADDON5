// CuevanaS3 (cuevanas3.pro) — API pública /wp-api/v1.
//
// La búsqueda y los episodios comparten el motor de LaMovie/CineCalidad, pero
// este catálogo admite además `animes` y publica `language` junto a `lang`.
// El adaptador es condicional: el API responde, mientras que la cadena actual
// player.php → Vimeos/VideoApp todavía no está verificada de punta a punta.
// No se ejecutan scripts del reproductor ni se habilitan VideoApp/Vimeos por
// el simple hecho de aparecer en la respuesta.
import { parsePrefixedId } from './genericids.js';
import { lamovieLanguage, resolveWpApiProvider } from './lamovie.js';

export const CUEVANAS3_DEFAULT_BASE = 'https://cuevanas3.pro';

export function cuevanaS3Base(opts = {}) {
  return String(opts.cuevanaS3Base || opts.cuevanas3Base || process.env.CUEVANAS3_BASE || CUEVANAS3_DEFAULT_BASE).replace(/\/+$/, '');
}

export function cuevanaS3ApiBase(opts = {}) {
  const configured = opts.cuevanaS3ApiBase || opts.cuevanas3ApiBase || process.env.CUEVANAS3_API_BASE;
  return String(configured || `${cuevanaS3Base(opts)}/wp-api/v1`).replace(/\/+$/, '');
}

function ownUrl(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?cuevanas3\.pro(?:[/?#]|$)/i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.hostname.toLowerCase().replace(/^www\./, '') !== 'cuevanas3.pro') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const section = parts[0]?.toLowerCase() || '';
  const kind = ['pelicula', 'peliculas'].includes(section)
    ? 'movie'
    : ['serie', 'series', 'anime', 'animes'].includes(section) ? 'series' : '';
  if (!kind || (type === 'series' ? kind !== 'series' : kind !== 'movie') || !parts[1]) return null;
  const slug = parts[1];
  let season;
  let episode;
  const pathEpisode = url.pathname.match(/(?:^|[-_/])(?:temporada[-_/]?)?(\d{1,4})[-_/]?(?:x|episodio[-_/]?|capitulo[-_/]?)(\d{1,4})(?:\/|$)/i);
  const hashEpisode = url.hash.match(/^#s(\d{1,4})-e(\d{1,4})$/i);
  const numbers = pathEpisode || hashEpisode;
  if (numbers) {
    season = Number(numbers[1]);
    episode = Number(numbers[2]);
  } else {
    season = Number(url.searchParams.get('season') || url.searchParams.get('s')) || undefined;
    episode = Number(url.searchParams.get('episode') || url.searchParams.get('e')) || undefined;
  }
  return { slug, kind, season, episode, prefixed: false, url: url.href };
}

/** ID propio, IMDb/TMDb genérico o URL de una ficha de cuevanas3.pro. */
export function parseCuevanaS3Target(raw, type) {
  const value = String(raw || '').trim();
  if (/^(?:https?:\/\/|(?:www\.)?cuevanas3\.pro\/)/i.test(value)) return ownUrl(value, type);
  return parsePrefixedId(value, type, 'cuevanas3');
}

function cuevanaEmbedAllowed(embed) {
  if (embed?.medium === 'download') return false;
  let url;
  try { url = new URL(String(embed?.url || '')); } catch { return false; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  // El API actual publica player.php y VideoApp como embeds. Son contenedores,
  // no medios; tampoco seguimos las descargas que el mismo payload separa.
  if (host === 'cuevanas3.pro' || host.endsWith('.cuevanas3.pro')) return false;
  if (host.split('.').includes('videoapp') || host === 'videoapi.la' || host.endsWith('.videoapi.la')) return false;
  const path = url.pathname.toLowerCase();
  if (path.endsWith('/player.php') || path.split('/').some((part) => ['download', 'descarga', 'get', 'd'].includes(part))) return false;
  return true;
}

export async function resolveCuevanaS3(type, rawId, opts = {}) {
  try {
    const parsed = parseCuevanaS3Target(String(rawId ?? '').trim(), type);
    if (!parsed) return [];
    if (parsed.kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];
    let id = String(rawId ?? '').trim();
    if (parsed.url) {
      id = `cuevanas3:${parsed.slug}`;
      if (parsed.kind === 'series') id += `:${parsed.season}:${parsed.episode}`;
    }
    return await resolveWpApiProvider(type, id, { ...opts, allowVimeosGuard: true }, {
      prefix: 'cuevanas3',
      brand: 'CuevanaS3',
      api: cuevanaS3ApiBase(opts),
      timeoutOpt: 'cuevanaS3TimeoutMs',
      postTypes: { movie: ['movies'], series: ['tvshows', 'animes'] },
      slugLookup: true,
      embedFilter: cuevanaEmbedAllowed,
      allowDirect: true,
      allowedFormats: ['HLS', 'MP4'],
      languageOf: (embed) => lamovieLanguage(embed?.lang || embed?.language || embed?.video_language),
    });
  } catch {
    return [];
  }
}
