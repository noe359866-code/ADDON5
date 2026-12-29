// LaMovie (lamovie.org) — portado de esencial-providers (flat/lamovie.js +
// flatScore de flat-prelude) y adaptado a las convenciones del repo.
//
// API JSON pública /wp-api/v1: search?postType=any&q=… devuelve posts
// {_id,type,title}; /single/episodes/list resuelve el _id del episodio y
// /player?postId=…&demo=0 la lista de embeds {url,lang,quality}. El título
// se casa con el score del proveedor original (cobertura de palabras + año,
// penalizando secuelas y años distintos) y solo se acepta por encima del
// umbral: sin coincidencia clara no se entrega nada. De los embeds solo se
// resuelven Latino/Castellano, extraídos a directo con hostextract.
// El motor es genérico (resolveWpApiProvider): CineCalidad usa la misma API
// sobre otro origen (ver cinecalidad.js).
import { extractHostStream } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { nuvioMeta } from './nuvio.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, fetchJson, heightLabel, leftMs, providerDeadlineAt, publicUrl, formatOf, extractedProxyHeaders, streamDisplayName } from './provider-common.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const LAMOVIE_MAX_KEYWORD = 80;
const ALIAS_LOOKUP_TIMEOUT_MS = 2200;
const MAX_ALIAS_RESULTS = 3;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };

/** Umbral de aceptación del score (el mismo que en esencial-providers). */
export const LAMOVIE_MIN_SCORE = 45;

const STOPWORDS = new Set(['las', 'los', 'una', 'uno', 'del', 'con', 'que', 'por', 'para', 'the', 'and', 'for', 'from', 'with']);

export function lamovieBase(opts = {}) {
  return String(opts.lamovieBase || process.env.LAMOVIE_BASE || 'https://lamovie.org/wp-api/v1').replace(/\/+$/, '');
}

function coverage(candidateNorm, referenceNorm) {
  const words = referenceNorm.split(' ').filter((w) => (w.length > 3 || /^\d+$/.test(w)) && !STOPWORDS.has(w));
  if (!words.length) return 0;
  const tokens = new Set(candidateNorm.split(' '));
  return words.filter((w) => tokens.has(w)).length / words.length;
}

/**
 * Score título+año candidato vs. título TMDB/original (flatScore original):
 * +50 si el año va en el título candidato, cobertura ×30/×20, −100 si falta
 * el número de secuela final y −60 si el año candidato difiere del buscado.
 */
export function scoreLamovieTitle(candidateTitle, tmdbTitle, originalTitle, year) {
  const normCandidate = normalizeName(candidateTitle);
  const normTmdb = normalizeName(tmdbTitle);
  const normOriginal = normalizeName(originalTitle || tmdbTitle);
  const yearStr = year ? String(year) : '';
  let score = 0;
  if (yearStr && normCandidate.includes(yearStr)) score += 50;
  score += coverage(normCandidate, normTmdb) * 30;
  score += coverage(normCandidate, normOriginal) * 20;
  const sequel = normTmdb.match(/\b(\d+)\s*$/);
  if (sequel && !normCandidate.split(' ').includes(sequel[1])) score -= 100;
  const candidateYear = normCandidate.match(/\b(?:19|20)\d{2}\b/)?.[0] || '';
  if (yearStr && candidateYear && candidateYear !== yearStr) score -= 60;
  return score;
}

/**
 * Un slug de catálogo suele terminar en el año (`matrix-1999`). La API de
 * búsqueda no acepta esa cadena completa: busca por el título y conserva el
 * año como filtro, no como otra palabra de la consulta.
 */
export function titleInfoFromSlug(slug) {
  const raw = String(slug || '').split('/').filter(Boolean).pop() || '';
  const match = raw.match(/^(.*?)[-_ ]((?:19|20)\d{2})$/);
  const title = (match ? match[1] : raw).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { names: title ? [title] : [], year: match ? Number(match[2]) : undefined };
}

/**
 * Alias localizados para catálogos que solo indexan el nombre del sitio.
 * MovieMaster publica una sugerencia pública con el título localizado; se usa
 * únicamente como pista de búsqueda y siempre se vuelve a validar el resultado
 * contra el título, el tipo y el año del título pedido. No es una credencial ni
 * una fuente de streams.
 */
export async function localizedTitleAliases(info, kind, opts = {}) {
  const names = [...new Set((info?.names || []).filter(Boolean))].slice(0, 2);
  if (!names.length) return [];
  const base = String(opts.moviemasterBase || process.env.MOVIEMASTER_BASE || 'https://demo.moviemaster.lat').replace(/\/+$/, '');
  const wantedType = kind === 'series' ? 'series' : 'movie';
  const aliases = [];
  // El título original ya se buscó arriba; no hay que repetirlo como alias.
  const seen = new Set(names.map((name) => normalizeName(name)).filter(Boolean));
  for (const name of names) {
    const deadlineAt = Number.isFinite(opts.deadlineAt) ? opts.deadlineAt : Date.now() + ALIAS_LOOKUP_TIMEOUT_MS;
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) break;
    const data = await fetchJson(`${base}/api/suggest?q=${encodeURIComponent(name)}`, {
      headers: { Referer: `${base}/`, Accept: 'application/json' },
      timeoutMs: Math.min(ALIAS_LOOKUP_TIMEOUT_MS, remaining),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    }).catch(() => null);
    for (const item of Array.isArray(data?.titles) ? data.titles : []) {
      if (String(item?.type || '').toLowerCase() !== wantedType) continue;
      if (info?.year && item?.year && Number(item.year) !== Number(info.year)) continue;
      const title = String(item?.title || '').trim();
      const key = normalizeName(title);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      aliases.push(title);
      // Se deja siempre un hueco para el alias de Nuvio (abajo): la
      // sugerencia es una búsqueda por texto y puede dar títulos parecidos
      // inútiles que tapen el localizado validado por ID.
      if (aliases.length >= MAX_ALIAS_RESULTS - ((info.imdbId || info.tmdbId) ? 1 : 0)) break;
    }
    // El primer nombre que produce alias ya es suficiente; no multiplicar
    // peticiones cuando Cinemeta ya dio el título original.
    if (aliases.length) break;
  }

  // Nuvio aporta el título localizado desde la ficha ya validada por ID y
  // se añade siempre, no solo cuando la sugerencia viene vacía: una
  // sugerencia con un título parecido pero inútil no debe tapar el alias
  // correcto (pasaba con catálogos cuyo título localizado no es el de la
  // demo). El proveedor vuelve a puntuar cualquier candidato contra
  // título, tipo y año, así que un alias de más solo cuesta una búsqueda.
  if (aliases.length < MAX_ALIAS_RESULTS && (info.imdbId || info.tmdbId)) {
    const deadlineAt = Number.isFinite(opts.deadlineAt) ? opts.deadlineAt : Date.now() + ALIAS_LOOKUP_TIMEOUT_MS;
    const remaining = deadlineAt - Date.now();
    if (remaining > 0) {
      const requested = info.imdbId || info.tmdbId;
      const meta = await nuvioMeta(kind, requested, {
        ...opts,
        nuvioTimeoutMs: Math.min(Number(opts.nuvioTimeoutMs) || ALIAS_LOOKUP_TIMEOUT_MS, remaining),
      }).catch(() => null);
      if (meta && (!info.year || !meta.year || Number(meta.year) === Number(info.year))) {
        for (const title of meta.names || [meta.name]) {
          const value = String(title || '').trim();
          const key = normalizeName(value);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          aliases.push(value);
          if (aliases.length >= MAX_ALIAS_RESULTS) break;
        }
      }
    }
  }
  return aliases;
}

function postYear(post) {
  const date = String(post?.release_date || post?.year || '').match(/(?:19|20)\d{2}/)?.[0] || '';
  const title = String(post?.title || '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
  return date || title;
}

/** Puntuación contra el alias usado y contra el título original/ES conocido. */
export function scoreLamoviePost(post, info, referenceNames) {
  const candidates = [post?.title, post?.original_title, String(post?.slug || '').replace(/[-_]+/g, ' ')];
  const references = [referenceNames, info?.names]
    .filter((names) => Array.isArray(names) && names.some(Boolean))
    .map((names) => [...new Set(names.filter(Boolean))]);
  let best = -Infinity;
  for (const candidate of candidates) {
    if (!candidate) continue;
    for (const names of references) {
      const score = scoreLamovieTitle(String(candidate), names[0], names[1] || names[0], info?.year);
      if (score > best) best = score;
    }
  }
  const year = postYear(post);
  if (info?.year && year && String(year) !== String(info.year)) best -= 100;
  return best;
}

/** `lang` de un embed de LaMovie → 'Latino'|'Castellano'|null. */
export function lamovieLanguage(raw) {
  const k = normalizeName(raw);
  if (!k || k.includes('subtitulado') || k === 'sub') return null;
  if (k.includes('latino') || /\blat\b/.test(k)) return 'Latino';
  if (k.includes('castellano') || /\bcast\b/.test(k)) return 'Castellano';
  if (/\b(espanol|spanish)\b/.test(k)) return 'Castellano';
  return null;
}

function apiHeaders(api) {
  let origin = api;
  try { origin = new URL(api).origin; } catch { origin = api; }
  return { Referer: `${origin}/`, Accept: 'application/json' };
}

async function apiJson(api, path, opts, timeoutOpt = 'lamovieTimeoutMs') {
  return fetchJson(`${api}${path}`, {
    headers: apiHeaders(api),
    timeoutMs: cappedTimeoutMs(opts[timeoutOpt] || 6000, providerDeadlineAt(opts, 10000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).catch(() => null);
}

async function searchPosts(api, keyword, opts, timeoutOpt) {
  const q = String(keyword || '').slice(0, LAMOVIE_MAX_KEYWORD);
  if (!q.trim()) return [];
  const resp = await apiJson(api, `/search?postType=any&q=${encodeURIComponent(q)}&postsPerPage=20`, opts, timeoutOpt);
  const posts = resp?.data?.posts;
  return Array.isArray(posts) ? posts : [];
}

async function findPostInResults(api, info, kind, keyword, referenceNames, opts, timeoutOpt, postTypes) {
  const wanted = postTypes || (kind === 'series' ? ['tvshows'] : ['movies']);
  const allowed = new Set((Array.isArray(wanted) ? wanted : [wanted]).map((value) => String(value).toLowerCase()));
  const posts = await searchPosts(api, keyword, opts, timeoutOpt);
  let best = null;
  for (const post of posts) {
    if (!post || !allowed.has(String(post.type || '').toLowerCase()) || post._id == null) continue;
    const score = scoreLamoviePost(post, info, referenceNames);
    if (!best || score > best.score) best = { id: String(post._id), score };
  }
  return best && best.score >= LAMOVIE_MIN_SCORE ? best.id : null;
}

async function findPostId(api, info, kind, opts, timeoutOpt, postTypes) {
  const names = [...new Set((info.names || []).filter(Boolean))];
  for (const keyword of names) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const id = await findPostInResults(api, info, kind, keyword, names, opts, timeoutOpt, postTypes);
    if (id) return id;
  }

  // Sin TMDB, Cinemeta sólo ofrece el título original. Si ese título no está
  // indexado en español, pedir el alias público no cambia la identidad del
  // contenido: el resultado debe pasar de nuevo el mismo score, tipo y año.
  // Los slugs ya traen su propio título y no necesitan esta consulta externa.
  if (!(info.imdbId || info.tmdbId)) return null;
  const aliases = await localizedTitleAliases(info, kind, opts);
  for (const alias of aliases) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const id = await findPostInResults(api, info, kind, alias, [alias, ...names], opts, timeoutOpt, postTypes);
    if (id) return id;
  }
  return null;
}

async function findPostBySlug(api, slug, kind, opts, timeoutOpt, postTypes) {
  const types = postTypes || (kind === 'series' ? ['tvshows'] : ['movies']);
  for (const postType of Array.isArray(types) ? types : [types]) {
    if (leftMs(providerDeadlineAt(opts, 10000)) <= 0) break;
    const query = new URLSearchParams({ slug: String(slug), postType: String(postType) });
    const resp = await apiJson(api, `/single/${encodeURIComponent(postType)}?${query}`, opts, timeoutOpt);
    const post = resp?.data?.post || resp?.data || resp?.post;
    if (!post || post._id == null) continue;
    if (String(post.type || postType).toLowerCase() !== String(postType).toLowerCase()) continue;
    if (String(post.slug || '').replace(/\/+$/, '') !== String(slug).replace(/\/+$/, '')) continue;
    return String(post._id);
  }
  return null;
}

async function findEpisodeId(api, showId, season, episode, opts, timeoutOpt) {
  const resp = await apiJson(
    api,
    `/single/episodes/list?_id=${encodeURIComponent(showId)}&season=${season}&page=1&postsPerPage=50`,
    opts,
    timeoutOpt,
  );
  const posts = resp?.data?.posts;
  if (!Array.isArray(posts)) return null;
  const found = posts.find(
    (p) => p && Number(p.season_number) === Number(season) && Number(p.episode_number) === Number(episode) && p._id != null,
  );
  return found ? String(found._id) : null;
}

function embedHeight(quality) {
  const m = String(quality || '').match(/(\d{3,4})\s*p/i);
  return m ? heightLabel(Number(m[1])) : '';
}

function directStream(lang, quality, extracted, kind, season, episode, brand = 'LaMovie') {
  const stream = {
    name: streamDisplayName([brand, lang, heightLabel(extracted.height) || embedHeight(quality), formatOf(extracted.url)]),
    title: [lang, extracted.label, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  const proxyHeaders = extractedProxyHeaders(extracted);
  if (proxyHeaders) stream.behaviorHints.proxyHeaders = { request: proxyHeaders };
  const languageCode = normalizeLanguage(lang);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

/** Motor wp-api/v1 compartido (LaMovie y CineCalidad): cfg = {prefix, brand, api, timeoutOpt}. */
export async function resolveWpApiProvider(type, rawId, opts = {}, cfg = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const api = cfg.api || lamovieBase(opts);
  const timeoutOpt = cfg.timeoutOpt || 'lamovieTimeoutMs';
  const brand = cfg.brand || 'LaMovie';
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, cfg.prefix || 'lamovie');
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

  let origin = api;
  try { origin = new URL(api).origin; } catch { origin = api; }

  const showId = (parsed.slug && cfg.slugLookup
    ? await findPostBySlug(api, parsed.slug, kind, scoped, timeoutOpt, cfg.postTypes?.[kind])
    : null) || await findPostId(api, info, kind, scoped, timeoutOpt, cfg.postTypes?.[kind]);
  if (!showId || leftMs(deadlineAt) <= 0) return [];

  let postId = showId;
  if (kind === 'series') {
    postId = await findEpisodeId(api, showId, season, episode, scoped, timeoutOpt);
    if (!postId) return [];
  }

  const player = await apiJson(api, `/player?postId=${encodeURIComponent(postId)}&demo=0`, scoped, timeoutOpt);
  const embeds = Array.isArray(player?.data?.embeds) ? player.data.embeds : [];
  const usable = [];
  for (const embed of embeds) {
    if (!embed || typeof embed.url !== 'string' || !/^https?:\/\//i.test(embed.url)) continue;
    if (cfg.embedFilter && !cfg.embedFilter(embed)) continue;
    const lang = cfg.languageOf ? cfg.languageOf(embed) : lamovieLanguage(embed.lang);
    if (!lang) continue;
    usable.push({ url: embed.url, lang, quality: String(embed.quality || '') });
  }
  if (!usable.length) return [];
  usable.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));

  const extracted = await Promise.all(
    usable.slice(0, MAX_EXTRACTS).map(async (embed) => {
      let direct = null;
      if (cfg.allowDirect) {
        const format = formatOf(embed.url);
        if (format) direct = { url: embed.url, format, label: 'Directo', referer: `${origin}/` };
      }
      return {
        embed,
        result: direct || await extractHostStream(embed.url, `${origin}/`, { ...scoped, allowVimeosGuard: cfg.allowVimeosGuard === true }),
      };
    }),
  );

  const streams = [];
  const seen = new Set();
  for (const { embed, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    if (cfg.allowedFormats) {
      const format = formatOf(result.url, result.format);
      if (!cfg.allowedFormats.includes(format)) continue;
    }
    seen.add(result.url);
    streams.push(directStream(embed.lang, embed.quality, result, kind, season, episode, brand));
  }
  return streams;
}

export async function resolveLaMovie(type, rawId, opts = {}) {
  return resolveWpApiProvider(type, rawId, opts, {
    prefix: 'lamovie',
    brand: 'LaMovie',
    api: lamovieBase(opts),
    timeoutOpt: 'lamovieTimeoutMs',
    allowVimeosGuard: true,
  });
}
