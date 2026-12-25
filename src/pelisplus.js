// PelisPlusHD (www.pelisplushd.la —hoy redirige a ww6.pelisplushd.to—) —
// portado de PeliApi (preciseweb/PeliApi, src/services/pelisplus.service.js)
// y adaptado a las convenciones del repo (sin cheerio: regex + htmlscan).
//
// Búsqueda (/search?s=…, a.Posters-link con data-title) por título vía
// titleinfo; fichas /pelicula|serie|anime/{slug} y episodios
// /{serie|anime}/{slug}/temporada/{s}/capitulo/{e}. Los servidores salen en
// dos formatos del mismo tema:
//  - clásico (películas): li.playurl[data-url][data-name|data-language]
//  - moderno (series/capítulos): #link_url span[url|data-url][lid] con los
//    nombres en .TbVideoNv/.VideoPlayer li[data-id|lid]; la etiqueta general
//    sale de los textos .divseason cuando hay una sola.
// Solo se entregan Latino/Castellano con el embed ya extraído a directo
// (StreamWish, VOE… vía hostextract); nunca la URL del embed.
import { fetchText } from './http.js';
import { extractHostStream } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, heightLabel, leftMs, plain, providerDeadlineAt, publicUrl, formatOf, streamDisplayName } from './provider-common.js';
import { scanAnchors, parseAttrs } from './htmlscan.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };

export function pelisplusBase(opts = {}) {
  return String(opts.pelisplusBase || process.env.PELISPLUS_BASE || 'https://www.pelisplushd.la').replace(/\/+$/, '');
}

function timeoutOf(opts) {
  return opts.pelisplusTimeoutMs || 6000;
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
 * Etiqueta de idioma de PelisPlus → 'Latino'|'Castellano'|null.
 * «Español Latino» es Latino; «Subtitulado» (aunque diga Español) y
 * english/japonés no son doblaje, así que no se entregan.
 */
export function pelisplusLanguage(raw) {
  const k = normalizeName(raw);
  if (!k || k === 'desconocido') return null;
  if (k.includes('subtitulado')) return null;
  if (k.includes('latino')) return 'Latino';
  if (k.includes('castellano')) return 'Castellano';
  if (/\b(espanol|spanish)\b/.test(k)) return 'Castellano';
  return null;
}

function absoluteUrl(raw, base) {
  try {
    return new URL(String(raw || '').trim(), base).href;
  } catch {
    return null;
  }
}

/** Resultados de /search?s=…: [{ href, slug, title, type, year }] sin repetir. */
export function parsePelisPlusSearch(html, baseUrl) {
  const out = [];
  const seen = new Set();
  for (const anchor of scanAnchors(html)) {
    const href = anchor.href || '';
    const m = href.match(/\/(pelicula|serie|anime)\/([^/?#]+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = absoluteUrl(href, baseUrl);
    if (!abs || seen.has(abs)) continue;
    seen.add(abs);
    const listing = anchor.inner.match(/listing-content[^>]*>[\s\S]*?<p[^>]*>([^<]+)/i);
    const title = plain(anchor.attrs['data-title'] || '') || plain(listing?.[1] || '') || anchor.text;
    out.push({
      href: abs,
      slug: m[2],
      title,
      type: m[1].toLowerCase(),
      year: anchor.text.match(/\b(?:19|20)\d{2}\b/)?.[0] || '',
    });
  }
  return out;
}

/** Resultado para este contenido: título exacto primero, inclusión después. */
export function pickPelisPlusResult(results, media) {
  const pool = (results || []).filter((r) => (media?.kind === 'movie' ? r.type === 'pelicula' : r.type === 'serie' || r.type === 'anime'));
  const names = (media?.names || []).map((n) => normalizeName(n)).filter(Boolean);
  if (!names.length) return null;
  const yearOk = (r) => !media.year || !r.year || r.year === String(media.year);
  const exact = pool.find((r) => names.includes(normalizeName(r.title)) && yearOk(r));
  if (exact) return exact;
  return pool.find((r) => {
    const n = normalizeName(r.title);
    return yearOk(r) && n.length > 3 && names.some((name) => n.includes(name) || name.includes(n));
  }) || null;
}

/** Enlaces de episodio de una ficha de serie, por «s:e». */
export function parsePelisPlusEpisodes(html, slug) {
  const out = new Map();
  const want = String(slug || '').toLowerCase();
  for (const anchor of scanAnchors(html)) {
    const m = (anchor.href || '').match(/\/(?:serie|anime)\/([^/]+)\/temporada\/(\d+)\/capitulo\/(\d+)/i);
    if (!m) continue;
    if (want && m[1].toLowerCase() !== want) continue;
    out.set(`${Number(m[2])}:${Number(m[3])}`, anchor.href);
  }
  return out;
}

function generalLanguage(html) {
  const labels = new Set();
  for (const m of String(html || '').matchAll(/<[^>]*\bclass="[^"]*\bdivseason\b[^"]*"[^>]*>([\s\S]*?)(?=<[^>]*\bclass="[^"]*\bdivseason\b|season-selector|<\/body)/gi)) {
    const text = plain(m[1]);
    if (/latino|castellano|español|espanol|subtitulado|doblado|english|japon[eé]s/i.test(text)) labels.add(text);
  }
  return labels.size === 1 ? [...labels][0] : 'Desconocido';
}

/**
 * Servidores de una ficha/capítulo: [{ url, lang, name }] solo con idioma
 * Latino/Castellano evidenciado, sin repetir URL y en orden de aparición.
 */
export function parsePelisPlusServers(html, pageUrl) {
  const text = String(html || '');
  const servers = [];
  const seen = new Set();
  const push = (rawUrl, langRaw, name) => {
    const lang = pelisplusLanguage(langRaw);
    if (!lang) return;
    const url = absoluteUrl(rawUrl, pageUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    servers.push({ url, lang, name: plain(name) || 'Desconocido' });
  };

  // Nombres de servidor por id (formato moderno).
  const names = new Map();
  for (const m of text.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
    const attrs = parseAttrs(m[1]);
    const id = attrs['data-id'] || attrs.lid || '';
    if (id) names.set(id, plain(m[2]));
  }

  // Moderno (series/capítulos): spans dentro de #link_url.
  const linkUrlAt = text.search(/id\s*=\s*["']link_url["']/i);
  if (linkUrlAt !== -1) {
    const general = generalLanguage(text);
    const slice = text.slice(linkUrlAt, linkUrlAt + 8000);
    for (const m of slice.matchAll(/<span\b([^>]*)>/gi)) {
      const attrs = parseAttrs(m[1]);
      const embed = attrs.url || attrs['data-url'] || '';
      if (!embed) continue;
      push(embed, attrs['data-name'] || attrs['data-language'] || general, names.get(attrs.lid || '') || '');
    }
  }

  // Clásico (películas): li.playurl[data-url].
  for (const m of text.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
    const attrs = parseAttrs(m[1]);
    if (!/\bplayurl\b/i.test(attrs.class || '')) continue;
    const embed = attrs['data-url'] || attrs.url || '';
    if (!embed) continue;
    const anchor = m[2].match(/<a\b[^>]*>([\s\S]*?)<\/a>/i);
    push(embed, attrs['data-name'] || attrs['data-language'] || '', anchor ? plain(anchor[1]) : plain(m[2]));
  }

  return servers;
}

function siteTarget(raw, base) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  let b = null;
  try { b = new URL(base); } catch { b = null; }
  const host = u.hostname.toLowerCase();
  const ownHost = /(^|\.)pelisplushd\.(la|to)$/i.test(host);
  if (!ownHost && (!b || host !== b.hostname.toLowerCase())) return null;
  const m = u.pathname.match(/\/(pelicula|serie|anime)\/([^/]+)(?:\/temporada\/(\d+)\/capitulo\/(\d+))?/i);
  if (!m) return null;
  return {
    url: u.href,
    kind: m[1].toLowerCase() === 'pelicula' ? 'movie' : 'series',
    slug: m[2],
    season: m[3] ? Number(m[3]) : undefined,
    episode: m[4] ? Number(m[4]) : undefined,
  };
}

function directStream(lang, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName(['PelisPlus', lang, heightLabel(extracted.height), formatOf(extracted.url)]),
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

export async function resolvePelisPlus(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  const base = pelisplusBase(opts);
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;
  let slug = '';
  // Páginas candidatas en orden: la primera con servidores manda (una ficha
  // de anime puede venir vacía bajo /anime/ y llena bajo /serie/).
  let candidates = [];

  const site = siteTarget(raw, base);
  if (site) {
    kind = site.kind;
    slug = site.slug;
    season = site.season;
    episode = site.episode;
    candidates = [site.url];
  } else {
    const parsed = parsePrefixedId(raw, type, 'pelisplus');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;

    if (parsed.slug) {
      const value = parsed.slug.replace(/^\/+/, '');
      if (/\//.test(value)) {
        const m = value.match(/^(pelicula|serie|anime)\/([^/]+)/i);
        slug = m ? m[2] : value.split('/').pop() || '';
        candidates = [`${base}/${value}`];
      } else {
        slug = value;
        candidates = kind === 'series'
          ? [`${base}/serie/${slug}`, `${base}/anime/${slug}`]
          : [`${base}/pelicula/${slug}`];
      }
    } else {
      let info = null;
      if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, scoped);
      else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
      if (!info || !info.names?.length) return [];

      let matched = null;
      for (const name of info.names) {
        if (leftMs(deadlineAt) <= 0) break;
        const page = await getPage(`${base}/search?s=${encodeURIComponent(name)}`, scoped);
        if (!page) continue;
        matched = pickPelisPlusResult(parsePelisPlusSearch(page.html, page.url), { kind, names: info.names, year: info.year });
        if (matched) break;
      }
      if (!matched) return [];
      slug = matched.slug;
      candidates = [matched.href];
      if (kind === 'series') {
        const altPrefix = matched.type === 'anime' ? 'serie' : 'anime';
        candidates.push(`${base}/${altPrefix}/${slug}`);
      }
    }
  }

  if (kind === 'series' && (season == null || episode == null)) return [];

  // De la candidata: si es episodio se extrae directo; si es la ficha de la
  // serie se busca el enlace del episodio y, si no está, se construye la URL
  // de capítulo bajo cada prefijo (serie/anime), como en PeliApi.
  const episodeUrls = [];
  let detailPage = null;
  for (const url of candidates) {
    if (leftMs(deadlineAt) <= 0) break;
    if (kind !== 'series' || /\/temporada\/\d+\/capitulo\/\d+/i.test(url)) {
      episodeUrls.push(url);
      continue;
    }
    const page = await getPage(url, scoped);
    if (!page) continue;
    if (!detailPage) detailPage = page;
    const linked = parsePelisPlusEpisodes(page.html, slug).get(`${season}:${episode}`);
    if (linked) episodeUrls.push(absoluteUrl(linked, page.url) || linked);
    const prefix = url.match(/\/(serie|anime)\//i)?.[1] || 'serie';
    episodeUrls.push(`${base}/${prefix}/${encodeURIComponent(slug)}/temporada/${season}/capitulo/${episode}`);
  }
  if (!episodeUrls.length && candidates.length) episodeUrls.push(...candidates);

  let page = null;
  let servers = [];
  for (const url of [...new Set(episodeUrls)]) {
    if (leftMs(deadlineAt) <= 0) break;
    const candidate = await getPage(url, scoped);
    if (!candidate) continue;
    if (!page) page = candidate;
    const found = parsePelisPlusServers(candidate.html, candidate.url);
    if (found.length) {
      page = candidate;
      servers = found;
      break;
    }
  }
  if (!page || !servers.length) return [];

  const ordered = [...servers].sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));
  const extracted = await Promise.all(
    ordered.slice(0, MAX_EXTRACTS).map(async (server) => ({
      server,
      result: await extractHostStream(server.url, page.url, scoped),
    })),
  );

  const streams = [];
  const seen = new Set();
  for (const { server, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    seen.add(result.url);
    streams.push(directStream(server.lang, result, kind, season, episode));
  }
  return streams;
}
