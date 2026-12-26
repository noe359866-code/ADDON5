// Kaizoku (kaizoku.site) — extractor directo HLS/MP4 vía su API JSON
// pública en api.kaizoku.site (sin clave): por rondas de servidores
// (polaris; luego neptune/spica; rigel/hermes; asteria/enceladus) se pide
// /api/streams/movies/sources/{tmdbId}?type=movie|tv&season=&episode=&provider=…
// y la respuesta trae `sources` [{url,type,quality}] (type "mp4" = MP4
// directo, el resto HLS) y `subtitles` [{file,label}]. Un 429 de enfriamiento
// (COOLDOWN) se salta el servidor sin reintentar.
//
// Si la API no da fuentes no se entrega nada: el resolver descarta
// cualquier externalUrl (embeds prohibidos). Su página de película es
// /watch/movie/{tmdbId} y su ficha de serie /show/{tmdbId} (sin deep-link
// de episodio en sus páginas:
// /watch/tv/{id}/{s}/{e}, /watch/show/… y /watch/{id}/{s}/{e} devuelven 404).
// Su sección de anime usa slugs AniList, no derivables desde TMDb/IMDb: no se
// sirve. Los IDs IMDb pasan por Cinemeta.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { USER_AGENT } from './http.js';
import { fetchJson, mediaFormat, normalizeSubtitles, providerDeadlineAt, publicUrl, qualityOf, streamOf } from './provider-common.js';
import { prepareKaizokuHls, unwrapKaizokuProxy } from './kaizoku-hls.js';

const SITE_RE = /^https?:\/\/(?:www\.)?kaizoku\.site\/(?:watch\/)?(movie|show)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;
const KAIZOKU_ROUNDS = [['polaris'], ['neptune', 'spica'], ['rigel', 'hermes'], ['asteria', 'enceladus']];
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico)$/i;

export function kaizokuBase(opts = {}) {
  return String(opts.kaizokuBase || process.env.KAIZOKU_BASE || 'https://kaizoku.site').replace(/\/+$/, '');
}

export function kaizokuApiBase(opts = {}) {
  return String(opts.kaizokuApiBase || process.env.KAIZOKU_API_BASE || 'https://api.kaizoku.site').replace(/\/+$/, '');
}

/** URL de Kaizoku (ficha o watch de película) → { tmdbId, kind, season, episode }. */
export function parseKaizokuUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

export function kaizokuUrl(base, tmdbId, kind) {
  return kind === 'series' ? `${base}/show/${tmdbId}` : `${base}/watch/movie/${tmdbId}`;
}

/** Formato de un fuente de la API: manda la extensión; si no, el `type`. */
function sourceFormat(url, type) {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  if (path.endsWith('.mp4')) return 'MP4';
  if (path.endsWith('.m4v')) return 'M4V';
  if (path.endsWith('.mkv')) return 'MKV';
  if (path.endsWith('.webm')) return 'WEBM';
  if (path.endsWith('.mov')) return 'MOV';
  if (path.endsWith('.avi')) return 'AVI';
  const declared = String(type || '').trim().toLowerCase();
  if (declared === 'hls' || declared === 'm3u8' || declared === 'mpegurl') return 'HLS';
  if (declared === 'mp4' || declared === 'fmp4' || declared === 'fragmented') return 'MP4';
  if (declared === 'mpd' || declared === 'dash') return 'DASH';
  if (declared === 'mkv') return 'MKV';
  if (declared === 'webm') return 'WEBM';
  return '';
}

async function tryKaizokuDirect(target, opts) {
  const apiBase = kaizokuApiBase(opts);
  const siteBase = kaizokuBase(opts);
  const timeoutMs = opts.kaizokuTimeoutMs || 2500;
  // Acotado al presupuesto que fijó el resolver (8,5 s por defecto): con un
  // presupuesto interno mayor el proveedor seguía trabajando cuando ya se
  // había descartado su resultado, y sus streams no llegaban nunca.
  const budgetMs = Math.max(0, Math.min(opts.kaizokuBudgetMs || 6500, providerDeadlineAt(opts, 6500) - Date.now()));
  const startedAt = Date.now();
  const remainingMs = () => budgetMs - (Date.now() - startedAt);
  const requestTimeout = () => Math.max(1, Math.min(timeoutMs, remainingMs()));
  const headers = { 'User-Agent': USER_AGENT, Origin: siteBase, Referer: `${siteBase}/` };
  const typeParam = target.kind === 'series' ? 'tv' : 'movie';

  for (const round of KAIZOKU_ROUNDS) {
    if (remainingMs() <= 0) throw new Error('Kaizoku: presupuesto agotado');
    const results = await Promise.all(round.map(async (server) => {
      if (remainingMs() <= 0) return { server, payload: null };
      const params = new URLSearchParams({ type: typeParam, provider: server });
      if (target.kind === 'series') {
        params.set('season', String(target.season ?? 1));
        params.set('episode', String(target.episode ?? 1));
      }
      const url = `${apiBase}/api/streams/movies/sources/${encodeURIComponent(target.tmdbId)}?${params}`;
      const payload = await fetchJson(url, {
        headers, timeoutMs: requestTimeout(), fetchImpl: opts.fetchImpl, trace: opts.trace, signal: opts.signal,
      });
      return { server, payload };
    }));

    const streams = [];
    const seen = new Set();
    for (const { server, payload } of results) {
      const data = payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object'
        ? payload.data
        : payload;
      const sources = Array.isArray(data?.sources) ? data.sources : [];
      if (!sources.length) continue;
      const subtitles = normalizeSubtitles(data?.subtitles || payload?.subtitles || [], 'kaizoku', apiBase);
      for (const source of sources) {
        const rawUrl = typeof source?.url === 'string' ? source.url.trim() : '';
        const publicSource = publicUrl(rawUrl, apiBase);
        const unwrapped = publicSource ? unwrapKaizokuProxy(publicSource.href, headers) : null;
        if (!unwrapped) continue;
        const url = unwrapped.url;
        const sourceHeaders = unwrapped.headers;
        if (NON_VIDEO_RE.test(url.pathname)) continue;
        const format = mediaFormat(url.href, source?.type)?.format || sourceFormat(url, source?.type);
        const quality = qualityOf(source?.quality);
        const prepared = format === 'HLS'
          ? await prepareKaizokuHls({
            url: url.href, server, headers: sourceHeaders, publicBase: opts.publicBase,
            fetchImpl: opts.fetchImpl, signal: opts.signal, trace: opts.trace,
            timeoutMs: requestTimeout(), hlsProxySecret: opts.hlsProxySecret,
          })
          : { url: url.href, proxied: false, audioLanguage: '', headers: sourceHeaders };
        // Neptune sin una pista inglesa declarada no se entrega: el master
        // podría reproducir el francés DEFAULT=YES. Las demás fuentes que no
        // puedan inspeccionarse conservan el fallo anterior y la sonda final.
        if (!prepared) continue;
        const stream = streamOf({
          site: 'kaizoku', url: prepared.url, format, quality,
          provider: server, kind: target.kind, season: target.season, episode: target.episode,
          headers: prepared.proxied ? {} : (prepared.headers || sourceHeaders), subtitles, language: prepared.audioLanguage,
        });
        stream.name = ['Kaizoku', format, quality].filter(Boolean).join(' · ');
        stream.behaviorHints.format = format;
        if (prepared.proxied) stream.behaviorHints.notWebReady = false;
        if (seen.has(stream.url)) continue;
        seen.add(stream.url);
        streams.push(stream);
        if (streams.length >= 8) break;
      }
      if (streams.length >= 8) break;
    }
    if (streams.length) {
      if (Array.isArray(opts.trace)) opts.trace.push(`kaizoku api: ${streams.length} directos (ronda ${round.join('/')})`);
      return streams;
    }
  }
  throw new Error('Kaizoku API sin fuentes directas');
}

export async function resolveKaizoku(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseKaizokuUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'kaizoku');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;
    tmdbId = parsed.tmdbId || '';
    if (!tmdbId && parsed.imdbId) {
      const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
      tmdbId = meta ? meta.tmdbId : '';
    }
  }
  if (!tmdbId) return [];

  // Primero los directos de su API; si no sale ninguno, nada (sin embeds).
  if (opts.kaizokuDirect !== false) {
    try {
      const direct = await tryKaizokuDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`kaizoku api: sin directo (${error?.message || error}); sin directo (embeds prohibidos)`);
    }
  }

  return [];
}
