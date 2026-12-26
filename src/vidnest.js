// VidNest (vidnest.fun): agregador por TMDb cuya API (new.vidnest.fun)
// responde cifrada con AES-256-GCM: clave = SHA-256("{nonce}|{secreto}")
// y el secreto va en el bundle del reproductor (portado del extractor
// público de Manish6523/movies, src/vidnest.js + src/keys.js). Detrás hay
// 11 backends (yflix, rogflix, vidzee, ophim, flixhq, onehd, rpmvid,
// nextgen, klikxxi, hollymoviehd, allmovies): un solo proveedor nuestro
// cubre esas fuentes sin ejecutar nada del sitio. El secreto rota: ante
// un fallo de descifrado se redescubre en los scripts del sitio (literal
// junto al host de la API o candidatos de 32-64 caracteres), con cooldown
// de 10 min y rotación serializada entre peticiones concurrentes. Lo
// sobreescribe VIDNEST_SECRET. Sin directos utilizables devuelve [].
import { cappedTimeoutMs, fetchJson, fetchPage, formatOf, knownHeightLabel, leftMs, providerDeadlineAt, publicUrl, qualityOf, streamDisplayName, streamOf, subtitleList } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';

export const VIDNEST_SITE = 'https://vidnest.fun';
export const VIDNEST_API = 'https://new.vidnest.fun';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FALLBACK_SECRET = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2';
const REFRESH_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_STREAMS = 16;
// Alfa devuelve rutas relativas /hls/... que el reproductor prefija con
// uno de estos hosts (rotan; el índice se reparte entre streams).
const ALFA_HOSTS = [
  'https://long-night-d802.streamed-5.workers.dev',
  'https://blue-bush-5977.streamed-7.workers.dev',
  'https://rapid-heart-03c8.streamed-4.workers.dev',
  'https://super-flower-9c85.streamed-2.workers.dev',
  'https://flat-sky-cf20.streamed-850.workers.dev',
  'https://vidrift-cf.streamed-8.workers.dev',
];

// servidor (nombre en el reproductor) -> segmento backend en la API
const SERVER_SEGMENTS = {
  catflix: 'yflix',
  filxer: 'rogflix',
  gama: 'vidzee',
  lamda: 'ophim',
  beta: 'flixhq',
  alfa: 'onehd',
  prime: 'rpmvid',
  zeta: 'nextgencloudfabric',
  ophim: 'klikxxi',
  sigma: 'hollymoviehd',
  delta: 'allmovies',
};

/** ID genérico o propio («vidnest:550», «tmdb:550», tt…) → parseo común. */
export function parseVidnestId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'vidnest');
}

async function tmdbOf(generic, opts) {
  if (generic.tmdbId) return generic.tmdbId;
  if (generic.imdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts).catch(() => null);
    return meta?.tmdbId || '';
  }
  return '';
}

function b64urlBytes(text) {
  const b64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64');
}

/**
 * Descifra un payload { v:2, n, d } de la API; lo plano pasa tal cual.
 * Exportado para tests.
 */
export async function decryptVidnestPayload(payload, secret) {
  if (!payload || typeof payload !== 'object' || payload.v !== 2 || !payload.d || typeof payload.n !== 'string') return payload;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('crypto.subtle no disponible');
  const buf = b64urlBytes(payload.d);
  if (buf.length < 12) throw new Error('payload cifrado demasiado corto');
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`${payload.n}|${secret}`));
  const key = await subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: buf.subarray(0, 12) }, key, buf.subarray(12));
  const text = new TextDecoder().decode(plain);
  try { return JSON.parse(text); } catch { return text; }
}

/**
 * Candidatas a secreto en el código del reproductor: primero el literal
 * declarado junto al host de la API, luego literales de 32-64 caracteres.
 * Exportado para tests.
 */
export function vidnestSecretCandidates(code) {
  const source = String(code || '');
  const host = VIDNEST_API.replace(/[./\/]/g, '\\$&');
  const nearRe = new RegExp('=["\'`]([^"\'`]{16,128})["\'`](?:,)?\\w+=["\'`]' + host + '["\'`]', 'g');
  const near = [...source.matchAll(nearRe)].map((m) => m[1]);
  const literals = [...source.matchAll(/["'`]([A-Za-z0-9_-]{32,64})["'`]/g)].map((m) => m[1]);
  return [...new Set([...near, ...literals])];
}

function pickHeaders(value) {
  if (!value || typeof value !== 'object') return {};
  const out = {};
  for (const [rawKey, val] of Object.entries(value)) {
    const key = String(rawKey).trim().toLowerCase();
    if ((key === 'referer' || key === 'origin') && typeof val === 'string' && val.trim()) {
      out[key === 'referer' ? 'Referer' : 'Origin'] = val.trim();
    }
  }
  return out;
}

function qualityLabel(value) {
  const match = /(\d{3,4})p?/i.exec(String(value || ''));
  return match ? knownHeightLabel(match[1]) || '' : '';
}

function candidate(url, extra = {}) {
  return { url: String(url || '').trim().replace(/\s+/g, ''), ...extra };
}

/**
 * Candidatos directos por servidor según la forma de su respuesta (espejo
 * de las ramas del reproductor). Exportado para tests.
 */
export function vidnestCandidates(server, data) {
  const d = data && typeof data === 'object' ? data : {};
  switch (server) {
    case 'catflix':
      return d.url ? [candidate(d.url, { headers: pickHeaders(d.headers) })] : [];
    case 'filxer':
      return d.url ? [candidate(d.url)] : [];
    case 'gama':
      return (Array.isArray(d.streams) ? d.streams : []).filter((s) => s?.url).map((s) => candidate(s.url, {
        type: s.type, quality: qualityLabel(s.quality), language: s.language, headers: pickHeaders(s.headers),
      }));
    case 'lamda':
      return (Array.isArray(d.streams) ? d.streams : []).filter((s) => s?.url).map((s) => candidate(s.url, {
        type: s.type, quality: qualityLabel(s.quality), headers: pickHeaders(s.headers),
      }));
    case 'beta':
      return d.status === 'success' && d.url ? [candidate(d.url, { type: d.type, quality: qualityLabel(d.quality) })] : [];
    case 'alfa': {
      if (d.status !== 'success') return [];
      return (Array.isArray(d.streams) ? d.streams : [])
        .filter((s) => s?.url && ['original', 'multi'].includes(String(s.language || '').toLowerCase()))
        .map((s, i) => candidate(/^https?:\/\//i.test(s.url) ? s.url : `${ALFA_HOSTS[i % ALFA_HOSTS.length]}${s.url}`, {
          type: s.type, quality: qualityLabel(s.quality),
        }));
    }
    case 'prime':
      return (Array.isArray(d.streams) ? d.streams : []).filter((s) => s?.url).map((s) => candidate(s.url, {
        type: s.type, quality: qualityLabel(s.quality),
        headers: s.type === 'mp4' ? {} : { Referer: 'https://vidora.stream/', Origin: 'https://vidora.stream' },
      }));
    case 'zeta':
      return (Array.isArray(d.streams) ? d.streams : []).filter((s) => s?.url).map((s) => candidate(s.url, {
        type: s.type, quality: qualityLabel(s.quality), language: s.language, headers: pickHeaders(s.headers),
      }));
    case 'ophim':
      return (Array.isArray(d.sources) ? d.sources : []).filter((s) => s?.url).map((s) => candidate(s.url, {
        type: s.type, quality: qualityLabel(s.quality),
      }));
    case 'sigma':
      return (Array.isArray(d.streams) ? d.streams : [])
        .filter((s) => s?.url && s.type === 'hls' && s.language === 'GS-25')
        .map((s) => candidate(s.url, { headers: pickHeaders(s.headers) }));
    case 'delta':
      return (Array.isArray(d.streams) ? d.streams : []).filter((s) => s?.url).map((s) => candidate(s.url, {
        type: s.type, language: s.language, headers: pickHeaders(s.headers),
      }));
    default:
      return [];
  }
}

let currentSecret = String(process.env.VIDNEST_SECRET || '').trim() || FALLBACK_SECRET;
let lastRefreshAt = 0;
let refreshing = null;
let rotating = null;

/** Reinicia el estado del secreto (tests). */
export function resetVidnestSecretState() {
  currentSecret = String(process.env.VIDNEST_SECRET || '').trim() || FALLBACK_SECRET;
  lastRefreshAt = 0;
  refreshing = null;
  rotating = null;
}

function discoverSecrets(opts, deadlineAt) {
  if (refreshing) return refreshing;
  if (Date.now() - lastRefreshAt < REFRESH_COOLDOWN_MS) return Promise.resolve([]);
  refreshing = (async () => {
    const baseOpts = { headers: { 'User-Agent': UA }, timeoutMs: cappedTimeoutMs(8000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace };
    const html = await fetchPage(`${VIDNEST_SITE}/movie/550`, baseOpts).catch(() => '');
    if (!html) return [];
    lastRefreshAt = Date.now();
    const srcs = [...new Set([...html.matchAll(/<script[^>]+src="([^"]+\.js[^"]*)"/g)].map((m) => m[1]))]
      .map((s) => { try { return new URL(s, VIDNEST_SITE); } catch { return null; } })
      .filter((u) => u && u.origin === VIDNEST_SITE)
      .slice(0, 12);
    const codes = await Promise.all(srcs.map((u) => fetchPage(u.href, baseOpts).catch(() => '')));
    return vidnestSecretCandidates([html, ...codes].join('\n'));
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// Ejecuta fn(secret); si falla (red o descifrado), rota el secreto una
// sola vez entre peticiones concurrentes y reintenta con las candidatas.
async function withSecret(fn, opts, deadlineAt) {
  try {
    return await fn(currentSecret);
  } catch (firstError) {
    if (rotating) {
      const shared = await rotating.catch(() => null);
      if (shared !== null && shared !== undefined) return shared;
      return fn(currentSecret).catch(() => { throw firstError; });
    }
    rotating = (async () => {
      const candidates = await discoverSecrets(opts, deadlineAt).catch(() => []);
      for (const secret of candidates.slice(0, 6)) {
        if (secret === currentSecret) continue;
        try {
          const out = await fn(secret);
          currentSecret = secret;
          return out;
        } catch { /* siguiente candidata */ }
      }
      return null;
    })().finally(() => { rotating = null; });
    const shared = await rotating;
    if (shared !== null && shared !== undefined) return shared;
    throw firstError;
  }
}

async function fetchServerData(segment, generic, tmdbId, opts, deadlineAt) {
  const isTv = generic.kind === 'series';
  const path = isTv
    ? `/${segment}/tv/${tmdbId}/${generic.season ?? 1}/${generic.episode ?? 1}`
    : `/${segment}/movie/${tmdbId}`;
  const nonce = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
  return withSecret(async (secret) => {
    const json = await fetchJson(`${VIDNEST_API}${path}?_n=${nonce}`, {
      headers: { 'User-Agent': UA, Referer: `${VIDNEST_SITE}/`, Origin: VIDNEST_SITE },
      timeoutMs: cappedTimeoutMs(opts.vidnestTimeoutMs || 8000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace,
    }).catch(() => null);
    if (!json || typeof json !== 'object') throw new Error('vidnest sin JSON');
    return decryptVidnestPayload(json, secret);
  }, opts, deadlineAt);
}

function toStreams(server, data, generic) {
  const items = [];
  for (const list of [data?.subtitles, data?.captions, data?.tracks]) {
    if (Array.isArray(list)) items.push(...list);
  }
  const subtitles = subtitleList(items, 'vidnest', VIDNEST_SITE);
  const label = server[0].toUpperCase() + server.slice(1);
  const out = [];
  for (const cand of vidnestCandidates(server, data)) {
    if (!/^https?:\/\//i.test(cand.url) || /\/embed[./]/i.test(cand.url)) continue;
    const url = publicUrl(cand.url, VIDNEST_SITE);
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    const format = formatOf(url.href, cand.type === 'mp4' ? 'mp4' : 'hls');
    const quality = cand.quality || qualityOf(url.href);
    const stream = streamOf({
      site: 'vidnest', url: url.href, format, quality, provider: label,
      kind: generic.kind, season: generic.season, episode: generic.episode,
      headers: cand.headers || {}, subtitles, language: cand.language || '',
    });
    stream.name = streamDisplayName(['VidNest', label, format, quality]);
    out.push(stream);
  }
  return out;
}

/** Extractor directo de VidNest; sin directos utilizables devuelve []. */
export async function resolveVidnest(type, rawId, opts = {}) {
  const hardDeadline = providerDeadlineAt(opts, 10000);
  // Margen blando: sus 11 backends van en paralelo y cada uno puede encadenar
  // descubrimiento de secreto + reintento. Si se agota el presupuesto entero
  // (7 s), el resolver descarta el resultado aunque llegue: por eso devuelve
  // lo que tenga ~1 s antes del corte en vez de esperar al backend más lento.
  const deadlineAt = Math.max(Date.now() + 200, hardDeadline - 1200);
  const generic = parseVidnestId(rawId, type);
  if (!generic || generic.slug) return [];
  const tmdbId = await tmdbOf(generic, opts);
  if (!tmdbId || leftMs(deadlineAt) <= 0) return [];
  const collected = [];
  const jobs = Object.entries(SERVER_SEGMENTS).map(async ([server, segment]) => {
    try {
      const data = await fetchServerData(segment, generic, tmdbId, opts, deadlineAt);
      const list = toStreams(server, data, generic);
      if (list.length) collected.push(...list);
    } catch { /* siguiente servidor */ }
  });
  let timer;
  const soft = new Promise((resolveSoft) => {
    timer = setTimeout(() => resolveSoft(false), Math.max(1, leftMs(deadlineAt)));
    timer.unref?.();
  });
  try {
    await Promise.race([Promise.allSettled(jobs).then(() => true), soft]);
  } finally {
    clearTimeout(timer);
  }
  return collected.slice(0, MAX_STREAMS);
}
