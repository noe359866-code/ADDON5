// Bajeczki24 (bajeczki24.pl) — catálogo polaco (películas, seriales y dibujos)
// sin buscador en el servidor: la navegación es cliente y el sitio es estático.
//
// Rutas verificadas en su sitemap:
//   · Película: `/filmy/<género>/<slug>/`
//   · Serie:    `/seriale/<slug>/<temporada>/<episodio>/` (dibujos en `/bajki/…`)
// El reproductor de sus fichas es Byse (`Video · Byse`), así que las fuentes
// salen de `extractByse` sobre el enlace que trae la página.
//
// Como no hay búsqueda, el título se casa contra el sitemap (índice en memoria
// con TTL): se generan los slugs posibles del título/año y se busca la ruta
// cuyo último tramo coincide. Con un ID propio (`bajeczki24:<slug>`) o la URL
// de la ficha no hace falta el sitemap.
import { fetchText, USER_AGENT } from './http.js';
import { findByseEmbeds, extractByse } from './byse.js';
import { parsePrefixedId } from './genericids.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { cappedTimeoutMs, dedupeStreams, leftMs, providerDeadlineAt, streamDisplayName, streamOf } from './provider-common.js';

export const BAJECZKI24_DEFAULT_BASE = 'https://bajeczki24.pl';
const DEFAULT_TIMEOUT = 12000;
const MAX_EXTRACTS = 3;
const MAX_PATHS = 80000;
const INDEX_TTL_MS = 6 * 60 * 60_000;
const PAGE_URL = /^https?:\/\/(?:www\.)?bajeczki24\.pl\/.+/i;
const SECTIONS = new Set(['filmy', 'seriale', 'bajki']);

// Índice por proceso y base: el sitemap son decenas de miles de rutas
// (~1,4 MB); se guarda solo el pathname para no repetir la descarga en cada
// título. La caché se usa TAMBIÉN con fetchImpl presente: en el add-on
// resolveStreams inyecta siempre su healthFetch, y condicionar la caché a
// que falte el fetchImpl la dejaba muerta en producción (descarga completa
// por título). Los tests aíslan con resetBajeczki24Index().
const indexCache = new Map();
const indexInflight = new Map();

export function resetBajeczki24Index() {
  indexCache.clear();
  indexInflight.clear();
}

// El índice NO se aborta cuando el proveedor agota su presupuesto: si el
// primer título llega con el proceso frío, la descarga del sitemap (una vez
// cada 6 h) sigue en segundo plano y el resto de peticiones la encuentran
// lista. Sin esto, el corte del proveedor mataba también la descarga y el
// índice no se llenaba nunca.
const idleSignal = () => new AbortController().signal;
const INDEX_TIMEOUT_MS = 25000;

export function bajeczki24Base(opts = {}) {
  return String(opts.bajeczki24Base || process.env.BAJECZKI24_BASE || BAJECZKI24_DEFAULT_BASE).replace(/\/+$/, '');
}

/** Slug del sitio: minúsculas, sin acentos y con guiones. */
export function bajeczki24Slug(value) {
  return normalizeName(value).replace(/ /g, '-');
}

/** Rutas del sitemap (pathnames) con caché en proceso por base. */
export async function bajeczki24Index(opts = {}) {
  const base = bajeczki24Base(opts);
  const hit = indexCache.get(base);
  if (hit && hit.expires > Date.now()) return hit.paths;
  const pending = indexInflight.get(base);
  if (pending) return pending;
  const work = fetchIndex({ ...opts, signal: idleSignal(), deadlineAt: Date.now() + INDEX_TIMEOUT_MS, trace: undefined })
    .then((paths) => {
      if (paths.length) indexCache.set(base, { paths, expires: Date.now() + INDEX_TTL_MS });
      return paths;
    })
    .finally(() => { if (indexInflight.get(base) === work) indexInflight.delete(base); });
  indexInflight.set(base, work);
  return work;
}

function locsOf(xml) {
  return [...String(xml || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) => match[1]);
}

async function fetchIndex(opts) {
  const base = bajeczki24Base(opts);
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_TIMEOUT);
  const timeout = () => cappedTimeoutMs(Math.min(DEFAULT_TIMEOUT, Math.max(500, leftMs(deadlineAt))), deadlineAt);
  const root = await fetchText(`${base}/sitemap-index.xml`, { timeoutMs: timeout(), fetchImpl: opts.fetchImpl, trace: opts.trace });
  const files = root ? locsOf(root.text).filter((loc) => /\.xml$/i.test(loc)).slice(0, 6) : [];
  const paths = [];
  for (const file of files.length ? files : [`${base}/sitemap-0.xml`]) {
    if (leftMs(deadlineAt) < 600 || paths.length >= MAX_PATHS) break;
    const sitemap = await fetchText(file, { timeoutMs: timeout(), fetchImpl: opts.fetchImpl, trace: opts.trace });
    if (!sitemap) continue;
    for (const loc of locsOf(sitemap.text)) {
      let path;
      try { path = new URL(loc).pathname; } catch { continue; }
      if (SECTIONS.has(path.split('/').filter(Boolean)[0] || '')) paths.push(path);
      if (paths.length >= MAX_PATHS) break;
    }
  }
  if (Array.isArray(opts.trace)) opts.trace.push(`bajeczki24: sitemap ${paths.length} rutas`);
  return paths;
}

/** Slugs probables para un título (con y sin año). */
export function bajeczki24Candidates(title, year) {
  const base = bajeczki24Slug(title);
  if (!base) return [];
  const out = new Set([base]);
  if (year) out.add(`${base}-${year}`);
  // «the avengers» → «avengers» (el sitio a veces omite el artículo).
  const withoutArticle = base.replace(/^(?:the|a|an|el|la|los|las)-/, '');
  if (withoutArticle && withoutArticle !== base) {
    out.add(withoutArticle);
    if (year) out.add(`${withoutArticle}-${year}`);
  }
  return [...out];
}

/**
 * Ruta de la ficha para el título pedido, o ''. En series exige la ruta del
 * episodio concreto (`…/<temporada>/<episodio>/`).
 */
export function matchBajeczki24Path(paths, { titles, year, kind, season, episode }) {
  const candidates = new Set();
  for (const title of titles || []) {
    for (const slug of bajeczki24Candidates(title, year)) candidates.add(slug);
  }
  if (!candidates.size) return '';
  const list = Array.isArray(paths) ? paths : [];
  for (const path of list) {
    const parts = path.split('/').filter(Boolean);
    if (parts.length < 2 || !SECTIONS.has(parts[0])) continue;
    const slug = parts[parts.length - 1];
    if (kind === 'series') {
      if (parts.length !== 4) continue; // /seccion/slug/temporada/episodio
      if (Number(parts[2]) !== Number(season ?? 1) || Number(parts[3]) !== Number(episode ?? 1)) continue;
      if (!candidates.has(parts[1])) continue;
      return path;
    }
    // Película: /filmy/<género>/<slug>/ (o /filmy/<slug>/ sin género).
    if (parts[0] !== 'filmy' || parts.length > 3) continue;
    if (!candidates.has(slug)) continue;
    return path;
  }
  return '';
}

// Temporada y episodio pedidos: sufijo `:S:E` del id o, cuando se pega la URL
// de una ficha de serie, los dos últimos tramos de su ruta.
function seasonEpisodeOf(rawId) {
  const value = String(rawId ?? '');
  const match = value.match(/:(\d{1,4}):(\d{1,4})$/)
    || value.match(/^https?:\/\/[^?#]+?\/(\d{1,4})\/(\d{1,4})\/?(?:[?#].*)?$/);
  return { season: match ? Number(match[1]) : 1, episode: match ? Number(match[2]) : 1 };
}

function buildStream(media, kind, season, episode) {
  const format = media.format || 'HLS';
  const stream = streamOf({
    site: 'bajeczki24',
    url: media.url,
    format,
    quality: media.quality || '',
    provider: media.label || '',
    language: 'pl',
    kind,
    season: kind === 'series' ? season : undefined,
    episode: kind === 'series' ? episode : undefined,
  });
  return { ...stream, name: streamDisplayName(['Bajeczki24', format, media.quality || '']) };
}

/** Ruta de la ficha para un ID propio (`bajeczki24:<slug>`), URL o título. */
async function pageUrlFor(kind, rawId, opts) {
  const raw = String(rawId ?? '').trim();
  const base = bajeczki24Base(opts);
  if (PAGE_URL.test(raw)) return raw.split('#')[0];
  const { season, episode } = seasonEpisodeOf(raw);
  // El ID se valida ANTES de descargar el índice: con un ID ajeno (o retirado)
  // el proveedor tiene que devolver [] sin tocar la red.
  const parsed = parsePrefixedId(raw, kind, 'bajeczki24');
  if (!parsed) return '';
  let titles = [];
  let year;
  let info = null;
  if (parsed.slug) {
    titles = [parsed.slug.replace(/-/g, ' ')];
  } else {
    info = parsed.imdbId
      ? await getTitleInfo(parsed.imdbId, kind, opts)
      : await getTitleInfoByTmdb(parsed.tmdbId, kind, opts);
    titles = info ? info.names.filter(Boolean) : [];
    year = info?.year;
  }
  if (!titles.length) return '';
  const paths = await bajeczki24Index(opts);
  let path = matchBajeczki24Path(paths, { titles, year, kind, season, episode });
  // Los slugs del sitemap están en polaco («kevin-sam-w-domu») y Cinemeta
  // solo da el título internacional: sin casar el slug inglés se
  // reintenta generando los candidatos desde el título polaco de
  // TMDB/Nuvio (titleLanguage pl-PL), sobre el mismo índice ya bajado.
  if (!path && info) {
    const localized = await withLocalizedTitleInfo(info, kind, {
      ...opts,
      titleLanguage: 'pl-PL',
    }).catch(() => null);
    if (localized && localized !== info) {
      path = matchBajeczki24Path(paths, {
        titles: localized.names,
        year: localized.year || year,
        kind,
        season,
        episode,
      });
    }
  }
  return path ? `${base}${path}` : '';
}

/** Resuelve un título, un ID propio (`bajeczki24:<slug>`) o la URL de la ficha. */
export async function resolveBajeczki24(type, rawId, opts = {}) {
  const kind = type === 'series' ? 'series' : 'movie';
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_TIMEOUT);
  const remaining = () => cappedTimeoutMs(Math.min(DEFAULT_TIMEOUT, Math.max(400, leftMs(deadlineAt))), deadlineAt);
  const trace = opts.trace;
  const { season, episode } = seasonEpisodeOf(rawId);
  const pageUrl = await pageUrlFor(kind, rawId, opts);
  if (!pageUrl) {
    if (Array.isArray(trace)) trace.push('bajeczki24: sin ficha para ese título');
    return [];
  }
  if (Array.isArray(trace)) trace.push(`bajeczki24: ficha ${pageUrl}`);
  const page = await fetchText(pageUrl, { headers: { 'User-Agent': USER_AGENT }, timeoutMs: remaining(), fetchImpl: opts.fetchImpl, trace });
  if (!page) return [];
  const embeds = findByseEmbeds(page.text, pageUrl).slice(0, MAX_EXTRACTS);
  if (!embeds.length) {
    if (Array.isArray(trace)) trace.push('bajeczki24: la ficha no trae ningún Byse');
    return [];
  }
  const streams = [];
  for (const embed of embeds) {
    if (leftMs(deadlineAt) < 800) break;
    const sources = await extractByse(embed, pageUrl, { ...opts, deadlineAt });
    for (const source of sources) streams.push(buildStream(source, kind, season, episode));
  }
  return dedupeStreams(streams);
}
