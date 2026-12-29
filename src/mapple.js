// Mapple (mapple.fun) — extractor directo HLS/MP4 de sus hosters propios.
// Protocolo de su reproductor (sin navegador):
//   1. GET / para la cookie de sesión;
//   2. POST /api/ui/session (body vacío; respaldo /api/request-token) →
//      token de petición;
//   3. POST /api/playback-init {mediaId, mediaType, tv_slug, requestToken} →
//      token de reproducción, o reto PoW (sha256(challenge+nonce) con al
//      menos `difficulty` bits en cero) que se devuelve en una segunda
//      llamada con {pow:{challengeId, nonce}};
//   4. por hoster (Zeus, Poseidon, Athena…): POST /api/encrypt
//      {data:{mediaId, mediaType, tv_slug, source}, endpoint:
//      "stream-encrypted", requestToken} → ruta firmada; GET de esa ruta con
//      requestToken+token → {success, data:{stream_url}} (la playlist o el
//      MP4 del hoster). Los subtítulos vienen de la API pública de Wyzie.
// La serie usa tv_slug "temporada-episodio" y la página canónica es
// /watch/tv/{tmdbId}-{s}-{e}. Si el protocolo no sale no se entrega nada:
// el resolver descarta cualquier externalUrl (embeds prohibidos). Los IDs
// IMDb pasan por Cinemeta.
import { guardedFetch } from './http.js';
import { createHash } from 'node:crypto';
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeSubtitles, providerDeadlineAt, publicUrl, streamDisplayName, streamOf } from './provider-common.js';

// Acepta ficha (/movie|tv/{id}), watch de película (/watch/movie/{id}) y de
// episodio en sus dos formas: /watch/tv/{id}/{s}/{e} y la canónica
// /watch/tv/{id}-{s}-{e}.
const SITE_RE = /^https?:\/\/(?:www\.)?mapple\.fun\/(?:watch\/)?(movie|tv)\/(\d{1,10})(?:-(\d{1,4})-(\d{1,4})|\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;
// Los seis primeros son los servidores vigentes del reproductor; el resto
// se conserva como respaldo por si alguno vuelve.
const HOSTERS = [
  ['Zeus', 'mapple'], ['Poseidon', 's25'], ['Aphrodite', 's6'], ['Hephaestus', 's15'],
  ['Prometheus', 's10'], ['Atlas', 's1'], ['Athena', 's2'], ['Hera', 's4'],
  ['Persephone', 's12'], ['Apollo', 's19'], ['Artemis', 's13'], ['Hermes', 's26'],
  ['Ares', 's24'], ['Demeter', 's7'], ['Dionysus', 's8'], ['Hestia', 's3'],
  ['Hades', 's16'], ['Nike', 's5'],
];
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico)$/i;
// UA de la app web/móvil con el que el sitio abre la sesión; el de
// reproducción es el del reproductor de escritorio.
const API_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36';
const PLAYBACK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function mappleBase(opts = {}) {
  return String(opts.mappleBase || process.env.MAPPLE_BASE || 'https://mapple.fun').replace(/\/+$/, '');
}

function subsBase(opts = {}) {
  return String(opts.mappleSubsBase || process.env.MAPPLE_SUBS_BASE || 'https://sub.wyzie.io').replace(/\/+$/, '');
}

/** URL de Mapple (ficha o watch) → { tmdbId, kind, season, episode }. */
export function parseMappleUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const season = match[3] ?? match[5];
  const episode = match[4] ?? match[6];
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: season !== undefined ? Number(season) : undefined,
    episode: episode !== undefined ? Number(episode) : undefined,
  };
}

export function mappleUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/watch/tv/${tmdbId}-${season ?? 1}-${episode ?? 1}`
    : `${base}/watch/movie/${tmdbId}`;
}

// ——— Transporte con cookies (POST y sesión, que fetchJson no cubre) ———

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  update(setCookies) {
    for (const cookie of setCookies || []) {
      const first = String(cookie).split(';')[0];
      const eq = first.indexOf('=');
      if (eq > 0) this.cookies.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }

  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function fetchMapple(url, { method = 'GET', headers = {}, body = undefined, timeoutMs = 2500, fetchImpl, trace } = {}) {
  const res = await guardedFetch(url, { method, body, headers, timeoutMs, capBytes: 1048576, fetchImpl, trace });
  return res && { status: res.status, ok: res.ok, json: res.json, setCookies: res.setCookies };
}

// ——— PoW del playback-init: sha256(challenge+nonce) con ceros a la cabeza ———

function countLeadingZeroBits(bytes) {
  let count = 0;
  for (const byte of bytes) {
    if (byte === 0) { count += 8; continue; }
    for (let bit = 7; bit >= 0; bit -= 1) {
      if ((byte & (1 << bit)) !== 0) return count;
      count += 1;
    }
    return count;
  }
  return count;
}

async function solvePow(challenge, difficulty, deadlineAt) {
  let nonce = 0;
  while (nonce < 50000000) {
    const hash = createHash('sha256').update(String(challenge) + nonce).digest();
    if (countLeadingZeroBits(hash) >= difficulty) return String(nonce);
    nonce += 1;
    // Ceder el bucle cada tanto: el resto del servidor sigue respondiendo
    // mientras se resuelve el reto.
    if ((nonce & 4095) === 0) {
      if (Date.now() > deadlineAt) throw new Error('Mapple: PoW fuera de presupuesto');
      await new Promise((resolveYield) => setImmediate(resolveYield));
    }
  }
  throw new Error('Mapple: PoW sin solución');
}

// ——— Formato de una fuente: manda la extensión; si no, HLS ———

function sourceFormat(url) {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.mp4')) return 'MP4';
  if (path.endsWith('.m4v')) return 'M4V';
  if (path.endsWith('.mkv')) return 'MKV';
  if (path.endsWith('.webm')) return 'WEBM';
  if (path.endsWith('.mov')) return 'MOV';
  if (path.endsWith('.avi')) return 'AVI';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  return '';
}

async function fetchMappleSubtitles(target, opts) {
  const base = subsBase(opts);
  const timeoutMs = Math.min(opts.mappleTimeoutMs || 2500, 1800);
  const query = target.kind === 'series'
    ? `?id=${encodeURIComponent(target.tmdbId)}&season=${target.season ?? 1}&episode=${target.episode ?? 1}`
    : `?id=${encodeURIComponent(target.tmdbId)}`;
  const res = await fetchMapple(`${base}/search${query}`, {
    headers: { Accept: 'application/json' }, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  });
  if (!res?.ok || !Array.isArray(res.json)) return [];
  const items = res.json
    .filter((sub) => sub && typeof sub === 'object' && typeof sub.url === 'string')
    .map((sub) => ({
      url: sub.url,
      language: String(sub.language || ''),
      label: sub.isHearingImpaired ? `${sub.language || 'Subtitle'} (CC)` : String(sub.language || ''),
    }));
  return normalizeSubtitles(items, 'mapple', base);
}

async function tryMappleDirect(target, opts) {
  const base = mappleBase(opts);
  const timeoutMs = opts.mappleTimeoutMs || 2500;
  const startedAt = Date.now();
  // Acotado al presupuesto que fijó el resolver (8,5 s por defecto): con un
  // presupuesto interno mayor el proveedor seguía trabajando cuando ya se
  // había descartado su resultado, y sus streams no llegaban nunca.
  const budgetMs = Math.max(0, Math.min(opts.mappleBudgetMs || 8000, providerDeadlineAt(opts, 8000) - Date.now()));
  const isSeries = target.kind === 'series';
  const mediaType = isSeries ? 'tv' : 'movie';
  const season = target.season ?? 1;
  const episode = target.episode ?? 1;
  const tvSlug = isSeries ? `${season}-${episode}` : '';
  const mediaReferer = isSeries ? `${base}/tv/${target.tmdbId}/${season}/${episode}` : `${base}/movie/${target.tmdbId}`;
  const jar = new CookieJar();
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const apiHeaders = (extra = {}) => {
    const headers = {
      'User-Agent': API_UA, Accept: '*/*', Origin: base, Referer: mediaReferer, ...extra,
    };
    const cookie = jar.header();
    if (cookie) headers.Cookie = cookie;
    return headers;
  };

  // Subtítulos en paralelo con la sesión (si fallan, sin subtítulos).
  const subtitlesPromise = fetchMappleSubtitles(target, opts).catch(() => []);

  // 1) Cookie de sesión con la portada.
  const home = await fetchMapple(`${base}/`, {
    ...request,
    headers: {
      'User-Agent': API_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  if (home) jar.update(home.setCookies);

  // 2) Token de petición: primero /api/ui/session (el vigente en el
  // reproductor actual); si no da token, el antiguo /api/request-token.
  const tokenRequest = async (path) => {
    const res = await fetchMapple(`${base}${path}`, {
      ...request, method: 'POST', headers: apiHeaders({ 'Content-Type': 'application/json' }), body: '',
    });
    if (res) jar.update(res.setCookies);
    const raw = res?.ok ? (res.json?.token ?? res.json?.requestToken) : null;
    return raw == null || raw === '' ? null : String(raw);
  };
  const requestToken = (await tokenRequest('/api/ui/session')) || (await tokenRequest('/api/request-token'));
  if (!requestToken) throw new Error('Mapple: sin token de petición');

  // 3) Token de reproducción (con reto PoW si el servidor lo pide).
  const initPayload = {
    mediaId: Number(target.tmdbId), mediaType, tv_slug: tvSlug, requestToken,
  };
  const initRes = await fetchMapple(`${base}/api/playback-init`, {
    ...request, method: 'POST', headers: apiHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(initPayload),
  });
  if (initRes) jar.update(initRes.setCookies);
  const describeInit = (res) => {
    if (!res) return 'sin respuesta';
    const j = res.json && typeof res.json === 'object' ? res.json : null;
    const keys = j ? Object.keys(j).slice(0, 8).join(',') || '-' : '-';
    return `HTTP ${res.status} claves=${keys} success=${j?.success ?? '-'} requiresPow=${j?.requiresPow ?? '-'}`;
  };
  let powInfo = '';
  let playbackToken = null;
  if (initRes?.ok && initRes.json?.success && initRes.json?.token) {
    playbackToken = initRes.json.token;
  } else if (initRes?.ok && initRes.json?.requiresPow && initRes.json?.pow) {
    const { challenge, difficulty, challengeId } = initRes.json.pow;
    // Sin dificultad declarada, el reproductor asume 18 (no 0: el nonce 0
    // casi nunca cumple el reto y el servidor rechaza la segunda llamada).
    const nonce = await solvePow(challenge, Number.isFinite(Number(difficulty)) ? Number(difficulty) : 18, startedAt + budgetMs);
    const powRes = await fetchMapple(`${base}/api/playback-init`, {
      ...request,
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ...initPayload, pow: { challengeId, nonce } }),
    });
    if (powRes) jar.update(powRes.setCookies);
    powInfo = describeInit(powRes);
    if (powRes?.ok) playbackToken = powRes.json?.token || null;
  }
  if (!playbackToken) {
    if (Array.isArray(opts.trace)) {
      opts.trace.push(`mapple: playback-init ${describeInit(initRes)}${powInfo ? `; pow ${powInfo}` : ''}`);
    }
    throw new Error('Mapple: sin token de reproducción');
  }

  const subtitles = await subtitlesPromise;
  const playbackHeaders = { 'User-Agent': PLAYBACK_UA, Referer: `${base}/`, Origin: base };

  const extractHoster = async ([hosterName, sourceKey]) => {
    try {
      const encRes = await fetchMapple(`${base}/api/encrypt`, {
        ...request,
        method: 'POST',
        headers: apiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          data: { mediaId: Number(target.tmdbId), mediaType, tv_slug: tvSlug, source: sourceKey },
          endpoint: 'stream-encrypted',
          requestToken,
        }),
      });
      if (encRes) jar.update(encRes.setCookies);
      if (!encRes?.ok || !encRes.json?.url) return [];
      let endpoint;
      try { endpoint = new URL(encRes.json.url, base); } catch { return []; }
      endpoint.searchParams.set('requestToken', requestToken);
      endpoint.searchParams.set('token', playbackToken);
      const streamRes = await fetchMapple(endpoint.href, { ...request, headers: apiHeaders() });
      if (streamRes) jar.update(streamRes.setCookies);
      const streamUrl = streamRes?.ok ? streamRes.json?.data?.stream_url : null;
      if (streamRes?.json?.success !== true || typeof streamUrl !== 'string'
        || streamUrl.includes('playback-unavailable')) return [];
      const url = publicUrl(streamUrl.trim(), base);
      if (!url || NON_VIDEO_RE.test(url.pathname)) return [];
      const format = sourceFormat(url);
      const stream = streamOf({
        site: 'mapple', url: url.href, format, quality: '',
        provider: hosterName, kind: target.kind, season: target.season, episode: target.episode,
        headers: playbackHeaders, subtitles,
      });
      stream.name = streamDisplayName(['Mapple', format]);
      return [stream];
    } catch {
      return [];
    }
  };

  // Hosters en tandas: con seis fuentes ya hay variedad suficiente y no se
  // lanzan las 18 firmas a la vez contra el mismo origen.
  const streams = [];
  const seen = new Set();
  for (let i = 0; i < HOSTERS.length && streams.length < 6; i += 6) {
    if (Date.now() - startedAt > budgetMs) throw new Error('Mapple: presupuesto agotado');
    const batch = await Promise.all(HOSTERS.slice(i, i + 6).map((hoster) => extractHoster(hoster)));
    for (const list of batch) {
      for (const stream of list) {
        if (seen.has(stream.url)) continue;
        seen.add(stream.url);
        streams.push(stream);
      }
    }
  }
  if (!streams.length) throw new Error('Mapple: ningún hoster dio fuente');
  if (Array.isArray(opts.trace)) opts.trace.push(`mapple: ${streams.length} directos de sus hosters`);
  return streams.slice(0, 12);
}

export async function resolveMapple(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseMappleUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'mapple');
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

  // Primero los directos de sus hosters; si no sale ninguno, nada.
  if (opts.mappleDirect !== false) {
    try {
      const direct = await tryMappleDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`mapple: sin directo (${error?.message || error}); sin directo (embeds prohibidos)`);
    }
  }

  return [];
}
