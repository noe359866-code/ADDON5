// Cuevana3 (www3.cuevana3.is) — portado de latam_scrapper (TMaldonado460).
//
// Frontend tipo Next: buscador (/search/{nombre}/, .TPost a con h2.Title) y
// episodios (.Year «SxE») del lado servidor; los servidores salen de
// .open_submenu .clili[data-tr|data-video] (Latino/Castellano). Los enlaces
// propios /ir/goto_ddh.php se decodifican (url = '…'); el resto son embeds
// de host que se extraen con hostextract o se sirven como enlace externo.
// Si Cloudflare filtra la petición, la página no trae servidores y se
// devuelve [] sin ruido, como en el addon de referencia.
import { fetchText } from './http.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { plain, publicUrl, mediaFormat, streamDisplayName } from './provider-common.js';
import { scanAnchors } from './htmlscan.js';

const SITE_RE = /^https?:\/\/(?:www\.)?cuevana3\.is(?:[/?#]|$)/i;
const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;

export function cuevanaBase(opts = {}) {
  return String(opts.cuevanaBase || process.env.CUEVANA_BASE || 'https://www3.cuevana3.is').replace(/\/+$/, '');
}

function timeoutOf(opts) {
  return opts.cuevanaTimeoutMs || 6000;
}

async function getPage(url, opts) {
  let origin;
  try { origin = new URL(String(url)).origin; } catch { origin = undefined; }
  const res = await fetchText(String(url), {
    referer: origin,
    timeoutMs: timeoutOf(opts),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return res ? { html: res.text, url: res.url } : null;
}

async function fetchPageUrl(name, year, opts) {
  const base = cuevanaBase(opts);
  const page = await getPage(`${base}/search/${encodeURIComponent(name)}/`, opts);
  if (!page) return null;

  const wanted = name.toLowerCase();
  for (const anchor of scanAnchors(page.html)) {
    if (!anchor.href) continue;
    const titleMatch = anchor.inner.match(/<h2[^>]*class="[^"]*Title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i);
    if (!titleMatch) continue;
    const text = plain(titleMatch[1]);
    const nameOk = text.toLowerCase().includes(wanted);
    const yearOk = year ? text.includes(String(year)) : true;
    if (nameOk && yearOk) return new URL(anchor.href, base).href;
  }
  return null;
}

function fetchEpisodeUrl(pageHtml, season, episode, pageUrl) {
  const needle = new RegExp(`class="[^"]*Year[^"]*"[^>]*>\\s*${season}x${episode}\\s*<`, 'i');
  const anchor = scanAnchors(pageHtml).find((a) => a.href && needle.test(a.inner));
  return anchor ? new URL(anchor.href, pageUrl).href : null;
}

function langNear(html, index) {
  const before = plain(String(html).slice(Math.max(0, index - 400), index)).toLowerCase();
  if (before.includes('latino')) return 'Latino';
  if (before.includes('castellano') || before.includes('español') || before.includes('spanish')) return 'Castellano';
  return 'Latino';
}

/** Servidores crudos de la página: [{ url, lang }] (goto_ddh aún sin decodificar). */
export function parseServers(html, pageUrl) {
  const text = String(html || '');
  const servers = [];
  for (const m of text.matchAll(/(?:data-tr|data-video)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const raw = m[1] ?? m[2] ?? '';
    if (!raw) continue;
    let url;
    try {
      url = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    servers.push({ url: url.href, lang: langNear(text, m.index) });
  }
  return servers;
}

async function decodeGoto(url, opts) {
  let host = '';
  try { host = new URL(url).hostname; } catch { return url; }
  if (!host.includes('cuevana3')) return url;
  const page = await getPage(url, opts);
  if (!page) return url;
  const match = page.html.match(/url\s*=\s*'([^']+)'/);
  if (!match) return url;
  try {
    return new URL(match[1], url).href;
  } catch {
    return url;
  }
}

function formatOf(url) {
  return mediaFormat(url)?.format || '';
}

function detailOf(lang, label, kind, season, episode) {
  return [lang, label, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
    .filter(Boolean)
    .join(' · ');
}

function directStream(lang, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName(['Cuevana3', formatOf(extracted.url)]),
    title: detailOf(lang, extracted.label, kind, season, episode),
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

function externalStream(lang, url, kind, season, episode) {
  return {
    name: 'Cuevana3',
    title: detailOf(lang, hostLabelOf(url), kind, season, episode),
    externalUrl: url,
  };
}

export async function resolveCuevana(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  const base = cuevanaBase(opts);
  let pageUrl = null;
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  if (SITE_RE.test(raw)) {
    pageUrl = raw;
  } else {
    const parsed = parsePrefixedId(raw, type, 'cuevana');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;

    if (parsed.slug) {
      pageUrl = `${base}/${parsed.slug.replace(/^\/+/, '')}`;
    } else {
      let info = null;
      if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, opts);
      else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, opts);
      if (!info) return [];

      for (const name of info.names) {
        pageUrl = await fetchPageUrl(name, info.year, opts);
        if (pageUrl) break;
      }
      if (!pageUrl) return [];
    }
  }

  let page = await getPage(pageUrl, opts);
  if (!page) return [];

  if (kind === 'series') {
    if (season == null || episode == null) return [];
    const episodeUrl = fetchEpisodeUrl(page.html, season, episode, page.url);
    if (episodeUrl) {
      page = await getPage(episodeUrl, opts);
      if (!page) return [];
    } else if (!/data-tr|data-video/i.test(page.html)) {
      return [];
    }
    // Si la página ya es la del episodio (URL directa), sus servidores
    // sirven tal cual aunque no haya lista de episodios.
  }

  const decoded = [];
  for (const server of parseServers(page.html, page.url)) {
    decoded.push({ ...server, url: await decodeGoto(server.url, opts) });
  }
  if (!decoded.length) return [];

  const streams = [];
  const seen = new Set();
  const push = (stream) => {
    const key = stream.url || stream.externalUrl;
    if (!key || seen.has(key) || streams.length >= MAX_STREAMS) return;
    seen.add(key);
    streams.push(stream);
  };

  const extracted = await Promise.all(
    decoded.slice(0, MAX_EXTRACTS).map(async (server) => ({
      server,
      result: await extractHostStream(server.url, page.url, opts),
    })),
  );
  for (const { server, result } of extracted) {
    if (result && publicUrl(result.url)) {
      push(directStream(server.lang, result, kind, season, episode));
    } else {
      push(externalStream(server.lang, server.url, kind, season, episode));
    }
  }
  return streams;
}
