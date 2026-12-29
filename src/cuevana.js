// Cuevana (familia cuevana3[a-z].pro) — proveedor único de Cuevana.
//
// Unifica lo que eran Cuevana3K, CuevanaS3 y Cuevana2: solo la familia «.pro»
// por letras tiene estructura verificada y dominios que redirigen al vigente.
// CuevanaS3 (wp-api → player.php/VideoApp) nunca verificó su cadena y
// Cuevana2 no tiene dominio vivo conocido (verificado el 2026-12-28).
//
// La búsqueda (/explorar?s=…) se resuelve por título (TMDB ES/Cinemeta vía
// titleinfo). Las pestañas de reproductor traen servidores (la shell del
// subdominio del reproductor acepta ?token=, ?v= y ?h=, en ese orden):
//  - ?h=<dígito+id>: «Servidor Hyper» de la plantilla actual; el dígito
//    elige host (lplaygo/morencius/vidhigh-play/vibuxer) y el resto va en claro.
//  - ?token=…: XOR con clave fija hacia un clon FileMoon/dood; en el apex
//    manda el mapa clásico y en el subdominio del reproductor, el de la shell.
//  - ?v=<base64>: página de reproductor externo (vsembed/vidlink/videasy);
//    no se entrega como stream.
//  - URL directa de host: se extrae con hostextract.
// Solo se entrega el medio directo con audio Latino/Castellano declarado.
import { fetchText } from './http.js';
import { extractHostStream, hostLabelOf, b64Decode } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, leftMs, plain, providerDeadlineAt, publicUrl, formatOf, streamDisplayName } from './provider-common.js';
import { scanAnchors } from './htmlscan.js';

// La familia rota por letras (cuevana3a.pro … cuevana3z.pro): todos los
// dominios redirigen al vigente (hoy cuevana3m.pro; verificado 2026-12-28),
// así que se acepta la serie completa en URLs propias y en servidores Hyper.
const SITE_RE = /^https?:\/\/(?:www\.)?cuevana3[a-z]\.pro(?:[/?#]|$)/i;
const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;

export function cuevanaBase(opts = {}) {
  return String(
    opts.cuevanaBase || opts.cuevana3kBase || process.env.CUEVANA_BASE || process.env.CUEVANA3K_BASE || 'https://cuevana3k.pro',
  ).replace(/\/+$/, '');
}

/**
 * ID propio («cuevana:tt…», con alias legado «cuevana3k:»), IMDb/TMDb
 * genérico, slug o URL de una ficha en cualquier letra de la serie.
 */
export function parseCuevanaTarget(raw, type) {
  const value = String(raw ?? '').trim();
  if (SITE_RE.test(value)) {
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    let pathname = '';
    try { pathname = new URL(url).pathname; } catch { return null; }
    const slug = pathname.replace(/^\/+/, '');
    if (!slug || /^(?:explorar|peliculas|series|episodios|favoritos)(?:\/|$)/i.test(slug)) return null;
    return {
      slug,
      kind: /\/serie\//i.test(pathname) ? 'series' : (type === 'series' ? 'series' : 'movie'),
      url,
      prefixed: false,
    };
  }
  // Una URL de otro sitio no es un objetivo Cuevana (parsePrefixedId
  // extraería su número como si fuera un TMDb): sólo IDs con prefijo/slug.
  if (/^https?:\/\//i.test(value)) return null;
  const normalized = value.replace(/^cuevana3k:/i, 'cuevana:');
  return parsePrefixedId(normalized, type, 'cuevana');
}

const HYPER_SERVERS = {
  1: 'https://lkhjerbhye3wjkhodvh5xiczuvd.lol/v/',
  2: 'https://filemoon.sx/e/',
  3: 'https://lkhjerbhye3wjkhodvh5xlczuvd.lol/e/',
  4: 'https://dood.li/e/',
};
const HYPER_KEY = 'a45f04ce-2394-47c3-b718-0ecd97ce51d6';

// Mapa de la shell del reproductor actual (subdominio tipo
// tungtungsahur.cuevana3m.pro): las ramas ?token= y ?h= comparten hosts.
const SHELL_SERVERS = {
  0: 'https://lplaygo.com/e/',
  1: 'https://morencius.com/v/',
  2: 'https://vidhigh-play.com/',
  3: 'https://vibuxer.com/e/',
};

/** Token «Hyper» de Cuevana → URL del embed (clon FileMoon/Dood) o null. */
export function decodeHyperToken(token, servers = HYPER_SERVERS) {
  const value = String(token || '');
  const prefix = servers[value[0]];
  if (!prefix) return null;
  try {
    const decoded = b64Decode(value.slice(1));
    let out = '';
    for (let i = 0; i < decoded.length; i += 1) {
      out += String.fromCharCode(decoded.charCodeAt(i) ^ HYPER_KEY.charCodeAt(i % HYPER_KEY.length));
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(out)) return null;
    return prefix + out;
  } catch {
    return null;
  }
}

/** Payload «h» de la shell: dígito + identificador en claro → embed o null. */
export function decodeH(h) {
  const value = String(h || '');
  const base = SHELL_SERVERS[value[0]];
  const rest = value.slice(1);
  if (!base || !rest || /[\s\u0000-\u001f\u007f]/.test(rest)) return null;
  return base + rest;
}

function timeoutOf(opts) {
  return opts.cuevanaTimeoutMs || opts.cuevana3kTimeoutMs || 6000;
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

async function fetchPageUrl(name, year, wantSeries, opts) {
  const base = cuevanaBase(opts);
  const page = await getPage(`${base}/explorar?s=${encodeURIComponent(name)}`, opts);
  if (!page) return null;

  const candidates = [];
  for (const anchor of scanAnchors(page.html)) {
    if (!anchor.href) continue;
    const isSeries = anchor.href.includes('/serie/');
    if (!isSeries && !anchor.href.includes('/pelicula/')) continue;
    const titleMatch = anchor.inner.match(/item-detail[^>]*>[\s\S]*?<p[^>]*>([^<]+)/i);
    // Respaldo: tarjetas solo con miniatura (el título va en el «alt»).
    const altMatch = anchor.inner.match(/\balt\s*=\s*["']([^"']+)["']/i);
    const title = (titleMatch ? plain(titleMatch[1]) : '')
      || (altMatch ? plain(altMatch[1]).replace(/^pel[ií]cula\s+/i, '') : '')
      || anchor.text;
    const yearMatch = anchor.inner.match(/class="[^"]*year[^"]*"[^>]*>([^<]*)/i);
    const yearText = yearMatch ? plain(yearMatch[1]) : (anchor.text.match(/\d{4}/)?.[0] || '');
    candidates.push({ href: anchor.href, title, year: yearText, isSeries });
  }

  const byType = candidates.filter((c) => c.isSeries === wantSeries);
  const pool = byType.length ? byType : candidates;
  const normName = normalizeName(name);
  const yearOk = (yearText) => !/\d{4}/.test(yearText) || (year ? yearText.includes(String(year)) : true);

  const exact = pool.find((c) => normalizeName(c.title) === normName && yearOk(c.year));
  if (exact) return new URL(exact.href, base).href;
  const fuzzy = pool.find((c) => {
    const n = normalizeName(c.title);
    return yearOk(c.year) && (n.includes(normName) || normName.includes(n)) && n.length > 3;
  });
  return fuzzy ? new URL(fuzzy.href, base).href : null;
}

async function fetchEpisodeUrl(pageUrl, season, episode, opts) {
  const base = pageUrl.replace(/\/+$/, '');
  const direct = `${base}/episodio-${season}x${episode}`;
  const directPage = await getPage(direct, opts);
  if (directPage && /data-server\s*=/i.test(directPage.html)) return direct;

  const seasonPage = await getPage(`${base}/temporada-${season}`, opts);
  if (!seasonPage) return null;
  const needle = `episodio-${season}x${episode}`;
  const anchor = scanAnchors(seasonPage.html).find((a) => a.href && a.href.includes(needle));
  return anchor ? new URL(anchor.href, base).href : null;
}

function tabLang(tabName) {
  const name = String(tabName || '').toLowerCase();
  if (name.includes('latino')) return 'Latino';
  if (name.includes('castellano')) return 'Castellano';
  if (name.includes('multilenguaje')) return 'Latino';
  return null;
}

/** Servidores de la página: [{ url, lang, external }] en orden de aparición. */
export function parseServers(html, pageUrl) {
  const text = String(html || '');
  const tabs = [];
  for (const m of text.matchAll(/tab-item-name[^>]*>([^<]+)/gi)) {
    tabs.push({ index: m.index, lang: tabLang(m[1]) });
  }

  const servers = [];
  for (const m of text.matchAll(/data-server\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const raw = m[1] ?? m[2] ?? '';
    if (!raw) continue;
    let tab = null;
    for (const candidate of tabs) {
      if (candidate.index <= m.index) tab = candidate;
      else break;
    }
    const lang = tab?.lang;
    if (!lang) continue;

    let serverUrl;
    try {
      serverUrl = new URL(raw, pageUrl);
    } catch {
      continue;
    }

    if (/(?:^|\.)cuevana3[a-z]\.pro$/i.test(serverUrl.hostname) && serverUrl.searchParams.has('token')) {
      // Apex clásico (cuevana3k.pro): mapa Hyper histórico. Subdominio del
      // reproductor (tungtungsahur.…): el mapa de la shell actual.
      const apex = /^cuevana3[a-z]\.pro$/i.test(serverUrl.hostname);
      const decoded = decodeHyperToken(serverUrl.searchParams.get('token') ?? '', apex ? HYPER_SERVERS : SHELL_SERVERS);
      if (decoded) servers.push({ url: decoded, lang, external: false });
      continue;
    }
    if (serverUrl.searchParams.has('v')) {
      const decoded = b64Decode(serverUrl.searchParams.get('v') ?? '');
      if (/^https?:\/\//.test(decoded)) {
        servers.push({ url: decoded, lang, external: true });
      }
      continue;
    }
    if (/(?:^|\.)cuevana3[a-z]\.pro$/i.test(serverUrl.hostname) && serverUrl.searchParams.has('h')) {
      const decoded = decodeH(serverUrl.searchParams.get('h') ?? '');
      if (decoded) servers.push({ url: decoded, lang, external: false });
      continue;
    }
    servers.push({ url: serverUrl.href, lang, external: false });
  }
  return servers;
}

function directStream(lang, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName(['Cuevana', formatOf(extracted.url)]),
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

export async function resolveCuevana(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  const base = cuevanaBase(opts);
  let pageUrl = null;
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const parsed = parseCuevanaTarget(raw, type);
  if (!parsed) return [];
  kind = parsed.kind;
  season = parsed.season;
  episode = parsed.episode;
  if (parsed.url) {
    pageUrl = parsed.url;
  } else {

    if (parsed.slug) {
      pageUrl = `${base}/${parsed.slug.replace(/^\/+/, '')}`;
    } else {
      let info = null;
      if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, { ...scoped, nuvioFallback: scoped.nuvioFallback !== false });
      else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
      if (!info) return [];

      const wantSeries = kind === 'series';
      for (const name of info.names) {
        if (leftMs(deadlineAt) <= 0) break;
        pageUrl = await fetchPageUrl(name, info.year, wantSeries, scoped);
        if (pageUrl) break;
      }
      if (!pageUrl) return [];
    }
  }

  if (kind === 'series') {
    if (season == null || episode == null) {
      // Sin S/E concretos no hay página de episodio que abrir.
      return [];
    }
    if (leftMs(deadlineAt) <= 0) return [];
    const episodeUrl = await fetchEpisodeUrl(pageUrl, season, episode, scoped);
    if (!episodeUrl) return [];
    pageUrl = episodeUrl;
  }

  const page = await getPage(pageUrl, scoped);
  if (!page) return [];
  // Sin corte por clase: si la plantilla renombra «tabs-video», que decida
  // parseServers (exige pestaña de audio Latino/Castellano por servidor).
  const servers = parseServers(page.html, page.url);
  if (!servers.length) return [];

  const streams = [];
  const seen = new Set();
  const push = (stream) => {
    const key = stream.url;
    if (!key || seen.has(key) || streams.length >= MAX_STREAMS) return;
    seen.add(key);
    streams.push(stream);
  };

  const extractable = servers.filter((s) => !s.external).slice(0, MAX_EXTRACTS);
  const extracted = await Promise.all(
    extractable.map(async (server) => ({
      server,
      result: await extractHostStream(server.url, page.url, scoped),
    })),
  );
  for (const { server, result } of extracted) {
    if (result && publicUrl(result.url)) {
      push(directStream(server.lang, result, kind, season, episode));
    }
  }
  return streams;
}
