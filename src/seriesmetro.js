// SeriesMetro (www3.seriesmetro.net) — WordPress + DooPlay.
//
// La ficha no contiene el reproductor: cada opción apunta a una URL
// `?trembed=<opción>&trid=<post>&trtype=<1 película/2 serie>`. Esa respuesta
// es un wrapper con el iframe de Fastream; hostextract resuelve después el
// HLS/MP4 directo. Se validan título, tipo y año antes de aceptar la ficha,
// y sólo se piden opciones con audio Latino/Castellano (VOSE queda fuera).
//
// La etiqueta de idioma es la que publica el sitio. La cadena y el medio se
// validan por el pipeline; no se afirma aquí una verificación independiente
// del contenido del audio.
import { extractHostStream } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { fetchText, postForm } from './http.js';
import {
  cappedTimeoutMs, heightLabel, leftMs, mediaFormat, providerDeadlineAt,
  publicUrl, streamDisplayName,
} from './provider-common.js';

export const SERIESMETRO_DEFAULT_BASE = 'https://www3.seriesmetro.net';
const MAX_OPTIONS = 4;
const MAX_STREAMS = 6;
const MAX_CANDIDATES = 4;
const MAX_SLUGS = 8;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };
const COMPATIBLE_FORMATS = new Set(['HLS', 'MP4', 'MKV', 'WEBM', 'M4V']);
const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'el', 'la', 'los', 'las', 'de', 'del', 'y', 'e',
  'un', 'una', 'ver', 'pelicula', 'serie', 'completa', 'online', 'espanol', 'latino',
]);

export function seriesmetroBase(opts = {}) {
  const value = String(opts.seriesmetroBase || process.env.SERIESMETRO_BASE || SERIESMETRO_DEFAULT_BASE).replace(/\/+$/, '');
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || !publicUrl(url.href)) {
      return SERIESMETRO_DEFAULT_BASE;
    }
    return value;
  } catch { return SERIESMETRO_DEFAULT_BASE; }
}

export function seriesmetroSlug(value) {
  return normalizeName(value).replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&').replace(/&#0*38;/gi, '&').replace(/&#x0*26;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#0*39;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\\\//g, '/');
}

function plain(value) {
  return decodeHtml(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function absoluteUrl(value, base) {
  const text = decodeHtml(value).trim();
  if (!text) return null;
  try {
    const url = new URL(text.startsWith('//') ? `https:${text}` : text, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || !publicUrl(url.href)) return null;
    return url.href;
  } catch { return null; }
}

function sameOrigin(value, base) {
  try { return new URL(value).origin === new URL(base).origin; } catch { return false; }
}

/** Latino/Castellano; una opción sólo de subtítulos no es audio doblado. */
export function seriesmetroLanguage(raw) {
  const text = normalizeName(raw);
  if (!text) return null;
  const latino = /\b(?:lat|latino|latam|mx|mex|col)\b/.test(text);
  const castellano = /\b(?:cast|castellano)\b/.test(text);
  const espanol = /\b(?:esp|espanol|spanish)\b/.test(text);
  // «Lat / Cast / Sub» es una tabla de descargas, no la etiqueta del audio
  // de una opción. Si hay varias lenguas o subtítulos no hay una sola evidencia
  // de audio que se pueda propagar al stream.
  if (/\b(?:vose|sub|subtitulado|subtitles)\b/.test(text) || (latino && castellano)) return null;
  if (latino) return 'Latino';
  if (castellano) return 'Castellano';
  // «Español latino» es una variante latina, no una segunda etiqueta.
  if (espanol && !latino) return 'Castellano';
  return null;
}

function cleanTitle(value) {
  let title = plain(value).replace(/^ver\s+/i, '');
  title = title.replace(/\s*[-|]\s*SeriesMetro.*$/i, '');
  title = title.replace(/\s+(?:temporada|season)\s+\d+\b.*$/i, '');
  title = title.replace(/\s+\d+x\d+\b.*$/i, '');
  title = title.replace(/\s+(?:serie|pelicula|película)\s+completa\b.*$/i, '');
  title = title.replace(/\s+en\s+(?:espanol|español|latino|castellano)\b.*$/i, '');
  title = title.replace(/\s+online\b.*$/i, '');
  return title.replace(/\s*\((?:19|20)\d{2}\)\s*$/, '').trim();
}

function yearIn(value) {
  return String(value || '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
}

function yearFrom(value) {
  const text = String(value || '');
  const dated = text.match(/<span\b[^>]*class=["'][^"']*(?:year|date)[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1]
    || text.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i)?.[1]
    || text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  return yearIn(dated);
}

function pageIdentity(html, kind = 'movie') {
  const source = String(html || '');
  const heading = source.match(/<h[12]\b[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h[12]>/i)?.[1]
    || source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
    || source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  // En la página de serie el año no se usa para aceptar la ficha: se comprueba
  // en el episodio. Lo conservamos como contexto, limitándolo al artículo
  // principal cuando el tema lo identifica, para no heredar una recomendación.
  const mainArticle = source.match(/<article\b[^>]*\bclass=["'][^"']*\bsingle\b[^"']*["'][^>]*>([\s\S]*?)<\/article>/i)?.[1] || '';
  const year = yearIn(heading) || yearFrom(kind === 'series-page' ? (mainArticle || source) : source);
  return { title: cleanTitle(heading), year };
}

function infoFromSlug(slug) {
  const raw = String(slug || '').split('/').filter(Boolean).pop() || '';
  const match = raw.match(/^(.*?)[-_ ]((?:19|20)\d{2})$/);
  const title = (match ? match[1] : raw).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { names: title ? [title] : [], year: match ? Number(match[2]) : undefined };
}

function uniqueNames(values) {
  const out = [];
  const seen = new Set();
  for (const value of values || []) {
    const name = String(value || '').trim();
    const key = normalizeName(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function titleWords(value) {
  return normalizeName(cleanTitle(value)).split(' ').filter((word) => word
    && !STOPWORDS.has(word) && !/^(?:19|20)\d{2}$/.test(word));
}

/** Coincidencia conservadora: el título debe ser esencialmente el mismo. */
export function seriesmetroTitleScore(candidate, wanted) {
  const a = cleanTitle(candidate);
  const b = cleanTitle(wanted);
  if (!a || !b) return 0;
  if (normalizeName(a) === normalizeName(b)) return 1;
  const candidateWords = titleWords(a);
  const wantedWords = titleWords(b);
  if (!candidateWords.length || !wantedWords.length) return 0;
  const hits = wantedWords.filter((word) => candidateWords.includes(word)).length;
  const coverage = hits / wantedWords.length;
  const precision = hits / candidateWords.length;
  return Math.min(coverage, precision);
}

function yearsCompatible(candidateYear, infoYear, kind) {
  if (!infoYear) return true;
  // Sin año en la ficha no hay manera de distinguir dos obras con el mismo
  // título. La página de serie se valida aparte y el episodio sí trae año.
  if (!candidateYear) return false;
  const candidate = Number(candidateYear);
  const wanted = Number(infoYear);
  if (!Number.isFinite(candidate) || !Number.isFinite(wanted)) return false;
  if (kind === 'movie') return Math.abs(candidate - wanted) <= 1;
  // El año del episodio puede ser posterior al estreno de la serie; no se
  // acepta una fecha anterior al inicio ni una fecha fuera de la run actual.
  return candidate >= wanted - 1 && candidate <= new Date().getFullYear() + 1;
}

function tmdbIdOf(value) {
  const html = String(value || '');
  return html.match(/\bdata-(?:tmdb|moviedb)(?:-id)?=["'](\d+)["']/i)?.[1]
    || html.match(/["']tmdb_id["']\s*:\s*["']?(\d+)/i)?.[1] || '';
}

/** Coincidencia conservadora de título, tipo y año. */
export function seriesmetroIdentityOkay(candidate, info, kind = 'movie') {
  if (!candidate?.title || !info?.names?.length) return false;
  if (kind !== 'series-page' && !yearsCompatible(candidate.year, info.year, kind)) return false;
  const scores = info.names.map((name) => seriesmetroTitleScore(candidate.title, name));
  const best = Math.max(0, ...scores);
  if (best >= 0.75) return true;
  // Un ID TMDb explícito de la tarjeta es evidencia adicional, no sustituye
  // al título/año. No se buscan IDs en recomendaciones de la página completa.
  const candidateTmdb = tmdbIdOf(candidate.html || '');
  return !!(info.tmdbId && candidateTmdb && String(info.tmdbId) === String(candidateTmdb));
}

function validTrembedUrl(value, base) {
  const url = absoluteUrl(value, base);
  if (!url || !sameOrigin(url, base)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    const trembed = parsed.searchParams.get('trembed');
    const trid = parsed.searchParams.get('trid');
    const trtype = parsed.searchParams.get('trtype');
    if (!/^\d+$/.test(trembed || '') || !/^\d+$/.test(trid || '') || !/^[12]$/.test(trtype || '')) return null;
    return { url: parsed.href, trembed, trid, trtype };
  } catch { return null; }
}

/** Parámetros compartidos por las opciones, incluso si el iframe está vacío. */
function sharedTrembedParams(html) {
  const source = decodeHtml(html);
  // El tema publica una URL completa en data-src o en un script. Se limita a
  // la forma exacta publicada por SeriesMetro para no inventar parámetros.
  const match = source.match(/[?&]trembed=(\d+)&trid=(\d+)&trtype=([12])(?:\b|&)/i);
  if (!match) return null;
  return { trembed: match[1], trid: match[2], trtype: match[3] };
}

function optionLabels(html) {
  const labels = new Map();
  for (const match of String(html || '').matchAll(/<a\b[^>]*\bhref=["']#options-(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    labels.set(match[1], plain(match[2]));
  }
  return labels;
}

/**
 * Opciones reales de la ficha. `data-src` prevalece sobre el placeholder
 * `src`; si ambos están vacíos, se usan los parámetros compartidos de la
 * propia página. Nunca se construye una URL sin `trid`/`trtype` conocidos.
 */
export function parseSeriesMetroOptions(html, base = SERIESMETRO_DEFAULT_BASE) {
  const source = String(html || '');
  const labels = optionLabels(source);
  const shared = sharedTrembedParams(source);
  const starts = [...source.matchAll(/<div\b[^>]*\bid=["']options-(\d+)["'][^>]*>/gi)];
  const options = [];
  const seen = new Set();
  const firstId = starts[0]?.[1];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const id = start[1];
    const block = source.slice(start.index, starts[i + 1]?.index ?? source.length);
    const iframe = block.match(/<iframe\b[^>]*>/i)?.[0] || '';
    const attrs = [...iframe.matchAll(/\b(data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)]
      .map((match) => ({ name: match[1].toLowerCase(), value: match[2] || match[3] || match[4] || '' }))
      .sort((a, b) => Number(b.name === 'data-src') - Number(a.name === 'data-src'));
    let selected = null;
    for (const attr of attrs) {
      selected = validTrembedUrl(attr.value, base);
      if (selected) break;
    }
    if (!selected && shared) {
      // Los temas pueden numerar las pestañas desde 1 y trembed desde 0.
      // Se deriva sólo el desplazamiento entre la primera pestaña y la URL
      // compartida; si no es secuencial, se descarta esa opción.
      const offset = firstId != null && /^\d+$/.test(firstId) ? Number(id) - Number(firstId) : i;
      const trembed = String(Number(shared.trembed) + offset);
      if (/^\d+$/.test(trembed)) {
        selected = validTrembedUrl(`${base}/?trembed=${encodeURIComponent(trembed)}&trid=${encodeURIComponent(shared.trid)}&trtype=${encodeURIComponent(shared.trtype)}`, base);
      }
    }
    if (!selected || seen.has(selected.url)) continue;
    seen.add(selected.url);
    const label = labels.get(id) || plain(block.match(/<span\b[^>]*class=["'][^"']*server[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    options.push({
      id, option: id, url: selected.url, label, lang: seriesmetroLanguage(label),
      trembed: selected.trembed, trid: selected.trid, trtype: selected.trtype,
    });
  }
  return options;
}

/** Tarjetas de `/?s=`; sólo fichas de la sección solicitada, nunca episodios. */
export function parseSeriesMetroSearch(html, base = SERIESMETRO_DEFAULT_BASE, kind = 'movie') {
  const source = String(html || '');
  const section = kind === 'series' ? 'serie' : 'pelicula';
  const articles = source.match(/<article\b[\s\S]*?<\/article>/gi);
  const blocks = articles?.length ? articles : [source];
  const out = [];
  const seen = new Set();
  for (const block of blocks) {
    for (const match of block.matchAll(/href=["']([^"']+)["']/gi)) {
      const href = absoluteUrl(match[1], base);
      if (!href || seen.has(href) || !sameOrigin(href, base)) continue;
      const path = new URL(href).pathname;
      const prefix = `/${section}/`;
      if (!path.startsWith(prefix) || path.length <= prefix.length) continue;
      seen.add(href);
      const slug = path.slice(prefix.length).replace(/\/+$/, '');
      let title = cleanTitle(block.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1] || '');
      if (!title) {
        for (const anchor of block.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
          const anchorHref = anchor[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
          if (!anchorHref || absoluteUrl(anchorHref, base) !== href) continue;
          title = cleanTitle(anchor[1]);
          if (title) break;
        }
      }
      if (!title) title = cleanTitle(slug.replace(/-/g, ' '));
      out.push({
        url: href, title, year: yearFrom(block) || yearIn(slug), tmdbId: tmdbIdOf(block), html: block,
      });
      if (out.length >= 20) return out;
    }
  }
  return out;
}

function detailUrl(base, slug, kind) {
  return `${base}/${kind === 'series' ? 'serie' : 'pelicula'}/${seriesmetroSlug(slug)}/`;
}

function requestPage(url, scoped, referer) {
  if (leftMs(scoped.deadlineAt) <= 0) return Promise.resolve(null);
  return fetchText(url, {
    referer,
    timeoutMs: cappedTimeoutMs(scoped.seriesmetroTimeoutMs || 2500, scoped.deadlineAt),
    fetchImpl: scoped.fetchImpl,
    signal: scoped.signal,
    trace: scoped.trace,
  });
}

function rankCandidates(candidates, info, kind) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    if (!candidate?.url || seen.has(candidate.url)) return false;
    seen.add(candidate.url);
    return true;
  }).map((candidate) => ({
    ...candidate,
    score: Math.max(0, ...info.names.map((name) => seriesmetroTitleScore(candidate.title, name))),
  })).sort((a, b) => b.score - a.score).slice(0, MAX_CANDIDATES);
}

async function searchCandidates(info, kind, scoped, seen) {
  const base = seriesmetroBase(scoped);
  const found = [];
  for (const name of uniqueNames(info.names).slice(0, 3)) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const search = await requestPage(`${base}/?s=${encodeURIComponent(name)}`, scoped, `${base}/`);
    if (!search) continue;
    found.push(...parseSeriesMetroSearch(search.text, base, kind));
    if (rankCandidates(found, info, kind).some((candidate) => candidate.score >= 0.75)) break;
  }
  return rankCandidates(found.filter((candidate) => !seen.has(candidate.url)), info, kind);
}

async function validDetail(candidate, info, kind, scoped) {
  const page = await requestPage(candidate.url, scoped, `${seriesmetroBase(scoped)}/`);
  if (!page) return null;
  const identity = pageIdentity(page.text, kind === 'series' ? 'series-page' : kind);
  const checked = {
    ...candidate,
    title: identity.title,
    year: identity.year || candidate.year || '',
    // Un ID TMDb de la tarjeta es evidencia adicional, no sustituye al título/año.
    html: candidate.html || '',
  };
  if (!seriesmetroIdentityOkay(checked, info, kind === 'series' ? 'series-page' : kind)) return null;
  const options = parseSeriesMetroOptions(page.text, seriesmetroBase(scoped));
  const hasPlayer = kind === 'series'
    ? /\bdata-post\s*=\s*["']\d+["']/i.test(page.text)
    : options.some((option) => option.lang);
  if (!hasPlayer) return null;
  return { page, pageUrl: page.url, identity: { title: checked.title, year: checked.year }, options };
}

async function findDetail(info, kind, parsed, scoped) {
  const base = seriesmetroBase(scoped);
  const seen = new Set();
  const tryCandidate = async (candidate) => {
    if (seen.has(candidate.url) || leftMs(scoped.deadlineAt) <= 0) return null;
    seen.add(candidate.url);
    return validDetail(candidate, info, kind, scoped);
  };
  if (parsed.slug) {
    const slug = String(parsed.slug).split('/').filter(Boolean).pop() || '';
    return tryCandidate({ url: detailUrl(base, slug, kind), title: info.names[0], year: infoFromSlug(slug).year });
  }
  // Primero los slugs del título (el sitio suele responder 200 incluso a una
  // ficha inexistente; validDetail exige identidad y reproductor).
  let slugProbes = 0;
  for (const name of uniqueNames(info.names).slice(0, 3)) {
    const slug = seriesmetroSlug(name);
    if (!slug) continue;
    const variants = info.year && !slug.endsWith(`-${info.year}`) ? [slug, `${slug}-${info.year}`] : [slug];
    for (const variant of variants) {
      if (slugProbes >= MAX_SLUGS || leftMs(scoped.deadlineAt) <= 0) break;
      slugProbes += 1;
      const detail = await tryCandidate({ url: detailUrl(base, variant, kind), title: name });
      if (detail) return detail;
    }
    if (slugProbes >= MAX_SLUGS || leftMs(scoped.deadlineAt) <= 0) break;
  }
  // Respaldo acotado para buscadores que no devuelven los slugs expected.
  const candidates = await searchCandidates(info, kind, scoped, seen);
  for (const candidate of candidates) {
    const detail = await tryCandidate(candidate);
    if (detail) return detail;
  }
  return null;
}

function episodeHref(html, base, season, episode) {
  for (const match of String(html || '').matchAll(/href=["']([^"']*\/capitulo\/[^"']*)["']/gi)) {
    const url = absoluteUrl(match[1], base);
    if (!url || !sameOrigin(url, base)) continue;
    const numbers = url.match(/temporada-(\d+)-capitulo-(\d+)/i);
    if (numbers && Number(numbers[1]) === Number(season) && Number(numbers[2]) === Number(episode)) return url;
  }
  return null;
}

function seriesPostId(html, season) {
  const source = String(html || '');
  const seasons = [...source.matchAll(/<a\b[^>]*\bdata-post=["'](\d+)["'][^>]*>/gi)];
  for (const tag of seasons) {
    const value = tag[0];
    const foundSeason = value.match(/\bdata-season=["'](\d+)["']/i)?.[1];
    if (foundSeason && Number(foundSeason) === Number(season)) return tag[1];
  }
  // Si hay varias temporadas sin `data-season`, elegir la primera sería una
  // suposición: no se hace una petición AJAX con un post posiblemente ajeno.
  if (seasons.length > 1) return '';
  return seasons[0]?.[1] || source.match(/\bdata-post=["'](\d+)["']/i)?.[1] || '';
}

async function episodeDetail(series, info, parsed, scoped) {
  const base = seriesmetroBase(scoped);
  const post = seriesPostId(series.page.text, parsed.season);
  if (!post) return null;
  let list = series.page.text;
  if (leftMs(scoped.deadlineAt) > 0) {
    const ajax = await postForm(`${base}/wp-admin/admin-ajax.php`, new URLSearchParams({
      action: 'action_select_season', post, season: String(parsed.season),
    }).toString(), {
      referer: series.page.url,
      headers: { Accept: 'text/html, */*; q=0.01' },
      timeoutMs: cappedTimeoutMs(scoped.seriesmetroTimeoutMs || 2500, scoped.deadlineAt),
      fetchImpl: scoped.fetchImpl,
      signal: scoped.signal,
    }).catch(() => null);
    if (ajax) list = ajax.text;
  }
  const href = episodeHref(list, base, parsed.season, parsed.episode)
    || episodeHref(series.page.text, base, parsed.season, parsed.episode);
  if (!href || leftMs(scoped.deadlineAt) <= 0) return null;
  const page = await requestPage(href, scoped, series.page.url);
  if (!page) return null;
  const identity = pageIdentity(page.text, 'series');
  const episodeNumber = page.text.match(/<span\b[^>]*class=["'][^"']*num-epi[^"']*["'][^>]*>\s*(\d+)x(\d+)\s*<\/span>/i);
  if (episodeNumber && (Number(episodeNumber[1]) !== Number(parsed.season) || Number(episodeNumber[2]) !== Number(parsed.episode))) return null;
  const checked = {
    title: identity.title,
    // El episodio puede no repetir el año; se hereda del detalle de serie que
    // ya pasó la validación, nunca del año de una recomendación.
    year: identity.year || series.identity.year || '',
    html: '',
  };
  if (!seriesmetroIdentityOkay(checked, info, 'series')) return null;
  const options = parseSeriesMetroOptions(page.text, base);
  if (!options.length) return null;
  return { page, pageUrl: page.url, identity, options };
}

function iframeSources(html, base) {
  const out = [];
  for (const match of String(html || '').matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    const src = tag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const value = src && (src[1] || src[2] || src[3]);
    const url = absoluteUrl(value, base);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

function streamFor(option, result, detail, parsed) {
  const safe = publicUrl(result.url);
  const media = safe && mediaFormat(safe.href);
  if (!media || !COMPATIBLE_FORMATS.has(media.format)) return null;
  const languageCode = normalizeLanguage(option.lang);
  return {
    name: streamDisplayName(['SeriesMetro', option.lang, heightLabel(result.height), media.format]),
    title: [option.lang, result.label, parsed.kind === 'series' && parsed.season != null && parsed.episode != null
      ? `S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}` : '']
      .filter(Boolean).join(' · '),
    url: safe.href,
    ...(languageCode ? { audioLanguage: languageCode } : {}),
    behaviorHints: {
      notWebReady: true,
      proxyHeaders: { request: {
        Referer: result.referer || detail.pageUrl,
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
      }, response: {} },
    },
  };
}

async function extractOptions(detail, parsed, scoped) {
  const options = (detail.options || parseSeriesMetroOptions(detail.page.text, seriesmetroBase(scoped)))
    .filter((option) => option.lang)
    .sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3))
    .slice(0, MAX_OPTIONS);
  if (!options.length || leftMs(scoped.deadlineAt) <= 0) return [];
  const extractionOpts = {
    ...scoped,
    hostTimeoutMs: cappedTimeoutMs(scoped.seriesmetroHostTimeoutMs || 2500, scoped.deadlineAt),
    hlsMasterTimeoutMs: cappedTimeoutMs(scoped.seriesmetroHlsTimeoutMs || 2500, scoped.deadlineAt),
  };
  const extracted = [];
  // Dos a la vez: evita una ráfaga de peticiones al WAF y mantiene acotado el
  // número de embeds abiertos por título.
  for (let i = 0; i < options.length; i += 2) {
    if (leftMs(scoped.deadlineAt) <= 0) break;
    const batch = await Promise.all(options.slice(i, i + 2).map(async (option) => {
      const wrapper = await requestPage(option.url, scoped, detail.pageUrl);
      if (!wrapper) return null;
      for (const frame of iframeSources(wrapper.text, option.url).slice(0, 2)) {
        const result = await extractHostStream(frame, detail.pageUrl, extractionOpts).catch(() => null);
        if (result?.url) return { option, result };
      }
      return null;
    }));
    extracted.push(...batch);
  }
  const streams = [];
  const seen = new Set();
  for (const item of extracted) {
    if (!item || seen.has(item.result.url) || streams.length >= MAX_STREAMS) continue;
    const stream = streamFor(item.option, item.result, detail, parsed);
    if (!stream) continue;
    seen.add(stream.url);
    streams.push(stream);
  }
  return streams;
}

export async function resolveSeriesMetro(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 8000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'seriesmetro');
  if (!parsed) return [];
  if (parsed.kind === 'movie' && (parsed.season != null || parsed.episode != null)) return [];
  if (parsed.kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];

  let info;
  try {
    if (parsed.slug) info = infoFromSlug(parsed.slug);
    // Cinemeta suele devolver el título original, pero SeriesMetro indexa el
    // localizado. Pide el alias sólo aquí: no encarece a los demás proveedores.
    else if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, parsed.kind, { ...scoped, nuvioFallback: true });
    else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, parsed.kind, { ...scoped, nuvioFallback: true });
  } catch { return []; }
  if (!info?.names?.length) return [];
  info = { ...info, names: uniqueNames(info.names) };

  const detail = await findDetail(info, parsed.kind, parsed, scoped);
  if (!detail) return [];
  const target = parsed.kind === 'series'
    ? await episodeDetail(detail, info, parsed, scoped)
    : detail;
  if (!target) return [];
  return extractOptions(target, parsed, scoped);
}
