// DramaHQ — resolución nativa por scraping de la página de reproducción.
//
// El HTML de /watch/… trae el reproductor con las URLs directas de medios
// (m3u8/mp4) tal cual; el buscador (?q=) y los slugs se usan para mapear un
// ID IMDb → slug del sitio cuando Stremio no envía la URL de DramaHQ.
import { cappedTimeoutMs, fetchPage, knownHeightLabel, leftMs, mediaFormat, providerDeadlineAt, streamDisplayName } from './provider-common.js';
import { titleFor } from './tmdbmap.js';
import { parseGenericId, parsePrefixedId } from './genericids.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const SITE_URL = /^https?:\/\/(?:www\.)?dramahq\.tv\/(?:watch\/)?(drama|movie|anime)\/([a-z0-9-]+)(?:\/season-(\d+)\/episode-(\d+))?/i;
// DASH (.mpd) se admite en DramaHQ: su CDN firma los enlaces con st/exp (caducan);
// la validación comprueba que el MPD sea real antes de entregarlo.
const MEDIA_RE = /https?:\/\/[^"'\\\s<>]+?\.(?:m3u8|mp4|mpd)(?:\?[^"'\\\s<>]*)?/gi;

export function dramaHQBase(opts = {}) {
  return String(opts.dramahqBase || process.env.DRAMAHQ_BASE || 'https://dramahq.tv').replace(/\/+$/, '');
}

/** URL de DramaHQ → { kind, slug, season, episode }. */
export function parseDramaHQUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  if (!match) return null;
  return {
    kind: match[1].toLowerCase(),
    slug: match[2],
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

/** Título → slug del sitio: "O.M: Operation Mole" → "o-m-operation-mole". */
export function slugify(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function pageHeaders(base) {
  return { 'User-Agent': UA, Referer: `${base}/` };
}

/** Busca el slug del título en el buscador del sitio y verifica el detalle. */
async function findTarget(type, name, opts) {
  const base = dramaHQBase(opts);
  const headers = pageHeaders(base);
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const wanted = type === 'series' ? ['drama', 'anime'] : ['movie'];
  const search = await fetchPage(`${base}/search?q=${encodeURIComponent(name)}`, {
    headers,
    timeoutMs: cappedTimeoutMs(opts.dramahqTimeoutMs || 8000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  const links = [];
  for (const match of search.matchAll(/href="\/(drama|anime|movie)\/([a-z0-9-]+)"/g)) {
    links.push({ kind: match[1].toLowerCase(), slug: match[2] });
  }
  const found = links.find((link) => wanted.includes(link.kind));
  if (found) return found;

  // Respaldo: slug derivado del título, verificado contra la página de detalle.
  const slug = slugify(name);
  if (!slug) return null;
  const paths = type === 'series' ? ['drama', 'anime'] : ['movie'];
  for (const kind of paths) {
    if (leftMs(deadlineAt) <= 0) break;
    const detail = await fetchPage(`${base}/${kind}/${slug}`, {
      headers,
      timeoutMs: cappedTimeoutMs(opts.dramahqTimeoutMs || 8000, deadlineAt),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    if (detail.length > 500 && detail.includes('/watch/')) return { kind, slug };
  }
  return null;
}

function watchUrl(base, target, type, season, episode) {
  if (type === 'series') {
    const taxonomy = target.kind === 'anime' ? 'anime' : 'drama';
    return `${base}/watch/${taxonomy}/${target.slug}/season-${season ?? 1}/episode-${episode ?? 1}`;
  }
  return `${base}/watch/movie/${target.slug}`;
}

/** Extrae URLs de medios del HTML (des-escapando `\/` de los JSON embebidos). */
export function extractMediaUrls(html) {
  const text = String(html || '').replace(/\\\//g, '/');
  const urls = [];
  for (const match of text.matchAll(MEDIA_RE)) {
    // En atributos HTML la query llega con &amp;; sin decodificarla la firma no cuadra.
    const url = match[0].replace(/&amp;/gi, '&');
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

function qualityFrom(url) {
  const match = String(url).match(/\/(\d{3,4})p?(?:\/|\.)/);
  return match ? knownHeightLabel(match[1]) : '';
}

function streamsFromWatchPage(html, watch, type, season, episode) {
  const prefix = type === 'series'
    ? `S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : 'Película';
  const seen = new Set();
  const streams = [];
  for (const url of extractMediaUrls(html)) {
    const media = mediaFormat(url);
    if (!media || seen.has(media.url)) continue;
    seen.add(media.url);
    const quality = qualityFrom(media.url);
    const fmt = media.format;
    streams.push({
      name: streamDisplayName(['DramaHQ', quality || fmt]),
      title: streamDisplayName([prefix, quality || fmt]),
      url: media.url,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: { request: { Referer: watch, 'User-Agent': UA } },
      },
      subtitles: [],
    });
  }
  return streams;
}

/**
 * Resuelve streams de dramahq.tv. IDs admitidos: la URL del sitio (con
 * episodio si se conoce), el esquema propio dramahq:<slug> (con sufijo
 * :temporada:episodio en series), o tt…/tmdb:… con título vía Cinemeta.
 */
export async function resolveDramaHQ(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const base = dramaHQBase(opts);
  const kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;
  let watch;

  const site = parseDramaHQUrl(rawId);
  let target = null;
  if (site) {
    target = { kind: site.kind, slug: site.slug };
    season = site.season;
    episode = site.episode;
    watch = watchUrl(base, target, kind, season, episode);
  } else {
    // Esquema propio dramahq:admite su slug directo (dramahq/<kind>/<slug>
    // de la URL o dramahq:<slug>[:s:e]) además de los IDs genéricos; el
    // manifiesto anuncia el prefijo `dramahq:` y antes ningún parser lo
    // aceptaba (muerto seguro). Un slug pelado sin prefijo sigue siendo
    // del primario GnulaHD, no de aquí.
    const prefixed = parsePrefixedId(rawId, type, 'dramahq');
    if (prefixed?.slug && /^[a-z0-9][a-z0-9-]*$/i.test(prefixed.slug)) {
      target = { kind: kind === 'series' ? 'drama' : 'movie', slug: prefixed.slug };
      season = prefixed.season ?? (kind === 'series' ? 1 : undefined);
      episode = prefixed.episode ?? (kind === 'series' ? 1 : undefined);
      watch = watchUrl(base, target, kind, season, episode);
    } else {
      const generic = prefixed?.imdbId || prefixed?.tmdbId ? prefixed : parseGenericId(rawId, type);
      if (!generic) return [];
      season = generic.season ?? (kind === 'series' ? 1 : undefined);
      episode = generic.episode ?? (kind === 'series' ? 1 : undefined);
      let name = '';
      if (generic.imdbId) name = await titleFor(kind, generic.imdbId, scoped);
      if (!name) return []; // sin título no hay slug: DramaHQ no indexa por TMDb
      target = await findTarget(kind, name, scoped);
      if (!target) return [];
      watch = watchUrl(base, target, kind, season, episode);
    }
  }

  if (leftMs(deadlineAt) <= 0) return [];
  const html = await fetchPage(watch, {
    headers: pageHeaders(base),
    timeoutMs: cappedTimeoutMs(opts.dramahqTimeoutMs || 8000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return streamsFromWatchPage(html, watch, kind, season, episode);
}
