// Familia embed69 (EntrePeliculas, MegaDede, SoloLatino) — portado de
// esencial-providers (flat/lib/flat-prelude.js: flatDeriveKey/flatDecryptLink/
// flatCollectEmbeds/flatResolveEmbed69Page y los flat entre/megadede/sololatino)
// y adaptado a las convenciones del repo (node:crypto, sin cheerio).
//
// Las tres páginas exponen el mismo payload `let dataLink = …;` con ítems
// {video_language: LAT|ESP|SUB, sortedEmbeds:[{link,servername}]}. Cada enlace
// viene cifrado con AES-256-CBC (token = base64(iv 16 bytes + ciphertext)) bajo
// una clave derivada del propio HTML: en el layout actual (embed69.org /f/)
// SHA-256(LINK_CHALLENGE + LINK_SALT); en el legado, un PoW SHA-256 acotado
// (dificultad ≤ 4, presupuesto de nonces) y clave
// SHA-256(challenge+nonce+salt). Algunos enlaces llegan además como JWT-like
// con {link} en el payload. Solo se resuelven Latino/Castellano y se descartan
// los enlaces de descarga; el directo sale de hostextract, nunca el embed.
import { createHash, createDecipheriv } from 'node:crypto';
import { fetchText } from './http.js';
import { extractHostStream } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, heightLabel, leftMs, plain, providerDeadlineAt, publicUrl, formatOf, streamDisplayName } from './provider-common.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };
const EMBED69_MAX_POW_DIFFICULTY = 4;
const EMBED69_POW_BUDGET = 250000;

function sha256(input) {
  return createHash('sha256').update(String(input), 'utf8').digest();
}

async function getPage(url, scoped, referer) {
  if (leftMs(providerDeadlineAt(scoped, 10000)) <= 0) return null;
  return fetchText(url, {
    referer,
    timeoutMs: cappedTimeoutMs(scoped.embed69TimeoutMs || 7000, providerDeadlineAt(scoped, 10000)),
    fetchImpl: scoped.fetchImpl,
    trace: scoped.trace,
  });
}

/**
 * Clave AES del payload: layout actual sin PoW o legado con PoW acotado por
 * dificultad y por el deadline del proveedor. Null si no se puede derivar.
 */
export function deriveEmbed69Key(html, deadlineAt) {
  const text = String(html || '');
  const linkChallenge = text.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const linkSalt = text.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (linkChallenge !== undefined && linkSalt !== undefined) {
    return sha256(linkChallenge + linkSalt);
  }
  const challenge = text.match(/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const difficultyRaw = text.match(/POW_DIFFICULTY\s*=\s*(\d+)/)?.[1];
  const salt = text.match(/POW_SALT\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (challenge === undefined || difficultyRaw === undefined || salt === undefined) return null;
  const difficulty = parseInt(difficultyRaw, 10);
  if (difficulty > EMBED69_MAX_POW_DIFFICULTY) return null;
  const prefix = '0'.repeat(difficulty);
  for (let nonce = 0; nonce <= EMBED69_POW_BUDGET; nonce += 1) {
    if ((nonce & 8191) === 0 && deadlineAt && Date.now() >= deadlineAt) return null;
    if (sha256(challenge + String(nonce)).toString('hex').startsWith(prefix)) {
      return sha256(challenge + String(nonce) + salt);
    }
  }
  return null;
}

/** Token AES-CBC (base64 de iv+ciphertext) → URL https, o null. */
export function decryptEmbed69Token(token, key) {
  try {
    const value = String(token || '').trim();
    if (!value || !key) return null;
    if (/^https?:\/\//i.test(value)) return value;
    const raw = Buffer.from(value, 'base64');
    if (raw.length <= 16) return null;
    const decipher = createDecipheriv('aes-256-cbc', key, raw.subarray(0, 16));
    const plainText = Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]).toString('utf8');
    return /^https?:\/\//i.test(plainText) ? plainText : null;
  } catch {
    return null;
  }
}

/** Enlace del payload: directo, token AES o JWT-like {link}. */
export function decryptEmbed69Link(token, key) {
  const value = String(token || '').trim();
  if (!value) return null;
  if (value.includes('http')) return value;
  if (key) {
    const decrypted = decryptEmbed69Token(value, key);
    if (decrypted) return decrypted;
  }
  const parts = value.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return typeof payload?.link === 'string' ? payload.link : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Extrae el literal balanceado tras `dataLink =` (array u objeto JSON). */
export function extractEmbed69Payload(html) {
  const text = String(html || '');
  const marker = text.match(/let\s+dataLink\s*=\s*/);
  if (!marker || marker.index === undefined) return null;
  let start = marker.index + marker[0].length;
  while (start < text.length && /\s/.test(text[start])) start += 1;
  const open = text[start];
  if (open !== '[' && open !== '{') return null;
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1).replace(/\\\//g, '/'));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** `video_language` del payload → 'Latino'|'Castellano'|null (SUB fuera). */
export function embed69Language(raw) {
  const k = normalizeName(raw);
  if (!k || k.includes('subtitulado') || k === 'sub') return null;
  if (k.includes('latino') || k === 'lat' || k === 'latam') return 'Latino';
  if (k.includes('castellano') || k === 'esp' || k.includes('espanol')) return 'Castellano';
  return null;
}

/** Enlaces de descarga/almacenamiento que nunca son stream directo. */
export function isEmbed69Download(url, servername) {
  const lower = String(url || '').toLowerCase();
  const server = String(servername || '').toLowerCase();
  return (
    server.includes('download') || server.includes('direct') || server.includes('descarga') ||
    lower.includes('/d/') || lower.includes('/download/') || lower.includes('/get/') ||
    lower.includes('mediafire.com') || lower.includes('mega.nz') || lower.includes('gdrive')
  );
}

/** Embeds utilizables del payload: [{url, lang, server}] sin repetir. */
export function collectEmbed69Embeds(items, key) {
  const tasks = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const lang = embed69Language(item?.video_language);
    if (!lang) continue;
    const embeds = Array.isArray(item?.sortedEmbeds) ? item.sortedEmbeds : [];
    for (const embed of embeds) {
      if (!embed || !embed.link) continue;
      const link = decryptEmbed69Link(embed.link, key);
      if (!link || !/^https?:\/\//i.test(link)) continue;
      if (isEmbed69Download(link, embed.servername) || seen.has(link)) continue;
      seen.add(link);
      tasks.push({ url: link, lang, server: plain(embed.servername) || 'Servidor' });
    }
  }
  return tasks;
}

/** ¿El directo parece medio reproducible (m3u8/mp4/hls)? Mismo filtro del original. */
export function embed69LooksMedia(url) {
  return /\.(?:m3u8|mp4)|\/hls/i.test(String(url || ''));
}

function directStream(brand, task, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName([brand, task.lang, heightLabel(extracted.height), formatOf(extracted.url)]),
    title: [task.lang, extracted.label || task.server, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  if (extracted.referer) {
    stream.behaviorHints.proxyHeaders = { request: { Referer: extracted.referer } };
  }
  const languageCode = normalizeLanguage(task.lang);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

/** Página embed69 → directos Latino/Castellano ya extraídos. */
export async function resolveEmbed69Page(pageUrl, brand, kind, season, episode, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const page = await getPage(pageUrl, scoped, 'https://sololatino.net/');
  if (!page) return [];
  const difficulty = parseInt((page.text.match(/POW_DIFFICULTY\s*=\s*(\d+)/) || [])[1], 10);
  if (!Number.isNaN(difficulty) && difficulty > EMBED69_MAX_POW_DIFFICULTY) return [];
  const key = deriveEmbed69Key(page.text, deadlineAt);
  const raw = extractEmbed69Payload(page.text);
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const tasks = collectEmbed69Embeds(items, key)
    .sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));
  if (!tasks.length) return [];

  const extracted = await Promise.all(
    tasks.slice(0, MAX_EXTRACTS).map(async (task) => ({
      task,
      result: await extractHostStream(task.url, pageUrl, scoped),
    })),
  );

  const streams = [];
  const seen = new Set();
  for (const { task, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url) || !embed69LooksMedia(result.url)) continue;
    seen.add(result.url);
    streams.push(directStream(brand, task, result, kind, season, episode));
  }
  return streams;
}

async function imdbIdFor(parsed, kind, scoped) {
  if (parsed.imdbId) return parsed.imdbId;
  if (parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
    return info?.imdbId || '';
  }
  return '';
}

function vidurlBase(opts, optName, envName, fallback) {
  return String(opts[optName] || process.env[envName] || fallback).replace(/\/+$/, '');
}

async function resolveVidurlSite(type, rawId, opts, cfg) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, cfg.prefix);
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];
  const imdbId = await imdbIdFor(parsed, kind, scoped);
  if (!imdbId) return [];
  const suffix = kind === 'series'
    ? `${imdbId}-${season}x${String(episode).padStart(2, '0')}`
    : imdbId;
  return resolveEmbed69Page(`${vidurlBase(opts, cfg.optName, cfg.envName, cfg.fallback)}/vidurl/${suffix}/`, cfg.brand, kind, season, episode, scoped);
}

/** EntrePeliculas (entrepeliculasyseries.nz/vidurl/<imdb>). */
export async function resolveEntrePeliculas(type, rawId, opts = {}) {
  return resolveVidurlSite(type, rawId, opts, {
    prefix: 'entrepeliculas',
    brand: 'EntrePeliculas',
    optName: 'entreBase',
    envName: 'ENTREPELICULAS_BASE',
    fallback: 'https://entrepeliculasyseries.nz',
  });
}

/** MegaDede (megadede.mobi/vidurl/<imdb>). */
export async function resolveMegaDede(type, rawId, opts = {}) {
  return resolveVidurlSite(type, rawId, opts, {
    prefix: 'megadede',
    brand: 'MegaDede',
    optName: 'megadedeBase',
    envName: 'MEGADEDE_BASE',
    fallback: 'https://megadede.mobi',
  });
}

/* ------------------------------ SoloLatino ------------------------------ */

/** Tarjetas del buscador de sololatino.net: [{ href, title }] (alt de la portada). */
export function parseSoloLatinoCards(html) {
  const cleaned = String(html || '').replace(/\n|\r|\t|\s{2}|&nbsp;/g, '');
  const cards = [];
  const re = /<div class="card">([\s\S]*?)<\/div><\/div><\/a>/gi;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const href = (match[1].match(/href="([^"]*)"/) || [])[1];
    const alt = (match[1].match(/alt="([^"]*)"/) || [])[1];
    if (href === undefined || alt === undefined) continue;
    if (href.includes('guia-solo-latino')) continue;
    cards.push({ href, title: plain(alt) });
  }
  return cards;
}

function soloNorm(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Mejor tarjeta para el título (exacto 100 / inclusión 40; umbral 30). */
export function pickSoloLatinoCard(cards, searchTitle, isSeries) {
  const ns = soloNorm(searchTitle);
  let best = null;
  for (const card of Array.isArray(cards) ? cards : []) {
    if (isSeries !== card.href.includes('/serie/')) continue;
    const na = soloNorm(card.title);
    let score = -1;
    if (na && na === ns) score = 100;
    else if (ns.length >= 6 && Math.abs(na.length - ns.length) < 8 && (na.includes(ns) || ns.includes(na))) score = 40;
    if (!best || score > best.score) best = { ...card, score };
  }
  return best && best.score >= 30 ? best : null;
}

/** SoloLatino: puerta de catálogo en sololatino.net y resolve en embed69.org. */
export async function resolveSoloLatino(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'sololatino');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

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
  if (!info) return [];

  const base = vidurlBase(opts, 'sololatinoBase', 'SOLOLATINO_BASE', 'https://sololatino.net');
  let pageUrl = null;
  for (const name of info.names || []) {
    if (leftMs(deadlineAt) <= 0) break;
    const search = await getPage(`${base}/buscar?q=${encodeURIComponent(name).replace(/%20/g, '+')}`, scoped, `${base}/`);
    if (!search) continue;
    const card = pickSoloLatinoCard(parseSoloLatinoCards(search.text), name, kind === 'series');
    if (card) {
      try {
        pageUrl = new URL(card.href, `${base}/`).href;
      } catch {
        pageUrl = null;
      }
      if (pageUrl) break;
    }
  }
  if (!pageUrl) return [];

  let imdbId = parsed.imdbId || info.imdbId || '';
  const detail = await getPage(pageUrl, scoped, `${base}/`);
  if (detail) {
    if (!imdbId) imdbId = detail.text.match(/imdb\.com\/title\/(tt\d+)/i)?.[1] || '';
    if (kind === 'series') {
      const cleaned = detail.text.replace(/\s+/g, '');
      if (!cleaned.includes(`/temporada-${season}/episodio-${episode}`)) return [];
    }
  }
  if (!imdbId) return [];

  const embedBase = vidurlBase(opts, 'embed69Base', 'EMBED69_BASE', 'https://embed69.org');
  const suffix = kind === 'series'
    ? `${imdbId}-${season}x${String(episode).padStart(2, '0')}`
    : imdbId;
  return resolveEmbed69Page(`${embedBase}/f/${suffix}`, 'SoloLatino', kind, season, episode, scoped);
}
