// Registro central de proveedores extras.
//
// La interfaz, el doctor y el resolver comparten este módulo para que añadir un
// adaptador no obligue a duplicar su registro en varias listas. El objeto es
// mutable deliberadamente: las pruebas del pipeline usan proveedores stub y la
// API histórica permite ampliar EXTRA_PROVIDERS en tiempo de ejecución.
import { resolveCinemaOsExtra } from './cinemaos.js';
import { resolveSvStreamExtra } from './svstream.js';
import { resolveCynevaExtra } from './cyneva.js';
import { resolveCinejoy } from './cinejoy.js';
import { resolveKaizoku } from './kaizoku.js';
import { resolveFrameXTV } from './framextv.js';
import { resolveMapple } from './mapple.js';
import { resolveCineSrc } from './cinesrc.js';
import { resolveUnlimplay } from './unlimplay.js';
import { resolveMoanaTV } from './moanatv.js';
import { resolveBikiniflix } from './bikiniflix.js';
import { resolveMovieNerds } from './movienerds.js';
import { resolveVixsrc } from './vixsrc.js';
import { resolveVidprime } from './vidprime.js';
import { resolvePoseidonHD } from './poseidonhd.js';
import { resolveLaMovie } from './lamovie.js';
import { resolvePelispanda } from './pelispanda.js';
import { resolveHdplay4u } from './hdplay4u.js';
import { resolveMoviemaster } from './moviemaster.js';
import { resolvePelisplushd } from './pelisplushd.js';
import { resolveRepelis24 } from './repelis24.js';
import { resolveEntrePeliculas, resolveMegaDede } from './embed69.js';
import { resolveCineCalidad } from './cinecalidad.js';
import { resolveHackstore } from './hackstore.js';
import { resolveVimeus } from './vimeus.js';
import { resolveSeriesMetro } from './seriesmetro.js';
import { resolveVestroiakr } from './vestroiakr.js';
import { resolveBajeczki24 } from './bajeczki24.js';
import { resolveArchiveOrg } from './archiveorg.js';
import { resolveFanPelis } from './fanpelis.js';
import { resolveFlixLatam } from './flixlatam.js';
import { resolvePrimeSrc } from './primesrc.js';
import { resolvePelis182 } from './pelis182.js';
import { resolveSevenMovies } from './sevenmovies.js';
import { resolveMovy } from './movy.js';
import { resolveOneFlow } from './oneflow.js';
import { resolveMovieBox } from './moviebox.js';
import { resolveNetnaija } from './netnaija.js';
import { resolveM2Box } from './m2box.js';
import { resolveOfficialMovieBox } from './officialmoviebox.js';
import { resolveCuevana } from './cuevana.js';
import { resolvePelisJuanita } from './pelisjuanita.js';
import { resolvePelisPedia } from './pelispedia.js';
import { resolveHomeCine } from './homecine.js';
import { resolveVidSrc } from './vidsrc.js';
import { resolveNetmirror } from './netmirror.js';
import { resolveCine24h, resolvePelisFlix, resolvePelisForte, resolveSeriesFlix } from './latinowp.js';
import { resolveCdapl } from './cdapl.js';
import { resolveVidfast } from './vidfast.js';
import { resolveSuperembed } from './superembed.js';
import { resolveCandlestream } from './candlestream.js';
import { resolveHdhub4u, resolveFourKhdHub } from './hdhub4u.js';

/** Adaptadores que participan en el fan-out de una resolución. */
export const PROVIDER_REGISTRY = {
  sevenmovies: resolveSevenMovies,
  movy: resolveMovy,
  oneflow: resolveOneFlow,
  moviebox: resolveMovieBox,
  netnaija: resolveNetnaija,
  m2box: resolveM2Box,
  officialmoviebox: resolveOfficialMovieBox,
  // Proveedor único de Cuevana (familia cuevana3[a-z].pro); CuevanaS3 y
  // Cuevana2 se retiraron (sin cadena verificada / sin dominio vivo).
  cuevana: resolveCuevana,
  pelisjuanita: resolvePelisJuanita,
  pelispedia: resolvePelisPedia,
  homecine: resolveHomeCine,
  vidsrc: resolveVidSrc,
  cinejoy: resolveCinejoy,
  cinemaos: resolveCinemaOsExtra,
  svstream: resolveSvStreamExtra,
  cyneva: resolveCynevaExtra,
  kaizoku: resolveKaizoku,
  framextv: resolveFrameXTV,
  mapple: resolveMapple,
  cinesrc: resolveCineSrc,
  unlimplay: resolveUnlimplay,
  moanatv: resolveMoanaTV,
  bikiniflix: resolveBikiniflix,
  movienerds: resolveMovieNerds,
  vixsrc: resolveVixsrc,
  vidprime: resolveVidprime,
  poseidonhd: resolvePoseidonHD,
  lamovie: resolveLaMovie,
  pelispanda: resolvePelispanda,
  hdplay4u: resolveHdplay4u,
  moviemaster: resolveMoviemaster,
  pelisplushd: resolvePelisplushd,
  repelis24: resolveRepelis24,
  entrepeliculas: resolveEntrePeliculas,
  megadede: resolveMegaDede,
  cinecalidad: resolveCineCalidad,
  pelis182: resolvePelis182,
  hackstore: resolveHackstore,
  vimeus: resolveVimeus,
  seriesmetro: resolveSeriesMetro,
  vestroiakr: resolveVestroiakr,
  bajeczki24: resolveBajeczki24,
  archiveorg: resolveArchiveOrg,
  // FanPelis sigue opt-in (su API de fichas no está verificada en vivo).
  fanpelis: resolveFanPelis,
  flixlatam: resolveFlixLatam,
  // PrimeSrc queda opt-in: la API publica metadatos en inglés, pero la
  // reproducción directa todavía depende de los hosts y de su validación.
  primesrc: resolvePrimeSrc,
  // NetMirror espeja el reproductor de netmirror.ltd / netmirror.film por
  // TMDb (MP4/HLS directos con Referer); opt-in como sus hermanos H5.
  netmirror: resolveNetmirror,
  // VidFast (inglés): cadena token → worker de descifrado → servidores →
  // máster HLS. Opt-in: depende de un worker público de terceros
  // (VIDFAST_WORKER_URL lo sobreescribe) y de que el sitio no bloquee la IP.
  vidfast: resolveVidfast,
  // SuperEmbed (inglés): API JSON seapi.link → página del hoster → directo.
  // Opt-in: las páginas intermedias a veces exigen captcha.
  superembed: resolveSuperembed,
  // CandleStream (inglés): vía HDHub del propio sitio
  // (/api/hdhub-streams), verificada en vivo el 2026-12-29 (TMDB 550).
  candlestream: resolveCandlestream,
  // HDHub4u / 4KHDHub (inglés/hindi): ficha → puente greenmotors/hubdrive →
  // hubcloud/gamerxyt → R2/FastDL/Pixel/Google (src/hubcloud.js). Opt-in:
  // los dominios rotan y la cadena depende de terceros; el doctor los mide.
  hdhub4u: resolveHdhub4u,
  '4khdhub': resolveFourKhdHub,
  // CDA.pl: catálogo polaco con reproductor propio (src/hostextract.js).
  // Condicional y opt-in, pero se suma solo cuando se pide audio polaco.
  cdapl: resolveCdapl,
  // Familia «WordPress latino + servidores» (src/latinowp.js): un motor, un
  // perfil por sitio. Opt-in hasta tener reproducción verificada en vivo.
  cine24h: resolveCine24h,
  pelisforte: resolvePelisForte,
  seriesflix: resolveSeriesFlix,
  pelisflix: resolvePelisFlix,
};

// Alias histórico: muchos adaptadores y scripts importan este nombre.
export const EXTRA_PROVIDERS = PROVIDER_REGISTRY;

/**
 * Proveedores cuyo stream sale como primario según el ID pedido. No están en
 * el registro extra: el selector puede incluirlos y, en modo estricto, el
 * primario solo corre si su sitio está entre los elegidos.
 */
// Nombres retirados que las configuraciones guardadas pueden aún traer:
// se traducen al proveedor vigente en vez de descartarse.
export const PROVIDER_ALIASES = { cuevana3k: 'cuevana' };

export const PRIMARY_PROVIDER_IDS = ['4movie', 'cinemaos', 'svstream', 'cyneva', 'uniquestream', 'gnulahd'];

// Lista base de activación automática. STREAM_PROVIDERS puede sustituirla;
// los condicionales de abajo solo entran con activación explícita.
export const DEFAULT_PROVIDER_IDS = [
  'sevenmovies', 'movy', 'oneflow', 'moviebox', 'cuevana', 'homecine',
  'vidsrc', 'cinejoy', 'svstream', 'cyneva', 'kaizoku', 'framextv', 'mapple',
  'cinesrc', 'unlimplay', 'moanatv', 'bikiniflix', 'movienerds', 'vixsrc',
  'vidprime', 'candlestream', 'poseidonhd', 'lamovie', 'entrepeliculas', 'megadede',
  'cinecalidad', 'pelis182', 'hackstore', 'vimeus', 'pelispanda', 'hdplay4u',
  'moviemaster', 'pelisplushd', 'repelis24',
  // FlixLatam y PelisPedia se activaron por defecto a petición del usuario:
  // comparten la familia Embed69 y sus reproductores ya tienen extractor
  // propio (Ver docs/auditoria-embed69.md).
  'flixlatam', 'pelispedia',
  // FanPelis se promociona tras entregar directos en el doctor en vivo
  // (2026-12-28, serie tt0944947:1:1) con casado estricto de título/año.
  'fanpelis',
];

// Proveedores implementados pero apagados por defecto. El selector de la web
// puede activarlos explícitamente; nunca se habilitan automáticamente para
// otras configuraciones. SeriesMetro queda aquí porque la evidencia en vivo
// cubrió la cadena Latino, pero no una verificación independiente del audio.
export const CONDITIONAL_PROVIDERS = [
  'vestroiakr', 'bajeczki24', 'archiveorg', 'cdapl', 'seriesmetro',
  'primesrc', 'pelisjuanita', 'vidfast', 'superembed', 'hdhub4u', '4khdhub',
  'netnaija', 'm2box', 'officialmoviebox', 'netmirror',
  // Latinos/castellanos de la familia WordPress (rutas portadas de los
  // canales del add-on Kodi Alfa). Opt-in: su estructura no está verificada
  // en vivo desde este repositorio, así que se activan a propósito.
  'cine24h', 'pelisforte', 'seriesflix', 'pelisflix',
];

/** Errores de registro detectables sin hacer red; útil para CI y doctor. */
export function providerRegistryIssues() {
  const issues = [];
  const conditionalSeen = new Set();
  for (const name of CONDITIONAL_PROVIDERS) {
    if (conditionalSeen.has(name)) issues.push(`condicional duplicado: ${name}`);
    conditionalSeen.add(name);
    if (typeof PROVIDER_REGISTRY[name] !== 'function') issues.push(`condicional sin adaptador: ${name}`);
    if (DEFAULT_PROVIDER_IDS.includes(name)) issues.push(`condicional activado por defecto: ${name}`);
  }
  // CinemaOS, SvStream y Cyneva participan deliberadamente como primario y
  // como extra con IDs genéricos; los demás primarios no deben duplicarse.
  const sharedPrimaryAndExtra = new Set(['cinemaos', 'svstream', 'cyneva']);
  for (const name of PRIMARY_PROVIDER_IDS) {
    if (Object.hasOwn(PROVIDER_REGISTRY, name) && !sharedPrimaryAndExtra.has(name)) {
      issues.push(`primario duplicado como extra: ${name}`);
    }
  }
  return issues;
}
