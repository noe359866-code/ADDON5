// Kimera (kimeraweb.com) — sitio latino con reproductor propio, reconstruido
// desde su app (dex). Cadena:
//   1. ficha `/movies|series/<slug>-<id>` → `<script data-element="title-data">`
//      y `/api/titles/<id>/content?sort=asc&page=` (temporadas + episodios).
//   2. watch `/series/<slug>-<id>/watch/<epId>/season-S/episode-E` (serie) o
//      `/movies/<slug>-<id>/watch` (película) → `<script id="content-data">`.
//   3. `item.playback_categories[].playback_options[]` filtradas como el dex
//      (`active && ready && !failed`).
//   4. `hls_storage`: `GET /api/content/video/<videoId>/key` → {s,t};
//      clave = deobfuscateKey(t, videoId); el master y los segmentos pasan por
//      nuestro proxy propio (src/kimera-hls.js), que sintetiza el master con
//      las pistas de audio y descifra los segmentos IGCF1/IGCF2.
// `url`/`iframe` con `.m3u8`/`.mp4` directo se entregan tal cual; los embeds
// pasan por extractHostStream. `storage` solo si ya es un medio reconocible.
// Sin directos no se entrega nada (el resolver descarta los externalUrl).
import { extractHostStream } from './hostextract.js';
import { parsePrefixedId } from './genericids.js';
import { titleSearchVariants } from './latino-common.js';
import {
  cappedTimeoutMs, fetchJson, fetchPage, formatOf, leftMs, plain, providerDeadlineAt, publicUrl,
  streamDisplayName, streamOf, subtitleList,
} from './provider-common.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { deobfuscateKimeraKey, kimeraMasterSource } from './kimera-hls.js';

export const KIMERA_BASE = 'https://kimeraweb.com';
const MAX_SEARCHES = 4;
const MAX_OPTIONS = 24;
const MAX_STREAMS = 12;
const STOPWORDS = new Set(['the', 'a', 'an', 'de', 'del', 'la', 'las', 'los', 'el', 'un', 'una', 'y', 'e']);
const DIRECT_FORMATS = new Set(['HLS', 'MP4', 'M4V', 'MKV', 'WEBM', 'MOV', 'AVI', 'MPEG']);

export function kimeraBase(opts = {}) {
  return String(opts.kimeraBase || process.env.KIMERA_BASE || KIMERA_BASE).replace(/\/+$/, '');
}

// La app manda {Referer: mainUrl + "/"} en todas sus peticiones (getHeaders).
function siteHeaders(base) {
  return { Referer: `${base}/` };
}

// jsonScript(html, needle): indexOf(needle) → siguiente '>' → '</script>' → trim.
function jsonScript(html, needle) {
  const source = String(html || '');
  const at = source.indexOf(needle);
  if (at < 0) return '';
  const open = source.indexOf('>', at + needle.length);
  if (open < 0) return '';
  const close = source.indexOf('</script>', open + 1);
  if (close < 0) return '';
  return source.slice(open + 1, close).trim();
}

function parseScriptJson(html, needle) {
  const text = jsonScript(html, needle);
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * Enlace propio de Kimera → { id, kind, slug, watchId?, season?, episode?, url }.
 *   /movies/<slug>-<id>[/watch]   /series/<slug>-<id>[/watch/<epId>/season-S/episode-E]
 *   /watch/<id>[[/season-S]/episode-E] (enlace suelto del reproductor)
 */
export function parseKimeraUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const withScheme = /^(?:www\.)?kimeraweb\.com(?:[/?#]|$)/i.test(raw) ? `https://${raw}` : raw;
  if (!/^https?:\/\//i.test(withScheme)) return null;
  let url;
  try { url = new URL(withScheme); } catch { return null; }
  if (url.hostname.toLowerCase().replace(/^www\./, '') !== 'kimeraweb.com') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const section = (segments[0] || '').toLowerCase();
  const seasonMatch = url.pathname.match(/season-(\d{1,4})/i);
  const episodeMatch = url.pathname.match(/episode-(\d{1,4})/i);
  const season = seasonMatch ? Number(seasonMatch[1]) : undefined;
  const episode = episodeMatch ? Number(episodeMatch[1]) : undefined;
  const watchAt = segments.findIndex((part) => part.toLowerCase() === 'watch');
  if (section === 'movies' || section === 'movie' || section === 'series' || section === 'serie') {
    const id = String(segments[1] || '').match(/-(\d{1,10})$/)?.[1] || '';
    if (!id) return null;
    const kind = section === 'series' || section === 'serie' ? 'series' : 'movie';
    const watchId = watchAt > 0 && /^\d{1,12}$/.test(segments[watchAt + 1] || '') ? segments[watchAt + 1] : '';
    return {
      id,
      kind,
      slug: segments[1].replace(/-\d+$/, ''),
      watchId,
      season,
      episode,
      url: url.href,
    };
  }
  if (section === 'watch') {
    const watchId = segments.slice(1).find((part) => /^\d{1,12}$/.test(part)) || '';
    if (!watchId) return null;
    return { id: '', kind: season != null || episode != null ? 'series' : 'movie', slug: '', watchId, season, episode, url: url.href };
  }
  return null;
}

// typeOf del dex: movie→Movie; anime/donghua/drama son series para Stremio.
function siteKind(value) {
  const text = String(value || '').toLowerCase();
  if (text === 'movie' || text === 'pelicula' || text === 'película') return 'movie';
  return 'series';
}

// Slug de Kimera → título legible. No se usa titleFromSlug de latino-common:
// ese quita un sufijo aleatorio de 6 caracteres (`-potter`, `-prueba`) que en
// estos slugs forma parte del título (`harry-potter-1913` → `harry potter`).
function slugTitle(value) {
  const raw = String(value || '').split('/').filter(Boolean).pop() || '';
  const withoutId = raw.replace(/-\d{1,10}$/, '');
  const title = withoutId.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Solo un año plausible cuenta como año (el id final no es un año).
  const year = raw.match(/-(19|20)(\d{2})$/)?.[0]?.slice(1) || '';
  return { name: title, year };
}

function titleTokens(value) {
  const clean = normalizeName(String(value || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, ''));
  return new Set(clean.split(' ').filter((word) => word && !STOPWORDS.has(word) && !/^(?:19|20)\d{2}$/.test(word)));
}

function sameTitle(candidate, reference) {
  const a = titleTokens(candidate);
  const b = titleTokens(reference);
  if (!a.size || !b.size || a.size !== b.size) return false;
  return [...a].every((word) => b.has(word));
}

function entryYear(item) {
  return String(item?.release_date || item?.year || '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
}

function catalogItems(payload) {
  const items = payload?.items || payload?.data?.items || [];
  return (Array.isArray(items) ? items : []).filter((item) => item && item.title_url);
}

function entryMatches(item, info, kind, query = '') {
  if (siteKind(item?.type) !== kind) return false;
  const year = entryYear(item);
  if (info?.year && year && String(info.year) !== year) return false;
  const candidates = [item?.name, slugTitle(item?.title_url).name].filter(Boolean);
  const references = [...new Set([...(info?.names || []), query].filter(Boolean))];
  return candidates.some((candidate) => references.some((reference) => sameTitle(candidate, reference)));
}

async function catalogPage(query, base, scoped) {
  const page = await fetchPage(`${base}/catalog?${new URLSearchParams({ q: query })}`, {
    headers: siteHeaders(base),
    timeoutMs: cappedTimeoutMs(scoped.kimeraTimeoutMs || 7000, scoped.deadlineAt),
    fetchImpl: scoped.fetchImpl,
    signal: scoped.signal,
    trace: scoped.trace,
  });
  if (!page) return [];
  return catalogItems(parseScriptJson(page, 'id="catalog-initial-data"'));
}

async function findTitle(info, kind, scoped) {
  const base = kimeraBase(scoped);
  const names = titleSearchVariants([...(info?.names || [])]).slice(0, MAX_SEARCHES);
  for (const query of names) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const entries = (await catalogPage(query, base, scoped)).filter((item) => siteKind(item.type) === kind);
    const match = entries.find((item) => entryMatches(item, info, kind, query));
    if (match) return match;
  }
  return null;
}

function seasonNumber(season, index) {
  const fromNumber = Math.trunc(Number(season?.number));
  if (Number.isFinite(fromNumber) && fromNumber > 0) return fromNumber;
  const fromTag = String(season?.short_tag || '').match(/(\d{1,4})/)?.[1];
  if (fromTag) return Number(fromTag);
  return index + 1;
}

function episodeNumber(item) {
  const fromNumber = Math.trunc(Number(item?.number));
  if (Number.isFinite(fromNumber) && fromNumber > 0) return fromNumber;
  const fromTag = String(item?.season_tag || item?.short_tag || '').match(/(\d{1,4})/)?.[1];
  return fromTag ? Number(fromTag) : 0;
}

/**
 * Temporadas de /api/titles/<id>/content, página a página (como fetchSeasons
 * del dex): `has_next` y, por temporada, `pagination.next_page` con
 * `season_id`. Devuelve [{ season, id, items }] ordenado por temporada.
 */
export async function fetchKimeraSeasons(titleId, opts = {}) {
  const base = kimeraBase(opts);
  const scoped = { ...opts, deadlineAt: opts.deadlineAt ?? providerDeadlineAt(opts, 9000) };
  const request = (params) => fetchJson(`${base}/api/titles/${encodeURIComponent(titleId)}/content?${params}`, {
    headers: { ...siteHeaders(base), Accept: 'application/json' },
    timeoutMs: cappedTimeoutMs(scoped.kimeraTimeoutMs || 7000, scoped.deadlineAt),
    fetchImpl: scoped.fetchImpl,
    signal: scoped.signal,
    trace: scoped.trace,
  }).catch(() => null);
  const seasons = new Map();
  const append = (list) => {
    for (const season of Array.isArray(list) ? list : []) {
      if (!season) continue;
      const key = String(season.id ?? season.short_tag ?? season.name ?? seasons.size);
      const current = seasons.get(key) || { season, items: [] };
      current.season = { ...current.season, ...season };
      const seen = new Set(current.items.map((item) => String(item?.id)));
      for (const item of Array.isArray(season.items) ? season.items : []) {
        if (!item || (item.id != null && seen.has(String(item.id)))) continue;
        seen.add(String(item.id));
        current.items.push(item);
      }
      seasons.set(key, current);
    }
  };
  for (let page = 1; page <= 20 && leftMs(scoped.deadlineAt) > 0; page += 1) {
    const payload = await request(new URLSearchParams({ sort: 'asc', page: String(page) }));
    if (!payload) break;
    append(payload.seasons);
    if (!payload.has_next) break;
  }
  for (const entry of seasons.values()) {
    const seasonId = entry.season?.id;
    let next = entry.season?.pagination?.next_page;
    for (let guard = 0; next && guard < 20 && leftMs(scoped.deadlineAt) > 0; guard += 1) {
      const payload = await request(new URLSearchParams({ sort: 'asc', season_id: String(seasonId), page: String(next) }));
      if (!payload) break;
      const list = Array.isArray(payload.seasons) ? payload.seasons : [];
      const same = list.find((season) => String(season?.id) === String(seasonId)) || list[0];
      if (same) append([same]);
      next = same?.pagination?.next_page || (payload.has_next ? payload.next_page : null);
    }
  }
  return [...seasons.values()]
    .map((entry, index) => ({ season: seasonNumber(entry.season, index), id: entry.season?.id, items: entry.items }))
    .filter((entry) => entry.items.length)
    .sort((a, b) => a.season - b.season);
}

/** Filtro del dex: una opción se emite solo si active===true && ready===true && failed!==true. */
export function emitKimeraOption(option) {
  if (!option || typeof option !== 'object') return false;
  return option.active === true && option.ready === true && option.failed !== true;
}

function optionCategories(data) {
  const item = data?.item && typeof data.item === 'object' ? data.item : {};
  const categories = Array.isArray(item.playback_categories) && item.playback_categories.length
    ? item.playback_categories
    : (Array.isArray(data?.playback) ? data.playback : []);
  const out = [];
  for (const category of Array.isArray(categories) ? categories : []) {
    if (!category || typeof category !== 'object') continue;
    out.push({
      name: String(category.name || '').trim(),
      options: (Array.isArray(category.playback_options) ? category.playback_options : []).filter(emitKimeraOption),
    });
  }
  return out;
}

function subtitleItems(option, base) {
  return (Array.isArray(option?.subtitles) ? option.subtitles : [])
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const url = publicUrl(String(entry.url || '').trim(), `${base}/`);
      if (!url) return null;
      return {
        url: url.href,
        label: plain(entry.display_name || ''),
        lang: String(entry.language_code || '').split(/[-\s]/)[0] || '',
      };
    })
    .filter(Boolean);
}

// Mismas reglas que emitOption del dex: nombre de la pista (display_name →
// language_code → "Audio"), idioma (language_code → "") y default (is_default).
function audioTracksOf(option, base) {
  return (Array.isArray(option?.audio_tracks) ? option.audio_tracks : [])
    .map((track) => {
      if (!track || typeof track !== 'object') return null;
      const url = publicUrl(String(track.playlist_url || '').trim(), `${base}/`);
      if (!url) return null;
      const name = String(track.display_name || track.language_code || 'Audio').trim() || 'Audio';
      return { name, lang: String(track.language_code || '').trim(), default: track.is_default === true, url: url.href };
    })
    .filter(Boolean);
}

// GET /api/content/video/<videoId>/key → {s,t}; clave = hex(Base64(t) XOR SHA256("kmr_sec_stream_v2_"+id)).
async function videoKey(videoId, base, scoped) {
  const payload = await fetchJson(`${base}/api/content/video/${encodeURIComponent(videoId)}/key`, {
    headers: { ...siteHeaders(base), Accept: 'application/json' },
    timeoutMs: cappedTimeoutMs(scoped.kimeraTimeoutMs || 7000, scoped.deadlineAt),
    fetchImpl: scoped.fetchImpl,
    signal: scoped.signal,
    trace: scoped.trace,
  }).catch(() => null);
  const key = deobfuscateKimeraKey(payload?.t, String(videoId));
  return /^[0-9a-f]{32}$/i.test(key) ? key.toLowerCase() : '';
}

function pushStream(list, seen, stream) {
  if (!stream || !stream.url || seen.has(stream.url)) return;
  seen.add(stream.url);
  list.push(stream);
}

function videoIdOf(option, rawUrl) {
  const declared = option?.video_id != null ? String(option.video_id).trim() : '';
  if (declared) return declared;
  return rawUrl.substring(rawUrl.lastIndexOf('/') + 1);
}

async function extractEmbed(embedUrl, base, scoped, opts) {
  if (!embedUrl) return null;
  try {
    const extracted = await extractHostStream(embedUrl, `${base}/`, {
      fetchImpl: opts.fetchImpl, signal: opts.signal, trace: opts.trace,
      timeoutMs: cappedTimeoutMs(opts.kimeraTimeoutMs || 7000, scoped.deadlineAt),
    });
    return extracted?.url ? extracted : null;
  } catch { return null; }
}

async function emitOption(option, categoryName, context) {
  const { base, publicBase, opts, scoped, kind, season, episode, streams, seen } = context;
  if (streams.length >= MAX_STREAMS) return;
  const rawUrl = typeof option?.url === 'string' ? option.url.trim() : '';
  if (!rawUrl) return;
  const optionName = String(option?.name || '').trim();
  const category = String(categoryName || '').trim();
  const fallbackLabel = optionName || category || 'Kimera';
  const subtitles = subtitleList(subtitleItems(option, base), 'kimera', base);
  const type = String(option?.type || '').trim().toLowerCase();

  // streamOf: site 'kimera' no está en PROVIDER_SITES → el nombre se pone aquí.
  const build = (url, format, label, extra = {}) => {
    const stream = streamOf({
      site: 'kimera', url, format, quality: extra.quality || '', provider: optionName || category,
      kind, season, episode, headers: extra.headers || {}, subtitles, language: extra.language || '',
    });
    stream.name = streamDisplayName(['Kimera', label || fallbackLabel, format, extra.quality || '']);
    if (format) stream.behaviorHints.format = format;
    return stream;
  };

  if (type === 'hls_storage') {
    const videoId = videoIdOf(option, rawUrl);
    const key = videoId ? await videoKey(videoId, base, scoped) : '';
    const tracks = audioTracksOf(option, base);
    const headers = siteHeaders(base);
    const prepared = kimeraMasterSource({
      url: rawUrl, key, audio: tracks, headers, publicBase,
      hlsProxySecret: opts.hlsProxySecret, debugToken: opts.debugToken,
      fetchImpl: opts.fetchImpl, signal: opts.signal, trace: opts.trace,
      timeoutMs: cappedTimeoutMs(opts.kimeraTimeoutMs || 7000, scoped.deadlineAt),
    });
    if (!prepared) return;
    // El master sintético lleva todas las pistas como EXT-X-MEDIA (la app
    // emitía un enlace por pista con la MISMA URL; deduplicado es un stream).
    // El idioma solo se declara si todas las pistas comparten uno.
    const languages = new Set(tracks.map((track) => track.lang).filter(Boolean));
    const language = tracks.length && languages.size === 1 ? [...languages][0] : '';
    const label = tracks.length === 1 ? tracks[0].name || fallbackLabel : fallbackLabel;
    const stream = build(prepared.url, 'HLS', label, { language });
    stream.behaviorHints.notWebReady = false;
    pushStream(streams, seen, stream);
    return;
  }

  if (type === 'url' || type === 'iframe') {
    const absolute = publicUrl(rawUrl, `${base}/`);
    if (!absolute) return;
    const direct = /\.(?:m3u8|mp4)(?:$|[?#])/i.test(absolute.href)
      && (type === 'url' || absolute.origin !== new URL(base).origin);
    if (direct) {
      const format = formatOf(absolute.href) || (absolute.pathname.endsWith('.m3u8') ? 'HLS' : 'MP4');
      if (!DIRECT_FORMATS.has(format)) return;
      const stream = build(absolute.href, format, fallbackLabel, { headers: siteHeaders(base) });
      pushStream(streams, seen, stream);
      return;
    }
    const extracted = await extractEmbed(absolute.href, base, scoped, opts);
    if (!extracted) return;
    const format = extracted.format || formatOf(extracted.url) || 'HLS';
    if (!DIRECT_FORMATS.has(format)) return;
    const stream = build(extracted.url, format, fallbackLabel, {
      headers: extracted.headers || (extracted.referer ? { Referer: extracted.referer } : {}),
      quality: extracted.height ? `${extracted.height}p` : '',
    });
    pushStream(streams, seen, stream);
    return;
  }

  if (type === 'storage') {
    const absolute = publicUrl(rawUrl, `${base}/`);
    if (!absolute) return;
    const format = formatOf(absolute.href);
    if (!format || !DIRECT_FORMATS.has(format)) return;
    const stream = build(absolute.href, format, fallbackLabel, { headers: siteHeaders(base) });
    pushStream(streams, seen, stream);
  }
}

// El watch lleva el `<script id="content-data">` (WatchData).
async function resolveWatch(watchUrl, context) {
  const { base, opts, scoped } = context;
  const page = await fetchPage(watchUrl, {
    headers: siteHeaders(base),
    timeoutMs: cappedTimeoutMs(opts.kimeraTimeoutMs || 7000, scoped.deadlineAt),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  });
  if (!page) return null;
  return parseScriptJson(page, 'id="content-data"');
}

/**
 * ID aceptado: `kimera:<id kimera>`, `kimera:<slug>`, IMDb (`kimera:tt…` o
 * `tt…`) / TMDb (`kimera:550`, `tmdb:550`) con `:S:E` opcional, o la URL del
 * sitio (ficha o watch). Por título/ID se busca en `/catalog?q=` y se casa
 * tipo, año y nombre (sin artículos ni año); el slug se resuelve por el id
 * final `-<id>` o buscando el slug en el catálogo.
 */
export async function resolveKimera(type, rawId, opts = {}) {
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  const base = kimeraBase(scoped);
  const raw = String(rawId ?? '').trim();
  let kind = type === 'series' ? 'series' : 'movie';
  let titleId = '';
  let titleUrl = '';
  let watchId = '';
  let season;
  let episode;

  const site = parseKimeraUrl(raw);
  const parsed = site ? null : parsePrefixedId(raw, type, 'kimera');
  if (site) {
    kind = site.kind || kind;
    titleId = site.id;
    watchId = site.watchId;
    season = site.season;
    episode = site.episode;
    if (site.url) titleUrl = site.watchId ? site.url.replace(/\/watch.*$/i, '') : site.url;
  } else {
    if (!parsed) return [];
    kind = parsed.kind || kind;
    season = parsed.season;
    episode = parsed.episode;
    if (parsed.tmdbId) titleId = parsed.tmdbId;
    else if (parsed.slug) titleId = parsed.slug.match(/-(\d{1,10})$/)?.[1] || '';
  }

  // Ficha de Cinemeta/TMDB (o del slug) solo si no hay URL ni id de Kimera.
  const titleInfo = async () => {
    try {
      if (parsed?.tmdbId) {
        return await getTitleInfoByTmdb(parsed.tmdbId, kind, { ...scoped, nuvioFallback: true });
      }
      if (parsed?.imdbId) {
        return await getTitleInfo(parsed.imdbId, kind, { ...scoped, nuvioFallback: true });
      }
      if (parsed?.slug) {
        const slug = slugTitle(parsed.slug);
        return { names: slug.name ? [slug.name] : [], year: slug.year, tmdbId: '', imdbId: '' };
      }
    } catch { /* sin ficha: se devuelve [] */ }
    return null;
  };

  if (!titleUrl) {
    let entry = null;
    // `kimera:<id>` es la ficha; `kimera:<n>` sin ficha puede ser un episodio.
    if (titleId) {
      const items = (await catalogPage(titleId, base, scoped)).filter((item) => siteKind(item.type) === kind);
      entry = items.find((item) => String(item.id) === String(titleId)) || null;
      if (!entry) {
        if (!watchId) watchId = titleId;
        titleId = '';
      }
    }
    if (!entry && !titleId) {
      const found = await titleInfo();
      if (!found?.names?.length) return [];
      entry = await findTitle(found, kind, scoped);
      if (!entry) return [];
    }
    if (entry) {
      titleUrl = publicUrl(entry.title_url, `${base}/`)?.href || '';
      titleId = String(entry.id || titleId || titleUrl.match(/-(\d{1,10})$/)?.[1] || '');
    }
    if (!titleUrl) return [];
  }

  // Serie: episodio por temporada de /api/titles/<id>/content (o el watchId
  // del enlace). Película: `<ficha>/watch` (como el dex: titleUrl.trimEnd('/')+"/watch").
  let targetWatch = '';
  if (kind === 'series') {
    const seasons = titleId ? await fetchKimeraSeasons(titleId, scoped) : [];
    if (watchId && (season == null || episode == null)) {
      const found = seasons.flatMap((entry) => entry.items.map((item) => ({ entry, item })))
        .find(({ item }) => String(item.id) === String(watchId));
      if (found) {
        season = season ?? found.entry.season;
        episode = episode ?? episodeNumber(found.item);
      }
    }
    const wantedSeason = season ?? 1;
    const wantedEpisode = episode ?? 1;
    const seasonEntry = seasons.find((entry) => entry.season === wantedSeason)
      || seasons.find((entry) => entry.season === 1);
    const item = seasonEntry?.items.find((candidate) => episodeNumber(candidate) === wantedEpisode)
      || (watchId ? seasonEntry?.items.find((candidate) => String(candidate.id) === String(watchId)) : null)
      || null;
    const itemUrl = item ? publicUrl(String(item.url || '').trim(), `${base}/`)?.href || '' : '';
    targetWatch = itemUrl || (watchId && site?.url ? site.url : '');
    if (!targetWatch) return [];
    season = wantedSeason;
    episode = item ? (episodeNumber(item) || wantedEpisode) : wantedEpisode;
  } else {
    targetWatch = `${titleUrl.replace(/\/+$/, '')}/watch`;
    if (watchId && site?.url) targetWatch = site.url;
  }

  const context = {
    base, publicBase: String(opts.publicBase || '').trim(), opts, scoped, kind,
    season: kind === 'series' ? season : undefined,
    episode: kind === 'series' ? episode : undefined,
    streams: [], seen: new Set(),
  };
  const data = await resolveWatch(targetWatch, context);
  if (!data) return [];
  const categories = optionCategories(data);
  let count = 0;
  for (const category of categories) {
    for (const option of category.options) {
      if (context.streams.length >= MAX_STREAMS || count >= MAX_OPTIONS) break;
      if (leftMs(scoped.deadlineAt) <= 0) break;
      count += 1;
      await emitOption(option, category.name, context).catch(() => null);
    }
    if (context.streams.length >= MAX_STREAMS || count >= MAX_OPTIONS) break;
  }
  if (Array.isArray(opts.trace)) {
    opts.trace.push(`kimera: ${context.streams.length} directos de ${count} opciones (${kind}${titleId ? ` #${titleId}` : ''})`);
  }
  return context.streams;
}
