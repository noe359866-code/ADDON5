// FrameXTV (framextv.app) — extractor directo HLS/MP4 vía su API JSON en
// api.framextv.cc: GET /api/providers lista los servidores disponibles y
// GET /api/stream?type=movie|tv&id={tmdbId}&provider={id}[&season=&episode=]
// devuelve { success, sources: [{url,type,quality,server}], subtitles } por
// servidor. Se recorren los servidores disponibles (concurrencia 4) y, si
// un backend deja de dar fuentes, se rota al siguiente; se
// entregan los medios directos con las cabeceras que el API espera.
//
// Si la API no da fuentes no se entrega nada: el resolver descarta
// cualquier externalUrl (embeds prohibidos). Su reproductor propio es
// (película /watch/{tmdbId}, episodio
// /watch/{tmdbId}/{season}/{episode}; las fichas son /movie/{tmdbId} y
// /tv/{tmdbId}). En las URLs /watch/ sin segmentos el tipo es ambiguo:
// manda el `type` de la petición. Los IDs IMDb pasan por Cinemeta.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { USER_AGENT } from './http.js';
import { fetchJson, mediaFormat, mediaIsTrailer, normalizeSubtitles, providerDeadlineAt, publicUrl, qualityOf, streamOf } from './provider-common.js';

const SITE_RE = /^https?:\/\/(?:www\.)?framextv\.app\/(watch|movie|tv)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;
// Backends rotativos de la misma API (.cc medido sano en el doctor; detrás,
// las alternativas que usan los clientes públicos cuando una deja de dar
// fuentes).
const FRAMEX_API_BASES = [
  'https://api.framextv.cc', 'https://api.framextv.tech',
  'https://api.framextv.xyz', 'https://api.framextv.pro',
];
const FRAMEX_FALLBACK = ['bowler', 'giant', 'executioner', 'grand_warden', 'sparky', 'titan', 'super_barbarian', 'root_rider', 'super_dragon', 'battle_copter', 'archer_queen', 'little_prince'];
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico)$/i;

export function framextvBase(opts = {}) {
  return String(opts.framextvBase || process.env.FRAME_XTV_BASE || 'https://framextv.app').replace(/\/+$/, '');
}

export function framextvApiBase(opts = {}) {
  return String(opts.framextvApiBase || process.env.FRAME_XTV_API_BASE || 'https://api.framextv.cc').replace(/\/+$/, '');
}

function framextvApiBases(opts = {}) {
  const explicit = String(opts.framextvApiBase || process.env.FRAME_XTV_API_BASE || '').trim();
  return explicit ? [explicit.replace(/\/+$/, '')] : FRAMEX_API_BASES;
}

// El API espera el origen de su reproductor (.cc); si el usuario configura
// otro espejo (framextvBase) se usa ese como origen.
function framextvSiteBase(opts = {}) {
  return String(
    opts.framextvSiteBase
    || process.env.FRAME_XTV_SITE_BASE
    || (opts.framextvBase ? framextvBase(opts) : 'https://framextv.cc'),
  ).replace(/\/+$/, '');
}

/** URL de FrameXTV (ficha o watch) → { tmdbId, kind, season, episode }. */
export function parseFramextvUrl(rawId, type = 'movie') {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const section = match[1].toLowerCase();
  const season = match[3] ? Number(match[3]) : undefined;
  const episode = match[4] ? Number(match[4]) : undefined;
  const kind = section === 'movie' || (section === 'watch' && season === undefined)
    ? (section === 'watch' && type === 'series' ? 'series' : 'movie')
    : 'series';
  return { tmdbId: match[2], kind, season, episode };
}

export function framextvUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/watch/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/watch/${tmdbId}`;
}

/** Formato de una fuente: manda la extensión; si no, el `type` declarado. */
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

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

async function tryFramextvDirect(target, opts) {
  const siteBase = framextvSiteBase(opts);
  const timeoutMs = opts.framextvTimeoutMs || 3500;
  // Acotado al presupuesto que fijó el resolver (8,5 s por defecto): con un
  // presupuesto interno mayor el proveedor seguía trabajando cuando ya se
  // había descartado su resultado, y sus streams no llegaban nunca.
  const budgetMs = Math.max(0, Math.min(opts.framextvBudgetMs || 8000, providerDeadlineAt(opts, 8000) - Date.now()));
  const startedAt = Date.now();
  const remainingMs = () => budgetMs - (Date.now() - startedAt);
  const headers = { 'User-Agent': USER_AGENT, Referer: `${siteBase}/`, Origin: siteBase };
  const notes = [];

  let baseIndex = 0;
  for (const apiBase of framextvApiBases(opts)) {
    if (remainingMs() <= 0) break;
    const isFirstBase = baseIndex === 0;
    baseIndex += 1;
    const cappedRequest = () => ({
      headers, timeoutMs: Math.max(1, Math.min(timeoutMs, remainingMs())),
      fetchImpl: opts.fetchImpl, trace: opts.trace, signal: opts.signal,
    });
    const providersPayload = await fetchJson(`${apiBase}/api/providers`, cappedRequest());
    if (!providersPayload && !isFirstBase) {
      // Backend posterior sin respuesta: no se queman una docena de llamadas
      // de stream contra un host que ni lista proveedores.
      let host = apiBase;
      try { host = new URL(apiBase).hostname; } catch { /* base opaca */ }
      notes.push(`${host}: sin providers`);
      continue;
    }
    const providerRows = Array.isArray(providersPayload?.providers)
      ? providersPayload.providers
      : Array.isArray(providersPayload?.data?.providers)
        ? providersPayload.data.providers
        : Array.isArray(providersPayload?.data)
          ? providersPayload.data
          : Array.isArray(providersPayload) ? providersPayload : [];
    // Solo servidores movie_tv disponibles: la lista mezcla categorías y los
    // de anime no conocen IDs de película/serie. Sin `category` se aceptan.
    let ids = providerRows
      .filter((p) => (typeof p === 'string' && p)
        || (p && typeof p.id === 'string' && p.id
          && (p.status === undefined || p.status === 'available')
          && (p.category === undefined || p.category === 'movie_tv')))
      .map((p) => (typeof p === 'string' ? p : p.id));
    if (!ids.length) ids = [...FRAMEX_FALLBACK];
    ids = [...new Set(ids)].slice(0, 12);

    // Primero la llamada sin `provider` (el servidor por defecto del API, la
    // vía que usan los clientes actuales) y luego servidor a servidor.
    const attempts = [null, ...ids];
    let okCount = 0;
    let rawCount = 0;
    const perProvider = await mapLimit(attempts, 4, async (pid) => {
      if (remainingMs() <= 0) return [];
      const params = new URLSearchParams({
        type: target.kind === 'series' ? 'tv' : 'movie',
        id: String(target.tmdbId),
      });
      if (pid) params.set('provider', pid);
      if (target.kind === 'series') {
        params.set('season', String(target.season ?? 1));
        params.set('episode', String(target.episode ?? 1));
      }
      const payload = await fetchJson(`${apiBase}/api/stream?${params}`, cappedRequest());
      if (!payload || payload.success !== true || !Array.isArray(payload.sources)) return [];
      okCount += 1;
      rawCount += payload.sources.length;
      const subtitles = normalizeSubtitles(payload.subtitles || [], 'framextv', apiBase);
      const streams = [];
      for (const source of payload.sources) {
        if (!source || typeof source.url !== 'string') continue;
        let rawUrl = source.url.trim();
        // Algunos backends envuelven la fuente en un proxy (?url=…): se
        // desenvuelve para entregar el medio real, no el envoltorio.
        try {
          const parsed = new URL(rawUrl);
          if (parsed.hostname.includes('amnestyinternational.dev')) {
            const inner = parsed.searchParams.get('url');
            if (inner && /^https?:\/\//i.test(inner)) rawUrl = inner;
          }
        } catch { /* URL relativa: manda el base de abajo */ }
        const url = publicUrl(rawUrl, apiBase);
        if (!url || NON_VIDEO_RE.test(url.pathname)) continue;
        // El API también puede devolver un bumper de 15 s con calidad 1080p;
        // es publicidad, no una fuente del título solicitado.
        if (mediaIsTrailer(url.href, source.server || '')) continue;
        if (/dummy_stream|error\.m3u8/i.test(url.href)) continue;
        const format = mediaFormat(url.href, source.type)?.format || sourceFormat(url, source.type);
        const quality = qualityOf(source.quality);
        const serverLabel = String(source.server || payload.provider || pid || 'default')
          + (source.skipProxy === true ? ' · Direct' : '');
        const stream = streamOf({
          site: 'framextv', url: url.href, format, quality,
          provider: serverLabel, kind: target.kind, season: target.season, episode: target.episode,
          headers, subtitles,
        });
        stream.name = ['FrameXTV', format, quality].filter(Boolean).join(' · ');
        streams.push(stream);
      }
      return streams;
    });

    const seen = new Set();
    const streams = [];
    for (const stream of perProvider.flat()) {
      if (seen.has(stream.url)) continue;
      seen.add(stream.url);
      streams.push(stream);
      if (streams.length >= 16) break;
    }
    if (streams.length) {
      if (Array.isArray(opts.trace)) opts.trace.push(`framextv api: ${streams.length} directos`);
      return streams;
    }
    let host = apiBase;
    try { host = new URL(apiBase).hostname; } catch { /* base opaca */ }
    notes.push(`${host}: providers=${ids.length} ok=${okCount} fuentes=${rawCount}`);
  }
  throw new Error(`FrameXTV API sin fuentes directas (${notes.join('; ') || 'sin presupuesto'})`);
}

export async function resolveFrameXTV(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseFramextvUrl(raw, type);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'framextv');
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
  if (opts.framextvDirect !== false) {
    try {
      const direct = await tryFramextvDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`framextv api: sin directo (${error?.message || error}); sin directo (embeds prohibidos)`);
    }
  }

  return [];
}
