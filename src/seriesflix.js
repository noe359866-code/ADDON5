// SeriesFlix (seriesflixhd.casa) — portado de esencial-providers
// (flat/seriesflix.js) y adaptado a las convenciones del repo.
//
// Sin buscador útil: sondea /pelicula/<slug>/ o /episodio/<slug>-<s>x<e> con
// los slugs de los títulos TMDB y acepta la primera página cuyo año de ficha
// no contradiga el buscado. Los servidores vienen en bloques por idioma
// (.drpdn) con data-url en base64 (a veces envuelto en /iframe/?url=…); se
// entregan solo Latino/Castellano extraídos a directo con hostextract
// (incluido Nupload). Nunca se entrega la URL del embed.
import { fetchText } from './http.js';
import { extractHostStream, b64Decode } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, heightLabel, leftMs, plain, providerDeadlineAt, publicUrl, formatOf, streamDisplayName } from './provider-common.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };

export function seriesflixBase(opts = {}) {
  return String(opts.seriesflixBase || process.env.SERIESFLIX_BASE || 'https://seriesflixhd.casa').replace(/\/+$/, '');
}

async function getPage(url, scoped, referer) {
  if (leftMs(providerDeadlineAt(scoped, 10000)) <= 0) return null;
  return fetchText(url, {
    referer,
    timeoutMs: cappedTimeoutMs(scoped.seriesflixTimeoutMs || 7000, providerDeadlineAt(scoped, 10000)),
    fetchImpl: scoped.fetchImpl,
    trace: scoped.trace,
  });
}

/** Slug del sitio a partir de un título (el mismo de flatSlug). */
export function seriesflixSlug(title) {
  return String(title || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function slugCandidates(names) {
  const out = [];
  for (const name of names || []) {
    const slug = seriesflixSlug(name);
    if (slug && !out.includes(slug)) out.push(slug);
  }
  return out.slice(0, 4);
}

/** Año de la ficha: en episodios puede ser posterior al estreno de la serie. */
export function seriesflixPageYearOk(html, year) {
  const match = String(html || '').match(/<span[^>]*\bclass="Date"[^>]*>\s*(\d{4})\s*<\/span>/i)
    || String(html || '').match(/<span class="Date">(\d{4})<\/span>/);
  if (!match) return !year;
  if (!year) return true;
  return parseInt(match[1], 10) >= Number(year) - 1;
}

function unwrapIframeUrl(url) {
  const match = /^https?:\/\/[^/]+\/iframe\/?\?url=([^&]+)/i.exec(url);
  if (!match) return url;
  try {
    const inner = decodeURIComponent(match[1]);
    return /^https?:\/\//i.test(inner) ? inner : url;
  } catch {
    return url;
  }
}

/** Filas de servidor de la página: [{url, lang, quality, server}]. */
export function parseSeriesflixRows(html) {
  const out = [];
  const blocks = String(html || '').split(/<div\b[^>]*\bclass="[^"]*\bdrpdn\b[^"]*"[^>]*>/i).slice(1);
  for (const block of blocks) {
    const langMatch = block.match(/<span>\s*([^<]+?)\s*<span>\s*Idioma\s*<\/span>/i);
    if (!langMatch) continue;
    const lang = plain(langMatch[1]);
    const re = /data-url="([^"]+)"[^>]*>([\s\S]*?)<\/div>/g;
    let match;
    while ((match = re.exec(block)) !== null) {
      let decoded = '';
      try {
        decoded = b64Decode(match[1]);
      } catch {
        decoded = '';
      }
      const url = unwrapIframeUrl(decoded.trim());
      if (!/^https?:\/\//i.test(url)) continue;
      const info = (((match[2].match(/<span>[^<]*<span>([^<]*)<\/span><\/span>/) || [])[1] || '')).split('•');
      out.push({ url, lang, quality: plain(info[0] || ''), server: plain(info[1] || '') });
    }
  }
  return out;
}

/** Etiqueta de idioma de la fila → 'Latino'|'Castellano'|null (Subtitulado fuera). */
export function seriesflixLanguage(label) {
  const k = normalizeName(label);
  if (!k) return null;
  if (/\b(sub|subs|vose|subtitulado|subtitulada)\b/.test(k)) return null;
  if (/\b(lat|latino|latam)\b/.test(k)) return 'Latino';
  if (/\b(cast|castellano|esp)\b/.test(k)) return 'Castellano';
  return null;
}

function qualityHeight(quality) {
  const m = String(quality || '').match(/(\d{3,4})\s*p/i);
  return m ? heightLabel(Number(m[1])) : '';
}

function directStream(lang, row, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName(['SeriesFlix', lang, heightLabel(extracted.height) || qualityHeight(row?.quality), formatOf(extracted.url)]),
    title: [lang, extracted.label || row?.server, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  if (extracted.referer) {
    stream.behaviorHints.proxyHeaders = { request: { Referer: extracted.referer } };
  }
  const languageCode = normalizeLanguage(lang);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

export async function resolveSeriesFlix(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  const base = seriesflixBase(opts);
  const parsed = parsePrefixedId(raw, type, 'seriesflix');
  const isSiteUrl = /^https?:\/\/(?:www\.)?seriesflixhd\.casa\//i.test(raw);
  if (!parsed && !isSiteUrl) return [];
  const kind = parsed ? parsed.kind : (type === 'series' ? 'series' : 'movie');
  const season = parsed?.season;
  const episode = parsed?.episode;
  if (kind === 'series' && !isSiteUrl && (season == null || episode == null)) return [];

  let page = null;
  if (isSiteUrl) {
    page = await getPage(raw, scoped, `${base}/`);
    if (!page) return [];
  } else {
    let info = null;
    if (parsed.slug) {
      const words = parsed.slug.replace(/-/g, ' ').trim();
      if (!words) return [];
      info = { names: [words], year: undefined };
    } else if (parsed.imdbId) {
      info = await getTitleInfo(parsed.imdbId, kind, scoped);
    } else if (parsed.tmdbId) {
      info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
    }
    if (!info?.names?.length) return [];

    for (const slug of slugCandidates(info.names)) {
      if (leftMs(deadlineAt) <= 0) break;
      const path = kind === 'series'
        ? `${base}/episodio/${slug}-${season}x${episode}`
        : `${base}/pelicula/${slug}/`;
      const candidate = await getPage(path, scoped, `${base}/`);
      if (!candidate) continue;
      if (!seriesflixPageYearOk(candidate.text, info.year)) continue;
      page = candidate;
      break;
    }
    if (!page) return [];
  }

  const pageUrl = page.url || base;
  const usable = [];
  const seen = new Set();
  for (const row of parseSeriesflixRows(page.text)) {
    const lang = seriesflixLanguage(row.lang);
    if (!lang || seen.has(row.url)) continue;
    seen.add(row.url);
    usable.push({ ...row, lang });
  }
  usable.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));
  if (!usable.length) return [];

  const streams = [];
  const seenStreams = new Set();
  for (const row of usable.slice(0, MAX_EXTRACTS)) {
    if (leftMs(deadlineAt) <= 0) break;
    let result = await extractHostStream(row.url, pageUrl, scoped);
    if (!result) {
      // Algunos hosts responden con un redirect JS hacia el espejo; se sigue una vez.
      const hop = await getPage(row.url, scoped, pageUrl);
      const target = hop?.text.match(/window\.location\.href\s*=\s*'(https?:\/\/[^']+)'/)?.[1];
      if (target) result = await extractHostStream(target, pageUrl, scoped);
    }
    if (!result?.url || seenStreams.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    seenStreams.add(result.url);
    streams.push(directStream(row.lang, row, result, kind, season, episode));
  }
  return streams;
}
