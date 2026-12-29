// CDA.pl — el catálogo de vídeo polaco más grande y el reproductor que embeben
// casi todos los agregadores del país. Este adaptador solo busca y elige la
// ficha; el directo lo saca `extractCda` de `hostextract.js` (misma cadena que
// usa yt-dlp: `/video/<id>/vfilm` → `player_data` → `videoGetLink`).
//
// Rutas:
//   · `cdapl:<id>` o URL `https://www.cda.pl/video/<id>/…` → directo, sin buscar.
//   · `cdapl:<texto>` → búsqueda por ese texto.
//   · IMDb/TMDb de película → `/?q=` sobre el título y casado por cobertura de
//     tokens + año (umbral alto: mejor `[]` que otra película).
//   · Series: cda.pl publica cada episodio como vídeo suelto y su buscador no
//     devuelve temporada/episodio de forma fiable, así que con IMDb/TMDb de serie
//     se devuelve `[]` con traza. Se resuelve con `cdapl:<id>` o la URL del
//     episodio.
import { extractHostStream, cdaVideoId } from './hostextract.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { fetchText } from './http.js';
import {
  cappedTimeoutMs, heightLabel, leftMs, mediaFormat, providerDeadlineAt,
  publicUrl, streamDisplayName,
} from './provider-common.js';

export const CDAPL_DEFAULT_BASE = 'https://www.cda.pl';
const MAX_CANDIDATES = 4;
const MAX_QUERIES = 2;
const MAX_STREAMS = 4;
const SCORE_THRESHOLD = 70;

export function cdaplBase(opts = {}) {
  const value = String(opts.cdaplBase || process.env.CDAPL_BASE || CDAPL_DEFAULT_BASE).replace(/\/+$/, '');
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || !publicUrl(url.href)) return CDAPL_DEFAULT_BASE;
    return value;
  } catch { return CDAPL_DEFAULT_BASE; }
}

function plainText(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#0*39;/gi, "'")
    .replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ')
    .trim();
}

function absoluteUrl(value, base) {
  try { return new URL(String(value), base).href; } catch { return ''; }
}

/**
 * Tarjetas del buscador: cada vídeo es un enlace `/video/<id>/<slug>` con su
 * título como texto (o en un `title=`). Se ignoran los enlaces de navegación.
 */
export function parseCdaplSearch(html, base = CDAPL_DEFAULT_BASE) {
  const out = [];
  const seen = new Set();
  const source = String(html || '');
  for (const match of source.matchAll(/<a\b([^>]*)>([\s\S]{0,400}?)<\/a>/gi)) {
    const attrs = match[1];
    const href = attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] || '';
    if (!/\/video\/[0-9a-z]+/i.test(href)) continue;
    const url = absoluteUrl(href, base);
    if (!url) continue;
    let id = '';
    try { id = cdaVideoId(new URL(url)); } catch { id = ''; }
    if (!id || seen.has(id)) continue;
    const label = plainText(match[2]) || plainText(attrs.match(/title\s*=\s*["']([^"']+)["']/i)?.[1] || '');
    if (!label) continue;
    seen.add(id);
    const year = Number((label.match(/\b(?:19|20)\d{2}\b/) || [])[0]) || undefined;
    out.push({ id, url, title: label, year });
  }
  return out;
}

/** Cobertura de tokens del título pedido en la tarjeta, con premio/castigo por año. */
export function scoreCdaplCandidate(candidate, info = {}) {
  const title = normalizeName(candidate?.title);
  if (!title) return 0;
  let best = 0;
  for (const name of info.names || []) {
    const norm = normalizeName(name);
    const tokens = norm.split(' ').filter(Boolean);
    if (!tokens.length) continue;
    const hits = tokens.filter((token) => new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(title)).length;
    best = Math.max(best, Math.round((hits / tokens.length) * 100));
  }
  const wantedYear = info.year ? String(info.year) : '';
  const candidateYear = title.match(/\b(?:19|20)\d{2}\b/)?.[0] || '';
  if (wantedYear && title.includes(wantedYear)) best += 30;
  else if (wantedYear && candidateYear) best -= 40;
  return best;
}

/** `cdapl:<id|texto>` y URLs de cda.pl → vídeo directo o consulta de búsqueda. */
export function parseCdaplTarget(rawId, type = 'movie') {
  const kind = type === 'series' ? 'series' : 'movie';
  const value = String(rawId ?? '').trim();
  if (!value) return null;
  if (/^cdapl:/i.test(value)) {
    const rest = value.slice('cdapl:'.length).trim();
    if (!rest) return null;
    if (/^https?:\/\//i.test(rest)) return parseCdaplTarget(rest, type);
    // IMDb/TMDb (con o sin `:temporada:episodio`) no son ids de vídeo: el
    // resolver los trata como búsqueda por título.
    if (/^(?:tt\d{6,12}|\d{1,10})(?::\d{1,4}:\d{1,4})?$/i.test(rest)) return null;
    // Los ids de cda.pl son hexadecimales cortos (`5749950c`); una palabra
    // suelta («matrix») es una consulta de búsqueda, no un id.
    if (/^[0-9a-f]{5,12}$/i.test(rest) && /\d/.test(rest)) {
      return { kind, url: `${CDAPL_DEFAULT_BASE}/video/${rest}`, videoId: rest };
    }
    return { kind, query: rest.replace(/[-_]+/g, ' ').trim() };
  }
  if (/^https?:\/\//i.test(value)) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (!/(^|\.)cda\.pl$/i.test(url.hostname)) return null;
    const id = cdaVideoId(url);
    return id ? { kind, url: url.href, videoId: id } : null;
  }
  return null;
}

async function queryTitles(type, rawId, scoped) {
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'cdapl');
  if (!parsed || parsed.kind === 'series') return { parsed, info: null };
  // Sin alias localizado a propósito: el primer pase va con el título de
  // Cinemeta/TMDB y, si no casa, resolveCdapl reintenta con el título
  // POLACO (titleLanguage pl-PL). Antes se pedía nuvioFallback:true, que
  // trae el alias en español por defecto: en cda.pl no casa nada.
  const info = parsed.imdbId
    ? await getTitleInfo(parsed.imdbId, parsed.kind, scoped).catch(() => null)
    : parsed.tmdbId
      ? await getTitleInfoByTmdb(parsed.tmdbId, parsed.kind, scoped).catch(() => null)
      : null;
  return { parsed, info };
}

function streamFor(candidate, extracted) {
  const safe = publicUrl(extracted?.url);
  // El extractor puede declarar el formato: el CDN de CDA usa rutas como
  // `<id>.mp4/upstream`, donde la extensión no queda al final y la detección
  // por sufijo no la ve.
  const media = safe && mediaFormat(safe.href, extracted?.format || '');
  if (!safe || !media) return null;
  return {
    name: streamDisplayName(['CDApl', 'Polski', heightLabel(extracted.height), media.format]),
    title: ['Polski', extracted.label || 'CDA', candidate.title].filter(Boolean).join(' · '),
    url: safe.href,
    audioLanguage: 'pl',
    behaviorHints: {
      notWebReady: true,
      format: media.format,
      proxyHeaders: {
        request: { Referer: extracted.referer || 'https://www.cda.pl/', 'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.5' },
        response: {},
      },
    },
  };
}

export async function resolveCdapl(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 12000);
  const scoped = { ...opts, deadlineAt };
  const base = cdaplBase(scoped);

  // 1) Vídeo concreto: id propio o URL de cda.pl, sin pasar por el buscador.
  const direct = parseCdaplTarget(String(rawId ?? '').trim(), type);
  if (direct?.videoId) {
    const extracted = await extractHostStream(direct.url, `${base}/`, {
      ...scoped,
      hostTimeoutMs: cappedTimeoutMs(scoped.cdaplHostTimeoutMs || 4000, deadlineAt),
    });
    if (!extracted) {
      if (Array.isArray(scoped.trace)) scoped.trace.push(`cdapl: ${direct.videoId} sin medio (premium, geo o borrado)`);
      return [];
    }
    const stream = streamFor({ title: `CDA ${direct.videoId}` }, extracted);
    return stream ? [stream] : [];
  }
  if (direct?.query) {
    const html = await fetchText(`${base}/szukaj?q=${encodeURIComponent(direct.query)}`, {
      referer: `${base}/`, timeoutMs: cappedTimeoutMs(4000, deadlineAt), fetchImpl: scoped.fetchImpl, trace: scoped.trace,
    }).catch(() => null);
    const found = html ? parseCdaplSearch(html.text, base) : [];
    const best = found.map((item) => ({ ...item, score: scoreCdaplCandidate(item, { names: [direct.query] }) }))
      .sort((a, b) => b.score - a.score)[0];
    if (!best || best.score < SCORE_THRESHOLD) {
      if (Array.isArray(scoped.trace)) scoped.trace.push(`cdapl: sin coincidencia para «${direct.query}»`);
      return [];
    }
    const extracted = await extractHostStream(best.url, `${base}/`, scoped);
    const stream = extracted ? streamFor(best, extracted) : null;
    return stream ? [stream] : [];
  }

  // 2) IMDb/TMDb.
  const { parsed, info } = await queryTitles(type, rawId, scoped);
  if (!parsed) return [];
  if (parsed.kind === 'series') {
    if (Array.isArray(scoped.trace)) {
      scoped.trace.push('cdapl: las series se resuelven con `cdapl:<id>` o la URL del episodio');
    }
    return [];
  }
  if (parsed.imdbId || parsed.tmdbId) {
    if (!info?.names?.length) {
      if (Array.isArray(scoped.trace)) scoped.trace.push('cdapl: sin título para buscar');
      return [];
    }
  }

  const searchWith = async (infoRef) => {
    const queries = infoRef?.names?.length
      ? infoRef.names.slice(0, MAX_QUERIES)
      : [String(parsed.slug || '').replace(/[-_]+/g, ' ').trim()].filter(Boolean);
    const reference = { names: queries, year: infoRef?.year };
    for (const query of queries) {
      if (leftMs(deadlineAt) <= 0) return [];
      const page = await fetchText(`${base}/szukaj?q=${encodeURIComponent(query)}`, {
        referer: `${base}/`,
        timeoutMs: cappedTimeoutMs(scoped.cdaplSearchTimeoutMs || 4500, deadlineAt),
        fetchImpl: scoped.fetchImpl,
        trace: scoped.trace,
      }).catch(() => null);
      if (!page) continue;
      const candidates = parseCdaplSearch(page.text, base)
        .map((item) => ({ ...item, score: scoreCdaplCandidate(item, reference) }))
        .filter((item) => item.score >= SCORE_THRESHOLD)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_CANDIDATES);
      if (!candidates.length) continue;

      const streams = [];
      for (const candidate of candidates) {
        if (streams.length >= MAX_STREAMS || leftMs(deadlineAt) <= 0) break;
        const extracted = await extractHostStream(candidate.url, `${base}/`, scoped);
        const stream = extracted ? streamFor(candidate, extracted) : null;
        if (stream) streams.push(stream);
      }
      if (streams.length) return streams;
    }
    return [];
  };

  let streams = await searchWith(info);
  if (streams.length) return streams;
  // El catálogo va en el título polaco y Cinemeta/TMDB-ES no lo traen:
  // reintento con el alias polaco de TMDB/Nuvio delante (titleLanguage
  // pl-PL), que además pasa a ser la referencia al puntuar.
  if (info && (parsed.imdbId || parsed.tmdbId) && leftMs(deadlineAt) > 0) {
    const localized = await withLocalizedTitleInfo(info, parsed.kind, {
      ...scoped,
      titleLanguage: 'pl-PL',
    }).catch(() => null);
    if (localized && localized !== info) streams = await searchWith(localized);
  }
  if (streams.length) return streams;
  if (Array.isArray(scoped.trace)) scoped.trace.push('cdapl: sin coincidencia de título/año');
  return [];
}
