// Pelis182 (pelis182.net) — portado de Master-HLS (src/providers/pelis182.js)
// sin cheerio (regex + htmlscan, como el resto del repo).
//
// Busca en /?s=… y casa tarjetas article.p182-card con el mismo score del
// original (título exacto/inclusión, tipo, año y temporada). La ficha expone
// los reproductores como botones con data-iframe (películas) o por episodio
// (series, con salto a la tarjeta hermana de la temporada pedida). El idioma
// sale de la etiqueta del botón: se descartan Subtitulado/Inglés explícitos y
// el embed se extrae a directo con hostextract; nunca se entrega el embed.
import { fetchText } from './http.js';
import { extractHostStream } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, heightLabel, leftMs, plain, providerDeadlineAt, publicUrl, formatOf, streamDisplayName } from './provider-common.js';
import { parseAttrs } from './htmlscan.js';

const MAX_EXTRACTS = 6;
const MAX_STREAMS = 12;
const BAD_EMBED_RE = /(?:saved_resource\.html|^about:|untimely-hello\.com|srv224\.com)/i;
const LANG_PRIORITY = { Latino: 0, Castellano: 1, Dual: 2, '': 3 };

export function pelis182Base(opts = {}) {
  return String(opts.pelis182Base || process.env.PELIS182_BASE || 'https://pelis182.net').replace(/\/+$/, '');
}

async function getPage(url, scoped, referer) {
  if (leftMs(providerDeadlineAt(scoped, 10000)) <= 0) return null;
  return fetchText(url, {
    referer,
    timeoutMs: cappedTimeoutMs(scoped.pelis182TimeoutMs || 7000, providerDeadlineAt(scoped, 10000)),
    fetchImpl: scoped.fetchImpl,
    trace: scoped.trace,
  });
}

function absoluteUrl(raw, base) {
  try {
    return new URL(String(raw || '').trim(), base).href;
  } catch {
    return null;
  }
}

/** Quita sufijos de temporada/año del título de una tarjeta o ficha. */
export function stripPelis182SeasonSuffix(title) {
  return String(title || '')
    .trim()
    .replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/, '')
    .replace(
      /\s*[–—\-:|]+\s*(?:temporadas?\s+\d+.*|todas\s+las\s+temporadas.*|temporadas?\s+completas?.*|serie\s+completa.*|season\s+\d+.*)$/i,
      '',
    )
    .replace(/\s+\b(?:todas\s+las\s+temporadas|temporadas?\s+completas?|serie\s+completa)\s*$/i, '')
    .trim();
}

/** Número de temporada evidente en título o URL, o null. */
export function extractPelis182SeasonNumber(text, url = '') {
  const m1 = String(text || '').match(/\btemporada\s+(\d+)\b/i);
  if (m1) return Number.parseInt(m1[1], 10);
  const m2 = String(url || '').replace(/\/+$/, '').match(/-temporada-(\d+)$/i);
  if (m2) return Number.parseInt(m2[1], 10);
  return null;
}

/** Tarjetas article.p182-card de un listado: [{title,url,isSeries,seasonNum,year}]. */
export function parsePelis182Cards(html, baseUrl) {
  const text = String(html || '');
  const cards = [];
  const seen = new Set();
  const articleRe = /<article\b[^>]*\bclass="[^"]*\bp182-card\b[^"]*"[^>]*>([\s\S]*?)(?=<article\b|$)/gi;
  let match;
  while ((match = articleRe.exec(text)) !== null) {
    const block = match[1];
    const anchor = block.match(/<a\b([^>]*)>/i);
    if (!anchor) continue;
    const attrs = parseAttrs(anchor[1]);
    const url = absoluteUrl(attrs.href || '', baseUrl);
    if (!url) continue;
    const key = url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const h3 = block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
    const title = plain(h3?.[1] || '') || plain(attrs['aria-label'] || '');
    if (!title) continue;
    const badge = plain(block.match(/p182-card__badge[^>]*>([^<]*)/i)?.[1] || '');
    const seasonNum = extractPelis182SeasonNumber(title, url);
    const isCompleteSeries = /todas[- ]las[- ]temporadas|temporadas[- ]completas|serie[- ]completa/i.test(`${title} ${url}`);
    const isSeries = /serie/i.test(badge) || seasonNum !== null || isCompleteSeries;
    const yearMatch = block.match(/<span\b[^>]*>\s*((?:19|20)\d{2})\s*<\/span>/i);
    cards.push({ title, url, isSeries, seasonNum, year: yearMatch ? Number(yearMatch[1]) : null });
  }
  return cards;
}

/** Score tarjeta vs. contenido buscado (el mismo del proveedor original). */
export function scorePelis182Card(card, media) {
  const normCard = normalizeName(stripPelis182SeasonSuffix(card.title));
  if (!normCard) return 0;
  let bestTitleScore = 0;
  for (const t of media?.names || []) {
    const normTarget = normalizeName(stripPelis182SeasonSuffix(t));
    if (!normTarget) continue;
    if (normCard === normTarget) {
      bestTitleScore = Math.max(bestTitleScore, 100);
    } else if (
      normCard.length >= 4 && normTarget.length >= 4 &&
      (normCard.includes(normTarget) || normTarget.includes(normCard))
    ) {
      const lenRatio = Math.min(normCard.length, normTarget.length) / Math.max(normCard.length, normTarget.length);
      bestTitleScore = Math.max(bestTitleScore, Math.round(70 * lenRatio));
    }
  }
  if (bestTitleScore < 45) return 0;
  let score = bestTitleScore;
  const wantSeries = media.kind === 'series';
  score += card.isSeries === wantSeries ? 25 : -40;
  if (!wantSeries && media.year && card.year) {
    const diff = Math.abs(card.year - media.year);
    if (diff === 0) score += 25;
    else if (diff === 1) score += 10;
    else if (diff > 2) score -= 25;
  }
  if (wantSeries && Number.isInteger(media.season) && card.seasonNum !== null) {
    score += card.seasonNum === media.season ? 45 : -5;
  }
  return score;
}

function parseIframeFromAttr(rawAttr, pageUrl) {
  const raw = String(rawAttr || '').trim();
  if (!raw) return null;
  if (/^(?:https?:)?\/\//i.test(raw)) {
    const u = absoluteUrl(raw, pageUrl);
    return u && !BAD_EMBED_RE.test(u) ? u : null;
  }
  const iframe = raw.match(/<iframe\b([^>]*)>/i);
  if (!iframe) return null;
  const attrs = parseAttrs(iframe[1]);
  const u = absoluteUrl(attrs['data-uvpi-src'] || attrs.src || '', pageUrl);
  return u && !BAD_EMBED_RE.test(u) ? u : null;
}

function parseEpisodeNumbers(label, defaultSeason, fallbackEpisode) {
  const tx = String(label || '').match(/\b[TS]?(\d+)\s*[xXeE]\s*(\d+)\b/i);
  if (tx) return { season: Number.parseInt(tx[1], 10), episode: Number.parseInt(tx[2], 10) };
  const single = String(label || '').match(/(?:episodio|cap(?:itulo|ítulo)?|ep|e)\s*#?\s*(\d+)/i);
  if (single) return { season: defaultSeason, episode: Number.parseInt(single[1], 10) };
  const numOnly = String(label || '').trim().match(/^(\d+)$/);
  if (numOnly) return { season: defaultSeason, episode: Number.parseInt(numOnly[1], 10) };
  return { season: defaultSeason, episode: fallbackEpisode };
}

function looksEpisodeButton(attrs, label) {
  if (attrs['data-episode-label'] !== undefined) return true;
  return /(?:episodio|cap(?:itulo|ítulo)?|ep)\s*#?\s*\d+|\b\d+\s*x\s*\d+\b/i.test(String(label || ''));
}

/**
 * Ficha de detalle: {title, isSeries, seasonNumber, movieEmbeds, episodes,
 * relatedSeasonCards} con las URLs de embed ya absolutas.
 */
export function parsePelis182Detail(html, pageUrl, baseUrl) {
  const text = String(html || '');
  if (!text) return null;
  const kicker = plain(text.match(/watch-kicker[^>]*>([^<]*)/i)?.[1] || '');
  const h1 = text.match(/<h1\b[^>]*\bclass="[^"]*watch-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
    || text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const cleanTitle = stripPelis182SeasonSuffix(plain(h1?.[1] || ''));
  const seasonText = plain(text.match(/watch-season[^>]*>([^<]*)/i)?.[1] || '');
  const seasonNumber = extractPelis182SeasonNumber(seasonText, pageUrl)
    || extractPelis182SeasonNumber(cleanTitle, pageUrl);

  // Iframe del teatro (#p182-theater): primer iframe tras el contenedor.
  let theaterIframe = null;
  const theaterAt = text.search(/\bid\s*=\s*["']p182-theater["']/i);
  if (theaterAt !== -1) {
    const slice = text.slice(theaterAt, theaterAt + 30000);
    const iframe = slice.match(/<iframe\b([^>]*)>/i);
    if (iframe) {
      const attrs = parseAttrs(iframe[1]);
      const u = absoluteUrl(attrs['data-uvpi-src'] || attrs.src || '', pageUrl);
      if (u && !BAD_EMBED_RE.test(u)) theaterIframe = u;
    }
  }

  const buttons = [];
  for (const m of text.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrs = parseAttrs(m[1]);
    const iframeUrl = parseIframeFromAttr(attrs['data-iframe'] || '', pageUrl);
    if (!iframeUrl) continue;
    if ((attrs['data-pending'] || '').toLowerCase() === 'true') continue;
    const labelText = plain(m[2]);
    buttons.push({
      label: (attrs['data-episode-label'] || '').trim() || labelText,
      url: iframeUrl,
      isEpisode: looksEpisodeButton(attrs, (attrs['data-episode-label'] || '').trim() || labelText),
    });
  }
  const episodeButtons = buttons.filter((b) => b.isEpisode);
  const isSeries = /serie/i.test(kicker) || seasonNumber !== null || episodeButtons.length > 0 ||
    /\/category\/series\//i.test(text);

  const movieEmbeds = [];
  const episodes = [];
  if (isSeries) {
    const effSeason = seasonNumber || 1;
    const seenPairs = new Set();
    episodeButtons.forEach((btn, idx) => {
      const { season, episode } = parseEpisodeNumbers(btn.label, effSeason, idx + 1);
      const key = `${season}:${episode}:${btn.url}`;
      if (seenPairs.has(key)) return;
      seenPairs.add(key);
      episodes.push({ season, episode, label: btn.label, url: btn.url });
    });
    if (!episodes.length && theaterIframe) {
      episodes.push({ season: effSeason, episode: 1, label: 'Episodio 1', url: theaterIframe });
    }
  } else {
    const seenUrls = new Set();
    for (const btn of buttons) {
      if (seenUrls.has(btn.url)) continue;
      seenUrls.add(btn.url);
      movieEmbeds.push({ label: btn.label || 'Pelis182', url: btn.url });
    }
    if (theaterIframe && !seenUrls.has(theaterIframe)) {
      movieEmbeds.push({ label: 'Pelis182', url: theaterIframe });
    }
  }

  const relatedSeasonCards = [];
  const relatedAt = text.search(/\bclass="[^"]*\brelated\b[^"]*"/i);
  if (relatedAt !== -1) {
    for (const card of parsePelis182Cards(text.slice(relatedAt), baseUrl)) {
      if (card.seasonNum !== null) relatedSeasonCards.push(card);
    }
  }

  return { title: cleanTitle, isSeries, seasonNumber, movieEmbeds, episodes, relatedSeasonCards };
}

/**
 * Idioma evidenciado por la etiqueta del botón del original:
 * 'Latino'|'Castellano'|'Dual'|'Subtitulado'|'Inglés'|'' (sin evidencia).
 */
export function pelis182EmbedLanguage(label) {
  const hint = String(label || '');
  if (/\b(?:dual|multi)\b/i.test(hint)) return 'Dual';
  if (/\b(?:castellano|español\s*españa|esp)\b/i.test(hint)) return 'Castellano';
  if (/\b(?:subtitulad[oa]?|sub|vose)\b/i.test(hint)) return 'Subtitulado';
  if (/\b(?:ingl[eé]s|english|eng)\b/i.test(hint)) return 'Inglés';
  if (/\b(?:latino|latam|lat)\b/i.test(hint)) return 'Latino';
  return '';
}

function directStream(lang, extracted, kind, season, episode) {
  const label = lang || '';
  const stream = {
    name: streamDisplayName(['Pelis182', label, heightLabel(extracted.height), formatOf(extracted.url)]),
    title: [label, extracted.label, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  if (extracted.referer) {
    stream.behaviorHints.proxyHeaders = { request: { Referer: extracted.referer } };
  }
  const languageCode = (lang === 'Latino' || lang === 'Castellano') ? normalizeLanguage(lang) : '';
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

export async function resolvePelis182(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();
  const base = pelis182Base(opts);
  const parsed = parsePrefixedId(raw, type, 'pelis182');
  // URL del propio sitio: ficha directa (películas; en series haría falta
  // el episodio, que solo llega en IDs con sufijo :temporada:episodio).
  const isSiteUrl = /^https?:\/\/(?:www\.)?pelis182\.net\//i.test(raw);
  if (!parsed && !isSiteUrl) return [];
  const kind = parsed ? parsed.kind : (type === 'series' ? 'series' : 'movie');
  const season = parsed?.season;
  const episode = parsed?.episode;
  if (kind === 'series' && (season == null || episode == null)) return [];

  let info = null;
  let detailUrl = isSiteUrl ? raw : null;
  let detailPage = null;
  if (parsed?.slug) {
    const words = parsed.slug.replace(/-/g, ' ').trim();
    if (!words) return [];
    info = { names: [words], year: undefined };
  } else if (parsed?.imdbId) {
    info = await getTitleInfo(parsed.imdbId, kind, scoped);
  } else if (parsed?.tmdbId) {
    info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
  }
  if (!info?.names?.length && !detailUrl) return [];

  if (!detailUrl) {
    // Hasta 2 consultas (la de temporada primero en series >1), como el original.
    const queries = [];
    if (kind === 'series' && Number.isInteger(season) && season > 1) {
      queries.push(`${info.names[0]} temporada ${season}`);
    }
    for (const name of info.names) {
      if (!queries.some((q) => normalizeName(q) === normalizeName(name))) queries.push(name);
      if (queries.length >= 2) break;
    }
    const media = { names: info.names, year: info.year, kind, season };
    let bestCard = null;
    let bestScore = 0;
    const searchQueries = async (list, mediaRef) => {
      for (const query of list) {
        if (leftMs(deadlineAt) <= 0) return;
        const page = await getPage(`${base}/?s=${encodeURIComponent(query)}`, scoped, `${base}/`);
        if (!page) continue;
        for (const card of parsePelis182Cards(page.text, page.url || base)) {
          const score = scorePelis182Card(card, mediaRef);
          if (score > bestScore) {
            bestScore = score;
            bestCard = card;
          }
        }
        if (bestScore >= 140) return;
      }
    };
    await searchQueries(queries, media);
    // Indexa el título localizado y su buscador es literal: con el inglés
    // de Cinemeta las tarjetas ni aparecen. Reintento con el alias de
    // Nuvio (localizado primero) antes de rendirse.
    if ((!bestCard || bestScore < 70) && parsed?.imdbId && leftMs(deadlineAt) > 0) {
      const localized = await withLocalizedTitleInfo(info, kind, scoped);
      if (localized && localized !== info) {
        const tried = new Set(queries.map((query) => normalizeName(query)));
        const fresh = (localized.names || []).filter((name) => !tried.has(normalizeName(name)));
        if (fresh.length) {
          media.names = localized.names;
          media.year = media.year || localized.year;
          await searchQueries(fresh.slice(0, 2), media);
        }
      }
    }
    if (!bestCard || bestScore < 70) return [];
    detailUrl = bestCard.url;
  }

  let page = await getPage(detailUrl, scoped, `${base}/`);
  if (!page) return [];
  let detail = parsePelis182Detail(page.text, page.url || detailUrl, base);
  if (!detail) return [];

  // Salto a la tarjeta hermana de la temporada pedida si falta el episodio.
  if (kind === 'series' && Number.isInteger(season)) {
    const hasEpisode = detail.episodes.some((ep) => ep.season === season && ep.episode === episode);
    if (!hasEpisode) {
      const normTitle = normalizeName(detail.title);
      const sibling = detail.relatedSeasonCards.find(
        (c) => c.seasonNum === season && normalizeName(stripPelis182SeasonSuffix(c.title)) === normTitle,
      );
      if (sibling) {
        const siblingPage = await getPage(sibling.url, scoped, `${base}/`);
        if (siblingPage) {
          const siblingDetail = parsePelis182Detail(siblingPage.text, siblingPage.url || sibling.url, base);
          if (siblingDetail) {
            page = siblingPage;
            detail = siblingDetail;
            detailUrl = sibling.url;
          }
        }
      }
    }
  }
  detailPage = page;

  const embeds = kind === 'series'
    ? detail.episodes
      .filter((ep) => ep.season === season && ep.episode === episode)
      .map((ep) => ({ label: ep.label || 'Pelis182', url: ep.url }))
    : detail.movieEmbeds;
  if (!embeds.length) return [];

  const usable = [];
  const seenEmbed = new Set();
  for (const embed of embeds) {
    if (!embed.url || seenEmbed.has(embed.url)) continue;
    seenEmbed.add(embed.url);
    const lang = pelis182EmbedLanguage(`${embed.label || ''} ${detail.title || ''}`);
    if (lang === 'Subtitulado' || lang === 'Inglés') continue;
    usable.push({ url: embed.url, lang });
  }
  usable.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3));
  if (!usable.length) return [];

  const finalDetailUrl = (detailPage && detailPage.url) || detailUrl;
  const extracted = await Promise.all(
    usable.slice(0, MAX_EXTRACTS).map(async (embed) => ({
      embed,
      result: await extractHostStream(embed.url, finalDetailUrl, scoped),
    })),
  );

  const streams = [];
  const seen = new Set();
  for (const { embed, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url)) continue;
    seen.add(result.url);
    streams.push(directStream(embed.lang, result, kind, season, episode));
  }
  return streams;
}
