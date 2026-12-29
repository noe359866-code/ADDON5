// HomeCine (www3.homecine.to) — portado de latam_scrapper (TMaldonado460).
//
// Tema WordPress con reproductores por pestañas, todo del lado servidor:
// buscador /?s=… (a[oldtitle]), episodios (#seasons a …-temporada-N-
// capitulo-M) y pestañas (.player_nav a «HD 1080p - Latino» →
// #tabN .movieplay iframe). Los iframes (Fastream en su mayoría) se extraen
// con hostextract; si no se puede, la URL del embed va como externa.
import { fetchText } from './http.js';
import { normalizeLanguage } from './languages.js';
import { extractHostStream, hostLabelOf } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, levenshtein, withLocalizedTitleInfo } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { cappedTimeoutMs, leftMs, providerDeadlineAt, publicUrl, heightLabel, formatOf, streamDisplayName } from './provider-common.js';
import { scanAnchors, scanIframes } from './htmlscan.js';

const SITE_RE = /^https?:\/\/(?:www\.)?homecine\.to(?:[/?#]|$)/i;
const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;

export function homecineBase(opts = {}) {
  return String(opts.homecineBase || process.env.HOMECINE_BASE || 'https://www3.homecine.to').replace(/\/+$/, '');
}

function timeoutOf(opts) {
  return opts.homecineTimeoutMs || 6000;
}

async function getPage(url, opts) {
  const res = await fetchText(String(url), {
    timeoutMs: cappedTimeoutMs(timeoutOf(opts), providerDeadlineAt(opts, 10000)),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return res ? { html: res.text, url: res.url } : null;
}

async function fetchPageUrl(name, opts) {
  const base = homecineBase(opts);
  const page = await getPage(`${base}/?s=${encodeURIComponent(name)}`, opts);
  if (!page) return null;

  const anchors = scanAnchors(page.html).filter((a) => a.attrs.oldtitle && a.href);
  const keywords = [...new Set([name, name.replace('-', '–')])];

  for (const keyword of keywords) {
    const exact = anchors.find((a) => a.attrs.oldtitle === keyword);
    if (exact) return new URL(exact.href, base).href;
  }
  for (const keyword of keywords) {
    const fuzzy = anchors.find((a) => levenshtein(a.attrs.oldtitle.trim(), keyword) < 5);
    if (fuzzy) return new URL(fuzzy.href, base).href;
  }
  return null;
}

function fetchEpisodeUrl(pageHtml, season, episode, pageUrl) {
  const needle = `-temporada-${season}-capitulo-${episode}`;
  const anchor = scanAnchors(pageHtml).find((a) => a.href && a.href.endsWith(needle));
  return anchor ? new URL(anchor.href, pageUrl).href : null;
}

/** Pestañas del reproductor: [{ lang, height?, iframeUrl }]. */
export function parseTabs(html, pageUrl) {
  const text = String(html || '');
  const tabs = [];
  for (const anchor of scanAnchors(text)) {
    const href = anchor.href || '';
    if (!href.startsWith('#') || href.length < 2) continue;
    const lowered = anchor.text.toLowerCase();
    let lang = null;
    if (lowered.includes('latino')) lang = 'Latino';
    else if (lowered.includes('castellano')) lang = 'Castellano';
    if (!lang) continue;

    const tabId = href.slice(1);
    const heightMatch = lowered.match(/(\d{3,4})p/);
    const start = text.indexOf(`id="${tabId}"`);
    if (start === -1) continue;
    const nextTab = text.indexOf('id="tab', start + 1);
    const slice = text.slice(start, nextTab === -1 ? start + 6000 : nextTab);
    const iframe = scanIframes(slice)[0];
    if (!iframe) continue;
    const src = iframe.src.startsWith('//') ? `https:${iframe.src}` : iframe.src;
    let iframeUrl;
    try {
      iframeUrl = new URL(src, pageUrl).href;
    } catch {
      continue;
    }
    tabs.push({
      lang,
      height: heightMatch ? parseInt(heightMatch[1], 10) : undefined,
      iframeUrl,
    });
  }
  return tabs;
}

function detailOf(lang, label, kind, season, episode) {
  return [lang, label, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
    .filter(Boolean)
    .join(' · ');
}

function directStream(lang, height, extracted, kind, season, episode) {
  const res = height || extracted.height;
  const stream = {
    name: streamDisplayName(['HomeCine', heightLabel(res), formatOf(extracted.url)]),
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

export async function resolveHomeCine(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  const base = homecineBase(opts);
  let pageUrl = null;
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  if (SITE_RE.test(raw)) {
    pageUrl = raw;
    kind = /temporada|capitulo/i.test(raw) ? 'series' : kind;
  } else {
    const parsed = parsePrefixedId(raw, type, 'homecine');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;

    if (parsed.slug) {
      pageUrl = `${base}/${parsed.slug.replace(/^\/+/, '')}`;
    } else {
      let info = null;
      if (parsed.imdbId) info = await getTitleInfo(parsed.imdbId, kind, scoped);
      else if (parsed.tmdbId) info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
      if (!info) return [];

      for (const name of info.names) {
        if (leftMs(deadlineAt) <= 0) break;
        pageUrl = await fetchPageUrl(name, scoped);
        if (pageUrl) break;
      }
      // El buscador casa `oldtitle` exacto (o casi): si indexa el título en
      // español y Cinemeta solo dio el inglés, el primer pase no encuentra
      // nada. Se reintenta con el alias localizado de Nuvio (ver titleinfo).
      if (!pageUrl && parsed.imdbId && leftMs(deadlineAt) > 0) {
        const localized = await withLocalizedTitleInfo(info, kind, scoped);
        const tried = new Set(info.names.map((name) => String(name).toLocaleLowerCase()));
        for (const name of (localized?.names || [])) {
          if (leftMs(deadlineAt) <= 0) break;
          if (tried.has(String(name).toLocaleLowerCase())) continue;
          pageUrl = await fetchPageUrl(name, scoped);
          if (pageUrl) break;
        }
      }
      if (!pageUrl) return [];
    }
  }

  if (leftMs(deadlineAt) <= 0) return [];
  let page = await getPage(pageUrl, scoped);
  if (!page) return [];

  if (kind === 'series') {
    if (season == null || episode == null) return [];
    // Una URL de episodio directa ya trae las pestañas; solo se busca el
    // enlace cuando la página cargada es la de la serie.
    if (!/temporada-\d+-capitulo-\d+/i.test(page.url)) {
      const episodeUrl = fetchEpisodeUrl(page.html, season, episode, page.url);
      if (!episodeUrl) return [];
      page = await getPage(episodeUrl, scoped);
      if (!page) return [];
    }
  }

  const tabs = parseTabs(page.html, page.url);
  if (!tabs.length) return [];

  const streams = [];
  const seen = new Set();
  const push = (stream) => {
    const key = stream.url;
    if (!key || seen.has(key) || streams.length >= MAX_STREAMS) return;
    seen.add(key);
    streams.push(stream);
  };

  const extracted = await Promise.all(
    tabs.slice(0, MAX_EXTRACTS).map(async (tab) => ({
      tab,
      result: await extractHostStream(tab.iframeUrl, page.url, scoped),
    })),
  );
  for (const { tab, result } of extracted) {
    if (result && publicUrl(result.url)) {
      push(directStream(tab.lang, tab.height, result, kind, season, episode));
    }
  }
  return streams;
}
