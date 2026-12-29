// NetMirror (net79.cc / net27.cc y los clásicos netmirror.ltd / .film) —
// puente TMDb del reproductor.
//
// NetMirror no tiene catálogo por IMDb ni por slug público: su reproductor
// pide el título a su propia API por TMDb y recibe los MP4/HLS directos.
// Este adaptador repite ese protocolo, sin navegador:
//
//   1. GET {sitio}/watch-tmdb/{tmdb}?type=movie|tv
//      → HTML del reproductor con el token efímero `data-et`.
//   2. GET {sitio}/api/embed-tmdb/{tmdb}[?type=tv&se=&ep=][&et=<token>]
//      → JSON { ok, streams: [{ url, resolution }], captions: [...], mp4 }.
//   3. Se entregan únicamente los medios directos (MP4/HLS/…): nunca una
//      página, un embed ni un enlace de reproductor.
//
// La familia rota de dominios: hoy mandan los espejos netNN.cc, que
// contestan sin token; los .ltd/.film clásicos piden el `et` de la ficha.
// Si uno no contesta, se prueba el siguiente. El CDN firmado exige Referer —el del propio
// sitio para sus rutas `/api/proxy/…`, el de su reproductor público
// (`videodownloader.site`) para los enlaces externos—, así que cada stream
// sale con `proxyHeaders` y `notWebReady` cuando toca.
//
// Es un proveedor opt-in (CONDITIONAL_PROVIDERS): no entra en el fan-out por
// defecto y el usuario lo activa con `providers=netmirror` o desde el
// selector. `NETMIRROR_BASE`/`NETMIRROR_HOSTS` permiten añadir espejos
// nuevos sin tocar el código (los dominios de esta familia rotan).
import { cinemetaMeta } from './tmdbmap.js';
import {
  cappedTimeoutMs, fetchJson, fetchPage, heightLabel, knownHeightLabel, leftMs,
  mediaFormat, pathFormat, providerDeadlineAt, publicUrl, qualityOf, streamDisplayName,
  streamOf, subtitleList,
} from './provider-common.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const MAX_HOSTS = 4;
const MAX_STREAMS = 8;
const MAX_SUBTITLES = 16;

/** Espejos en orden de intento: primero los alcanzables con flujo de token (.ltd/.film) y detrás los netNN.cc directos. */
export const NETMIRROR_DEFAULT_HOSTS = ['https://netmirror.ltd', 'https://netmirror.film', 'https://net79.cc', 'https://net27.cc'];
/** Referer que su reproductor manda a los enlaces firmados externos. */
export const NETMIRROR_DEFAULT_REFERER = 'https://videodownloader.site/';

const SITE_HOST = /^(?:(?:www\.)?netmirror\.(?:ltd|film)|net\d+\.cc)$/i;
const SITE_URL = /^https?:\/\/(?:(?:www\.)?netmirror\.(?:ltd|film)|net\d+\.cc)\/(?:watch-tmdb|api\/embed-tmdb|embed)\/(\d{1,10})(?:[/?#]|$)/i;

function cleanHost(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const url = publicUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  return url ? url.origin.replace(/\/+$/, '') : '';
}

/**
 * Espejos a probar: `NETMIRROR_HOSTS` (lista separada por comas) o
 * `NETMIRROR_BASE` mandan sobre los dos dominios por defecto.
 */
export function netmirrorHosts(opts = {}) {
  const raw = opts.netmirrorHosts ?? opts.netmirrorBase ?? process.env.NETMIRROR_HOSTS ?? process.env.NETMIRROR_BASE ?? '';
  const list = (Array.isArray(raw) ? raw.join(',') : String(raw))
    .split(',')
    .map((value) => cleanHost(value))
    .filter(Boolean);
  const hosts = (list.length ? list : NETMIRROR_DEFAULT_HOSTS)
    .map((value) => cleanHost(value))
    .filter(Boolean);
  return [...new Set(hosts)].slice(0, MAX_HOSTS);
}

/** Apagado explícito del proveedor (por defecto está disponible como opt-in). */
export function netmirrorEnabled(opts = {}) {
  if (opts.netmirrorEnabled === false) return false;
  const value = String(process.env.NETMIRROR_DISABLED ?? '').toLowerCase();
  return !(value === '1' || value === 'true' || value === 'yes');
}

export function netmirrorReferer(opts = {}) {
  const raw = String(opts.netmirrorReferer || process.env.NETMIRROR_STREAM_REFERER || NETMIRROR_DEFAULT_REFERER).trim();
  const url = publicUrl(raw);
  return url ? url.href : NETMIRROR_DEFAULT_REFERER;
}

function kindOf(type) {
  return type === 'series' ? 'series' : 'movie';
}

function positiveInt(value) {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 4096 ? n : undefined;
}

/**
 * URL del sitio (`https://netmirror.ltd/watch-tmdb/550?type=tv&se=1&ep=2`,
 * `/api/embed-tmdb/550`…) → target. Acepta IMDb dentro del query.
 */
export function parseNetmirrorUrl(raw, type) {
  const value = String(raw ?? '').trim();
  if (!SITE_URL.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const match = url.pathname.match(/^\/(?:watch-tmdb|api\/embed-tmdb|embed)\/(\d{1,10})\/?$/i);
  if (!match) return null;
  const declared = url.searchParams.get('type') || '';
  const kind = /^(?:tv|series|show)$/i.test(declared)
    ? 'series'
    : /^(?:movie|film)$/i.test(declared) ? 'movie' : kindOf(type);
  if (kind !== kindOf(type)) return null;
  const season = positiveInt(url.searchParams.get('se') ?? url.searchParams.get('s') ?? url.searchParams.get('season'));
  const episode = positiveInt(url.searchParams.get('ep') ?? url.searchParams.get('e') ?? url.searchParams.get('episode'));
  if (kind === 'series' && (season == null || episode == null)) return null;
  if (kind === 'movie' && (season != null || episode != null)) return null;
  return { tmdbId: match[1], kind, season, episode };
}

/**
 * ID de Stremio → target. Acepta `netmirror:550`, `netmirror:movie:550`,
 * `netmirror:tv:550:1:2`, `netmirror:tt0137523`, los IDs genéricos de Stremio
 * (`tmdb:550`, `tt0137523` con `:temporada:episodio`) y las URLs del sitio.
 * Los slugs propios no existen en este proveedor: null.
 */
export function parseNetmirrorTarget(rawId, type) {
  const kind = kindOf(type);
  let value = String(rawId ?? '').trim();
  if (!value) return null;
  if (/^netmirror:/i.test(value) || SITE_URL.test(value)) {
    const fromUrl = parseNetmirrorUrl(value, type);
    if (fromUrl) return fromUrl;
  }
  value = value.replace(/^netmirror:/i, '');
  if (!value) return null;
  let season;
  let episode;
  const withEpisode = value.match(/^(.*):(\d{1,4}):(\d{1,4})$/);
  if (withEpisode) {
    value = withEpisode[1];
    season = Number(withEpisode[2]);
    episode = Number(withEpisode[3]);
  }
  // `netmirror:movie:550`, `netmirror:tv:550:1:2`, `netmirror:tmdb:550`.
  // Un tipo explícito que no coincide con el del ID de Stremio no se resuelve.
  const kindToken = value.match(/^(movie|tv|series|show|film|tmdb):([\s\S]*)$/i);
  if (kindToken) {
    const token = kindToken[1].toLowerCase();
    if (token !== 'tmdb') {
      const declaredKind = /^(?:tv|series|show)$/.test(token) ? 'series' : 'movie';
      if (declaredKind !== kind) return null;
    }
    value = kindToken[2];
  }
  const imdb = value.match(/^tt(\d{6,12})$/i);
  if (imdb) {
    if (kind === 'movie' && (season != null || episode != null)) return null;
    return { imdbId: `tt${imdb[1]}`, kind, season, episode };
  }
  if (/^\d{1,10}$/.test(value)) {
    if (kind === 'series' && (season == null || episode == null)) return null;
    if (kind === 'movie' && (season != null || episode != null)) return null;
    return { tmdbId: value, kind, season, episode };
  }
  return null;
}

/** Ficha pública del reproductor; de ahí sale el token `data-et`. */
export function netmirrorWatchUrl(base, target) {
  const params = new URLSearchParams();
  params.set('type', target.kind === 'series' ? 'tv' : 'movie');
  if (target.kind === 'series') {
    params.set('se', String(target.season ?? 1));
    params.set('ep', String(target.episode ?? 1));
  }
  return `${base}/watch-tmdb/${target.tmdbId}?${params.toString()}`;
}

/** Endpoint JSON del reproductor. */
export function netmirrorEmbedUrl(base, target, token = '') {
  const params = new URLSearchParams();
  params.set('type', target.kind === 'series' ? 'tv' : 'movie');
  if (target.kind === 'series') {
    params.set('se', String(target.season ?? 1));
    params.set('ep', String(target.episode ?? 1));
  }
  if (token) params.set('et', token);
  return `${base}/api/embed-tmdb/${target.tmdbId}?${params.toString()}`;
}

/** Token efímero del reproductor (`data-et="…"`), '' si no está. */
export function netmirrorToken(html) {
  const text = String(html || '');
  const attribute = text.match(/data-et\s*=\s*["']([^"'\s<>]{4,400})["']/i);
  if (attribute) return attribute[1];
  const json = text.match(/"et"\s*:\s*"([^"\s<>]{4,400})"/i);
  return json ? json[1] : '';
}

function candidateEntries(payload) {
  const out = [];
  const push = (value, extra = {}) => {
    if (typeof value === 'string') {
      if (value.trim()) out.push({ url: value.trim(), ...extra });
      return;
    }
    if (!value || typeof value !== 'object') return;
    const url = value.url || value.file || value.src || value.link || value.playUrl || '';
    if (typeof url !== 'string' || !url.trim()) return;
    out.push({
      url: url.trim(),
      resolution: value.resolution ?? value.height ?? extra.resolution,
      quality: value.quality ?? value.label ?? extra.quality,
      language: value.language ?? value.lang ?? value.audio ?? extra.language,
      type: value.type ?? extra.type,
    });
  };
  const streams = payload?.streams;
  if (Array.isArray(streams)) for (const entry of streams) push(entry);
  else if (streams && typeof streams === 'object') for (const entry of Object.values(streams)) push(entry);
  if (Array.isArray(payload?.sources)) for (const entry of payload.sources) push(entry);
  if (payload?.mp4) push(payload.mp4);
  if (payload?.hls) push(payload.hls, { type: 'hls' });
  return out;
}

/** Formato con evidencia; los proxies del sitio lo llevan en `?url=`. */
function formatOfCandidate(url, declared) {
  const direct = mediaFormat(url.href, declared);
  if (direct) return direct.format;
  const byPath = pathFormat(url.href);
  if (byPath) return byPath;
  for (const key of ['url', 'u', 'src', 'file']) {
    const inner = url.searchParams.get(key);
    if (!inner || !/^https?:\/\//i.test(inner)) continue;
    const nested = mediaFormat(inner);
    if (nested) return nested.format;
  }
  return '';
}

function isMirrorHost(host) {
  return SITE_HOST.test(String(host || ''));
}

/**
 * Respuesta de la API → streams entregables. Público para las pruebas: solo
 * devuelve medios directos con formato evidenciado, sin duplicados.
 */
export function netmirrorStreams(payload, context = {}) {
  const base = String(context.base || '').replace(/\/+$/, '');
  const referer = context.referer || NETMIRROR_DEFAULT_REFERER;
  const target = context.target || { kind: 'movie' };
  const subtitles = subtitleList(payload?.captions || payload?.subtitles || [], 'netmirror', base, MAX_SUBTITLES);
  const seen = new Set();
  const out = [];
  for (const entry of candidateEntries(payload)) {
    if (out.length >= MAX_STREAMS) break;
    const url = publicUrl(entry.url, base);
    if (!url || seen.has(url.href)) continue;
    const format = formatOfCandidate(url, entry.type || entry.quality || '');
    // Sin evidencia de formato no se entrega: sería una página del sitio o
    // un enlace de reproductor, justo lo que la aduana del add-on prohíbe.
    if (!format) {
      if (Array.isArray(context.trace)) context.trace.push(`netmirror: enlace sin formato descartado (${url.hostname})`);
      continue;
    }
    seen.add(url.href);
    const quality = heightLabel(entry.resolution) || knownHeightLabel(entry.quality) || qualityOf(entry.quality) || qualityOf(url.href);
    const stream = streamOf({
      site: 'netmirror',
      url: url.href,
      format,
      quality,
      title: streamDisplayName([
        'NetMirror',
        format,
        quality,
        target.kind === 'series' && target.season != null && target.episode != null
          ? `S${String(target.season).padStart(2, '0')}E${String(target.episode).padStart(2, '0')}`
          : '',
      ]),
      headers: {
        'User-Agent': UA,
        // Su proxy vive en el propio espejo; los enlaces firmados del CDN
        // esperan el Referer del reproductor público.
        Referer: isMirrorHost(url.hostname) ? `${url.origin}/` : referer,
      },
      subtitles,
      kind: target.kind,
      season: target.season,
      episode: target.episode,
      language: entry.language,
    });
    stream.name = streamDisplayName(['NetMirror', format, quality]);
    out.push(stream);
  }
  return out;
}

async function resolveOnHost(base, target, opts, deadlineAt) {
  const timeoutMs = () => cappedTimeoutMs(opts.netmirrorTimeoutMs || 4000, deadlineAt);
  if (leftMs(deadlineAt) <= 200) return [];
  const headers = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Referer: `${base}/` };
  const request = (extra = {}) => ({
    headers: { ...headers, ...extra },
    timeoutMs: timeoutMs(),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  const attempt = async (token) => {
    const payload = await fetchJson(netmirrorEmbedUrl(base, target, token), request());
    if (!payload || typeof payload !== 'object') {
      if (Array.isArray(opts.trace)) opts.trace.push(`netmirror: ${base} sin JSON del título`);
      return [];
    }
    if (payload.ok === false || (payload.code != null && Number(payload.code) !== 0 && Number(payload.code) !== 200)) {
      if (Array.isArray(opts.trace)) opts.trace.push(`netmirror: ${base} respondió ${payload.code ?? 'error'}`);
      return [];
    }
    // La API declara la temporada/episodio servidos: si no son los pedidos,
    // esas fuentes no son de este episodio.
    if (target.kind === 'series') {
      const servedSeason = Number(payload.currentSeason);
      const servedEpisode = Number(payload.currentEpisode);
      if ((Number.isInteger(servedSeason) && servedSeason !== Number(target.season))
        || (Number.isInteger(servedEpisode) && servedEpisode !== Number(target.episode))) {
        if (Array.isArray(opts.trace)) opts.trace.push(`netmirror: ${base} sirvió S${payload.currentSeason}E${payload.currentEpisode}, no S${target.season}E${target.episode}`);
        return [];
      }
    }
    return netmirrorStreams(payload, { base, target, referer: netmirrorReferer(opts), trace: opts.trace });
  };

  // 1) Llamada directa sin token: así contestan hoy los espejos netNN.cc.
  let streams = await attempt('');
  if (streams.length || leftMs(deadlineAt) <= 400) return streams;
  // 2) Ficha del reproductor → token `et` → reintento (espejos clásicos).
  const html = await fetchPage(netmirrorWatchUrl(base, target), request());
  const token = netmirrorToken(html);
  if (!token) {
    if (Array.isArray(opts.trace)) opts.trace.push(`netmirror: ${base} sin token de reproductor`);
    return streams;
  }
  return attempt(token);
}

/**
 * Resuelve el título en los espejos de NetMirror. Sin directo utilizable en
 * ninguno devuelve [] (nunca un embed ni un enlace de reproductor).
 */
export async function resolveNetmirror(type, rawId, opts = {}) {
  if (!netmirrorEnabled(opts)) return [];
  const target = parseNetmirrorTarget(rawId, type);
  if (!target) return [];
  const deadlineAt = providerDeadlineAt(opts, opts.netmirrorTimeoutMs ? opts.netmirrorTimeoutMs * 2 : 8000);
  const kind = target.kind;
  let tmdbId = target.tmdbId || '';
  if (!tmdbId && target.imdbId) {
    if (leftMs(deadlineAt) <= 200) return [];
    const meta = await cinemetaMeta(kind, target.imdbId, opts);
    tmdbId = meta?.tmdbId || '';
    // Sin TMDb no hay puente: el sitio no busca por IMDb.
    if (!tmdbId) {
      if (Array.isArray(opts.trace)) opts.trace.push('netmirror: IMDb sin equivalencia TMDb');
      return [];
    }
  }
  if (!tmdbId) return [];
  const scoped = { ...target, tmdbId };
  const hosts = netmirrorHosts(opts);
  const seen = new Set();
  const out = [];
  let answeredFrom = '';
  for (const base of hosts) {
    if (leftMs(deadlineAt) <= 200) break;
    const streams = await resolveOnHost(base, scoped, opts, deadlineAt);
    if (streams.length) answeredFrom = base.replace(/^https?:\/\//, '');
    for (const stream of streams) {
      if (!stream?.url || seen.has(stream.url)) continue;
      seen.add(stream.url);
      out.push(stream);
    }
    // Un espejo con resultados es suficiente: el siguiente solo cubre el fallo.
    if (out.length) break;
  }
  if (Array.isArray(opts.trace)) {
    opts.trace.push(out.length
      ? `netmirror: ${out.length} directos de ${answeredFrom || hosts[0] || 'netmirror'}`
      : 'netmirror: sin directos');
  }
  return out;
}
