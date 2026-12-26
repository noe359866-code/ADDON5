// FlixLatam (flixlatam.com) + Embed69. La guía flixlatam-official.cyou no se
// usa como proveedor. Se aceptan IMDb/TMDb, slugs y URLs de fichas; el audio
// debe estar declarado como latino/castellano y los hosts retirados se omiten.
import { parsePrefixedId } from './genericids.js';
import {
  collectEmbed69Embeds, deriveEmbed69Key, extractEmbed69Payload,
} from './embed69.js';
import { fetchEmbed69Page } from './embed69-page.js';
import {
  extractLatinoEmbeds, isRetiredLatinHost, latinoLanguage, mergeTitleNames,
  titleFromSlug, titleSearchVariants,
} from './latino-common.js';
import {
  cappedTimeoutMs, leftMs, providerDeadlineAt, publicUrl,
} from './provider-common.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import {
  isDoodStreamHost, isFastreamHost, isFileMoonHost, isNuploadHost,
  isStreamtapeHost, isStreamWishHost, isUqloadHost, isVoeHost,
} from './hostextract.js';

const DEFAULT_BASE = 'https://flixlatam.com';
const EMBED69_HOSTS = new Set(['embed69.org', 'embed69.moe', 'embed69.com', 'embed69.net', 'xupalace.org', 'xupalace.com']);
const DOWNLOAD_RE = /(?:mediafire\.com|mega\.nz|1fichier\.com|uptobox\.com|gofile\.io|pixeldrain\.com|\/(?:download|descarga)\/)/i;
const STOPWORDS = new Set(['the', 'a', 'an', 'de', 'del', 'la', 'las', 'los', 'el', 'un', 'una']);

export function flixlatamBase(opts = {}) {
  return String(opts.flixlatamBase || opts.flixlatamBaseUrl || process.env.FLIXLATAM_BASE || process.env.FLIXLATAM_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

export function embed69Base(opts = {}) {
  return String(opts.embed69Base || process.env.EMBED69_BASE || 'https://embed69.org').replace(/\/+$/, '');
}

function kindFromPath(path) {
  if (/^\/(?:pelicula|peliculas)\//i.test(path)) return 'movie';
  if (/^\/(?:serie|series)\//i.test(path)) return 'series';
  return '';
}

function episodeNumbers(path) {
  const match = path.match(/\/temporada\/(\d+)\/capitulo\/(\d+)(?:\/|$)/i);
  return match ? { season: Number(match[1]), episode: Number(match[2]) } : {};
}

/** URL de FlixLatam → ficha o episodio, sin aceptar dominios de guía/alias. */
export function parseFlixLatamUrl(raw, type) {
  let value = String(raw || '').trim();
  if (/^(?:www\.)?flixlatam\.com\//i.test(value)) value = `https://${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['flixlatam.com', 'www.flixlatam.com'].includes(url.hostname.toLowerCase())) return null;
  const vid = url.pathname.match(/^\/vidurl\/(tt\d{5,12})(?:-(\d+)x(\d+))?\/?$/i);
  if (vid) {
    const kind = vid[2] ? 'series' : (type === 'series' ? 'series' : 'movie');
    return {
      imdbId: vid[1].toLowerCase(), kind,
      ...(vid[2] ? { season: Number(vid[2]), episode: Number(vid[3]) } : {}),
      prefixed: false, url: url.href,
    };
  }
  const kind = kindFromPath(url.pathname);
  if (!kind || (type === 'series' ? kind !== 'series' : kind !== 'movie')) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const index = parts.findIndex((part) => /^(?:pelicula|peliculas|serie|series)$/i.test(part));
  if (index < 0 || !parts[index + 1]) return null;
  const slug = parts[index + 1];
  const numbers = episodeNumbers(url.pathname);
  if (kind === 'series' && (numbers.season == null || numbers.episode == null)) return null;
  return { slug, kind, ...numbers, prefixed: false, url: url.href };
}

export function parseFlixLatamTarget(raw, type) {
  const value = String(raw || '').trim();
  if (/^(?:https?:\/\/|(?:www\.)?flixlatam\.com\/)/i.test(value)) return parseFlixLatamUrl(value, type);
  return parsePrefixedId(value, type, 'flixlatam');
}

function titleTokens(value) {
  return new Set(normalizeName(String(value || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, ''))
    .split(' ').filter((word) => word && !STOPWORDS.has(word) && !/^(?:19|20)\d{2}$/.test(word)));
}

function sameTitle(a, b) {
  const aa = titleTokens(a);
  const bb = titleTokens(b);
  return aa.size > 0 && aa.size === bb.size && [...aa].every((word) => bb.has(word));
}

function yearOf(value) {
  return String(value || '').match(/\b((?:19|20)\d{2})\b/)?.[1] || '';
}

function cardMatches(card, info, query) {
  const names = [card.title, titleFromSlug(card.slug).names[0] || '', query].filter(Boolean);
  const references = [...(info?.names || []), query].filter(Boolean);
  const titleMatch = names.some((name) => references.some((reference) => sameTitle(name, reference)));
  const cardYear = yearOf(`${card.year || ''} ${card.slug}`);
  const yearMatch = !info?.year || !cardYear || String(info.year) === String(cardYear);
  return titleMatch && yearMatch;
}

function decodeHtml(value) {
  return String(value || '').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#0?39;/gi, "'").replace(/&sol;/gi, '/');
}

function absoluteUrl(raw, base) {
  const value = decodeHtml(raw).trim();
  if (!value || /^(?:javascript|data|blob|magnet):/i.test(value)) return null;
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

function isEmbedContainer(url) {
  return EMBED69_HOSTS.has(url.hostname.toLowerCase().replace(/^www\./, ''))
    || /\/vidurl\//i.test(url.pathname) || /embed\.php/i.test(url.pathname);
}

function supportedHost(url) {
  const host = url.hostname.toLowerCase();
  return isDoodStreamHost(host) || isFastreamHost(host) || isFileMoonHost(host) || isNuploadHost(host)
    || isStreamtapeHost(host) || isStreamWishHost(host) || isUqloadHost(host) || isVoeHost(host);
}

function normalizePlayerUrl(raw, base) {
  const url = absoluteUrl(raw, base);
  if (!url || isRetiredLatinHost(url.href, { allowVimeos: true }) || DOWNLOAD_RE.test(url.href)) return null;
  const custom = url.searchParams.get('customid');
  if (custom && /embed\.php/i.test(url.pathname)) {
    return new URL(`${embed69Base()}/f/${encodeURIComponent(custom)}/`).href;
  }
  return url.href;
}

/** Iframes de una ficha; en una página de reproductor también los hosts hijos. */
export function extractPlayerUrls(html, pageUrl, { children = false } = {}) {
  const text = String(html || '');
  const output = [];
  const seen = new Set();
  const push = (raw) => {
    const normalized = normalizePlayerUrl(raw, pageUrl);
    if (!normalized) return;
    let url;
    try { url = new URL(normalized); } catch { return; }
    if (!children && !isEmbedContainer(url)) return;
    if (children && !isEmbedContainer(url) && !supportedHost(url)) return;
    if (/youtu\.?be|google\.com\/recaptcha|googletagmanager|facebook\.com|twitter\.com|doubleclick|googlesyndication/i.test(url.href)) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    output.push(normalized);
  };
  for (const tag of text.matchAll(/<iframe\b[^>]*>/gi)) {
    const attrs = tag[0];
    const raw = attrs.match(/\b(?:src|data-src)\s*=\s*(["'])([\s\S]*?)\1/i);
    if (raw) push(raw[2]);
  }
  // Algunos DooPlay publican el player como texto/onclick, no como iframe.
  for (const match of text.matchAll(/(?:go_to_player(?:Vast)?\s*\(\s*['"]|["'](\/vidurl\/[^"']+)["'])/gi)) {
    const raw = match[1] || match[0].match(/['"]([^'"]+)['"]\s*$/ )?.[1];
    if (raw) push(raw);
  }
  return output;
}

function languageNear(html, index) {
  const before = String(html || '').slice(Math.max(0, index - 1800), index + 300);
  const attrs = before.match(/data-lang(?:uage)?\s*=\s*["']([^"']+)["']/gi) || [];
  const od = [...before.matchAll(/\bOD_(LAT|ESP|CAST|SUB|1|2|3)\b/gi)];
  const values = [...attrs.map((attr) => attr.replace(/^data-lang(?:uage)?\s*=\s*["']|["']$/gi, '')), ...od.map((m) => m[1])];
  const last = values.at(-1) || '';
  if (/sub|vose|\b3\b/i.test(last)) return null;
  if (/lat|mex|\b1\b/i.test(last)) return 'LAT';
  if (/cast|esp|spa|\b2\b/i.test(last)) return 'ESP';
  return null;
}

/** dataLink AES/JWT + enlaces legacy go_to_player/ODDIV. */
export function embed69TasksFromHtml(html, pageUrl, deadlineAt) {
  const text = String(html || '');
  const key = deriveEmbed69Key(text, deadlineAt);
  const raw = extractEmbed69Payload(text);
  const items = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
  const tasks = collectEmbed69Embeds(items, key).map((task) => ({ url: task.url, lang: task.lang, server: task.server }));
  const seen = new Set(tasks.map((task) => task.url));
  for (const match of text.matchAll(/go_to_player(?:Vast)?\s*\(\s*(["'])([\s\S]*?)\1/g)) {
    const url = normalizePlayerUrl(match[2], pageUrl);
    if (!url || seen.has(url)) continue;
    const lang = languageNear(text, match.index);
    if (!lang) continue;
    seen.add(url);
    tasks.push({ url, lang, server: 'Embed69' });
  }
  return tasks;
}

async function resolvePlayerHtml(html, pageUrl, parsed, opts) {
  const tasks = embed69TasksFromHtml(html, pageUrl, opts.deadlineAt);
  if (!tasks.length) return [];
  return extractLatinoEmbeds(tasks, {
    brand: 'FlixLatam', kind: parsed.kind, season: parsed.season, episode: parsed.episode,
    referer: pageUrl, opts, allowVimeos: true, allowedFormats: ['HLS', 'MP4'],
  });
}

async function page(url, referer, opts) {
  if (leftMs(opts.deadlineAt) <= 0) return null;
  return fetchEmbed69Page(url, {
    referer, timeoutMs: cappedTimeoutMs(opts.flixlatamTimeoutMs || 7000, opts.deadlineAt),
    fetchImpl: opts.fetchImpl, signal: opts.signal,
  });
}

async function resolvePlayerPage(player, parsed, opts, depth = 0) {
  if (!player?.ok || !player.text) return [];
  const direct = await resolvePlayerHtml(player.text, player.url, parsed, opts);
  if (direct.length || depth >= 1) return direct;
  const children = extractPlayerUrls(player.text, player.url, { children: true }).slice(0, 2);
  for (const child of children) {
    if (child === player.url) continue;
    const nested = await page(child, player.url, opts);
    const streams = await resolvePlayerHtml(nested?.text || '', nested?.url || child, parsed, opts);
    if (streams.length) return streams;
  }
  return [];
}

async function resolveDetailPage(detail, parsed, opts) {
  if (!detail?.ok || !detail.text) return [];
  const inline = await resolvePlayerHtml(detail.text, detail.url, parsed, opts);
  if (inline.length) return inline;
  const players = extractPlayerUrls(detail.text, detail.url).filter((url) => {
    if (!parsed || parsed.kind !== 'series') return true;
    const match = url.match(/-(\d+)x(\d+)(?:\/|$)/i);
    if (match) return Number(match[1]) === Number(parsed.season) && Number(match[2]) === Number(parsed.episode);
    const hash = url.match(/#s(\d+)-e(\d+)/i);
    return !hash || (Number(hash[1]) === Number(parsed.season) && Number(hash[2]) === Number(parsed.episode));
  }).slice(0, 3);
  for (const playerUrl of players) {
    if (playerUrl === detail.url) continue;
    const player = await page(playerUrl, detail.url, opts);
    const streams = await resolvePlayerPage(player, parsed, opts);
    if (streams.length) return streams;
  }
  return [];
}

function suffixFor(imdbId, parsed) {
  if (parsed.kind !== 'series') return imdbId;
  return `${imdbId}-${parsed.season}x${String(parsed.episode).padStart(2, '0')}`;
}

async function resolveDirectPlayers(imdbId, parsed, opts) {
  const base = flixlatamBase(opts);
  const suffix = suffixFor(imdbId, parsed);
  const candidates = [
    `${base}/vidurl/${suffix}/`,
    `${embed69Base(opts)}/f/${suffix}/`,
  ];
  if (parsed.kind === 'series') candidates.push(`${base}/vidurl/${imdbId}-${parsed.season}x${parsed.episode}/`);
  for (const candidate of candidates) {
    const player = await page(candidate, `${base}/`, opts);
    const streams = await resolvePlayerPage(player, parsed, opts);
    if (streams.length) return streams;
  }
  return [];
}

function imdbFromHtml(html) {
  const text = String(html || '');
  const patterns = [
    /\/vidurl\/(tt\d{5,12})(?:-\d+x\d+)?/i,
    /embed69\.(?:org|moe|com|net)\/f\/(tt\d{5,12})(?:-\d+x\d+)?/i,
    /[?&]customid=(tt\d{5,12})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].toLowerCase();
  }
  return '';
}

function parseSearchCards(html, base) {
  const cards = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/<a\b[^>]*href\s*=\s*(["'])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = absoluteUrl(match[2], base);
    if (!url || !['flixlatam.com', 'www.flixlatam.com'].includes(url.hostname.toLowerCase())) continue;
    const kind = kindFromPath(url.pathname);
    if (!kind || /\/temporada\/\d+\/capitulo\/\d+/i.test(url.pathname)) continue;
    url.hash = ''; url.search = '';
    if (seen.has(url.href)) continue;
    const inner = match[3];
    const alt = inner.match(/<img\b[^>]*\balt\s*=\s*(["'])([\s\S]*?)\1/i)?.[2] || '';
    const text = inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const title = alt || text;
    if (!title) continue;
    const context = String(html).slice(Math.max(0, match.index - 500), match.index + match[0].length + 500);
    const year = yearOf(`${title} ${text} ${context} ${url.pathname}`) || undefined;
    seen.add(url.href);
    cards.push({ url: url.href, slug: url.pathname.split('/').filter(Boolean).at(-1), title, year, kind });
  }
  return cards;
}

function episodeDetailUrl(detailUrl, parsed) {
  const url = new URL(detailUrl);
  if (parsed.kind !== 'series') return url.href;
  url.hash = ''; url.search = '';
  const current = url.pathname.match(/\/temporada\/(\d+)\/capitulo\/(\d+)/i);
  if (current) {
    if (Number(current[1]) !== Number(parsed.season) || Number(current[2]) !== Number(parsed.episode)) return '';
    return url.href;
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/temporada/${parsed.season}/capitulo/${parsed.episode}`;
  return url.href;
}

async function findSearchDetail(parsed, info, opts) {
  const base = flixlatamBase(opts);
  const queries = titleSearchVariants([...new Set([...(info?.names || []), ...(parsed.slug ? titleFromSlug(parsed.slug).names : [])].filter(Boolean))]).slice(0, 6);
  for (const query of queries) {
    if (leftMs(opts.deadlineAt) <= 0) break;
    const search = await page(`${base}/search?s=${encodeURIComponent(query)}`, `${base}/`, opts);
    if (!search?.ok) continue;
    const cards = parseSearchCards(search.text, search.url || base).filter((card) => card.kind === parsed.kind);
    // Con IMDb el título localizado puede diferir; el año permite revisar unas
    // pocas fichas y el IMDb del reproductor decide la identidad.
    const candidates = cards.filter((card) => {
      if (!parsed.imdbId) return cardMatches(card, info, query);
      const cardYear = yearOf(`${card.year || ''} ${card.slug}`);
      return !info?.year || !cardYear || String(info.year) === String(cardYear);
    }).slice(0, 4);
    for (const card of candidates) {
      if (leftMs(opts.deadlineAt) <= 0) break;
      const detail = await page(card.url, search.url || base, opts);
      if (!detail?.ok) continue;
      const foundImdb = imdbFromHtml(detail.text);
      if (parsed.imdbId && foundImdb && foundImdb !== parsed.imdbId) continue;
      if (parsed.imdbId && !foundImdb && !cardMatches(card, info, query)) continue;
      if (!parsed.imdbId && !cardMatches(card, info, query)) continue;
      const target = episodeDetailUrl(detail.url, parsed);
      if (target) return target;
    }
  }
  return null;
}

/** Resuelve FlixLatam; no entrega embeds ni páginas como streams. */
export async function resolveFlixLatam(type, rawId, opts = {}) {
  const parsed = parseFlixLatamTarget(rawId, type);
  if (!parsed) return [];
  const kind = parsed.kind || (type === 'series' ? 'series' : 'movie');
  if (kind === 'series' && (parsed.season == null || parsed.episode == null)) return [];
  const scoped = { ...opts, deadlineAt: providerDeadlineAt(opts, 10000) };
  let info = null;
  if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, scoped);
  else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
  else info = titleFromSlug(parsed.slug || '');
  if (!info?.names?.length && !parsed.slug && !parsed.imdbId) return [];

  if (parsed.slug) {
    const base = flixlatamBase(opts);
    const path = kind === 'series' ? 'serie' : 'pelicula';
    const detailUrl = parsed.url || `${base}/${path}/${encodeURIComponent(parsed.slug)}/`;
    const detail = await page(detailUrl, `${base}/`, scoped);
    const streams = await resolveDetailPage(detail, { ...parsed, kind }, scoped);
    if (streams.length) return streams;
  }

  const imdbId = parsed.imdbId || info?.imdbId || '';
  if (imdbId) {
    const streams = await resolveDirectPlayers(imdbId, { ...parsed, kind }, scoped);
    if (streams.length) return streams;
  }

  let detailUrl = await findSearchDetail({ ...parsed, kind, imdbId }, info, scoped);
  if (!detailUrl && imdbId && scoped.nuvioFallback !== false && leftMs(scoped.deadlineAt) > 0) {
    const localized = await getTitleInfo(imdbId, kind, { ...scoped, nuvioFallback: true }).catch(() => null);
    if (localized) {
      detailUrl = await findSearchDetail(
        { ...parsed, kind, imdbId },
        mergeTitleNames(info, localized),
        scoped,
      );
    }
  }
  if (!detailUrl) return [];
  const detail = await page(detailUrl, `${flixlatamBase(opts)}/`, scoped);
  return resolveDetailPage(detail, { ...parsed, kind }, scoped);
}
