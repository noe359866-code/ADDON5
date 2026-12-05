// Resolutor de flixlatam.com (y del reproductor embed69.org que ahora usa).
//
// Cadena:
//   1. Página de la película/serie → iframe del reproductor (/vidurl/... o embed69.org/f/...).
//   2. Página del reproductor → `dataLink` (lista de embebidos) + clave AES
//      (LINK_CHALLENGE/LINK_SALT, o la prueba de trabajo POW_* antigua).
//   3. Cada enlace se descifra con AES-256-CBC → URL del host (VidHide, VOE, netu...).
//   4. El host se desempaqueta y se lee el HLS/MP4 reproducible.
import { fetchText, resolveUrl, decodeEntities } from './http.js';
import { USER_AGENT } from './http.js';
import { sha256Bytes, solvePow, aesDecryptCbc, decodeDottedLink, isDottedLink } from './crypto.js';
import { extractFromEmbed } from './hosts.js';
import { fetchWithAnubis } from './anubis.js';

const DEFAULT_BASE = 'https://flixlatam.com';

// --- Parseo de la página del reproductor -------------------------------------

export function extractDataLink(html) {
  const patterns = [
    /let\s+dataLink\s*=\s*(\[[\s\S]*?\]);/,
    /dataLink\s*=\s*(\[[\s\S]*?\]);/,
    /dataLink\s*=\s*(\[[\s\S]*?\])\s*[,;]/,
  ];
  for (const re of patterns) {
    const m = String(html).match(re);
    if (m) {
      try {
        return JSON.parse(m[1]);
      } catch {
        /* prueba el siguiente patrón */
      }
    }
  }
  const anchor = String(html).indexOf('dataLink');
  if (anchor === -1) return null;
  const open = String(html).indexOf('[', anchor);
  if (open === -1) return null;
  let depth = 0;
  let end = -1;
  for (let i = open; i < String(html).length; i += 1) {
    const ch = String(html)[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  try {
    return JSON.parse(String(html).slice(open, end + 1));
  } catch {
    return null;
  }
}

export function deriveAesKey(html) {
  const text = String(html);
  const challenge = (text.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/) || [])[1];
  const salt = (text.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/) || [])[1];
  if (challenge && salt) {
    return sha256Bytes(challenge + salt);
  }
  const powChallenge = (text.match(/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/) || [])[1];
  const difficulty = (text.match(/POW_DIFFICULTY\s*=\s*(\d+)/) || [])[1];
  const powSalt = (text.match(/POW_SALT\s*=\s*['"]([^'"]+)['"]/) || [])[1];
  if (powChallenge && difficulty && powSalt) {
    return solvePow(powChallenge, parseInt(difficulty, 10), powSalt);
  }
  return null;
}

// Devuelve [{ server, lang, url }] ya descifrados.
export function parsePlayerPage(html) {
  const dataLink = extractDataLink(html);
  if (!Array.isArray(dataLink) || dataLink.length === 0) return [];
  const key = deriveAesKey(html);
  if (!key) return [];
  const embeds = [];
  for (const file of dataLink) {
    const lang = file.video_language || file.lang || '';
    const list = file.sortedEmbeds || file.embeds || [];
    for (const item of list) {
      const server = item.servername || item.server || '';
      const link = item.link || '';
      if (!link) continue;
      let url = '';
      if (isDottedLink(link)) url = decodeDottedLink(link) || '';
      else url = aesDecryptCbc(link, key).replace(/`/g, '').trim();
      if (url && /^https?:\/\//i.test(url)) embeds.push({ server, lang, url });
    }
  }
  return embeds;
}

// --- Localización del reproductor dentro de la página -----------------------

export function findPlayerUrls(html) {
  const text = String(html || '');
  const urls = [];
  const push = (value) => {
    if (value) urls.push(String(value).replace(/&amp;/g, '&'));
  };
  for (const m of text.matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = m[0];
    push((tag.match(/\b(?:data-src|src)\s*=\s*"([^"]+)"/i) || [])[1]
      || (tag.match(/\b(?:data-src|src)\s*=\s*'([^']+)'/i) || [])[1]);
  }
  for (const m of text.matchAll(/data-embed\s*=\s*"([^"]*)"/gi)) {
    const tag = decodeEntities(m[1]);
    push((tag.match(/\bsrc\s*=\s*"([^"]+)"/i) || [])[1]
      || (tag.match(/\bsrc\s*=\s*'([^']+)'/i) || [])[1]);
  }
  for (const m of text.matchAll(/https?:\/\/embed69\.org\/f\/[^"'<\\\s]+/gi)) push(m[0]);
  for (const m of text.matchAll(/\/vidurl\/[^"'<\\\s]+/gi)) push(m[0]);

  const score = (u) => {
    if (/\/vidurl\//.test(u)) return 0;
    if (/embed69\.org/i.test(u)) return 1;
    if (/waaw|netu/i.test(u)) return 4;
    return 2;
  };
  return urls.sort((a, b) => score(a) - score(b));
}

// IMDb embebido en la ficha (meta, JSON-LD o enlace), para derivar embed69.
export function extractImdb(html) {
  const text = String(html || '');
  const patterns = [
    /imdb\.com\/title\/(tt\d{7,8})/i,
    /"imdb(?:_id)?"\s*:\s*"?(tt\d{7,8})"?/i,
    /data-imdb\s*=\s*"?(tt\d{7,8})"?/i,
    /(?:^|["'\s])(tt\d{7,8})(?:["'\s<]|$)/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  return null;
}

// --- Etiquetas ----------------------------------------------------------------

function langLabel(lang) {
  const map = {
    LAT: 'Latino', ESP: 'Español', SUB: 'Subtitulado',
    ENG: 'Inglés', JAP: 'Japonés', VO: 'Original',
  };
  const key = String(lang || '').toUpperCase();
  return map[key] || key || 'Idioma';
}

function serverLabel(server) {
  const s = String(server || '').toLowerCase();
  if (s.includes('vidhide') || s.includes('mino')) return 'VidHide';
  if (s.includes('voe')) return 'VOE';
  if (s.includes('netu') || s.includes('waaw')) return 'Netu';
  return String(server || 'servidor');
}

// --- Construcción de URLs de página ------------------------------------------

function imdbIdId(target) {
  if (target.kind === 'series') {
    return `${target.imdb}-${target.season}x${String(target.episode).padStart(2, '0')}`;
  }
  return target.imdb;
}

async function playerPageUrls(target, base, opts) {
  if (target.url) {
    let host = '';
    try {
      host = new URL(target.url).hostname.toLowerCase();
    } catch {
      /* ignora */
    }
    if (/embed69\.org/i.test(host)) return [target.url];
    return playerPagesFromPage(target.url, base, opts, target);
  }
  if (target.imdb) {
    const id = imdbIdId(target);
    return [`https://embed69.org/f/${id}/`, `${base}/vidurl/${id}/`];
  }
  if (target.slug) {
    const slug = target.slug;
    const pages = [];
    if (target.kind === 'series') {
      if (target.season && target.episode) {
        pages.push(`${base}/serie/${slug}/temporada/${target.season}/capitulo/${target.episode}`);
      }
      pages.push(`${base}/serie/${slug}`, `${base}/anime/${slug}`);
    } else {
      pages.push(`${base}/pelicula/${slug}`, `${base}/serie/${slug}`, `${base}/anime/${slug}`);
    }
    const out = [];
    for (const page of pages) out.push(...await playerPagesFromPage(page, base, opts, target));
    return out;
  }
  return [];
}

async function playerPagesFromPage(pageUrl, base, opts, target) {
  const res = await fetchText(pageUrl, { ...opts, referer: base + '/' });
  if (!res) return [];
  const players = findPlayerUrls(res.text)
    .map((u) => resolveUrl(base, u))
    .filter((u) => /^https?:\/\//i.test(u));
  if (players.length) return players;
  // La ficha puede no llevar el iframe en el HTML (se inyecta por JS): si
  // revela el IMDb, se construye el reproductor de embed69 directamente.
  const imdb = target.imdb || extractImdb(res.text);
  if (imdb) {
    const id = target.kind === 'series' ? `${imdb}-${target.season}x${String(target.episode).padStart(2, '0')}` : imdb;
    return [`https://embed69.org/f/${id}/`];
  }
  return [pageUrl];
}

// --- Resolución --------------------------------------------------------------

export async function resolveFlixlatam(target, opts = {}) {
  const base = opts.flixlatamBase || DEFAULT_BASE;
  const streams = [];
  const seenEmbeds = new Set();
  const seenStreams = new Set();

  const pageUrls = await playerPageUrls(target, base, opts);
  for (const pageUrl of pageUrls) {
    if (!/^https?:\/\//i.test(pageUrl)) continue;
    // embed69.org está protegido por Anubis (proof of work): hay que resolver
    // el reto antes de poder leer la página del reproductor.
    const res = /embed69\.org/i.test(pageUrl)
      ? await fetchWithAnubis(pageUrl, { ...opts, referer: base + '/' })
      : await fetchText(pageUrl, { ...opts, referer: base + '/' });
    if (!res || res.status < 200 || res.status >= 300) continue;
    const embeds = parsePlayerPage(res.text);
    for (const embed of embeds) {
      if (seenEmbeds.has(embed.url)) continue;
      seenEmbeds.add(embed.url);
      const extracted = await extractFromEmbed(embed.url, {
        server: embed.server,
        pageReferer: pageUrl,
        fetchImpl: opts.fetchImpl,
      });
      if (!extracted || !extracted.url) continue;
      const url = extracted.url;
      if (seenStreams.has(url)) continue;
      seenStreams.add(url);
      const lang = langLabel(embed.lang);
      streams.push({
        name: `FlixLatam · ${serverLabel(embed.server)} · ${lang}`,
        title: `FlixLatam • ${lang}\nServidor: ${serverLabel(embed.server)}`,
        url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'User-Agent': USER_AGENT,
              Referer: extracted.referer || pageUrl,
            },
            response: {},
          },
        },
      });
    }
    if (streams.length > 0) break;
  }
  return streams;
}
