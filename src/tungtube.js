import { mediaFormat, streamDisplayName } from './provider-common.js';
// TungTube (media.tung.download) — API de tipo debrid detrás de Cloudflare.
// Flujo (contrato de las implementaciones públicas justiesel-84 y
// nuvio-tr-mega, providers/tungtube.js):
// 1. GET {base}/api/streams/{movie|tv}/{tmdb}?hevc=1[&season&episode]
//    → { items: [{ info_hash, magnet, title, quality, cached, owned, size… }] }
// 2. GET {base}/api/title/{movie|tv}/{tmdb} → { title, year, runtime } (opcional)
// 3. POST {base}/api/play { info_hash, magnet, label, direct, tmdb, media,
//    hevc, [season, episode] } → { state: 'ready', url, file } o
//    { state: 'preparing', progress } → se sondea cada1.8 s.
// IDs: Stremio envía tt… → TMDb con Cinemeta; los IDs TMDb van directos.
// Cloudflare puede responder403 a clientes de datacenter: en ese caso
// fetchText/postJson devuelven null y el proveedor termina en [] sin ruido.
import { fetchText, postJson } from './http.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const MAX_STREAMS = 5;
const MAX_CANDIDATES = 3;
const MAX_MISMATCH = 2;
const POLL_MS = 1800;
const LIST_TIMEOUT_MS = 5000;
const TITLE_TIMEOUT_MS = 3500;
const PLAY_TIMEOUT_MS = 7000;
const DEFAULT_BUDGET_MS = 10000;
const HINT_KEYS = ['notWebReady', 'bingeGroup', 'videoSize', 'filename'];

export function tungBase(opts = {}) {
  return String(opts.tungBase || process.env.TUNGTUBE_BASE || 'https://media.tung.download')
    .replace(/\/+$/, '');
}

export function tungEnabled(opts = {}) {
  if (opts.tungEnabled === false) return false;
  return process.env.TUNGTUBE_DISABLED !== '1';
}

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function qualityOf(...values) {
  for (const value of values) {
    const text = String(value || '');
    if (/\b(?:2160|4k|uhd)\b/i.test(text)) return '4K';
    const match = text.match(/(\d{3,4})\s*p\b/i);
    if (match) return `${Number(match[1])}p`;
  }
  return '';
}

function qualityRank(...values) {
  const q = qualityOf(...values);
  if (q === '4K') return 5;
  const n = Number.parseInt(q, 10);
  if (Number.isFinite(n)) return Math.min(4, Math.floor(n / 360));
  return 0;
}

function buildHints(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const hints = {};
  for (const key of HINT_KEYS) {
    const value = raw[key];
    if (key === 'notWebReady' && typeof value === 'boolean') hints[key] = value;
    else if (key === 'videoSize' && Number.isFinite(value) && value >= 0) hints[key] = value;
    else if ((key === 'bingeGroup' || key === 'filename') && typeof value === 'string' && value) {
      hints[key] = cleanText(value, key === 'filename' ? 200 : 120);
    }
  }
  return Object.keys(hints).length ? hints : undefined;
}

/** true si el nombre del archivo declara otro episodio distinto. */
function episodeMismatch(file, kind, season, episode) {
  if (kind !== 'series' || !file) return false;
  const text = String(file);
  const pairs = [...text.matchAll(/\bs(\d{1,2})[ ._\-]*e(\d{1,3})\b/gi)]
    .map((match) => [Number(match[1]), Number(match[2])]);
  if (pairs.length) return !pairs.some(([s, e]) => s === season && e === episode);
  const compact = text.match(/\b(\d{1,2})x(\d{2,3})\b/i);
  if (compact) return !(Number(compact[1]) === season && Number(compact[2]) === episode);
  return false;
}

function sortCandidates(items) {
  return items
    .filter((item) => item && typeof item.info_hash === 'string' && typeof item.magnet === 'string')
    .map((item, order) => ({ item, order }))
    .sort((a, b) => {
      const cached = (b.item.cached === true || b.item.owned === true ? 1 : 0)
        - (a.item.cached === true || a.item.owned === true ? 1 : 0);
      if (cached) return cached;
      const quality = qualityRank(b.item.quality, b.item.title) - qualityRank(a.item.quality, a.item.title);
      if (quality) return quality;
      const exact = (b.item.exact === true ? 1 : 0) - (a.item.exact === true ? 1 : 0);
      if (exact) return exact;
      const seeders = (Number(b.item.seeders) || 0) - (Number(a.item.seeders) || 0);
      if (seeders) return seeders;
      return a.order - b.order;
    })
    .map((entry) => entry.item);
}

function sleep(ms) {
  // Sin unref: el sondeo debe mantener vivo el event loop mientras espera.
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function headers(base) {
  return { 'User-Agent': BROWSER_UA, Accept: 'application/json', Referer: `${base}/` };
}

/**
 * Resuelve streams de TungTube. IDs admitidos: IMDb tt… (vía Cinemeta) y
 * TMDb (tmdb:/4movie:/…), con `:temporada:episodio` para series. Devuelve []
 * sin red si el ID no es genérico o el proveedor está desactivado.
 */
export async function resolveTungTube(type, rawId, opts = {}) {
  if (!tungEnabled(opts)) return [];
  const parsed = parseGenericId(rawId, type);
  if (!parsed) return [];

  const kind = parsed.kind === 'series' ? 'series' : 'movie';
  let tmdbId = parsed.tmdbId || '';
  if (!tmdbId && parsed.imdbId) {
    const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
    tmdbId = meta ? meta.tmdbId : '';
  }
  if (!tmdbId) return [];

  const base = tungBase(opts);
  const season = parsed.season ?? (kind === 'series' ? 1 : undefined);
  const episode = parsed.episode ?? (kind === 'series' ? 1 : undefined);
  const budgetMs = Math.min(opts.providerBudgetMs || DEFAULT_BUDGET_MS, DEFAULT_BUDGET_MS);
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);

  const media = kind === 'series' ? 'tv' : 'movie';
  const listQuery = `?hevc=1${kind === 'series' ? `&season=${season}&episode=${episode}` : ''}`;
  const listUrl = `${base}/api/streams/${media}/${encodeURIComponent(tmdbId)}${listQuery}`;

  const response = await fetchText(listUrl, {
    headers: headers(base),
    timeoutMs: Math.min(LIST_TIMEOUT_MS, Math.max(1000, left())),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!response) {
    if (opts.trace) opts.trace.push('tungtube: 0 streams sin respuesta');
    return [];
  }
  let data = null;
  try {
    data = JSON.parse(response.text);
  } catch {
    if (opts.trace) opts.trace.push(`tungtube: 0 streams no-JSON=${String(response.text).slice(0, 200)}`);
    return [];
  }
  const items = data && Array.isArray(data.items) ? data.items : null;
  if (!items) {
    if (opts.trace) opts.trace.push(`tungtube: 0 streams respuesta=${String(JSON.stringify(data)).slice(0, 200)}`);
    return [];
  }
  if (!items.length) {
    if (opts.trace) opts.trace.push(`tungtube: 0 streams${data.not_out ? ' not_out' : ' sin items'}`);
    return [];
  }

  // Info del título en paralelo con la selección de candidatos (mejor esfuerzo).
  const titlePromise = fetchText(`${base}/api/title/${media}/${encodeURIComponent(tmdbId)}`, {
    headers: headers(base),
    timeoutMs: Math.min(TITLE_TIMEOUT_MS, Math.max(800, left())),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  }).then((res) => {
    if (!res) return null;
    try { return JSON.parse(res.text); } catch { return null; }
  }).catch(() => null);

  const ranked = sortCandidates(items);
  const cached = ranked.filter((item) => item.cached === true || item.owned === true);
  const pool = (cached.length ? cached : ranked).slice(0, MAX_CANDIDATES);

  const streams = [];
  const seen = new Set();
  let attempts = 0;
  for (const item of pool) {
    if (left() < 1500 || streams.length >= MAX_STREAMS) break;
    attempts += 1;
    let tries = 0;
    while (tries <= MAX_MISMATCH && left() > 1200) {
      tries += 1;
      const body = {
        info_hash: item.info_hash,
        magnet: item.magnet,
        label: item.title || '',
        direct: true,
        tmdb: tmdbId,
        media,
        hevc: 1,
      };
      if (kind === 'series') {
        body.season = season;
        body.episode = episode;
      }
      const played = await postJson(`${base}/api/play`, body, {
        headers: {
          'User-Agent': BROWSER_UA,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Referer: `${base}/`,
          Origin: base,
        },
        timeoutMs: Math.min(PLAY_TIMEOUT_MS, Math.max(1200, left())),
        fetchImpl: opts.fetchImpl,
      });
      if (!played) break; // error de red/CF: siguiente candidato
      if (played.state === 'ready' && typeof played.url === 'string' && /^https:\/\//.test(played.url)) {
        if (episodeMismatch(played.file, kind, season, episode) && tries <= MAX_MISMATCH) {
          await sleep(POLL_MS);
          continue; // el servidor devolvió otro episodio: se reintenta
        }
        if (seen.has(played.url)) break;
        seen.add(played.url);
        const file = cleanText(played.file || item.title || '', 140);
        const quality = qualityOf(item.quality, item.title, played.file) || '';
        const displayName = streamDisplayName(['TungTube', quality || (mediaFormat(played.url)?.format || '')]);
        const stream = {
          name: displayName,
          title: file || displayName,
          url: played.url,
          behaviorHints: buildHints({
            bingeGroup: 'tungtube',
            videoSize: Number(played.size ?? item.size) || undefined,
            filename: played.file || undefined,
          }),
        };
        if (stream.behaviorHints === undefined) delete stream.behaviorHints;
        streams.push(stream);
        break;
      }
      if (played.state && /prepar|queue|pending|processing|starting/i.test(String(played.state)) && left() > 1800) {
        await sleep(POLL_MS);
        continue; // sigue preparando: se vuelve a preguntar
      }
      break; // error u otro estado: siguiente candidato
    }
    if (attempts >= MAX_CANDIDATES) break;
  }

  await titlePromise; // solo para no dejar peticiones volando

  if (opts.trace) {
    opts.trace.push(streams.length
      ? `tungtube: ${streams.length} streams`
      : `tungtube: 0 streams play=${attempts} intentos restantes=${Math.max(0, Math.round(left() / 1000))}s`);
  }
  return streams.slice(0, MAX_STREAMS);
}
