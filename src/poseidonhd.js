// PoseidonHD2 (poseidonhd2.co) — portado de Master-HLS (PR #18,
// src/providers/poseidon.js) y adaptado a las convenciones del repo (sin
// cheerio: regex + htmlscan; fetchText/postForm de http.js).
//
// Next.js: /pelicula/{tmdb}/{slug} y /serie/{tmdb}/{slug} embeben
// __NEXT_DATA__ con pageProps.thisMovie.videos / pageProps.episode.videos
// agrupados por idioma (latino/spanish/english). Cada video
// { cyberlocker, result, quality } apunta a player.php, que expone
// `var url = '<embed real>'` (token relativo → POST a r.php; fs.* → r.php?h=…).
// El embed real se extrae con hostextract. Solo se entregan Latino y
// Castellano con medio directo verificado: nunca el embed ni los de inglés.
//
// La búsqueda (/search?q=…) se casa primero por el ID de TMDB que lleva cada
// URL de detalle (exacto) y solo después por título+año; sin coincidencia
// fiable no se entrega nada, igual que en los demás proveedores latinos.
import { fetchText, postForm } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, heightLabel, leftMs, plain, providerDeadlineAt, publicUrl, formatOf, streamDisplayName } from './provider-common.js';
import { scanAnchors } from './htmlscan.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const PLAYER_RE = /player\.poseidon|\/player\.php/i;
const EMBED_HOST_RE =
  /streamwish|hlswish|wishembed|wishfast|awish|vidhide|filelions|luluvdo|morencius|voe\.|voesx|\bvoe\b|filemoon|streamtape|strtape|strp2p|dood|mixdrop|uqload|okru|ok\.ru|yourupload|vimeos|vidmoly|vidguard|earnvids|goodstream|lacloud/i;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };

export function poseidonBase(opts = {}) {
  return String(opts.poseidonBase || opts.poseidonhdBase || process.env.POSEIDONHD_BASE || 'https://www.poseidonhd2.co').replace(/\/+$/, '');
}

function timeoutOf(opts) {
  return opts.poseidonTimeoutMs || 6000;
}

async function getPage(url, opts) {
  let origin;
  try { origin = new URL(String(url)).origin; } catch { origin = undefined; }
  const res = await fetchText(String(url), {
    referer: origin,
    timeoutMs: cappedTimeoutMs(timeoutOf(opts), providerDeadlineAt(opts, 10000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return res ? { html: res.text, url: res.url } : null;
}

/**
 * Clave de idioma de PoseidonHD → nombre visible ('Latino'|'Castellano') o
 * null para lo demás (english/subtitulado/original no son doblaje).
 */
export function poseidonLanguage(key) {
  const k = normalizeName(key);
  if (k === 'lat' || /latino|latinoamerica/.test(k)) return 'Latino';
  if (k === 'es' || /castellano|espanol|espana|spanish/.test(k)) return 'Castellano';
  return null;
}

/** Parse del JSON __NEXT_DATA__ de una página de PoseidonHD. */
export function parsePoseidonNextData(html) {
  const m = String(html || '').match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/** Mapa de videos por idioma de una ficha o episodio ya parseado. */
export function poseidonVideos(data, kind) {
  const pp = data?.props?.pageProps || {};
  const node = kind === 'movie' ? pp.thisMovie : pp.episode;
  const videos = node?.videos;
  return videos && typeof videos === 'object' ? videos : null;
}

/** Enlaces de detalle (con su TMDB) de una página de búsqueda. */
export function parsePoseidonSearch(html, baseUrl) {
  const out = [];
  const seen = new Set();
  for (const anchor of scanAnchors(html)) {
    const href = anchor.href || '';
    const m = href.match(/\/(pelicula|serie)\/(\d+)\/([a-z0-9-]+)/i);
    if (!m) continue;
    let abs;
    try { abs = new URL(href, baseUrl).href; } catch { continue; }
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({
      type: m[1].toLowerCase() === 'pelicula' ? 'movie' : 'series',
      tmdbId: m[2],
      slug: m[3],
      url: abs,
      title: plain(anchor.attrs.title || '') || anchor.text,
    });
  }
  return out;
}

/**
 * Resultado para este contenido: primero el TMDB exacto de la URL; si no hay
 * TMDB conocido, título exacto (normalizado) con año compatible; el difuso
 * por inclusión solo sin TMDB contra el que contrastar.
 */
export function pickPoseidonResult(results, media) {
  const want = media?.kind === 'movie' ? 'movie' : 'series';
  const pool = (results || []).filter((r) => r.type === want);
  if (media?.tmdbId) {
    const byId = pool.find((r) => String(r.tmdbId) === String(media.tmdbId));
    if (byId) return byId;
  }
  const names = (media?.names || []).map((n) => normalizeName(n)).filter(Boolean);
  if (!names.length) return null;
  const yearOk = (title) => {
    if (!media.year) return true;
    const y = String(title || '').match(/\b(?:19|20)\d{2}\b/)?.[0];
    return !y || y === String(media.year);
  };
  const exact = pool.find((r) => names.includes(normalizeName(r.title)) && yearOk(r.title));
  if (exact) return exact;
  if (media?.tmdbId) return null;
  return pool.find((r) => {
    const n = normalizeName(r.title);
    return yearOk(r.title) && n.length > 3 && names.some((name) => n.includes(name) || name.includes(n));
  }) || null;
}

/** URL de episodio desde la de la serie: …/temporada/{s}/episodio/{e}. */
export function poseidonEpisodePath(seriesUrl, season, episode) {
  const u = new URL(seriesUrl);
  const base = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${base}/temporada/${Number(season)}/episodio/${Number(episode)}`;
}

function siteTarget(raw, base) {
  let u;
  let b;
  try {
    u = new URL(String(raw));
    b = new URL(base);
  } catch {
    return null;
  }
  const root = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
  if (root(u.hostname) !== root(b.hostname)) return null;
  if (!/\/(pelicula|serie)\/\d+\/[a-z0-9-]+/i.test(u.pathname)) return null;
  const ep = u.pathname.match(/\/temporada\/(\d+)\/episodio\/(\d+)/i);
  return {
    url: u.href,
    kind: /\/serie\//i.test(u.pathname) ? 'series' : 'movie',
    season: ep ? Number(ep[1]) : undefined,
    episode: ep ? Number(ep[2]) : undefined,
  };
}

/**
 * Resuelve la URL `result` de un video al embed real: si ya es un host
 * conocido pasa tal cual; si es player.php se lee `var url`; un token
 * relativo se canjea con POST a {origen}/r.php y un fs.* con POST ?h=…
 * (cadena de Master-HLS, a su vez de los canales alfa de Kodi).
 */
export async function resolvePoseidonEmbed(resultUrl, baseUrl, opts = {}) {
  const o = typeof opts === 'number' ? { poseidonTimeoutMs: opts } : opts;
  const timeoutMs = cappedTimeoutMs(o.poseidonTimeoutMs || 6000, providerDeadlineAt(o, 10000));
  const url = String(resultUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  if (EMBED_HOST_RE.test(url) && !PLAYER_RE.test(url)) return url;

  const res = await fetchText(url, {
    referer: `${baseUrl}/`,
    timeoutMs,
    fetchImpl: o.fetchImpl,
    trace: o.trace,
  });
  if (!res) return EMBED_HOST_RE.test(url) ? url : null;

  const m = res.text.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i);
  if (!m) return EMBED_HOST_RE.test(url) ? url : null;
  let real = m[1];

  if (!/^https?:\/\//i.test(real)) {
    let origin = baseUrl;
    try { origin = new URL(res.url || url).origin; } catch { /* se conserva la base */ }
    const post = await postForm(`${origin}/r.php`, `data=${encodeURIComponent(real)}`, {
      referer: res.url || url,
      timeoutMs,
      fetchImpl: o.fetchImpl,
      trace: o.trace,
    });
    if (post) {
      const finalUrl = post.url && !/\/r\.php$/i.test(post.url) ? post.url : null;
      real = finalUrl || post.text.match(/https?:\/\/[^\s'"<>]+/)?.[0] || real;
    }
  }

  if (/^https?:\/\/fs\./i.test(real)) {
    const hid = (real.match(/[?&]h=([A-Za-z0-9]+)/) || [])[1];
    if (hid) {
      let fsOrigin = null;
      try { fsOrigin = new URL(real).origin; } catch { fsOrigin = null; }
      if (fsOrigin) {
        const post = await postForm(`${fsOrigin}/r.php`, `h=${encodeURIComponent(hid)}`, {
          referer: real,
          timeoutMs,
          fetchImpl: o.fetchImpl,
          trace: o.trace,
        });
        if (post?.url && !/\/r\.php$/i.test(post.url)) real = post.url;
      }
    }
  }

  return /^https?:\/\//i.test(real) ? real : null;
}

function directStream(lang, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName(['PoseidonHD', lang, heightLabel(extracted.height), formatOf(extracted.url)]),
    title: [lang, extracted.label, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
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

export async function resolvePoseidonHD(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  const base = poseidonBase(opts);
  let pageUrl = null;
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = siteTarget(raw, base);
  if (site) {
    pageUrl = site.url;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'poseidonhd');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;

    if (parsed.slug) {
      const slug = parsed.slug.replace(/^\/+/, '');
      pageUrl = /\//.test(slug) ? `${base}/${slug}` : `${base}/${kind === 'series' ? 'serie' : 'pelicula'}/${slug}`;
      if (/\/(serie|pelicula)\//i.test(pageUrl)) kind = /\/serie\//i.test(pageUrl) ? 'series' : 'movie';
    } else {
      let info = null;
      if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, scoped);
      else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
      if (!info || !info.names?.length) return [];

      const media = { kind, tmdbId: parsed.tmdbId || info.tmdbId || '', names: info.names, year: info.year };
      let matched = null;
      const searchByNames = async (names) => {
        for (const name of names) {
          if (leftMs(deadlineAt) <= 0) return null;
          const page = await getPage(`${base}/search?q=${encodeURIComponent(name)}`, scoped);
          if (!page) continue;
          const found = pickPoseidonResult(parsePoseidonSearch(page.html, page.url), media);
          if (found) return found;
        }
        return null;
      };
      matched = await searchByNames(info.names);
      // Su buscador indexa el título localizado: con el inglés de Cinemeta
      // puede no devolver la ficha aunque la URL lleve el TMDb exacto. Se
      // reintenta con el alias de Nuvio antes de rendirse (ver titleinfo).
      if (!matched && parsed.imdbId && leftMs(deadlineAt) > 0) {
        const localized = await withLocalizedTitleInfo(info, kind, scoped);
        if (localized && localized !== info) {
          media.names = localized.names;
          media.year = media.year || localized.year;
          const tried = new Set(info.names.map((name) => normalizeName(name)));
          matched = await searchByNames(
            (localized.names || []).filter((name) => !tried.has(normalizeName(name))),
          );
        }
      }
      if (!matched) return [];
      pageUrl = matched.url;
    }
  }

  if (kind === 'series') {
    if (season == null || episode == null) {
      const ep = String(pageUrl).match(/\/temporada\/(\d+)\/episodio\/(\d+)/i);
      if (ep) {
        season = Number(ep[1]);
        episode = Number(ep[2]);
      } else {
        return [];
      }
    }
    if (!/\/temporada\/\d+\/episodio\/\d+/i.test(pageUrl)) {
      pageUrl = poseidonEpisodePath(pageUrl, season, episode);
    }
  }

  if (leftMs(deadlineAt) <= 0) return [];
  const page = await getPage(pageUrl, scoped);
  if (!page) return [];
  const videos = poseidonVideos(parsePoseidonNextData(page.html), kind);
  if (!videos) return [];

  const embeds = [];
  for (const [langKey, list] of Object.entries(videos)) {
    const lang = poseidonLanguage(langKey);
    if (!lang || !Array.isArray(list)) continue;
    for (const v of list) {
      if (!v || typeof v.result !== 'string' || !/^https?:\/\//i.test(v.result)) continue;
      embeds.push({ result: v.result, lang });
    }
  }
  if (!embeds.length) return [];
  // Primero lo más valioso (Latino, luego Castellano) por si el presupuesto
  // corta la ronda: que no se pierda el doblaje por resolver otro idioma.
  embeds.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));

  const streams = [];
  const seen = new Set();
  for (const emb of embeds.slice(0, MAX_EXTRACTS)) {
    if (streams.length >= MAX_STREAMS || leftMs(deadlineAt) <= 0) break;
    const real = await resolvePoseidonEmbed(emb.result, base, scoped);
    if (!real || seen.has(real)) continue;
    seen.add(real);
    const referer = PLAYER_RE.test(emb.result) ? emb.result : `${base}/`;
    let extracted = await extractHostStream(real, referer, scoped);
    if (!extracted && /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(real) && publicUrl(real)) {
      extracted = { url: real, label: hostLabelOf(real), referer };
    }
    if (extracted?.url && publicUrl(extracted.url)) {
      streams.push(directStream(emb.lang, extracted, kind, season, episode));
    }
  }
  return streams;
}
