// SuperEmbed (superembed.stream): API JSON pública en inglés (`seapi.link`).
// Flujo documentado en su Apiary (superembed.docs.apiary.io):
//   GET https://seapi.link/?type={imdb|tmdb}&id=…[&season&episode]&max_results=2
//   → { title, results: [{ server, title, quality, size, exact_match, url }] }
// Cada `url` es una página de reproducción (no el medio): se abre, se busca
// el iframe/URL del hoster que incrusta y ese host se resuelve a directo con
// el extractor común (Streamtape, Dood, VOE, FileMoon…), igual que PrimeSrc.
// Solo se aceptan resultados con exact_match=1 (o sin el campo): una
// coincidencia parcial puede ser otra película. Sin directo utilizable se
// devuelve []: nunca se entrega la página. Opt-in (CONDITIONAL_PROVIDERS):
// las páginas intermedias a veces exigen captcha y la API limita a 10
// peticiones/10 s por IP; el doctor de CI decide si pasa a la lista base.
import { extractHostStream } from './hostextract.js';
import { USER_AGENT } from './http.js';
import { parsePrefixedId } from './genericids.js';
import {
  cappedTimeoutMs, fetchJson, fetchPage, leftMs, mediaFormat, providerDeadlineAt,
  publicUrl, qualityOf, streamDisplayName, streamOf,
} from './provider-common.js';

export const SUPEREMBED_BASE = 'https://superembed.stream';
const DEFAULT_API = 'https://seapi.link';
const UA = USER_AGENT;
const MAX_CANDIDATES = 3;
const MAX_EMBEDS = 3;
const PAGE_PATH = /\/(?:embed(?:tv)?|player|watch|play)(?:\/|$)/i;

export function superembedBase(opts = {}) {
  return String(opts.superembedBase || process.env.SUPEREMBED_BASE || SUPEREMBED_BASE).replace(/\/+$/, '');
}

export function superembedApiBase(opts = {}) {
  return String(opts.superembedApiBase || process.env.SUPEREMBED_API_BASE || DEFAULT_API).replace(/\/+$/, '');
}

/** ID genérico o propio («superembed:550», «tmdb:550», tt…) → parseo común. */
export function parseSuperembedId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'superembed');
}

function isDirectMedia(url) {
  if (!url) return false;
  if (/\.php(?:[?#]|$)/i.test(url.pathname)) return false;
  if (PAGE_PATH.test(url.pathname)) return false;
  return Boolean(mediaFormat(url.href)?.format);
}

/**
 * Candidatos utilizables de una respuesta de seapi.link: exactos primero,
 * directos o páginas, con su servidor y calidad declarados. Exportado para tests.
 */
export function superembedResults(data, base) {
  const rows = Array.isArray(data?.results) ? data.results : [];
  const out = [];
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object') return;
    if (row.exact_match !== undefined && Number(row.exact_match) !== 1) return;
    const url = publicUrl(String(row.url || ''), base);
    if (!url) return;
    out.push({
      server: String(row.server || row.source || 'SuperEmbed').trim() || 'SuperEmbed',
      quality: qualityOf(row.quality) || '',
      url,
      index,
    });
  });
  return out.slice(0, MAX_CANDIDATES);
}

/**
 * URLs incrustadas en una página de reproducción: iframes, atob('…') del
 * reproductor (base64 de la URL del hoster) y src= directos. Exportado para tests.
 */
export function superembedEmbedUrls(html, base) {
  const text = String(html || '');
  const raw = [];
  for (const match of text.matchAll(/<iframe[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) raw.push(match[1]);
  for (const match of text.matchAll(/\batob\(\s*["']([A-Za-z0-9+/=_-]+)["']\s*\)/g)) {
    try {
      const decoded = Buffer.from(match[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded.trim())) raw.push(decoded.trim());
    } catch { /* no era base64 de una URL */ }
  }
  for (const match of text.matchAll(/\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) raw.push(match[1]);
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    const url = publicUrl(value, base);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    out.push(url);
    if (out.length >= MAX_EMBEDS) break;
  }
  return out;
}

function streamFor(candidate, url, format, headers, generic) {
  const stream = streamOf({
    site: 'superembed', url, format, quality: candidate.quality, provider: candidate.server,
    kind: generic.kind, season: generic.season, episode: generic.episode, headers,
  });
  stream.name = streamDisplayName(['SuperEmbed', candidate.server, candidate.quality, format]);
  return stream;
}

async function resolveCandidate(candidate, generic, opts, deadlineAt) {
  const base = superembedBase(opts);
  if (isDirectMedia(candidate.url)) {
    const format = mediaFormat(candidate.url.href)?.format || '';
    return streamFor(candidate, candidate.url.href, format, { Referer: `${base}/` }, generic);
  }
  if (leftMs(deadlineAt) <= 0) return null;
  const html = await fetchPage(candidate.url.href, {
    headers: { 'User-Agent': UA, Referer: `${base}/`, Accept: 'text/html,*/*' },
    timeoutMs: cappedTimeoutMs(opts.superembedTimeoutMs || 7000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
    signal: opts.signal,
  }).catch(() => '');
  const embeds = superembedEmbedUrls(html, candidate.url.href);
  for (const embed of embeds) {
    if (leftMs(deadlineAt) <= 0) return null;
    if (isDirectMedia(embed)) {
      const format = mediaFormat(embed.href)?.format || '';
      return streamFor(candidate, embed.href, format, { Referer: candidate.url.href }, generic);
    }
    const extracted = await extractHostStream(embed.href, candidate.url.href, { ...opts, deadlineAt }).catch(() => null);
    const finalUrl = publicUrl(String(extracted?.url || ''));
    if (!finalUrl || !isDirectMedia(finalUrl)) continue;
    const format = mediaFormat(finalUrl.href, extracted.format)?.format || '';
    if (format !== 'HLS' && format !== 'MP4') continue;
    return streamFor(candidate, finalUrl.href, format, { Referer: extracted.referer || candidate.url.href }, generic);
  }
  return null;
}

/** Extractor directo de SuperEmbed; sin directos utilizables devuelve []. */
export async function resolveSuperembed(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 12000);
  const generic = parseSuperembedId(rawId, type);
  if (!generic || generic.slug) return [];
  const base = superembedBase(opts);
  const params = new URLSearchParams({ max_results: '2' });
  if (generic.imdbId) {
    params.set('type', 'imdb');
    params.set('id', generic.imdbId.replace(/^tt/i, ''));
  } else if (generic.tmdbId) {
    params.set('type', 'tmdb');
    params.set('id', generic.tmdbId);
  } else return [];
  if (generic.kind === 'series') {
    params.set('season', String(generic.season ?? 1));
    params.set('episode', String(generic.episode ?? 1));
  }
  const data = await fetchJson(`${superembedApiBase(opts)}/?${params}`, {
    headers: { 'User-Agent': UA, Referer: `${base}/`, Accept: 'application/json' },
    timeoutMs: cappedTimeoutMs(opts.superembedTimeoutMs || 7000, deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
    signal: opts.signal,
  }).catch(() => null);
  const candidates = superembedResults(data, `${base}/`);
  if (!candidates.length || leftMs(deadlineAt) <= 0) return [];

  const resolved = await Promise.all(
    candidates.map((candidate) => resolveCandidate(candidate, generic, opts, deadlineAt).catch(() => null)),
  );
  const streams = [];
  const seen = new Set();
  for (const stream of resolved) {
    if (!stream || seen.has(stream.url)) continue;
    seen.add(stream.url);
    streams.push(stream);
  }
  return streams;
}
