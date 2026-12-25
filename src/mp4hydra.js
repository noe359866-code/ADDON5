import { heightLabel, mediaFormat, publicUrl, streamDisplayName } from './provider-common.js';
// MP4Hydra (mp4hydra.org / mp4hydra.top) — buscador de películas por título.
// Port del sourcerer de sussy-code/providers: /search?q= → slug → POST
// /info2 con [{s,t:'movie'}] → {playlist, servers}. Solo películas (el sitio
// anuncia series «próximamente»); los IDs TMDb puros no llevan título, así
// que solo resuelve IMDb (vía Cinemeta) y slugs/enlaces directos.
import { fetchText, postForm } from './http.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const DEFAULT_BASES = ['https://mp4hydra.org', 'https://mp4hydra.top'];
const LOOKUP_BUDGET_MS = 8000;
const SEARCH_TIMEOUT_MS = 3000;
const INFO_TIMEOUT_MS = 4000;
const WATCH_URL = /^https?:\/\/(?:www\.)?mp4hydra\.(?:org|top)\/watch\/([^/?#]+)/i;

/** Bases en orden (una sola si MP4HYDRA_BASE lo fija); se usan en failover. */
export function mp4HydraBases(opts = {}) {
  const single = opts.mp4HydraBase || process.env.MP4HYDRA_BASE;
  if (single) return [String(single).replace(/\/+$/, '')];
  return [...DEFAULT_BASES];
}

/** URL del sitio o alias mp4hydra:{slug} → slug; si no, ID genérico. */
export function parseMp4HydraId(rawId, type) {
  const raw = String(rawId ?? '').trim();
  const watch = raw.match(WATCH_URL);
  if (watch) {
    const host = /^https?:\/\/(?:www\.)?(mp4hydra\.(?:org|top))/i.exec(raw);
    let slug;
    try { slug = decodeURIComponent(watch[1]); } catch { slug = watch[1]; }
    return { slug, base: `https://${host[1]}` };
  }
  const alias = raw.match(/^mp4hydra:(.+)$/i);
  if (alias) {
    if (/^tt\d{6,12}$/i.test(alias[1])) return { imdbId: alias[1] };
    return { slug: alias[1] };
  }
  return parseGenericId(raw, type);
}

function normalize(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

// Parsea /search: los resultados viven en bloques «search-details» con un
// enlace /watch/{slug} y el texto «Título (AAAA)».
export function parseSearchResults(html) {
  const results = [];
  const chunks = String(html || '').split('search-details');
  for (const chunk of chunks.slice(1)) {
    const link = chunk.match(/href="[^"]*\/watch\/([^"/?#]+)[^"]*"/i) || chunk.match(/href='[^']*\/watch\/([^'/?#]+)[^']*'/i);
    if (!link) continue;
    const anchor = chunk.match(/<a[^>]*>([^<]+)<\/a>/i);
    const text = anchor ? anchor[1].trim() : '';
    const parsedText = text.match(/^(.*?)\s*\(?\s*(\d{4})(?:\s*[-–]\s*\d{0,4})?\s*\)?\s*$/);
    const title = parsedText ? parsedText[1].trim() : text;
    const year = parsedText ? Number(parsedText[2]) : undefined;
    if (title && !results.some((item) => item.slug === link[1])) results.push({ title, year, slug: link[1] });
  }
  return results;
}

function pickResult(results, title, year) {
  const target = normalize(title);
  if (!target) return null;
  const exact = results.find((item) => normalize(item.title) === target
    && (!year || !item.year || Math.abs(item.year - year) <= 1));
  if (exact) return exact;
  return results.find((item) => {
    const candidate = normalize(item.title);
    return candidate && (candidate.includes(target) || target.includes(candidate));
  }) || null;
}

async function searchSlug(base, title, year, opts, timeoutMs) {
  const response = await fetchText(`${base}/search?q=${encodeURIComponent(title)}`, {
    headers: { Referer: `${base}/`, Origin: base }, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  });
  if (!response || typeof response.text !== 'string' || !response.text.includes('/watch/')) return null;
  const picked = pickResult(parseSearchResults(response.text), title, year);
  return picked ? picked.slug : null;
}

async function fetchInfo(base, slug, opts, timeoutMs) {
  const response = await postForm(`${base}/info2?v=8`, `z=${encodeURIComponent(JSON.stringify([{ s: slug, t: 'movie' }]))}`, {
    headers: { Referer: `${base}/`, Origin: base }, timeoutMs, fetchImpl: opts.fetchImpl,
  });
  if (!response || typeof response.text !== 'string') return null;
  try { return JSON.parse(response.text); } catch { return null; }
}

function collectStreams(info, base, opts) {
  if (!info || typeof info !== 'object') return [];
  const playlist = Array.isArray(info.playlist) ? info.playlist : [];
  const entry = playlist.find((item) => item && typeof item.src === 'string' && item.src) || null;
  if (!entry) return [];
  const servers = info.servers && typeof info.servers === 'object' ? info.servers : {};
  const ordered = [];
  const auto = typeof servers[servers.auto] === 'string' ? servers[servers.auto] : '';
  if (/^https?:\/\//.test(auto)) ordered.push(auto);
  for (const value of Object.values(servers)) {
    if (typeof value === 'string' && /^https?:\/\//.test(value) && !ordered.includes(value)) ordered.push(value);
  }
  const streams = [];
  const seen = new Set();
  const label = typeof entry.label === 'string' && entry.label ? (heightLabel(entry.label) || entry.label) : '';
  for (const server of ordered) {
    const parsed = publicUrl(entry.src, server);
    if (!parsed) continue;
    const url = parsed.href;
    if (seen.has(url)) continue;
    seen.add(url);
    const fmt = mediaFormat(url)?.format || '';
    // Sin evidencia de formato ni etiqueta declarada no se entrega: sería
    // anunciar un medio del que no sabemos nada.
    if (!fmt && !label) continue;
    streams.push({
      name: streamDisplayName(['MP4Hydra', label || fmt]),
      title: streamDisplayName(['Película', label || fmt]),
      url,
      behaviorHints: {
        notWebReady: false,
        proxyHeaders: { request: { Referer: `${base}/`, Origin: base } },
      },
      subtitles: [],
    });
  }
  return streams;
}

/** Resuelve streams de MP4Hydra (solo películas). */
export async function resolveMp4Hydra(type, rawId, opts = {}) {
  if (type === 'series') return [];
  const parsed = parseMp4HydraId(rawId, type);
  if (!parsed) return [];

  const budgetMs = Math.min(opts.mp4HydraTimeoutMs || LOOKUP_BUDGET_MS, opts.providerBudgetMs || LOOKUP_BUDGET_MS);
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const perRequest = () => Math.max(500, Math.min(INFO_TIMEOUT_MS, left()));

  let slug = parsed.slug || '';
  let base = parsed.base || '';
  try {
    if (!slug) {
      let title = '';
      let year;
      if (parsed.imdbId) {
        const meta = await cinemetaMeta('movie', parsed.imdbId, opts);
        title = meta ? meta.name : '';
        year = meta && meta.year ? Number(meta.year) : undefined;
      }
      if (!title) return [];
      const bases = base ? [base] : mp4HydraBases(opts);
      for (const candidate of bases) {
        if (left() < 800) break;
        const found = await searchSlug(candidate, title, year, opts, Math.min(SEARCH_TIMEOUT_MS, left()));
        if (found) { slug = found; base = candidate; break; }
      }
      if (!slug) return [];
    }
    if (!base) base = mp4HydraBases(opts)[0];
    if (left() < 500) return [];
    const info = await fetchInfo(base, slug, opts, perRequest());
    return collectStreams(info, base, opts);
  } catch {
    return [];
  }
}
