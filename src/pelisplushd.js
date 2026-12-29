// PelisPlusHD (pelisplushd1.ws) — clon de PelisPlus que sirve el reproductor
// desde el envoltorio `nupload`.
//
// Cadena comprobada en vivo desde el runner (2026-12-26):
//   1. GET /?s=<título> → HTML con enlaces /pelicula/<slug>/ y /serie/<slug>/.
//   2. GET /pelicula/<slug>/ → cada reproductor viene como
//      `<div … data-server="<base64>">`; al decodificar sale el embed
//      (`https://nupload.my/watch/<token>`). En series la ficha es
//      /serie/<slug>/temporada/<n>/capitulo/<m>/ con el mismo `data-server`.
//   3. `hostextract` (extractNupload) arma la playlist del CDN
//      (`https://sjN.ibra.lat/?s=…`) y devuelve `200 application/vnd.apple.mpegurl`.
//
// El CDN solo entrega la playlist con `Referer: https://nupload.my/`; sin él
// responde 200 con un «File deleted by DMCA request». Por eso cada stream sale
// con ese `Referer` en `proxyHeaders` y `notWebReady`.
import { fetchText } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { scoreLamovieTitle } from './lamovie.js';
import { cappedTimeoutMs, formatOf, heightLabel, leftMs, providerDeadlineAt, publicUrl, streamDisplayName } from './provider-common.js';

const MAX_EXTRACTS = 4;
const MAX_STREAMS = 8;
const MIN_SCORE = 45;
const DEFAULT_DEADLINE_MS = 6000;

export function pelisplushdBase(opts = {}) {
  return String(opts.pelisplushdBase || process.env.PELISPLUSHD_BASE || 'https://pelisplushd1.ws').replace(/\/+$/, '');
}

export function pelisplushdSearchUrl(base, query) {
  return `${String(base || '').replace(/\/+$/, '')}/?s=${encodeURIComponent(String(query || ''))}`;
}

/** Temporada de la serie (`/temporada/<slug>-<n>/`) a partir de su ficha. */
export function pelisplushdSeasonUrl(html, base, slug, season) {
  const suffix = `-${Number(season)}/`;
  for (const match of String(html || '').matchAll(/href="([^"]*\/temporada\/[^"]+)"/gi)) {
    const url = match[1].replace(/&amp;/g, '&');
    if (!url.replace(/\/+$/, '/').endsWith(suffix)) continue;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('//')) return `https:${url}`;
    return new URL(url, `${String(base || '').replace(/\/+$/, '')}/`).toString();
  }
  return `${String(base || '').replace(/\/+$/, '')}/temporada/${slug}${suffix}`;
}

/** Episodio (`/episodio/<slug>-<n>x<m>/`) a partir de la página de temporada. */
export function pelisplushdEpisodeUrl(html, base, slug, season, episode) {
  const suffix = `-${Number(season)}x${Number(episode)}/`;
  for (const match of String(html || '').matchAll(/href="([^"]*\/episodio\/[^"]+)"/gi)) {
    const url = match[1].replace(/&amp;/g, '&');
    if (!url.replace(/\/+$/, '/').endsWith(suffix)) continue;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('//')) return `https:${url}`;
    return new URL(url, `${String(base || '').replace(/\/+$/, '')}/`).toString();
  }
  return `${String(base || '').replace(/\/+$/, '')}/episodio/${slug}${suffix}`;
}

/**
 * Fichas que ofrece una búsqueda: [/pelicula|serie/<slug>/] con su título
 * legible (las palabras del slug) para poder casarlas con el título pedido.
 */
export function pelisplushdCandidates(html, base) {
  const out = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/href="([^"]*\/(pelicula|serie)\/([^"?#]+?)\/?)"/gi)) {
    const kind = String(match[2]).toLowerCase();
    const slug = match[3].replace(/\/+$/, '');
    if (!slug) continue;
    let url;
    try {
      url = new URL(match[1], `${String(base || '').replace(/\/+$/, '')}/`).toString();
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({
      url: url.endsWith('/') ? url : `${url}/`,
      kind: kind === 'serie' ? 'series' : 'movie',
      slug,
      title: slug.replace(/-/g, ' ').replace(/\s+/g, ' ').trim(),
      year: Number((slug.match(/-(19\d{2}|20\d{2})$/) || [])[1]) || undefined,
    });
  }
  return out;
}

/** Consultas a probar: el nombre tal cual y sin artículo inicial. */
export function pelisplushdQueries(names) {
  const out = [];
  const seen = new Set();
  for (const name of Array.isArray(names) ? names : []) {
    for (const query of [name, String(name || '').replace(/^(?:the|a|an|el|la|los|las|un|una)\s+/i, '')]) {
      const limpio = String(query || '').trim();
      const clave = limpio.toLowerCase();
      if (!limpio || seen.has(clave)) continue;
      seen.add(clave);
      out.push(limpio);
    }
  }
  return out.slice(0, 3);
}

/** Ficha del sitio que corresponde al título pedido (tipo, nombre y año). */
export function pickPelisplushdItem(candidates, kind, info) {
  const wanted = kind === 'series' ? 'series' : 'movie';
  const names = Array.isArray(info?.names) ? info.names.filter(Boolean) : [];
  const primary = names[0] || '';
  const original = names[1] || primary;
  const exactos = new Set(names.map((name) => normalizeName(name)).filter(Boolean));
  let best = null;
  for (const item of Array.isArray(candidates) ? candidates : []) {
    if (item.kind !== wanted) continue;
    const score = scoreLamovieTitle(item.title, primary, original, info?.year ?? item.year) +
      (exactos.has(normalizeName(item.title)) ? 20 : 0) +
      (item.year && info?.year && Number(item.year) === Number(info.year) ? 15 : 0);
    if (!best || score > best.score) best = { item, score };
  }
  return best && best.score >= MIN_SCORE ? best.item : null;
}

/** URLs de los reproductores de una ficha (`data-server` en base64 o plano). */
export function pelisplushdServers(html) {
  const out = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/data-server="([^"]+)"/gi)) {
    const raw = match[1].replace(/&amp;/g, '&').trim();
    let url = /^https?:\/\//i.test(raw) ? raw : '';
    if (!url) {
      try {
        url = Buffer.from(raw, 'base64').toString('utf8').trim();
      } catch {
        url = '';
      }
    }
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  // Respaldo: iframes que apunten directamente al envoltorio.
  for (const match of String(html || '').matchAll(/<iframe[^>]+src="([^"]*nupload[^"]*)"/gi)) {
    const url = match[1].replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function streamOf(result, { kind, season, episode }) {
  const stream = {
    name: streamDisplayName(['PelisPlusHD', 'Latino', heightLabel(result.height), result.format || formatOf(result.url)]),
    title: [
      'Latino',
      result.label || hostLabelOf(result.url),
      kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    url: result.url,
    behaviorHints: { notWebReady: true },
    audioLanguage: 'es',
  };
  if (result.referer) stream.behaviorHints.proxyHeaders = { request: { Referer: result.referer } };
  return stream;
}

async function getPage(url, base, opts) {
  const page = await fetchText(url, {
    referer: `${base}/`,
    timeoutMs: cappedTimeoutMs(opts.pelisplushdTimeoutMs || 4500, opts.deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return page && page.status >= 200 && page.status < 300 ? page : null;
}

/**
 * Resuelve `pelisplushd:<imdb|tmdb>[:temporada:episodio]` (o un slug propio).
 * Sin medio directo verificado devuelve [].
 */
export async function resolvePelisplushd(type, rawId, opts = {}) {
  const base = pelisplushdBase(opts);
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_DEADLINE_MS);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'pelisplushd');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  let info = null;
  if (parsed.slug) {
    const words = parsed.slug.replace(/^\/?(?:pelicula|serie)\//, '').replace(/-/g, ' ').trim();
    if (!words) return [];
    info = { names: [words], year: undefined };
  } else if (parsed.imdbId) {
    info = await getTitleInfo(parsed.imdbId, kind, scoped);
  } else if (parsed.tmdbId) {
    info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
  }
  if (!info || !info.names?.length) return [];

  let item = null;
  if (parsed.slug && /^(?:pelicula|serie)\//.test(parsed.slug)) {
    item = { url: new URL(`/${parsed.slug.replace(/\/+$/, '')}/`, `${base}/`).toString(), kind };
  } else {
    const searchWith = async (infoRef) => {
      const names = [...new Set((infoRef.names || []).filter(Boolean))];
      for (const name of pelisplushdQueries(names)) {
        if (leftMs(deadlineAt) <= 0) return null;
        const page = await getPage(pelisplushdSearchUrl(base, name), base, scoped);
        if (!page) continue;
        const found = pickPelisplushdItem(pelisplushdCandidates(page.text, base), kind, infoRef);
        if (found) return found;
      }
      return null;
    };
    item = await searchWith(info);
    // El buscador es literal y el catálogo va en el título localizado: con
    // el inglés de Cinemeta no hay candidata que puntuar. Reintento con el
    // alias de Nuvio, que además pasa a ser el título principal al puntuar.
    if (!item && parsed.imdbId && leftMs(deadlineAt) > 0) {
      const localized = await withLocalizedTitleInfo(info, kind, scoped);
      if (localized && localized !== info) item = await searchWith(localized);
    }
  }
  if (!item?.url || leftMs(deadlineAt) <= 0) return [];

  let watchUrl = item.url;
  if (kind === 'series') {
    const serie = await getPage(item.url, base, scoped);
    if (!serie) return [];
    const slug = String(item.slug || '');
    const seasonUrl = pelisplushdSeasonUrl(serie.text, base, slug, season);
    const temporada = await getPage(seasonUrl, base, scoped);
    if (!temporada) return [];
    watchUrl = pelisplushdEpisodeUrl(temporada.text, base, slug, season, episode);
  }
  const ficha = await getPage(watchUrl, base, scoped);
  if (!ficha) return [];
  const servers = pelisplushdServers(ficha.text).slice(0, MAX_EXTRACTS);
  if (!servers.length) return [];

  const extracted = await Promise.all(
    servers.map(async (url) => ({ url, result: await extractHostStream(url, `${base}/`, scoped).catch(() => null) })),
  );
  const streams = [];
  const seen = new Set();
  for (const { result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    seen.add(result.url);
    streams.push(streamOf(result, { kind, season, episode }));
  }
  return streams;
}
