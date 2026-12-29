// Pelispanda (pelispanda.org) — tema «wpreact», API REST pública
// /wp-json/wpreact/v1.
//
// Cadena: /search?query=… devuelve {results:[{slug,title,year,type,tmdb_id}]}
// (se casa por tmdb_id exacto y, si no, por el score de título de LaMovie);
// /movie|serie/{slug}/related devuelve {embeds:[{url,lang,quality,season,
// episode}]} con los reproductores del título y, en series, el embed de cada
// episodio en el mismo listado. Los embeds son vimeos (StreamWish/JWPlayer
// empaquetado) o VOE, que hostextract lleva a HLS/MP4 directo.
//
// Reglas de entrega: solo audio Latino o Castellano (lamovieLanguage); sin
// medio directo verificado no se entrega nada, y el embed externo nunca sale
// como stream.
import { extractHostStream } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { lamovieLanguage, localizedTitleAliases, scoreLamoviePost, titleInfoFromSlug } from './lamovie.js';
import { cappedTimeoutMs, fetchJson, heightLabel, leftMs, providerDeadlineAt, publicUrl, formatOf, extractedProxyHeaders, streamDisplayName } from './provider-common.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const MAX_KEYWORD = 80;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };

/** Umbral de aceptación del score de título (el mismo criterio que LaMovie). */
export const PELISPANDA_MIN_SCORE = 45;

export function pelispandaBase(opts = {}) {
  return String(opts.pelispandaBase || process.env.PELISPANDA_BASE || 'https://pelispanda.org').replace(/\/+$/, '');
}

export function pelispandaApi(base) {
  return `${String(base || '').replace(/\/+$/, '')}/wp-json/wpreact/v1`;
}

function apiHeaders(base) {
  return { Referer: `${base}/`, Accept: 'application/json' };
}

async function apiJson(base, path, opts) {
  return fetchJson(`${pelispandaApi(base)}${path}`, {
    headers: apiHeaders(base),
    timeoutMs: cappedTimeoutMs(opts.pelispandaTimeoutMs || 6000, providerDeadlineAt(opts, 10000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).catch(() => null);
}

/** Tipo del sitio (pelicula|serie|anime) que corresponde a la petición. */
export function pelispandaItemType(kind) {
  return kind === 'series' ? ['serie', 'anime'] : ['pelicula', 'película'];
}

/** Ruta /related del tipo del sitio: pelicula→movie, serie→serie, anime→anime. */
export function pelispandaRelatedKind(itemType) {
  const t = String(itemType || '').toLowerCase();
  if (t === 'pelicula' || t === 'película') return 'movie';
  if (t === 'anime') return 'anime';
  return 'serie';
}

/** Embed del episodio pedido (películas: todos) con URL y audio utilizables. */
export function pelispandaEmbeds(related, kind, season, episode) {
  const list = Array.isArray(related?.embeds) ? related.embeds : [];
  const out = [];
  for (const embed of list) {
    let url = String(embed?.url || '').trim();
    if (url.startsWith('//')) url = `https:${url}`;
    if (!/^https?:\/\//i.test(url)) continue;
    if (kind === 'series') {
      if (Number(embed?.season) !== Number(season) || Number(embed?.episode) !== Number(episode)) continue;
    }
    const lang = lamovieLanguage(String(embed?.lang || ''));
    if (!lang) continue;
    out.push({ url, lang, quality: String(embed?.quality || '') });
  }
  return out.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));
}

function embedHeight(quality) {
  const m = String(quality || '').match(/(\d{3,4})\s*p/i);
  return m ? heightLabel(Number(m[1])) : '';
}

function directStream(embed, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName(['Pelispanda', embed.lang, heightLabel(extracted.height) || embedHeight(embed.quality), formatOf(extracted.url)]),
    title: [
      embed.lang,
      extracted.label,
      kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  const proxyHeaders = extractedProxyHeaders(extracted);
  if (proxyHeaders) stream.behaviorHints.proxyHeaders = { request: proxyHeaders };
  if (embed.lang === 'Latino') stream.audioLanguage = 'es';
  return stream;
}

async function searchItems(base, keyword, opts) {
  const q = String(keyword || '').slice(0, MAX_KEYWORD);
  if (!q.trim()) return [];
  const resp = await apiJson(base, `/search?query=${encodeURIComponent(q)}&posts_per_page=40&page=1`, opts);
  return Array.isArray(resp?.results) ? resp.results : [];
}

async function findPelispandaItemInNames(base, info, kind, names, opts) {
  const wanted = pelispandaItemType(kind);
  const tmdbId = info?.tmdbId ? String(info.tmdbId) : '';
  const items = [];
  const seen = new Set();
  let exact = null;
  for (const keyword of names) {
    if (exact) break;
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    for (const item of await searchItems(base, keyword, opts)) {
      if (!item || !item.slug) continue;
      if (!wanted.includes(String(item.type || '').toLowerCase())) continue;
      const key = `${item.type}:${item.slug}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
      if (tmdbId && String(item.tmdb_id || '') === tmdbId) exact = item;
    }
  }
  if (exact) return exact;
  let best = null;
  for (const item of items) {
    const score = scoreLamoviePost(item, info, names);
    if (!best || score > best.score) best = { item, score };
  }
  return best && best.score >= PELISPANDA_MIN_SCORE ? best.item : null;
}

/** Ficha del sitio que corresponde al título pedido (tmdb_id exacto o score). */
export async function findPelispandaItem(base, info, kind, opts = {}) {
  const names = [...new Set((info?.names || []).filter(Boolean))];
  const direct = await findPelispandaItemInNames(base, info, kind, names, opts);
  if (direct) return direct;
  if (!(info?.imdbId || info?.tmdbId)) return null;

  const aliases = await localizedTitleAliases(info, kind, opts);
  for (const alias of aliases) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const item = await findPelispandaItemInNames(base, info, kind, [alias, ...names], opts);
    if (item) return item;
  }
  return null;
}

export async function resolvePelispanda(type, rawId, opts = {}) {
  const base = pelispandaBase(opts);
  const deadlineAt = providerDeadlineAt(opts, 12000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'pelispanda');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  let info = null;
  if (parsed.slug) {
    info = titleInfoFromSlug(parsed.slug);
    if (!info.names.length) return [];
  } else if (parsed.imdbId) {
    info = await getTitleInfo(parsed.imdbId, kind, scoped);
  } else if (parsed.tmdbId) {
    info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
  }
  if (!info || !info.names?.length) return [];

  const item = await findPelispandaItem(base, info, kind, scoped);
  if (!item || leftMs(deadlineAt) <= 0) return [];

  const related = await apiJson(base, `/${pelispandaRelatedKind(item.type)}/${encodeURIComponent(item.slug)}/related`, scoped);
  const embeds = pelispandaEmbeds(related, kind, season, episode);
  if (!embeds.length) return [];

  const extracted = await Promise.all(
    embeds.slice(0, MAX_EXTRACTS).map(async (embed) => ({
      embed,
      result: await extractHostStream(embed.url, `${base}/`, { ...scoped, allowVimeosGuard: true }),
    })),
  );

  const streams = [];
  const seen = new Set();
  for (const { embed, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    seen.add(result.url);
    streams.push(directStream(embed, result, kind, season, episode));
  }
  return streams;
}
