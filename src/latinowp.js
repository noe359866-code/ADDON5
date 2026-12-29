// Proveedores latinos/castellanos de la familia «WordPress + reproductor por
// servidores» (Cine24h y PelisForte). Comparten cadena —buscador `/?s=`, ficha
// con una lista de reproductores etiquetados por audio— así que un motor con un
// perfil por sitio los cubre sin duplicar código; añadir un sitio nuevo es una
// entrada en LATINOWP_SITES más, si estrena tema, su extractor.
//
// Rutas portadas de los canales homónimos del add-on Kodi Alfa
// (`plugin.video.alfa/channels/{cine24h,pelisforte,pelisplus}.py`, dominio y
// estructura verificados en 2026-11):
//   · cine24h:    fichas con <div class="drpdn"> por audio; cada <li data-src>
//                 lleva el embed en base64 («amp;»/#038; dentro).
//   · pelisforte: <section class="player"> con <iframe data-src> y
//                 <span class="server">Servidor - LAT</span> en el mismo orden.
//
// Reglas de entrega del repo: solo audio Latino/Castellano (el subtitulado se
// descarta), el embed nunca se entrega como stream —se resuelve a HLS/MP4/MKV
// directo con hostextract— y sin medio compatible no hay resultado.

import { fetchText } from './http.js';
import { scanAnchors } from './htmlscan.js';
import { extractLatinoEmbeds, latinoLanguage, titleSearchVariants } from './latino-common.js';
import { scoreLamoviePost, titleInfoFromSlug } from './lamovie.js';
import { getTitleInfo, getTitleInfoByTmdb } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { cappedTimeoutMs, leftMs, plain, providerDeadlineAt } from './provider-common.js';

const MAX_CANDIDATES = 2;
const MAX_EXTRACTS = 6;
const MAX_STREAMS = 10;
/** Umbral del score de título (el mismo criterio que Pelispanda: 45). */
export const LATINOWP_MIN_SCORE = 45;
/** Rutas de ficha válidas: la tarjeta del buscador debe apuntar a una de ellas. */
const CARD_PATH = /\/(?:pelicula|peliculas|película|películas|serie|series|ver|movie|tv-show|episodio|capitulo)\//i;
const EPISODE_PATH = /(?:temporada|season|capitulo|episodio|episode)[-_/]?\d|\d+x\d{2}/i;

export const LATINOWP_SITES = {
  cine24h: {
    label: 'Cine24h',
    brand: 'Cine24h',
    bases: ['https://cine24h.online', 'https://cine24h.net'],
    search: '/?s=',
    extract: 'cine24h',
    defaultLang: 'Latino',
  },
  pelisforte: {
    label: 'PelisForte',
    brand: 'PelisForte',
    bases: ['https://www2.pelisforte.se', 'https://pelisforte.co'],
    search: '/?s=',
    extract: 'pelisforte',
    defaultLang: 'Latino',
  },
  // Mismo tema (TPost/MovieList + div.optns-bx con data-url en base64).
  seriesflix: {
    label: 'SeriesFlix',
    brand: 'SeriesFlix',
    bases: ['https://seriesflix.buzz', 'https://seriesflix.lat', 'https://seriesflix.space'],
    search: '/?s=',
    extract: 'optns',
    defaultLang: 'Latino',
  },
  pelisflix: {
    label: 'PelisFlix',
    brand: 'PelisFlix',
    bases: ['https://pelisflix.biz', 'https://pelisflix.casa', 'https://pelisflix.codes'],
    search: '/?s=',
    extract: 'optns',
    defaultLang: 'Latino',
  },
};

/** Dominios (o bases) de un sitio, con override por entorno `SITIO_BASE`. */
export function latinowpBases(siteId, opts = {}) {
  const profile = LATINOWP_SITES[siteId];
  if (!profile) return [];
  const envKey = `${siteId.toUpperCase()}_BASE`;
  const override = opts[`${siteId}Base`] || process.env[envKey];
  const list = override ? [String(override)] : profile.bases;
  return list.map((base) => String(base).replace(/\/+$/, '')).filter(Boolean);
}

function cleanUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  value = value.replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').replace(/\s+/g, '');
  if (value.startsWith('//')) value = `https:${value}`;
  if (!/^https?:\/\//i.test(value)) return '';
  try {
    return new URL(value).href;
  } catch {
    return '';
  }
}

function decodeBase64(raw) {
  const value = String(raw || '').trim();
  if (!value || value.length < 12 || !/^[A-Za-z0-9+/=_%-]+$/.test(value)) return '';
  try {
    const text = Buffer.from(decodeURIComponent(value), 'base64').toString('utf8');
    return /^https?:|^\/\//i.test(text.trim()) ? text.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Texto de audio de una etiqueta del sitio. Tres estados a propósito:
 * 'Latino'/'Castellano' (audio español), `null` (etiqueta que descarta el
 * embed: subtitulado) y `''` (sin etiqueta o etiqueta muda: manda el idioma
 * por defecto del perfil del sitio). Confundir los dos últimos entregaría
 * subtitulado como si fuera latino.
 */
export function latinowpLanguage(raw, fallback = '') {
  const text = plain(raw);
  if (!text) return fallback;
  const upper = text.toUpperCase();
  if (/\b(?:SUB|VOSE|SUBTITULAD)/.test(upper)) return null;
  if (/\b(?:LAT|LATINO|LATAM)\b/.test(upper)) return 'Latino';
  if (/\b(?:ESP|CAST|CASTELLANO|ESPAÑOL|ESPANOL)\b/.test(upper)) return 'Castellano';
  const mapped = latinoLanguage(text);
  if (mapped) return mapped;
  return fallback;
}

// ---------------------------------------------------------------- extractores
// Cada extractor devuelve [{ url, lang }] con el embed ya limpio. La política
// de hosts retirados y la conversión a directo las hace extractLatinoEmbeds.

/** cine24h: <div class="drpdn"> por audio, con <li data-src="base64">. */
export function cine24hEmbeds(html) {
  const out = [];
  const text = String(html || '');
  const blocks = text.split(/<div[^>]*class\s*=\s*["'][^"']*drpdn/i).slice(1);
  for (const block of blocks) {
    const lang = latinowpLanguage((block.match(/<span[^>]*>([\s\S]{0,40}?)<\/span>/i) || [])[1] || '');
    const re = /data-src\s*=\s*["']([^"']+)["']/gi;
    let match;
    while ((match = re.exec(block))) {
      const url = cleanUrl(decodeBase64(match[1])) || cleanUrl(match[1]);
      if (url) out.push({ url, lang });
    }
  }
  return out;
}

/** pelisforte: <section class="player"> con iframes y <span class="server">. */
export function pelisforteEmbeds(html) {
  const text = String(html || '');
  const section = (text.match(/<section[^>]*class\s*=\s*["'][^"']*player[\s\S]*?<\/section>/i) || [])[0] || text;
  const iframes = [...section.matchAll(/<iframe[^>]*data-src\s*=\s*["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
  const servers = [...section.matchAll(/<span[^>]*class\s*=\s*["'][^"']*server[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)]
    .map((m) => plain(m[1]));
  return iframes.map((raw, index) => {
    // El reproductor propio se sirve por r.php: el sitio publica «?h=» y el
    // iframe real es «r.php?h=».
    const patched = raw.includes('?h=') && !/r\.php/i.test(raw) ? raw.replace('?h=', 'r.php?h=') : raw;
    const label = servers[index] || '';
    const langText = label.split(/\s*[-–]\s*/).pop() || label;
    return { url: cleanUrl(patched), lang: latinowpLanguage(langText, '') };
  }).filter((embed) => embed.url);
}

/**
 * Reproductor DooPlay (`div.player` con `<li role="presentation" data-url>`
 * y la pestaña de audio en el `<a>`/`data-name>`): lo usan varios sitios
 * latinos, así que vale como respaldo común cuando el perfil no encuentra
 * nada con su propio extractor.
 */
export function playerEmbeds(html) {
  const text = String(html || '');
  const out = [];
  const re = /<(?:li|span)\b([^>]*(?:data-url|data-name|lid)[^>]*)>/gi;
  let match;
  while ((match = re.exec(text))) {
    const attrs = match[1];
    const urlMatch = attrs.match(/data-url\s*=\s*["']([^"']+)["']/i);
    const nameMatch = attrs.match(/data-name\s*=\s*["']([^"']+)["']/i);
    if (!urlMatch) continue;
    const url = cleanUrl(urlMatch[1]);
    if (!url) continue;
    // Ficha nueva: el audio está en la pestaña <a> inmediatamente anterior.
    let label = nameMatch ? nameMatch[1] : '';
    if (!label) {
      const before = text.slice(Math.max(0, match.index - 300), match.index);
      const tabs = [...before.matchAll(/<a[^>]*>([\s\S]{0,60}?)<\/a>/gi)];
      if (tabs.length) label = plain(tabs[tabs.length - 1][1]);
    }
    out.push({ url, lang: latinowpLanguage(label, '') });
  }
  if (!out.length) {
    // Fichas nuevas: el audio va en el <a> de la pestaña y la URL en el <li>.
    for (const anchor of text.matchAll(/<a[^>]*>([\s\S]{0,40}?)<\/a>\s*<[^>]*data-url\s*=\s*["']([^"']+)["']/gi)) {
      const url = cleanUrl(anchor[2]);
      if (url) out.push({ url, lang: latinowpLanguage(anchor[1], '') });
    }
  }
  return out;
}

/**
 * Tema «TPost/MovieList» (SeriesFlix, PelisFlix): cada servidor es un
 * `<li>` con `<div data-url="base64">` y el audio en el texto del propio
 * `<li>` (LATINO / CASTELLANO / SUBTITULADO).
 */
export function optnsBxEmbeds(html) {
  const text = String(html || '');
  const out = [];
  for (const chunk of text.split(/<li\b/i).slice(1)) {
    const match = chunk.match(/data-url\s*=\s*["']([^"']+)["']/i);
    if (!match) continue;
    const url = cleanUrl(decodeBase64(match[1])) || cleanUrl(match[1]);
    if (!url) continue;
    out.push({ url, lang: latinowpLanguage(chunk.slice(0, 300)) });
  }
  return out;
}

/** Bloques JSON embebidos (Next.js y compañía): [{ json }]. */
export function embeddedJsonBlobs(html) {
  const blobs = [];
  const text = String(html || '');
  const push = (raw) => {
    const value = String(raw || '').trim();
    if (!value || !/^[[{]/.test(value)) return;
    try { blobs.push(JSON.parse(value)); } catch { /* no era JSON */ }
  };
  for (const match of text.matchAll(/<script[^>]*type\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) push(match[1]);
  for (const match of text.matchAll(/<script[^>]*>[\s\S]{0,80}?(?:window\.__[A-Za-z0-9_]+__|__NEXT_DATA__|const\s+\w+|var\s+\w+)\s*=\s*([\s\S]*?);?\s*<\/script>/gi)) push(match[1]);
  return blobs;
}

const EMBED_URL_KEYS = ['result', 'link', 'url', 'embed', 'file', 'src'];
const SERVER_KEYS = ['cyberlocker', 'server', 'servername', 'host', 'provider'];

/**
 * Recorre el JSON buscando servidores: objeto con URL de embed y nombre de
 * servidor. El audio se hereda de la clave que lo envuelve (`Latino`,
 * `Castellano`, `Subtitulado`), que es como lo publican los sitios Next.js.
 */
function collectNextEmbeds(node, hint, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 14 || out.length >= 40) return;
  if (Array.isArray(node)) {
    for (const item of node) collectNextEmbeds(item, hint, out, depth + 1);
    return;
  }
  const urlKey = EMBED_URL_KEYS.find((key) => typeof node[key] === 'string' && /^https?:\/\/|^\/\//.test(node[key]));
  const hasServer = SERVER_KEYS.some((key) => typeof node[key] === 'string' && node[key].trim());
  if (urlKey && hasServer) {
    const url = cleanUrl(node[urlKey]);
    if (url) out.push({ url, lang: hint });
  }
  // El audio se hereda de la CLAVE que envuelve el servidor (`Latino: [...]`),
  // no del objeto entero: si no, una lista con Latino y Subtitulado a la vez
  // marcaría todo como subtitulado.
  for (const key of Object.keys(node)) {
    const detected = latinowpLanguage(key);
    collectNextEmbeds(node[key], detected !== '' ? detected : hint, out, depth + 1);
  }
}

/** Servidores escondidos en el JSON de una ficha (respaldo genérico). */
export function nextJsonEmbeds(html) {
  const out = [];
  const seen = new Set();
  for (const blob of embeddedJsonBlobs(html)) collectNextEmbeds(blob, '', out);
  return out.filter((embed) => {
    if (!embed.url || seen.has(embed.url)) return false;
    seen.add(embed.url);
    return true;
  });
}

const EXTRACTORS = {
  cine24h: cine24hEmbeds,
  pelisforte: pelisforteEmbeds,
  optns: optnsBxEmbeds,
};

/** Embeds de una ficha según el perfil del sitio (con respaldo genérico). */
export function latinowpEmbeds(siteId, html) {
  const fn = EXTRACTORS[LATINOWP_SITES[siteId]?.extract];
  const embeds = fn ? fn(html) : [];
  if (embeds.length) return embeds;
  // DooPlay: la mayoría de los temas latinos publican así los servidores.
  const dooplay = playerEmbeds(html);
  if (dooplay.length) return dooplay;
  // Tema TPost/optns-bx y, por último, servidores escondidos en JSON.
  const optns = optnsBxEmbeds(html);
  if (optns.length) return optns;
  const next = nextJsonEmbeds(html);
  if (next.length) return next;
  // Respaldo: cualquier iframe cuyo host sea un reproductor conocido. No se
  // etiqueta el audio (queda el del perfil) porque el sitió no lo dijo.
  const fallback = [];
  for (const match of String(html || '').matchAll(/<iframe[^>]*src\s*=\s*["']([^"']+)["']/gi)) {
    const url = cleanUrl(match[1]);
    if (url && /(?:filemoon|dood|streamtape|voe|uqload|vidhide|streamwish|mixdrop|doodstream|nupload|waaw|netu|ok\.ru|vimeos)/i.test(url)) {
      fallback.push({ url, lang: '' });
    }
  }
  return fallback;
}

// ------------------------------------------------------------------- búsqueda

function cardCandidates(html, base) {
  const host = (() => { try { return new URL(base).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  const out = [];
  const seen = new Set();
  for (const anchor of scanAnchors(html)) {
    const href = cleanUrl(anchor.href) || cleanUrl(new URL(anchor.href, base).href);
    if (!href || seen.has(href)) continue;
    let parsed;
    try { parsed = new URL(href); } catch { continue; }
    if (host && parsed.hostname.replace(/^www\./, '') !== host) continue;
    if (!CARD_PATH.test(parsed.pathname)) continue;
    const text = plain(anchor.inner);
    seen.add(href);
    out.push({ url: href, title: text, slug: decodeURIComponent(parsed.pathname) });
  }
  return out;
}

function scoreCards(cards, info, names) {
  return cards
    .map((card, index) => ({ ...card, index, score: scoreLamoviePost({ title: card.title, slug: card.slug }, info, names) }))
    .filter((card) => card.score >= LATINOWP_MIN_SCORE)
    .sort((a, b) => (b.score - a.score) || (a.index - b.index));
}

/** Enlaces de episodio dentro de la ficha de una serie (T1E2, 1x02, temp 1). */
export function latinowpEpisodeLinks(html, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return [];
  const out = [];
  for (const anchor of scanAnchors(html)) {
    const href = cleanUrl(anchor.href) || '';
    if (!href) continue;
    const text = plain(anchor.inner);
    const label = `${text} ${decodeURIComponent(href)}`;
    const patterns = [
      new RegExp(`(?:^|[^0-9])0?${s}\\s*[xX×]\\s*0?${e}(?:[^0-9]|$)`),
      new RegExp(`\\bT\\s*${s}\\s*E\\s*${e}\\b`, 'i'),
      new RegExp(`temporada[\\s\\-_]*0?${s}[^0-9]{0,20}(?:capitulo|capítulo|episodio|ep)[\\s\\-_]*0?${e}\\b`, 'i'),
      new RegExp(`\\bS0?${s}E0?${e}\\b`, 'i'),
    ];
    if (patterns.some((re) => re.test(label))) out.push(href);
  }
  return [...new Set(out)];
}

async function fetchPage(url, base, opts) {
  if (leftMs(providerDeadlineAt(opts, 11000)) <= 0) return null;
  return fetchText(url, {
    referer: `${base}/`,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    timeoutMs: cappedTimeoutMs(opts.latinowpTimeoutMs || 7000, providerDeadlineAt(opts, 11000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).catch(() => null);
}

/**
 * Resuelve un título en un sitio de la familia. IDs aceptados:
 * `sitio:tt1234567`, `sitio:550` (TMDb), `sitio:<slug>` (o URL de su ficha) y
 * el sufijo `:temporada:episodio` de Stremio.
 */
export async function resolveLatinoWp(siteId, type, rawId, opts = {}) {
  const profile = LATINOWP_SITES[siteId];
  if (!profile) return [];
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, siteId);
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  const deadlineAt = providerDeadlineAt(opts, 12000);
  const scoped = { ...opts, deadlineAt };
  const info = await titleInfoFor(parsed, kind, scoped);
  const names = titleSearchVariants([...(info?.names || []), info?.originalTitle].filter(Boolean));
  const year = Number(info?.year) || undefined;

  const bases = latinowpBases(siteId, opts);
  if (!bases.length) return [];

  const pages = [];
  if (parsed.slug) {
    // URL directa o slug: no se gasta el buscador. Un slug pelado se prueba
    // como ficha (/pelicula/<slug>) y como ruta corta (/<slug>), que es como
    // publican estos sitios según el tema.
    const base = bases[0];
    const raw = String(parsed.slug).replace(/^\/+/, '');
    if (/^https?:\/\//i.test(parsed.slug)) {
      pages.push({ url: parsed.slug, base });
    } else if (/(?:^|\/)(?:pelicula|peliculas|película|películas|serie|series|ver|episodio|capitulo|movie|tv-show)\//i.test(raw)) {
      pages.push({ url: `${base}/${raw}`, base });
    } else {
      pages.push({ url: `${base}/pelicula/${raw}`, base });
      pages.push({ url: `${base}/${raw}`, base });
    }
  }

  if (!pages.length && names.length) {
    for (const base of bases) {
      if (leftMs(deadlineAt) <= 0 || pages.length) break;
      // 4 variantes: con el alias localizado de Nuvio la lista es
      // [inglés, inglés sin artículo, español, español sin artículo] y las
      // dos primeras no encuentran nada en un catálogo en español.
      for (const query of names.slice(0, 4)) {
        if (leftMs(deadlineAt) <= 0 || pages.length) break;
        const searchUrl = `${base}${profile.search}${encodeURIComponent(query)}`;
        const page = await fetchPage(searchUrl, base, scoped);
        if (!page?.text) continue;
        const cards = scoreCards(cardCandidates(page.text, base), info, names);
        if (!cards.length) continue;
        for (const card of cards.slice(0, MAX_CANDIDATES)) pages.push({ url: card.url, base });
        // La primera ficha se descarga ya: en series agrupa temporadas (hay que
        // bajar al episodio) y en películas el reproductor está en ella.
        const first = pages[0];
        if (first) {
          const detail = await fetchPage(first.url, base, scoped);
          if (detail?.text) {
            const episodeLinks = kind === 'series'
              ? latinowpEpisodeLinks(detail.text, season, episode)
              : [];
            const next = episodeLinks.length
              ? episodeLinks.slice(0, MAX_CANDIDATES).map((url) => ({ url, base }))
              // La ficha ya está descargada: no se vuelve a pedir aguas abajo.
              : [{ url: first.url, base, html: detail.text, referer: detail.url || first.url }];
            pages.length = 0;
            pages.push(...next);
          }
        }
      }
    }
  }

  if (!pages.length) return [];

  const streams = [];
  const seen = new Set();
  for (const candidate of pages) {
    if (leftMs(deadlineAt) <= 0 || streams.length >= MAX_STREAMS) break;
    const page = candidate.html
      ? { text: candidate.html, url: candidate.referer || candidate.url }
      : await fetchPage(candidate.url, candidate.base, scoped);
    if (!page?.text) continue;
    const embeds = latinowpEmbeds(siteId, page.text)
      .map((embed) => ({ url: embed.url, lang: embed.lang === null ? null : (embed.lang || profile.defaultLang) }))
      .filter((embed) => embed.lang);
    if (!embeds.length) continue;
    const resolved = await extractLatinoEmbeds(embeds, {
      brand: profile.brand,
      kind,
      season,
      episode,
      referer: page.url || candidate.url,
      opts: scoped,
      maxExtracts: MAX_EXTRACTS,
    });
    for (const stream of resolved) {
      if (streams.length >= MAX_STREAMS) break;
      const key = stream.url;
      if (seen.has(key)) continue;
      seen.add(key);
      streams.push(stream);
    }
  }
  return streams;
}

async function titleInfoFor(parsed, kind, opts) {
  if (parsed.imdbId) {
    // Estos catálogos indexan el título en español y Cinemeta solo da el
    // inglés: se pide el alias localizado de Nuvio desde el inicio, como
    // en Cuevana (sin token no hay otra fuente del nombre en español).
    const info = await getTitleInfo(parsed.imdbId, kind, {
      ...opts,
      nuvioFallback: opts.nuvioFallback !== false,
    }).catch(() => null);
    if (info) return info;
  }
  if (parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, opts).catch(() => null);
    if (info) return info;
  }
  if (parsed.slug) return titleInfoFromSlug(parsed.slug);
  return null;
}

/** Fábrica: un adaptador por sitio con la firma del registro de proveedores. */
export function latinowpProvider(siteId) {
  return (type, rawId, opts = {}) => resolveLatinoWp(siteId, type, rawId, opts);
}

export const resolveCine24h = latinowpProvider('cine24h');
export const resolvePelisForte = latinowpProvider('pelisforte');
export const resolveSeriesFlix = latinowpProvider('seriesflix');
export const resolvePelisFlix = latinowpProvider('pelisflix');
