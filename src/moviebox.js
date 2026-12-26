import { heightLabel, mediaFormat, streamDisplayName } from './provider-common.js';
// MovieBoxOnline (movieboxonline.net) — backend compartido h5-api.aoneroom.com
// (mismo motor que netnaija.film y officialmoviebox.com). Flujo observado en
// el frontend y en las implementaciones de referencia (Moviebox-API,
// moviebox-stremio):
// 1. IMDb → título + año vía Cinemeta.
// 2. JWT anónimo: POST {api}/wefeed-h5api-bff/subject/search-suggest con
//    X-Client-Token: <unix>,<md5(reverse(unix))> → header x-user → { token }
//    (caduca a90 días; se cachea en el módulo y se renueva cerca del venc.
//    o ante401/403).
// 3. POST {api}/wefeed-h5api-bff/subject/search { keyword, page:1,
//    perPage:0, subjectType:0 } con Authorization: Bearer <jwt> → items con
//    { subjectId, detailPath, subjectType (1=película,2=serie), title,
//    releaseDate }. Se elige el ítem de tipo correcto con año±1 y título
//    parecido.
// 4. GET {api}/wefeed-h5api-bff/subject/play?subjectId&se&ep&detailPath con
//    Referer {site}/play/{detailPath} → data.streams[] (MP4360P..1080P
//    gratis). Limitado a ~1 llamada exitosa cada2-3 min por IP.
// 5. Si play queda vacío (cuota), GET {site}/wefeed-h5api-bff/subject/download
//    (proxy del sitio) → data.downloads[] (1080P marcado vipLocked).
// El CDN (hakunaymatata) exige Referer {site}/ en cada archivo: va en
// behaviorHints.proxyHeaders. IDs: solo IMDb (vía Cinemeta) o la URL propia
// /movies/{slug-id} (detailPath directo); los IDs TMDb no llevan título.
import { createHash } from 'node:crypto';
import { fetchGuarded, fetchText, postJson } from './http.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const API_DEFAULT = 'https://h5-api.aoneroom.com';
const SITE_DEFAULT = 'https://movieboxonline.net';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const MAX_STREAMS = 5;
const DEFAULT_BUDGET_MS = 10000;
const SITE_URL = /^https?:\/\/(?:www\.)?movieboxonline\.net\/movies\/([^/?#]+)/i;

// Estado del JWT anónimo (compartido entre resoluciones del proceso).
let auth = { token: '', expMs: 0 };

export function resetMovieBoxAuth() {
  auth = { token: '', expMs: 0 };
}

export function movieBoxApi(opts = {}) {
  return String(opts.movieBoxApi || process.env.MOVIEBOX_API || API_DEFAULT).replace(/\/+$/, '');
}

export function movieBoxSite(opts = {}) {
  return String(opts.movieBoxSite || process.env.MOVIEBOX_BASE || SITE_DEFAULT).replace(/\/+$/, '');
}

export function movieBoxEnabled(opts = {}) {
  if (opts.movieBoxEnabled === false) return false;
  return process.env.MOVIEBOX_DISABLED !== '1';
}

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function normalizeTitle(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function yearOf(value) {
  const match = String(value || '').match(/(?:19|20)\d{2}/);
  return match ? Number(match[0]) : 0;
}

function clientToken() {
  const seconds = Math.floor(Date.now() / 1000);
  // md5 de la cadena de segundos invertida, como el frontend del sitio.
  const reversed = String(seconds).split('').reverse().join('');
  const digest = createHash('md5').update(reversed).digest('hex');
  return `${seconds},${digest}`;
}

function bffHeaders(api, site, extra = {}) {
  return {
    'User-Agent': UA,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-Client-Info': '{"timezone":"America/Managua"}',
    'X-Request-Lang': 'en',
    Origin: site,
    Referer: `${site}/`,
    ...extra,
  };
}

function tokenExpMs(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

/** POST que devuelve la respuesta cruda (se necesita el header x-user). */
async function postRaw(url, body, headers, timeoutMs, opts) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    }, { fetchImpl });
    if (!res || !res.ok) {
      if (opts.trace) opts.trace.push(`fetch ${res ? res.status : 'sin respuesta'} ${url}`);
      return null;
    }
    return res;
  } catch (err) {
    if (opts.trace) opts.trace.push(`fetch error ${url} ${String(err && err.message ? err.message : err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Asegura un JWT anónimo vigente (renueva cerca del vencimiento). */
async function ensureToken(api, site, opts, timeoutMs) {
  const now = Date.now();
  if (auth.token && (!auth.expMs || now < auth.expMs - 7 * 24 * 3600 * 1000)) return auth.token;
  const res = await postRaw(
    `${api}/wefeed-h5api-bff/subject/search-suggest`,
    { keyword: 'movie', perPage: 10 },
    bffHeaders(api, site, { Authorization: '', 'X-Client-Token': clientToken() }),
    timeoutMs,
    opts
  );
  if (!res || typeof res.headers?.get !== 'function') return '';
  const raw = res.headers.get('x-user');
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    const token = typeof parsed === 'string' ? parsed : parsed.token;
    if (typeof token === 'string' && token) {
      auth = { token, expMs: tokenExpMs(token) };
      return token;
    }
  } catch { /* sin token */ }
  return '';
}

/** POST JSON con Bearer; reintenta una vez mintiendo token nuevo en401/403. */
async function postBff(url, payload, api, site, opts, timeoutMs) {
  let token = await ensureToken(api, site, opts, Math.min(4000, timeoutMs));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await postJson(url, payload, {
      headers: bffHeaders(api, site, token ? { Authorization: `Bearer ${token}` } : {}),
      timeoutMs,
      fetchImpl: opts.fetchImpl,
    });
    if (response !== null) return response;
    // O token ausente/caducado: se renueva y se reintenta una vez.
    resetMovieBoxAuth();
    token = await ensureToken(api, site, opts, Math.min(4000, timeoutMs));
    if (!token) return null;
  }
  return null;
}

/** Elige el ítem de búsqueda: tipo correcto, año±1 y título parecido. */
function pickItem(items, kind, year, title) {
  const wantType = kind === 'series' ? 2 : 1;
  const target = normalizeTitle(title);
  const targetTokens = new Set(target.split(' ').filter((t) => t.length > 1));
  let best = null;
  let bestScore = -1;
  for (const item of items || []) {
    if (!item || !item.detailPath) continue;
    if (Number(item.subjectType) !== wantType) continue;
    if (item.hasResource === false) continue;
    const itemTitle = normalizeTitle(item.title);
    let score = 0;
    if (itemTitle && target && itemTitle === target) score += 50;
    else if (itemTitle && target && (itemTitle.includes(target) || target.includes(itemTitle))) score += 35;
    else if (itemTitle && targetTokens.size) {
      const tokens = itemTitle.split(' ').filter((t) => t.length > 1);
      let hit = 0;
      for (const token of tokens) if (targetTokens.has(token)) hit += 1;
      if (tokens.length && hit / Math.max(tokens.length, targetTokens.size) >= 0.6) score += 20;
    }
    const itemYear = yearOf(item.releaseDate || item.releaseYear);
    if (year && itemYear) {
      const diff = Math.abs(itemYear - year);
      if (diff <= 1) score += 40;
      else score += Math.max(0, 15 - diff * 5);
    } else score += 10;
    if (item.subjectId || item.id) score += 5;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  // Sin año ni título creíble no se arriesga a servir otra obra.
  if (!best) return null;
  if (bestScore < 15) return null;
  return best;
}

// El H5 actual puede responder con un clip de aviso en vez del medio. No es
// un trailer cualquiera de la ficha: es el archivo `/other/` de macdn, con
// una duración/tamaño de anuncio (en la respuesta en vivo, 23 s y 824720
// bytes), y aparece igual en `subject/play` y `subject/download`. No se
// filtra por duración o tamaño solos: un MP4 breve legítimo debe seguir
// estando disponible.
const MOVIEBOX_NOTICE_HOST = 'macdn.aoneroom.com';
const MOVIEBOX_NOTICE_PATH = '/other/';
const MOVIEBOX_NOTICE_CLIP = '/other/2026/10/10/80da52722ee7de7a4303290af6783424.mp4';

export function isMovieBoxNotice(entry) {
  if (!entry || typeof entry.url !== 'string') return false;
  let url;
  try { url = new URL(entry.url); } catch { return false; }
  const path = url.pathname.toLowerCase();
  const host = url.hostname.toLowerCase();
  if (path === MOVIEBOX_NOTICE_CLIP) return true;
  if (host === MOVIEBOX_NOTICE_HOST && path.startsWith(MOVIEBOX_NOTICE_PATH)) return true;
  // La huella exacta también identifica el clip si el CDN cambia el host o
  // le pone un nombre neutro. No se rechaza por duración o tamaño por
  // separado: hace falta la combinación observada en las respuestas reales.
  const duration = Number(entry.duration);
  const size = Number(entry.size);
  return duration === 23 && size === 824720;
}

function normalizeEntry(entry) {
  if (!entry || typeof entry.url !== 'string' || !/^https:\/\//.test(entry.url)) return null;
  if (entry.vipLocked || isMovieBoxNotice(entry)) return null;
  const media = mediaFormat(entry.url);
  if (!media || !/^(?:MP4|HLS)$/.test(media.format)) return null;
  const resolution = Number.parseInt(entry.resolutions ?? entry.resolution, 10);
  return {
    url: media.url,
    resolution: Number.isFinite(resolution) ? resolution : 0,
    size: Number(entry.size) || 0,
  };
}

/**
 * Resuelve streams de MovieBoxOnline. IDs admitidos: IMDb tt… (título vía
 * Cinemeta) y las URLs /movies/{slug-id} del sitio (detailPath directo).
 * Devuelve [] sin red para el resto o si está desactivado.
 */
export async function resolveMovieBox(type, rawId, opts = {}) {
  if (!movieBoxEnabled(opts)) return [];
  const api = movieBoxApi(opts);
  const site = movieBoxSite(opts);

  const budgetMs = Math.min(opts.providerBudgetMs || DEFAULT_BUDGET_MS, DEFAULT_BUDGET_MS);
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const slice = (cap) => Math.max(800, Math.min(cap, left()));

  const parsed = parseGenericId(rawId, type);
  const siteMatch = String(rawId || '').trim().match(SITE_URL);
  const kind = type === 'series' ? 'series' : 'movie';

  let detailPath = siteMatch ? siteMatch[1] : '';
  let subjectTitle = '';
  let subjectYear = 0;
  let subjectId = '';

  if (!detailPath) {
    if (!parsed || !parsed.imdbId) return [];
    const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
    if (!meta || !meta.name) return [];
    subjectTitle = meta.name;
    subjectYear = yearOf(meta.year);

    // Búsqueda en el índice del sitio (JWT + keyword).
    const search = await postBff(
      `${api}/wefeed-h5api-bff/subject/search`,
      { keyword: subjectTitle, page: 1, perPage: 0, subjectType: 0 },
      api, site, opts, slice(5000)
    );
    const items = search && Array.isArray(search.data?.items) ? search.data.items : null;
    if (!items || !items.length) {
      if (opts.trace) opts.trace.push('moviebox:0 streams sin resultados de búsqueda');
      return [];
    }
    const picked = pickItem(items, kind, subjectYear, subjectTitle);
    if (!picked) {
      if (opts.trace) opts.trace.push('moviebox:0 streams sin ítem que coincida');
      return [];
    }
    detailPath = String(picked.detailPath || '');
    subjectId = String(picked.subjectId || picked.id || '');
    subjectTitle = picked.title || subjectTitle;
    if (!detailPath) return [];
  }

  // subjectId puede faltar en la búsqueda: se pide el detalle una vez.
  if (!subjectId) {
    const detail = await fetchText(`${api}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`, {
      headers: bffHeaders(api, site),
      timeoutMs: slice(4000),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    let subject = null;
    if (detail) {
      try { subject = JSON.parse(detail.text)?.data?.subject || null; } catch { subject = null; }
    }
    if (!subject || !subject.subjectId) {
      if (opts.trace) opts.trace.push('moviebox:0 streams sin detalle del subject');
      return [];
    }
    subjectId = String(subject.subjectId);
    subjectTitle = subject.title || subjectTitle;
    const detailType = Number(subject.subjectType);
    if (detailType && ((kind === 'series' && detailType !== 2) || (kind === 'movie' && detailType !== 1))) {
      if (opts.trace) opts.trace.push('moviebox:0 streams tipo de subject distinto');
      return [];
    }
  }

  const isTv = kind === 'series';
  const season = isTv ? Math.max(Number(parsed?.season) || 1, 1) : 0;
  const episode = isTv ? Math.max(Number(parsed?.episode) || 1, 1) : 0;
  const playReferer = `${site}/play/${detailPath}`;
  const query = `subjectId=${encodeURIComponent(subjectId)}&se=${season}&ep=${episode}&detailPath=${encodeURIComponent(detailPath)}`;

  //1) /subject/play (1080P gratis; cuota ~1/2-3 min por IP).
  let entries = [];
  const play = await fetchText(`${api}/wefeed-h5api-bff/subject/play?${query}`, {
    headers: bffHeaders(api, site, { Referer: playReferer }),
    timeoutMs: slice(6000),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (play) {
    try {
      const streams = JSON.parse(play.text)?.data?.streams;
      if (Array.isArray(streams)) entries = streams.map(normalizeEntry).filter(Boolean);
    } catch { entries = []; }
  }

  //2) Fallback: /subject/download por el proxy del sitio (sin cuota,1080P VIP).
  if (!entries.length && left() > 1200) {
    const download = await fetchText(`${site}/wefeed-h5api-bff/subject/download?${query}`, {
      headers: bffHeaders(api, site, { Referer: playReferer }),
      timeoutMs: slice(6000),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    if (download) {
      try {
        const list = JSON.parse(download.text)?.data?.downloads;
        if (Array.isArray(list)) {
          entries = list
            .map((entry) => normalizeEntry({ ...entry, resolutions: String(entry.resolution ?? '') }))
            .filter(Boolean);
        }
      } catch { entries = []; }
    }
  }

  const seen = new Set();
  const streams = [];
  for (const entry of entries.sort((a, b) => b.resolution - a.resolution)) {
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    const label = heightLabel(entry.resolution) || mediaFormat(entry.url)?.format || '';
    streams.push({
      name: streamDisplayName(['MovieBox', label]),
      title: streamDisplayName([cleanText(subjectTitle, 80), label]),
      url: entry.url,
      behaviorHints: {
        bingeGroup: 'moviebox',
        videoSize: entry.size || undefined,
        filename: `${cleanText(subjectTitle, 60)}${label ? ` ${label}` : ''}.mp4`,
        proxyHeaders: { request: { Referer: `${site}/`, 'User-Agent': UA } },
      },
    });
    if (streams.length >= MAX_STREAMS) break;
  }

  if (opts.trace) {
    opts.trace.push(streams.length
      ? `moviebox: ${streams.length} streams`
      : 'moviebox:0 streams sin enlaces jugables');
  }
  return streams;
}
