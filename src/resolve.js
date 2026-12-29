// Normalización de IDs de Stremio y orquestación de las fuentes activas.
// El registro y la política de salida viven en módulos aparte para que los
// adaptadores no tengan que conocer los detalles del fan-out o del manifiesto.
import { resolveGnulahd } from './gnulahd.js';
import { parseFourMovieId, parseFourMovieUrl, resolveFourMovie } from './fourmovie.js';
import { isCinemaOsHost, parseCinemaOsId, parseCinemaOsUrl, resolveCinemaOs } from './cinemaos.js';
import { annotateSource, parseProviderId, parseProviderUrl, providerByUrl } from './provider-common.js';
import { resolveSvStream } from './svstream.js';
import { resolveCyneva } from './cyneva.js';
import { isHardStatus, isRefusalStatus, retireStrikesFor } from './sitehealth.js';
import { parseArchiveItemId } from './archiveorg.js';
import { parseCdaplTarget } from './cdapl.js';
import { parseFanPelisTarget } from './fanpelis.js';
import { parseFlixLatamTarget } from './flixlatam.js';
import { parsePrimeSrcTarget } from './primesrc.js';
import { parseVidfastId } from './vidfast.js';
import { parseSuperembedId } from './superembed.js';
import { parseHdhub4uTarget, parseFourKhdHubTarget } from './hdhub4u.js';
import { parseUniqueStreamId, parseUniqueStreamUrl, resolveUniqueStream } from './uniquestream.js';
import { parseNetnaijaTarget } from './netnaija.js';
import { parseNetmirrorTarget } from './netmirror.js';
import { parseM2BoxTarget } from './m2box.js';
import { parseOfficialMovieBoxTarget } from './officialmoviebox.js';
import { parseCuevanaTarget } from './cuevana.js';
import { parsePelisJuanitaTarget } from './pelisjuanita.js';
import { parsePelisPediaTarget } from './pelispedia.js';
import { providerRequestContext } from './http.js';
import { EXTRA_PROVIDERS, PRIMARY_PROVIDER_IDS, CONDITIONAL_PROVIDERS, DEFAULT_PROVIDER_IDS, PROVIDER_ALIASES } from './provider-registry.js';
import { finalizeStreamPipeline } from './stream-pipeline.js';

// Alias públicos históricamente consumidos por index.js, el doctor y las pruebas.
export { EXTRA_PROVIDERS, PRIMARY_PROVIDER_IDS, CONDITIONAL_PROVIDERS, DEFAULT_PROVIDER_IDS, PROVIDER_ALIASES };

// Estos hosts son infraestructura de metadatos, no el sitio del proveedor.
// Un 403 aquí no debe retirar a LaMovie/Pelispanda ni a otro extractor que
// todavía puede responder desde su propia API.
const METADATA_HEALTH_HOSTS = new Set([
  'v3-cinemeta.strem.io', 'cinemeta-catalogs.strem.io', 'catalog.nuvio.tv',
  'api.themoviedb.org', 'themoviedb.org', 'imdb.com',
]);

function metadataHealthHost(host) {
  return METADATA_HEALTH_HOSTS.has(String(host || '').toLowerCase().replace(/^www\./, ''));
}

// Proveedores adicionales (opts.providers / STREAM_PROVIDERS). Todos
// extraen HLS/MP4 reales: Movy, 1Flow, MovieBox, 7Movies, VidPrime, VixSrc,
// Kaizoku, FrameXTV y MovieNerds desde sus APIs JSON; Cinejoy, Mapple y
// Bikiniflix desde sus portales de media; los latinos (Cuevana3K, HomeCine,
// PoseidonHD, LaMovie, Pelispanda, EntrePeliculas, MegaDede, CineCalidad,
// Pelis182, Hackstore, Vimeus, FanPelis y FlixLatam) buscan por título y
// extraen los hosts de sus embeds (StreamWish/vimeos, VOE, FileMoon,
// Fastream…) con hostextract;
// VidSrc sigue su cadena RCP, Unlimplay su /f.php?_hlsextract=1 y CineSrc las
// server actions de Next.js. Cyneva, CinemaOS y SvStream entran también con
// adaptadores que reutilizan su API con IDs genéricos, sin duplicar al
// primario. Cualquier externalUrl que otro proveedor genere como respaldo se
// descarta antes de entregar (ver el filtro tras el dedupe): parsean el ID
// genérico por su cuenta y devuelven [] sin red si no lo entienden.
// MoanaTV extrae de su API stream.lfmx.app (tokens por servidor + Levi vía
// Rivestream con doblajes etiquetados; sin pase anti-bot solo responde Levi).
// Vestroia, Bajeczki24 y SeriesMetro van apagados por defecto. Ninguno ejecuta
// código de terceros: todo es fetch + parseo y
// descifrado propios, con presupuestos del resolver.
// Proveedores que solo aportan con configuración extra (cookie anti-bot,
// contraseña de su API, clave de TMDb): sin ella devuelven [] POR DISEÑO, no
// porque su extractor esté roto. Lo usa el arranque del servidor para avisar
// en el log y `npm run doctor` para explicar los vacíos por proveedor.
export function providerConfigHints(env = process.env) {
  const hints = [];
  // Ninguno es requisito: son datos que ese sitio pide y que el add-on no
  // puede inventar (cookies de Cloudflare atadas a la IP del servidor, pases
  // de 2 h, una clave de TMDb). Se listan para que un «ese proveedor no da
  // streams» tenga explicación; el resto del add-on aporta sin tocarlos y no
  // hace falta panel ni configuración manual: el workflow de despliegue los
  // fija solo si existe el secreto en el repositorio (scripts/beamup-env.js).
  const how = 'opcional; si el despliegue lo tiene como secreto del repo se fija solo';
  if (!String(env.MOANATV_PASS || '').trim()) {
    hints.push({ provider: 'moanatv', env: 'MOANATV_PASS', note: 'pase anti-bot de ~2 h: sin él solo responde el servidor Levi', how });
  }
  if (!String(env.TMDB_TOKEN || env.TMDB_API_KEY || '').trim()) {
    hints.push({ provider: 'movienerds/bikiniflix', env: 'TMDB_TOKEN', note: 'con un TMDb pelado hay que adivinar título y año; con IMDb se resuelve vía Cinemeta', how });
    hints.push({
      provider: 'lamovie/cinecalidad/hackstore/pelispanda',
      env: 'TMDB_TOKEN',
      note: 'buscan por el título del sitio (español) y Cinemeta solo da el inglés: con el token llega el título de TMDB ES a la primera; sin él se reintenta con el alias localizado de Nuvio/MovieMaster tras el primer fallo',
      how,
    });
  }
  return hints;
}

/**
 * Proveedores que solo entienden un ID de su propio sitio: con un IMDb/TMDb
 * genérico devuelven [] sin tocar la red. No es un fallo, pero el doctor lo
 * pintaba como «no entiende el id o falta configuración»; aquí va el motivo
 * exacto y el ID que sí aceptan. (`cinemaos` y `svstream` ya no están: se
 * consultan también como extra con IDs genéricos vía Cinemeta.)
 */
export function providerIdHints() {
  return [
    {
      provider: 'uniquestream',
      note: 'solo con su ID propio o enlace del sitio (`uniquestream:watch:<id>`, `uniquestream:series:<id>:<S>:<E>`); su API no tiene búsqueda pública verificada',
    },
    {
      provider: 'gnulahd',
      note: 'solo con slug o enlace de ficha (`gnulahd:<slug>`, `https://ww3.gnulahd.nu/ver/<slug>/`); no se busca por IMDb',
    },
    {
      provider: 'cine24h',
      note: 'familia WordPress latina: con IMDb/TMDb busca por título y casa portada + ficha (pestañas LAT/ESP); con `cine24h:<slug>` o la URL de la ficha va directo',
    },
    {
      provider: 'seriesflix',
      note: 'series: IMDb/TMDb con temporada y episodio obligatorios (`seriesflix:tt0944947:1:2`); su buscador es WordPress y la ficha agrupa temporadas',
    },
    {
      provider: 'pelisflix',
      note: 'mismo tema que SeriesFlix; con IMDb/TMDb busca por título, con `pelisflix:<slug>` o URL de ficha va directo',
    },
    {
      provider: 'pelisforte',
      note: 'familia WordPress latina: con IMDb/TMDb busca por título; `pelisforte:<slug>` o URL de la ficha resuelve su reproductor propio y FileMoon',
    },
    {
      provider: 'vestroiakr',
      note: 'blog polaco: con IMDb/TMDb casa por el feed de Blogger y exige que el post nombre el título pedido; con `vestroiakr:<slug>` o la URL del post va directo',
    },
    {
      provider: 'bajeczki24',
      note: 'sin buscador propio: casa el título con los slugs de su sitemap, así que con IMDb acierta solo si el slug coincide; `bajeczki24:<slug>` o la URL de la ficha es lo fiable',
    },
    {
      provider: 'cdapl',
      note: 'catálogo polaco: `cdapl:<id>` o URL de cda.pl resuelve el vídeo; con IMDb/TMDb de película busca por título; las series necesitan el id del episodio',
    },
    {
      provider: 'archiveorg',
      note: 'catálogo polaco con licencia: `archiveorg:<identifier>` o URL /details; con IMDb/TMDb busca por título y exige título y año exactos, solo películas',
    },
    {
      provider: 'fanpelis',
      note: 'acepta `fanpelis:<imdb|tmdb|slug>` y URLs de fanpelis.to; para series incluye `:temporada:episodio`',
    },
    {
      provider: 'flixlatam',
      note: 'acepta `flixlatam:<imdb|tmdb|slug>` y URLs de flixlatam.com; para series incluye `:temporada:episodio`',
    },
    {
      provider: 'netmirror',
      note: 'puente TMDb: acepta `netmirror:<tmdb>` (o `tt…`, `tmdb:…`), `netmirror:tv:<tmdb>:<S>:<E>` y URLs `/watch-tmdb/<tmdb>`; sin equivalencia TMDb de un IMDb no hay puente',
    },
  ];
}

// El registro extra, los primarios y los condicionales se reexportan desde
// provider-registry.js; aquí solo se consumen para orquestar la resolución.

// Proveedores retirados o no verificados: nunca se convierten en slugs de GnulaHD.
const DISABLED_SOURCE = /^(?:(?:flystream|streamlyfun|streamly|videoapp|vimeos|ghostflix|youplex|cuevanas3|cuevana2):|(?:[a-z0-9-]+\.)*(?:flystream\.net|streamlyfun\.nl|videoapp\.zip|vimeos\.net|ghostflix\.st|youplex\.site|cuevanas3\.pro|cuevana2\.(?:run|biz|io))(?:[/?#]|$))/i;

function decodeId(raw) {
  let id = String(raw ?? '');
  for (let i = 0; i < 2; i += 1) {
    if (/%[0-9A-Fa-f]{2}/.test(id)) {
      try { id = decodeURIComponent(id); } catch { break; }
    } else break;
  }
  return id;
}

function parseGnulahdPath(url) {
  const path = url.pathname || '';
  let match = path.match(/^\/ver\/([^/]+)\/?$/i);
  if (match) return { kind: 'movie', slug: match[1] };
  match = path.match(/^\/([^/]+)-(\d+)x(\d+)\/?$/i);
  if (match) {
    return { kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) };
  }
  return null;
}

export function parseTarget(type, rawId) {
  let id = decodeId(rawId);
  const archiveOrgOwn = /^archiveorg:/i.test(id) || parseArchiveItemId(id);
  if (archiveOrgOwn) return { site: 'archiveorg', kind: type };
  // CDA.pl: prefijo propio y URLs del sitio (incluido el embed ebd.cda.pl).
  const cdaplOwn = /^cdapl:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.|ebd\.)?cda\.pl\//i.test(id);
  if (cdaplOwn) {
    const parsed = parseCdaplTarget(id, type);
    if (parsed) return { site: 'cdapl', ...parsed };
    // `cdapl:tt…` / `cdapl:550[:S:E]` es búsqueda por título: el adaptador
    // vuelve a parsear el id con sus metadatos.
    const titleId = /^cdapl:(?:tt\d{6,12}|\d{1,10})(?::\d{1,4}:\d{1,4})?$/i.test(id);
    return titleId ? { site: 'cdapl', kind: type } : { site: 'unsupported', kind: type };
  }
  // Estos proveedores son extras opt-in, pero sus propios IDs y URLs sí
  // se reconocen para no caer accidentalmente en una búsqueda de GnulaHD.
  // resolvePrimary no los ejecuta: sólo el fan-out seleccionado los llama.
  const netnaijaOwn = /^netnaija:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.)?netnaija\.film\//i.test(id);
  if (netnaijaOwn) {
    const parsed = parseNetnaijaTarget(id, type);
    return parsed ? { site: 'netnaija', ...parsed } : { site: 'unsupported', kind: type };
  }
  const m2BoxOwn = /^m2box:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.)?m2box\.org\//i.test(id);
  if (m2BoxOwn) {
    const parsed = parseM2BoxTarget(id, type);
    return parsed ? { site: 'm2box', ...parsed } : { site: 'unsupported', kind: type };
  }
  const officialMovieBoxOwn = /^officialmoviebox:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.)?officialmoviebox\.com\//i.test(id);
  if (officialMovieBoxOwn) {
    const parsed = parseOfficialMovieBoxTarget(id, type);
    return parsed ? { site: 'officialmoviebox', ...parsed } : { site: 'unsupported', kind: type };
  }
  const netmirrorOwn = /^netmirror:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.)?netmirror\.(?:ltd|film)\//i.test(id);
  if (netmirrorOwn) {
    const parsed = parseNetmirrorTarget(id, type);
    return parsed ? { site: 'netmirror', ...parsed } : { site: 'unsupported', kind: type };
  }
  // Cuevana unificado: prefijo propio (alias legado cuevana3k:) o URL de una
  // ficha en cualquier letra de la serie cuevana3[a-z].pro.
  const cuevanaOwn = /^cuevana3k?:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.)?cuevana3[a-z]\.pro\//i.test(id);
  if (cuevanaOwn) {
    const parsed = parseCuevanaTarget(id, type);
    if (parsed) return { site: 'cuevana', ...parsed };
  }
  const pelisJuanitaOwn = /^pelisjuanita:/i.test(id)
    || /^(?:https?:\/\/|(?:www\.)?pelisjuanita\.org\/)/i.test(id);
  if (pelisJuanitaOwn) {
    const parsed = parsePelisJuanitaTarget(id, type);
    if (parsed) return { site: 'pelisjuanita', ...parsed };
  }
  const pelisPediaOwn = /^pelispedia:/i.test(id)
    || /^(?:https?:\/\/|(?:www\.)?pelispedia\.(?:is|mov)\/)/i.test(id);
  if (pelisPediaOwn) {
    const parsed = parsePelisPediaTarget(id, type);
    if (parsed) return { site: 'pelispedia', ...parsed };
  }
  const fanPelisOwn = /^fanpelis:/i.test(id)
    || /^(?:https?:\/\/|(?:www\.)?fanpelis\.to\/)/i.test(id);
  if (fanPelisOwn) {
    const parsed = parseFanPelisTarget(id, type);
    if (parsed) return { site: 'fanpelis', ...parsed };
  }
  const flixLatamOwn = /^flixlatam:/i.test(id)
    || /^(?:https?:\/\/|(?:www\.)?flixlatam\.com\/)/i.test(id);
  if (flixLatamOwn) {
    const parsed = parseFlixLatamTarget(id, type);
    if (parsed) return { site: 'flixlatam', ...parsed };
  }
  const primeSrcOwn = /^primesrc:/i.test(id)
    || /^(?:https?:\/\/)?(?:www\.)?primesrc\.me\//i.test(id);
  if (primeSrcOwn) {
    const parsed = parsePrimeSrcTarget(id, type);
    if (parsed) return { site: 'primesrc', ...parsed };
    return { site: 'unsupported', kind: type };
  }
  // VidFast y SuperEmbed (inglés, opt-in): su prefijo propio se reconoce como
  // el de PrimeSrc; el adaptador pide IMDb/TMDb genérico o su alias.
  const vidfastOwn = /^vidfast:/i.test(id);
  if (vidfastOwn) {
    const parsed = parseVidfastId(id, type);
    return parsed && !parsed.slug ? { site: 'vidfast', ...parsed } : { site: 'unsupported', kind: type };
  }
  const superembedOwn = /^superembed:/i.test(id);
  if (superembedOwn) {
    const parsed = parseSuperembedId(id, type);
    return parsed && !parsed.slug ? { site: 'superembed', ...parsed } : { site: 'unsupported', kind: type };
  }
  // HDHub4u/4KHDHub (inglés, opt-in): prefijo propio con IMDb/TMDb/slug o URL
  // de la ficha en cualquier espejo de los dos sitios.
  if (/^hdhub4u:/i.test(id)) {
    const parsed = parseHdhub4uTarget(id, type);
    return parsed ? { site: 'hdhub4u', ...parsed } : { site: 'unsupported', kind: type };
  }
  if (/^4khdhub:/i.test(id)) {
    const parsed = parseFourKhdHubTarget(id, type);
    return parsed ? { site: '4khdhub', ...parsed } : { site: 'unsupported', kind: type };
  }
  if (/^(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)?(?:hdhub4u|4khdhub)\.[a-z]+\//i.test(id)) {
    const is4k = /4khdhub/i.test(id);
    const parsed = is4k ? parseFourKhdHubTarget(id, type) : parseHdhub4uTarget(id, type);
    return parsed ? { site: is4k ? '4khdhub' : 'hdhub4u', ...parsed } : { site: 'unsupported', kind: type };
  }
  if (DISABLED_SOURCE.test(id)) return { site: 'unsupported', kind: type };
  // Prefijo en minúsculas («TMDB:278», «4Movie:550», «TT0133093:1:2»): varios
  // parsers del primario comparan con startsWith sensible a mayúsculas y
  // descartaban el id. Solo se toca el tramo anterior al primer «:» (el
  // resto, p. ej. el media-id de UniqueStream, conserva su caso).
  const prefixMatch = id.match(/^([A-Za-z][A-Za-z0-9+.-]*):([\s\S]*)$/);
  if (prefixMatch && !/^https?$/i.test(prefixMatch[1])) {
    id = `${prefixMatch[1].toLowerCase()}:${prefixMatch[2]}`;
  }
  if (/^(?:uniquestream|uniquestreamanime|animeuniquestream):/i.test(id)) return parseUniqueStreamId(id, type) || { site: 'unsupported', kind: type };
  if (/^(?:svstream|cyneva):/i.test(id)) {
    const site = id.split(':')[0].toLowerCase();
    return parseProviderId(site, id, type) || { site: 'unsupported', kind: type };
  }
  if (/^(?:www\.)?(?:svstream\.cc|cyneva\.space|anime\.uniquestream\.net)(?:[/?#]|$)/i.test(id)) {
    try { return parseTarget(type, `https://${id}`); } catch { return { site: 'unsupported', kind: type }; }
  }
  if (/^cinemaos:/i.test(id)) return parseCinemaOsId(id, type) || { site: 'unsupported', kind: type };
  if (/^(?:www\.)?cinemaos\.live(?:[/?#]|$)/i.test(id)) {
    try { return parseCinemaOsUrl(new URL(`https://${id}`), type) || { site: 'unsupported', kind: type }; }
    catch { return { site: 'unsupported', kind: type }; }
  }
  if (/^https?:\/\//i.test(id)) {
    let url;
    try { url = new URL(id); } catch { return { site: 'unsupported', kind: type }; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'anime.uniquestream.net') return parseUniqueStreamUrl(url, type) || { site: 'unsupported', kind: type };
    const provider = providerByUrl(url);
    if (provider === 'ghostflix' || provider === 'youplex') return { site: 'unsupported', kind: type };
    if (provider) return parseProviderUrl(provider, url, type) || { site: 'unsupported', kind: type };
    if (isCinemaOsHost(url.hostname)) return parseCinemaOsUrl(url, type) || { site: 'unsupported', kind: type };
    if (host === '4movie.in') return parseFourMovieUrl(url, type) || { site: 'unsupported', kind: type };
    if (host === 'gnulahd.nu' || host.endsWith('.gnulahd.nu') || host === 'gnula.nu' || host.endsWith('.gnula.nu')) {
      return { site: 'gnulahd', url: id, ...(parseGnulahdPath(url) || { kind: type }) };
    }
    return { site: 'unsupported', kind: type };
  }
  if (id.startsWith('4movie:') || id.startsWith('tmdb:')) return parseFourMovieId(id, type) || { site: 'unsupported', kind: type };
  if (/^tt\d{6,12}(?::\d+:\d+)?$/i.test(id)) return parseFourMovieId(id, type, false) || { site: 'unsupported', kind: type };
  if (id.startsWith('gnulahd:')) {
    const value = id.slice('gnulahd:'.length);
    const match = value.match(/^(.+)-(\d+)x(\d+)$/i);
    return match
      ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
      : { site: 'gnulahd', kind: 'movie', slug: value };
  }
  // Otros IDs externos no se convierten en búsquedas por título.
  if (/^tt\d+$/i.test(id) || /^[a-z][a-z0-9+.-]*:/i.test(id)) {
    return { site: 'unsupported', kind: type };
  }
  const match = id.match(/^(.+)-(\d+)x(\d+)$/i);
  return match
    ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
    : { site: 'gnulahd', kind: type, slug: id };
}

// Proveedor primario (slugs/aliases/URLs): mutuamente excluyente, sin extras.
async function resolvePrimary(type, rawId, opts) {
  const target = parseTarget(type, rawId);
  if (target.site === '4movie') return resolveFourMovie(target, opts);
  if (target.site === 'cinemaos') return resolveCinemaOs(target, opts);
  if (target.site === 'svstream') return resolveSvStream(target, opts);
  if (target.site === 'cyneva') return resolveCyneva(target, opts);
  if (target.site === 'uniquestream') return resolveUniqueStream(target, opts);
  if (target.site === 'gnulahd') return resolveGnulahd(target, opts);
  return [];
}

// Ejecuta la función con presupuesto de tiempo: un proveedor lento no puede
// retrasar la respuesta del addon por encima del límite.
function withBudget(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('provider budget exceeded')), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Stremio abandona en silencio las respuestas de /stream que tardan demasiado
// (y el proxy de Beamup/Render corta la conexión): esperar al proveedor más
// lento dejaba la lista vacía aunque otro proveedor ya tuviera streams. Por
// eso la resolución completa tiene un deadline global: al vencer se devuelve
// lo que haya llegado hasta ese momento. El proveedor cortado sigue en
// segundo plano (sus timeouts internos lo cierran), pero ya no retiene la
// respuesta. STREAM_DEADLINE_MS permite ajustarlo sin tocar código.
const DEFAULT_DEADLINE_MS = 9000;

function deadlineMsOf(opts) {
  const n = Number(opts.deadlineMs ?? opts.streamDeadlineMs);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 60000) : DEFAULT_DEADLINE_MS;
}

// Corte duro por proveedor: ningún proveedor (primario o extra) puede
// tardar más de este tiempo en responder; si se pasa, sus streams se
// descartan aunque lleguen después (la promesa sigue en segundo plano,
// pero ya no entra en la respuesta). 8500 ms (8,5 s) por defecto;
// STREAM_PROVIDER_MAX_MS lo ajusta y 0 lo desactiva (entonces manda el
// deadline global). Con el corte activo, la espera extra al primario
// (cap) tampoco puede estirarse más allá de este límite.
const DEFAULT_PROVIDER_MAX_MS = 8500;

function providerMaxMsOf(opts) {
  const n = Number(opts.providerMaxMs ?? opts.streamProviderMaxMs ?? process.env.STREAM_PROVIDER_MAX_MS);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 60000) : DEFAULT_PROVIDER_MAX_MS;
}

// Tope para esperar SOLO al primario cuando al vencer el deadline aún no hay
// ningún stream: devolver [] a los 9 s descarta proveedores legítimos cuyo
// presupuesto propio es mayor (CinemaOS admite 15 s con reintento lector).
// Si ya llegó algún stream se responde al deadline, como siempre.
const DEFAULT_PRIMARY_CAP_MS = 25000;

function primaryCapMsOf(opts, deadlineMs) {
  const n = Number(opts.primaryCapMs ?? opts.streamPrimaryCapMs);
  const wanted = Number.isFinite(n) && n > 0
    ? Math.floor(n)
    : Math.max(deadlineMs, Math.min(DEFAULT_PRIMARY_CAP_MS, deadlineMs * 3));
  return Math.min(Math.max(wanted, deadlineMs), 30000);
}

/**
 * Resuelve streams: primario + (opcional) proveedores de `opts.providers`
 * en paralelo, añadidos después del primario. Deduplica por url/externalUrl.
 * Al vencer el deadline global se devuelve lo que ya haya llegado (un
 * primario lento no retiene los streams rápidos), con una excepción: si aún
 * no hay ningún stream y el primario sigue en curso, se le espera hasta el
 * cap del primario (p. ej. CinemaOS, cuyo presupuesto propio supera el
 * deadline). Devolver [] a los 9 s en ese caso era «no resuelve» seguro.
 * Además, con STREAM_PROVIDER_MAX_MS activo (8500 ms por defecto) ningún
 * proveedor puede tardar más de ese corte: el que se pasa se descarta
 * aunque responda después (y el cap al primario queda acotado por el
 * mismo corte). 0 desactiva el corte y manda solo el deadline global.
 */
// Circuit breaker por proveedor extra: si agota su presupuesto varias veces
// seguidas (proveedor caído o colgado), se deja de llamarle durante un
// enfriamiento y la resolución ni siquiera paga su timeout. Al vencer el
// enfriamiento la siguiente petición hace de sonda: si responde, se cierra;
// si vuelve a agotar, se reabre. Un proveedor que responde rápido (aunque
// sea con []) no es un fallo y reinicia el contador. El primario no lleva
// breaker: define el ID pedido y tiene sus propios presupuestos.
const breakers = new Map();

// Retiros por salud del sitio: un proveedor cuyo propio host responde 403/410
// (muro de WAF, dominio muerto, incautado) no va a mejorar en esta sesión, así
// que se aparta durante un enfriamiento largo en vez de pagar su timeout por
// título. Se rellena desde el fetch observado de cada proveedor y se consulta
// en cada resolución; `GET /api/metrics` lo publica como `retirados`.
const retirements = new Map();

export function resetProviderBreakers() {
  breakers.clear();
  retirements.clear();
}

/** Proveedores apartados ahora mismo (para /api/metrics y el doctor). */
export function providerRetirements() {
  const now = Date.now();
  const out = [];
  for (const [name, info] of retirements) {
    if (info.until <= now) continue;
    out.push({ proveedor: name, motivo: info.motivo, retiradoHaceMs: now - info.retiredAt, hastaMs: info.until - now });
  }
  return out.sort((a, b) => a.proveedor.localeCompare(b.proveedor));
}

/**
 * Enfriamiento del retiro por salud del sitio: 6 h por defecto (un dominio
 * caído o un muro de WAF no se arregla en 20 s como el breaker de timeouts).
 */
function retiredCooldownOf(opts) {
  const n = Number(opts.retiredCooldownMs ?? process.env.STREAM_RETIRED_COOLDOWN_MS);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 6 * 60 * 60 * 1000;
}

function breakerOf(name) {
  let state = breakers.get(name);
  if (!state) {
    state = { failures: 0, openUntil: 0, retiredUntil: 0, hardStrikes: 0 };
    breakers.set(name, state);
  }
  return state;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// Semáforo de proceso para el fan-out extra: la caché acota a 64 títulos
// distintos resolviendo a la vez y cada título lanzaba ~27 proveedores a la
// vez (>1700 trabajos potenciales contra los orígenes, con los cortados
// por deadline siguiendo en segundo plano). Aquí se acota el trabajo REAL
// simultáneo de proveedores extra (defecto 128; STREAM_PROVIDER_CONCURRENCY
// o `{ providerConcurrency }` lo ajustan, 0 = sin tope). El que espera en
// la cola y ya agotó su presupuesto ni siquiera se invoca: su resultado se
// iba a descartar y solo gastaba red y memoria. El primario no pasa por
// aquí (uno solo por título y es la fuente del ID pedido).
let providerActive = 0;
const providerWaiters = [];

function providerConcurrencyOf(opts) {
  const n = Number(opts.providerConcurrency ?? process.env.STREAM_PROVIDER_CONCURRENCY);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 4096) : 128;
}

function acquireProviderSlot(limit) {
  if (limit === 0 || providerActive < limit) {
    if (limit > 0) providerActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => { providerWaiters.push(resolve); });
}

function releaseProviderSlot() {
  const waiter = providerWaiters.shift();
  if (waiter) {
    // El slot pasa entero al siguiente en la cola (active no cambia).
    waiter();
    return;
  }
  providerActive = Math.max(0, providerActive - 1);
}

export async function resolveStreams(type, rawId, opts = {}) {
  const names = Array.isArray(opts.providers) ? opts.providers : [];
  const deadlineMs = deadlineMsOf(opts);
  const providerMaxMs = providerMaxMsOf(opts);
  const startedAt = Date.now();
  // Etiqueta del primario para trazas/métricas (su site según el ID pedido).
  let primarySite = '';
  try { primarySite = parseTarget(type, rawId).site || ''; } catch { /* etiqueta genérica */ }
  const primaryLabel = primarySite || 'primario';
  // Selección estricta del usuario (config/?providers=): el primario solo
  // corre si su sitio está entre los elegidos; si no, se descarta de
  // verdad (sin selección estricta manda el comportamiento histórico).
  const strictProviders = Array.isArray(opts.strictProviders) ? opts.strictProviders : null;
  const skipPrimary = !!strictProviders && !!primarySite && primarySite !== 'unsupported' &&
    !strictProviders.includes(primarySite);
  if (skipPrimary && Array.isArray(opts.trace)) {
    opts.trace.push(`primario omitido por selección: ${primarySite}`);
  }
  // ¿Algún proveedor fue cortado por pasarse del corte por proveedor? Su
  // resultado se marca parcial (TTL corto de caché) aunque el resto haya
  // terminado dentro del deadline global.
  let cutBySlow = false;
  const isBudgetError = (error) => error?.message === 'provider budget exceeded';
  const noteSlow = (label) => {
    cutBySlow = true;
    if (typeof opts.metrics?.countProviderSlow === 'function') opts.metrics.countProviderSlow(label);
    if (Array.isArray(opts.trace)) opts.trace.push(`proveedor lento descartado: ${label} (>${providerMaxMs} ms)`);
  };
  const breakerThreshold = positiveInt(opts.breakerThreshold, 5);
  const breakerCooldownMs = positiveInt(opts.breakerCooldownMs, 20000);
  const slots = new Array(names.length + 1).fill(null);
  const jobs = [];
  let primaryDone = false;
  const track = (index, promise, hooks = {}) => {
    const job = Promise.resolve(promise).then(
      (value) => {
        slots[index] = Array.isArray(value) ? value : [];
        if (hooks.onSuccess) hooks.onSuccess();
      },
      (error) => {
        slots[index] = [];
        if (hooks.onFailure) hooks.onFailure(error);
      },
    ).then(() => { if (index === 0) primaryDone = true; });
    jobs.push(job);
    return job;
  };
  const primaryPromise = skipPrimary
    ? Promise.resolve([])
    : Promise.resolve().then(() => resolvePrimary(type, rawId, opts));
  // Rendimiento por proveedor (GET /api/metrics): cuántas veces se invocó,
  // cuántos streams aportó y cuántas veces volvió vacío o con error. Es lo
  // que permite ver «este proveedor ya no da nada» sin adivinar.
  const noteYield = (label, info) => {
    if (typeof opts.metrics?.countProvider === 'function') opts.metrics.countProvider(label, info);
  };
  const primaryJob = track(0, providerMaxMs > 0 ? withBudget(primaryPromise, providerMaxMs) : primaryPromise, {
    onSuccess: () => noteYield(primaryLabel, { streams: slots[0]?.length || 0 }),
    onFailure: (error) => {
      if (providerMaxMs > 0 && isBudgetError(error)) noteSlow(primaryLabel);
      noteYield(primaryLabel, { error: true, streams: 0 });
    },
  });
  names.forEach((name, index) => {
    const fn = EXTRA_PROVIDERS[name];
    if (typeof fn !== 'function') return;
    const state = breakerOf(name);
    if (state.retiredUntil > Date.now()) {
      slots[index + 1] = [];
      if (Array.isArray(opts.trace)) opts.trace.push(`retirado: ${name} en enfriamiento (${retirements.get(name)?.motivo || 'sitio caído'})`);
      return;
    }
    if (state.openUntil > Date.now()) {
      slots[index + 1] = [];
      if (Array.isArray(opts.trace)) opts.trace.push(`breaker: ${name} en enfriamiento`);
      return;
    }
    const budget = Math.min(opts.providerBudgetMs || 10000, deadlineMs, providerMaxMs > 0 ? providerMaxMs : Infinity);
    const slotLimit = providerConcurrencyOf(opts);
    const jobStartedAt = Date.now();
    // Cancelación real, no solo el descarte de la carrera: al vencer el
    // presupuesto se aborta la señal del proveedor y sus fetches en vuelo
    // (fetchGuarded/fetchText/fetchJson vía el contexto ALS de http.js, o
    // vía opts.signal si el proveedor la pasa) mueren al instante en vez de
    // seguir consumiendo red y huecos del semáforo en segundo plano.
    const controller = new AbortController();
    const abortTimer = Number.isFinite(budget) ? setTimeout(() => controller.abort(), budget) : null;
    if (abortTimer && typeof abortTimer.unref === 'function') abortTimer.unref();
    // Vigilancia de salud del proveedor con su propio fetch: el primer host
    // que responde es su sitio; si responde duro (403 de WAF, 410/451, 52x) y
    // el proveedor NO entrega nada, se anota un toque y al segundo (o al
    // primero si es 410/451) el proveedor se retira. Se mira «y no entrega»
    // porque hay proveedores cuyo portal da 403 y su API/lector sí sirve:
    // esos siguen aportando y no se tocan.
    const health = { siteHost: '', hard: '' };
    const retiredCooldownMs = retiredCooldownOf(opts);
    const markRetired = (motivo) => {
      if (state.retiredUntil > Date.now()) return;
      state.retiredUntil = Date.now() + retiredCooldownMs;
      state.openUntil = state.retiredUntil;
      state.failures = 0;
      retirements.set(name, { retiredAt: Date.now(), until: state.retiredUntil, motivo });
      if (typeof opts.metrics?.countProviderRetired === 'function') opts.metrics.countProviderRetired(name, motivo);
      if (Array.isArray(opts.trace)) opts.trace.push(`retirado: ${name} — ${motivo} (${Math.round(retiredCooldownMs / 1000)} s)`);
    };
    const baseFetch = opts.fetchImpl || globalThis.fetch;
    const healthFetch = (input, init) => {
      const peticion = Promise.resolve(baseFetch(input, init));
      return peticion.then((res) => {
        try {
          const raw = input && typeof input === 'object' && 'url' in input ? input.url : String(input);
          const url = new URL(raw);
          const host = url.hostname.toLowerCase().replace(/^www\./, '');
          // Cinemeta/Nuvio/TMDB pueden fallar antes de que el proveedor haga
          // su primera petición. No los tomamos como sitio ni como motivo de
          // retiro; el primer host propio sí define la vigilancia.
          if (!health.siteHost && !metadataHealthHost(host)) health.siteHost = host;
          const status = Number(res?.status);
          if (health.siteHost && host === health.siteHost && isHardStatus(status)) {
            health.hard = `HTTP ${status} en ${host}`;
          }
        } catch { /* URL no parseable: no se toca */ }
        return res;
      });
    };
    const scopedOpts = { ...opts, providerBudgetMs: budget, deadlineAt: jobStartedAt + budget, signal: controller.signal, fetchImpl: healthFetch };
    const runExtra = async () => {
      await acquireProviderSlot(slotLimit);
      try {
        if (slotLimit > 0 && Date.now() - jobStartedAt > budget) return [];
        // El presupuesto derivado baja al proveedor: así corta sus propias
        // rondas en vez de seguir pidiendo en segundo plano tras el corte.
        const result = await providerRequestContext.run(
          { signal: controller.signal, deadlineAt: jobStartedAt + budget },
          () => fn(type, rawId, scopedOpts),
        );
        // Si la señal abortó, el resultado es de un proveedor cortado (vacío
        // por aborto o tardío): se trata como el error de presupuesto de
        // siempre para que métricas y breaker lo cuenten igual. La segunda
        // condición cubre al proveedor que devuelve [] justo al vencer su
        // timeout interno (acotado al mismo deadline): llega en el instante
        // del presupuesto, antes de que el timer de aborto haya corrido,
        // pero es un proveedor cortado, no un éxito — sin esto ese [] como
        // "éxito" reiniciaba el contador del breaker y nunca abría.
        if (controller.signal.aborted || Date.now() - jobStartedAt >= budget) {
          throw new Error('provider budget exceeded');
        }
        // El toque de salud se cuenta solo si además el proveedor sale vacío:
        // entrega con el portal bloqueado = sigue vivo para el add-on.
        const entrego = Array.isArray(result) && result.length > 0;
        if (entrego) {
          state.hardStrikes = 0;
        } else if (health.hard) {
          const status = Number((health.hard.match(/\d+/) || [])[0]);
          // Un rechazo por IP (403/407/429/1020) es el estado MÁS común entre
          // los sitios latinos y polacos y el que menos dice del proveedor:
          // pide 3 toques seguidos sin entregar (y STREAM_RETIRE_REFUSALS=0 lo
          // saca de la ecuación). 410/451 retiran al primero; 52x al segundo.
          const refusalsOff = /^(?:0|false|no)$/i.test(String(process.env.STREAM_RETIRE_REFUSALS ?? ''));
          const strikesNeeded = refusalsOff && isRefusalStatus(status) ? 0 : retireStrikesFor(status);
          if (strikesNeeded > 0) {
            state.hardStrikes = (state.hardStrikes || 0) + 1;
            if (state.hardStrikes >= strikesNeeded) markRetired(health.hard);
            else if (Array.isArray(opts.trace)) {
              opts.trace.push(`salud: ${name} ${health.hard} (${state.hardStrikes}/${strikesNeeded}) — no se retira todavía`);
            }
          } else if (Array.isArray(opts.trace)) {
            opts.trace.push(`salud: ${name} ${health.hard} — rechazo por IP, no se retira`);
          }
        }
        return result;
      } finally {
        if (abortTimer) clearTimeout(abortTimer);
        if (slotLimit > 0) releaseProviderSlot();
      }
    };
    track(index + 1, withBudget(runExtra(), budget), {
      onSuccess: () => {
        state.failures = 0;
        state.openUntil = 0;
        noteYield(name, { streams: slots[index + 1]?.length || 0 });
      },
      onFailure: (error) => {
        if (providerMaxMs > 0 && budget === providerMaxMs && isBudgetError(error)) noteSlow(name);
        noteYield(name, { error: true, streams: 0 });
        state.failures += 1;
        if (state.failures >= breakerThreshold) {
          state.failures = 0;
          state.openUntil = Date.now() + breakerCooldownMs;
          if (Array.isArray(opts.trace)) opts.trace.push(`breaker: ${name} abierto ${breakerCooldownMs} ms`);
        }
      },
    });
  });
  let timer;
  const expired = new Promise((resolveExpired) => {
    timer = setTimeout(resolveExpired, deadlineMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  let timedOut = await Promise.race([
    Promise.all(jobs).then(() => false),
    expired.then(() => true),
  ]);
  clearTimeout(timer);
  if (timedOut && !primaryDone && !slots.some((slot) => slot?.length)) {
    let capMs = primaryCapMsOf(opts, deadlineMs);
    if (providerMaxMs > 0) capMs = Math.min(capMs, Math.max(deadlineMs, providerMaxMs));
    const remaining = capMs - deadlineMs;
    if (remaining > 0) {
      let capTimer;
      const capped = new Promise((resolveCapped) => { capTimer = setTimeout(resolveCapped, remaining); });
      await Promise.race([primaryJob, capped]);
      clearTimeout(capTimer);
      if (Array.isArray(opts.trace)) {
        opts.trace.push(primaryDone
          ? `deadline: sin streams a los ${deadlineMs} ms; se esperó al primario (${capMs} ms)`
          : `deadline: respuesta vacía a los ${capMs} ms (primario sin responder)`);
      }
      timedOut = false;
    }
  }
  if (timedOut && Array.isArray(opts.trace)) {
    opts.trace.push(`deadline: respuesta parcial a los ${deadlineMs} ms (proveedores lentos cortados)`);
  }
  // Cada slot sabe de qué proveedor viene: se anota (símbolo no enumerable)
  // antes de aplanar para que la validación pueda agrupar por proveedor y
  // rescatar los que solo fallan desde la IP del servidor.
  const delivered = [];
  slots.forEach((slot, index) => {
    const source = index === 0 ? primaryLabel : names[index - 1];
    for (const stream of slot || []) delivered.push(annotateSource(stream, source));
  });
  return finalizeStreamPipeline(delivered, opts, {
    startedAt,
    deadlineMs,
    truncated: timedOut || cutBySlow,
  });
}
