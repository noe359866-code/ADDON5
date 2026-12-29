// RePelis24 (repelis24.pm) — WordPress con el tema DooPlay. El reproductor no
// está en el HTML de la ficha: se pide por AJAX al `admin-ajax.php` del tema.
//
// Cadena comprobada en vivo desde el runner (2026-12-26):
//   1. GET /?s=<título> → enlaces /pelicula/<slug>/ y /serie/<slug>/.
//   2. GET /pelicula/<slug>/ → el número de entrada sale en el HTML
//      (`data-post="204804"`, `postid`, …). En series el episodio vive en
//      /episodio/<slug>-<n>x<m>/ y su ficha trae su propio número.
//   3. POST /wp-admin/admin-ajax.php
//      `action=doo_player_ajax&post=<id>&nume=<1..4>&type=movie|tv` →
//      {"embed_url":"https://nupload.my/watch/<token>","type":"iframe"}.
//   4. `hostextract` (extractNupload) arma la playlist del CDN
//      (`https://sjN.ibra.lat/?s=…`), que responde
//      `200 application/vnd.apple.mpegurl` si se pide con
//      `Referer: https://nupload.my/` (sin él el CDN devuelve un
//      «File deleted by DMCA request» con el mismo content-type).
import { fetchText, guardedFetch, USER_AGENT } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { scoreLamovieTitle } from './lamovie.js';
import { cappedTimeoutMs, formatOf, heightLabel, leftMs, providerDeadlineAt, publicUrl, streamDisplayName } from './provider-common.js';

const MAX_EMBEDS = 4;
const MAX_STREAMS = 8;
const MIN_SCORE = 45;
const DEFAULT_DEADLINE_MS = 6000;

export function repelis24Base(opts = {}) {
  return String(opts.repelis24Base || process.env.REPELIS24_BASE || 'https://repelis24.pm').replace(/\/+$/, '');
}

export function repelis24SearchUrl(base, query, subtype = 'movies') {
  const root = String(base || '').replace(/\/+$/, '');
  return `${root}/wp-json/wp/v2/search?search=${encodeURIComponent(String(query || ''))}&per_page=12&subtype=${subtype}`;
}

const ARTICLES = /^(?:the|a|an|el|la|los|las|un|una)\s+/i;

/**
 * Consultas a probar para un título: el nombre tal cual y sin artículo inicial
 * («The Matrix» → también «Matrix»), porque el buscador del sitio es literal.
 */
export function repelis24Queries(names) {
  const out = [];
  const seen = new Set();
  for (const name of Array.isArray(names) ? names : []) {
    for (const query of [name, String(name || '').replace(ARTICLES, '')]) {
      const limpio = String(query || '').trim();
      const clave = limpio.toLowerCase();
      if (!limpio || seen.has(clave)) continue;
      seen.add(clave);
      out.push(limpio);
    }
  }
  return out.slice(0, 3);
}

/** Resultados de `/wp-json/wp/v2/search`: [{url, kind, title, slug, year}]. */
export function repelis24RestCandidates(payload, base) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(payload) ? payload : []) {
    let url = String(item?.url || '');
    if (!/^https?:\/\//i.test(url)) url = new URL(url || '/', `${String(base || '').replace(/\/+$/, '')}/`).toString();
    if (!/\/(pelicula|serie)\//.test(url) || seen.has(url)) continue;
    seen.add(url);
    const kind = /\/serie\//.test(url) ? 'series' : 'movie';
    const slug = (url.match(/\/(?:pelicula|serie)\/([^/?#]+)/) || [])[1] || '';
    const title = String(item?.title || slug.replace(/-/g, ' ')).replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').trim();
    out.push({
      url: url.endsWith('/') ? url : `${url}/`,
      kind,
      slug,
      title,
      year: Number((slug.match(/-(19\d{2}|20\d{2})$/) || [])[1]) || undefined,
    });
  }
  return out;
}

/** Fichas de una búsqueda: /pelicula|serie/<slug>/ con su título legible. */
export function repelis24Candidates(html, base) {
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

export function pickRepelis24Item(candidates, kind, info) {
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

/** Número de entrada de WordPress que aparece en el HTML de una ficha. */
export function repelis24PostId(html) {
  const text = String(html || '');
  const match =
    text.match(/\bpostid-(\d{2,8})/i) ||
    text.match(/data-(?:post|post-id|movie|id)\s*=\s*["']?(\d{2,8})/i) ||
    text.match(/(?:postid|post_id|data-post-id)\s*[:=]\s*["']?(\d{2,8})/i) ||
    text.match(/wp-json\/wp\/v2\/(?:movies|tvshows|episodes)\/(\d{2,8})/i);
  return match ? match[1] : '';
}

/** `embed_url` de la respuesta JSON del AJAX de DooPlay. */
export function repelis24EmbedUrl(payload) {
  const raw = typeof payload === 'string' ? (() => { try { return JSON.parse(payload); } catch { return null; } })() : payload;
  let url = String(raw?.embed_url || '');
  if (url.startsWith('//')) url = `https:${url}`;
  return /^https?:\/\//i.test(url) ? url : '';
}

/** Episodio de la serie que corresponde a temporada/episodio pedidos. */
export function repelis24EpisodeUrl(html, season, episode) {
  const wanted = `-${Number(season)}x${Number(episode)}/`;
  for (const match of String(html || '').matchAll(/href="([^"]*\/episodio\/[^"]+)"/gi)) {
    const url = match[1].replace(/&amp;/g, '&');
    if (!url.replace(/\/+$/, '/').endsWith(wanted)) continue;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('//')) return `https:${url}`;
  }
  return '';
}

function streamOf(result, { kind, season, episode }) {
  const stream = {
    name: streamDisplayName(['RePelis24', 'Latino', heightLabel(result.height), result.format || formatOf(result.url)]),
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
    timeoutMs: cappedTimeoutMs(opts.repelis24TimeoutMs || 4500, opts.deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return page && page.status >= 200 && page.status < 300 ? page : null;
}

/** Una entrada del AJAX de DooPlay (o null). */
async function playerEmbed(base, post, nume, type, opts) {
  const res = await guardedFetch(`${base}/wp-admin/admin-ajax.php`, {
    method: 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${base}/`,
      Origin: base,
    },
    body: new URLSearchParams({ action: 'doo_player_ajax', post: String(post), nume: String(nume), type }).toString(),
    timeoutMs: cappedTimeoutMs(opts.repelis24TimeoutMs || 4500, opts.deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!res || !res.ok) return '';
  return repelis24EmbedUrl(res.json && typeof res.json === 'object' ? res.json : res.text);
}

/**
 * Resuelve `repelis24:<imdb|tmdb>[:temporada:episodio]` (o `pelicula/<slug>`).
 * Sin medio directo verificado devuelve [].
 */
export async function resolveRepelis24(type, rawId, opts = {}) {
  const base = repelis24Base(opts);
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_DEADLINE_MS);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'repelis24');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  let info = null;
  if (parsed.slug) {
    const words = parsed.slug.replace(/^\/?(?:pelicula|serie|episodio)\//, '').replace(/-/g, ' ').trim();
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
    item = { url: new URL(`/${parsed.slug.replace(/\/+$/, '')}/`, `${base}/`).toString() };
  } else {
    const subtype = kind === 'series' ? 'tvshows' : 'movies';
    const searchWith = async (infoRef) => {
      for (const query of repelis24Queries(infoRef.names)) {
        if (leftMs(deadlineAt) <= 0) return null;
        const page = await getPage(repelis24SearchUrl(base, query, subtype), base, scoped);
        let candidatos = [];
        if (page) {
          try {
            candidatos = repelis24RestCandidates(JSON.parse(page.text), base);
          } catch {
            candidatos = [];
          }
        }
        if (!candidatos.length) {
          // Respaldo: la búsqueda del tema (`/?s=`) cuando la API REST no lista.
          const tema = await getPage(repelis24SearchUrl(base, query, subtype).replace(/\/wp-json\/wp\/v2\/search.*$/, `/?s=${encodeURIComponent(query)}`), base, scoped);
          if (tema) candidatos = repelis24Candidates(tema.text, base);
        }
        const found = pickRepelis24Item(candidatos, kind, infoRef);
        if (found) return found;
      }
      return null;
    };
    item = await searchWith(info);
    // Igual que en PelisPlusHD: el buscador va por el título localizado y
    // Cinemeta solo da el inglés. Reintento con el alias de Nuvio delante.
    if (!item && parsed.imdbId && leftMs(deadlineAt) > 0) {
      const localized = await withLocalizedTitleInfo(info, kind, scoped);
      if (localized && localized !== info) item = await searchWith(localized);
    }
  }
  if (!item?.url || leftMs(deadlineAt) <= 0) return [];

  let watchUrl = item.url;
  if (kind === 'series') {
    const serie = await getPage(item.url, base, scoped);
    const found = serie ? repelis24EpisodeUrl(serie.text, season, episode) : '';
    if (!found) return [];
    watchUrl = found;
  }
  const ficha = await getPage(watchUrl, base, scoped);
  if (!ficha) return [];
  const post = repelis24PostId(ficha.text);
  if (!post) return [];

  const type4 = kind === 'series' ? 'tv' : 'movie';
  const embeds = [];
  for (let nume = 1; nume <= MAX_EMBEDS; nume += 1) {
    if (leftMs(deadlineAt) <= 0) break;
    const embed = await playerEmbed(base, post, nume, type4, scoped);
    if (embed) embeds.push(embed);
  }
  if (!embeds.length) return [];

  const extracted = await Promise.all(
    embeds.map(async (url) => ({ url, result: await extractHostStream(url, `${base}/`, scoped).catch(() => null) })),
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
