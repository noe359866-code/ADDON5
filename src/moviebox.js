import { heightLabel, mediaFormat, publicUrl, streamDisplayName, subtitleList } from './provider-common.js';
// Motor H5/BFF compartido por MovieBox y sus adaptadores de sitio. Cada sitio
// tiene su propio parser, origen, rutas de reproducción, estado JWT y etiqueta;
// el backend y el filtro de medios son los mismos.
//
// Flujo: IMDb → título y año (metadatos) → JWT anónimo → búsqueda H5 →
// detail si hace falta → subject/play → subject/download por el proxy del sitio.
// El CDN recibe el Referer del sitio correspondiente en behaviorHints.
import { createHash } from 'node:crypto';
import { fetchGuarded, fetchText, postJson } from './http.js';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const API_DEFAULT = 'https://h5-api.aoneroom.com';
const SITE_DEFAULT = 'https://movieboxonline.net';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const MAX_STREAMS = 5;
const DEFAULT_BUDGET_MS = 10000;

// La configuración por defecto conserva el comportamiento histórico de
// MovieBoxOnline. Los adaptadores pasan su propia configuración mediante
// opts.movieBoxConfig; no son aliases del proveedor moviebox.
const DEFAULT_SITE_CONFIG = {
  id: 'moviebox',
  label: 'MovieBox',
  prefix: 'moviebox',
  host: 'movieboxonline.net',
  urlPath: /^\/movies\/([^/?#]+)\/?$/i,
};

// El JWT es anónimo, pero no debe compartirse entre identidades de sitio:
// Origin/Referer y el bucket de búsqueda pueden diferir. Se guarda por id del
// adaptador y se renueva cerca del vencimiento, igual que antes.
const authStates = new Map();
function stateKey(config) {
  return typeof config === 'string' ? config : config?.id || 'moviebox';
}
function authState(config) {
  const key = stateKey(config);
  if (!authStates.has(key)) authStates.set(key, { token: '', expMs: 0, playerDomain: '', mintFailedAt: 0 });
  return authStates.get(key);
}

export function resetMovieBoxAuth(config) {
  authStates.set(stateKey(config), { token: '', expMs: 0, playerDomain: '', mintFailedAt: 0 });
}

export function movieBoxApi(opts = {}) {
  return String(opts.movieBoxApi || process.env.MOVIEBOX_API || API_DEFAULT).replace(/\/+$/, '');
}

export function movieBoxSite(opts = {}) {
  return String(opts.movieBoxSite || process.env.MOVIEBOX_BASE || SITE_DEFAULT).replace(/\/+$/, '');
}

export function movieBoxEnabled(opts = {}) {
  if (opts.movieBoxEnabled === false) return false;
  if (typeof opts.movieBoxConfig?.enabled === 'function') return !!opts.movieBoxConfig.enabled(opts);
  return process.env.MOVIEBOX_DISABLED !== '1';
}

function configBase(config, key, opts) {
  const configured = typeof config?.[key] === 'function' ? config[key](opts) : config?.[key];
  if (configured) return String(configured).replace(/\/+$/, '');
  return key === 'api' ? movieBoxApi(opts) : movieBoxSite(opts);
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

/** Asegura un JWT anónimo vigente para este adaptador. */
async function ensureToken(api, site, opts, timeoutMs, config) {
  const state = authState(config);
  const now = Date.now();
  if (state.token && (!state.expMs || now < state.expMs - 7 * 24 * 3600 * 1000)) return state.token;
  // Si el alta de invitado acaba de fallar, no se reintenta en cada llamada.
  if (state.mintFailedAt && now - state.mintFailedAt < 30000) return '';
  const res = await postRaw(
    `${api}/wefeed-h5api-bff/subject/search-suggest`,
    { keyword: 'movie', perPage: 10 },
    bffHeaders(api, site, { Authorization: '', 'X-Client-Token': clientToken() }),
    timeoutMs,
    opts
  );
  const fromHeader = (response) => {
    if (!response || typeof response.headers?.get !== 'function') return '';
    const raw = response.headers.get('x-user');
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      const token = typeof parsed === 'string' ? parsed : parsed.token;
      return typeof token === 'string' && token ? token : '';
    } catch { return ''; }
  };
  let token = fromHeader(res);
  if (!token) {
    // Respaldo vigente: el alta de invitado también sale de GET /home?host=.
    let host = '';
    try { host = new URL(site).hostname; } catch { host = ''; }
    if (host) {
      const home = await fetchText(`${api}/home?host=${encodeURIComponent(host)}`, {
        headers: bffHeaders(api, site, { Authorization: '', 'X-Client-Token': clientToken() }),
        timeoutMs,
        fetchImpl: opts.fetchImpl,
      }).catch(() => null);
      token = fromHeader(home);
    }
  }
  if (token) {
    state.token = token;
    state.expMs = tokenExpMs(token);
    state.mintFailedAt = 0;
  } else {
    state.mintFailedAt = Date.now();
  }
  return token;
}

/** Dominio del reproductor (media-player/get-domain); '' si no responde. */
async function playerDomainOf(api, site, opts, timeoutMs, config) {
  const state = authState(config);
  if (state.playerDomain) return state.playerDomain;
  const token = await ensureToken(api, site, opts, Math.min(4000, timeoutMs), config);
  const res = await fetchText(`${api}/wefeed-h5api-bff/media-player/get-domain`, {
    headers: bffHeaders(api, site, token ? { Authorization: `Bearer ${token}` } : {}),
    timeoutMs,
    fetchImpl: opts.fetchImpl,
  }).catch(() => null);
  if (!res) return '';
  try {
    const data = JSON.parse(res.text)?.data;
    const raw = typeof data === 'string' ? data : (data?.domain || data?.url || data?.host || '');
    const url = raw ? (publicUrl(String(raw)) || publicUrl(`https://${String(raw).replace(/^\/+/, '')}`)) : null;
    if (url && url.protocol === 'https:') {
      state.playerDomain = url.origin;
      return state.playerDomain;
    }
  } catch { /* sin dominio: se reproduce contra el API */ }
  return '';
}

/** POST JSON con Bearer; reintenta una vez mintiendo token nuevo en401/403. */
async function postBff(url, payload, api, site, opts, timeoutMs, config) {
  let token = await ensureToken(api, site, opts, Math.min(4000, timeoutMs), config);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await postJson(url, payload, {
      headers: bffHeaders(api, site, token ? { Authorization: `Bearer ${token}` } : {}),
      timeoutMs,
      fetchImpl: opts.fetchImpl,
    });
    if (response !== null) return response;
    resetMovieBoxAuth(config);
    token = await ensureToken(api, site, opts, Math.min(4000, timeoutMs), config);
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
  for (const rawItem of items || []) {
    const item = rawItem?.subject && typeof rawItem.subject === 'object' ? rawItem.subject : rawItem;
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
  if (!best || bestScore < 15) return null;
  return best;
}

// El H5 puede responder con un clip de aviso en vez del medio. No se filtra
// por duración o tamaño solos: un MP4 breve legítimo debe seguir disponible.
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
  const duration = Number(entry.duration);
  const size = Number(entry.size);
  return duration === 23 && size === 824720;
}

function normalizeEntry(entry) {
  if (!entry || typeof entry.url !== 'string' || !/^https?:\/\//i.test(entry.url.trim())) return null;
  if (entry.vipLocked || isMovieBoxNotice(entry)) return null;
  // El formato declarado cuenta: hay másteres HLS sin extensión en la URL.
  const media = mediaFormat(entry.url, entry.format);
  if (!media || !/^(?:MP4|HLS)$/.test(media.format)) return null;
  const resolution = Number.parseInt(entry.resolutions ?? entry.resolution, 10);
  return {
    url: media.url,
    resolution: Number.isFinite(resolution) ? resolution : 0,
    size: Number(entry.size) || 0,
    id: entry.id != null ? String(entry.id) : '',
    format: String(entry.format || media.format || '').toUpperCase(),
  };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parser común para IDs propios y URLs de un adaptador H5. Devuelve
 * { detailPath, parsed, kind, ... }; parsed conserva IMDb y se/ep para la
 * búsqueda por título. Una URL de otro host nunca se interpreta como slug.
 */
export function parseMovieBoxSiteTarget(rawId, type, config = DEFAULT_SITE_CONFIG) {
  const kind = type === 'series' ? 'series' : 'movie';
  const original = String(rawId ?? '').trim();
  if (!original || !config?.host) return null;
  let value = original;
  let season;
  let episode;

  // En aliases, tt…/tmdb…:S:E es la forma habitual de Stremio. En URLs se
  // leen season/episode de la query (o s/e), sin confundir el slug.
  if (!/^https?:\/\//i.test(value)) {
    const ep = value.match(/^(.*):(\d{1,4}):(\d{1,4})$/);
    if (ep) {
      value = ep[1];
      season = Number(ep[2]);
      episode = Number(ep[3]);
    }
  }

  let prefixed = false;
  if (config.prefix) {
    const own = new RegExp(`^${escapeRegExp(config.prefix)}:`, 'i');
    if (own.test(value)) {
      value = value.slice(value.match(own)[0].length);
      prefixed = true;
    }
  }

  const looksLikeUrl = /^(?:https?:\/\/|www\.)/i.test(value)
    || (!prefixed && String(value).toLowerCase().includes(String(config.host).toLowerCase()));
  if (looksLikeUrl) {
    let url;
    try { url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); } catch { return null; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== String(config.host).toLowerCase().replace(/^www\./, '')) return null;
    const match = (url.pathname || '').match(config.urlPath);
    if (!match) return null;
    let detailPath;
    try { detailPath = decodeURIComponent(match[1]); } catch { return null; }
    if (!detailPath) return null;
    const querySeason = url.searchParams.get('season') ?? url.searchParams.get('s');
    const queryEpisode = url.searchParams.get('episode') ?? url.searchParams.get('e');
    if (querySeason !== null && queryEpisode !== null) {
      season = Number(querySeason);
      episode = Number(queryEpisode);
    }
    return {
      kind,
      detailPath,
      parsed: { kind, season, episode },
      season,
      episode,
      url: original,
      prefixed: true,
    };
  }
  if (/^https?:\/\//i.test(original)) return null;

  // Alias opcionales movie:/tv:/series:/show: tras el prefijo propio.
  const alias = value.match(/^(movie|tv|series|show):([\s\S]*)$/i);
  if (alias) {
    const aliasKind = /^(?:tv|series|show)$/i.test(alias[1]) ? 'series' : 'movie';
    if (aliasKind !== kind) return null;
    value = alias[2];
  }

  let parsed = parseGenericId(value, kind);
  // MovieBox no convierte IDs TMDb sin título: el contrato histórico admite
  // IMDb (Cinemeta) o una URL/slug propio con detailPath. No abrimos esa vía
  // accidentalmente al refactorizar el parser.
  if (parsed && !parsed.imdbId) return null;
  if (parsed) {
    return {
      kind,
      detailPath: '',
      parsed: {
        ...parsed,
        kind,
        season: season ?? parsed.season,
        episode: episode ?? parsed.episode,
      },
      season: season ?? parsed.season,
      episode: episode ?? parsed.episode,
      prefixed,
    };
  }

  // Un slug propio sólo se acepta con su prefijo; un slug suelto pertenece al
  // primario GnulaHD y no debe capturar accidentalmente a otro proveedor.
  if (prefixed && value && !/[\s:]/.test(value) && !/^\d+$/.test(value)) {
    return { kind, detailPath: value, parsed: { kind, season, episode }, season, episode, prefixed: true };
  }
  return null;
}

/** Fábrica de adaptadores: comparte el motor, no el registro ni la identidad. */
export function createMovieBoxSiteAdapter(config) {
  return {
    config,
    parseTarget(rawId, type) { return parseMovieBoxSiteTarget(rawId, type, config); },
    resolve(type, rawId, opts = {}) {
      return resolveMovieBox(type, rawId, { ...opts, movieBoxConfig: config });
    },
    resetAuth() { resetMovieBoxAuth(config); },
    enabled(opts = {}) { return movieBoxEnabled({ ...opts, movieBoxConfig: config }); },
  };
}

async function metadataFor(parsed, kind, opts) {
  try {
    if (parsed?.imdbId) {
      const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
      return meta?.name ? { title: meta.name, year: yearOf(meta.year) } : null;
    }
  } catch { /* metadatos no disponibles: no se adivina el título */ }
  return null;
}

/**
 * Resuelve streams del motor H5. MovieBox admite IMDb y URLs /movies/…;
 * cada adaptador define sus propias URLs y prefijos mediante createMovieBoxSiteAdapter.
 * Si la API sólo publica wrappers, descargas o el clip de aviso, devuelve [].
 */
export async function resolveMovieBox(type, rawId, opts = {}) {
  const config = opts.movieBoxConfig || DEFAULT_SITE_CONFIG;
  if (!movieBoxEnabled(opts)) return [];
  const api = configBase(config, 'api', opts);
  const site = configBase(config, 'site', opts);

  const budgetMs = Math.min(opts.providerBudgetMs || DEFAULT_BUDGET_MS, DEFAULT_BUDGET_MS);
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const slice = (cap) => Math.max(800, Math.min(cap, left()));

  const target = parseMovieBoxSiteTarget(rawId, type, config);
  if (!target) return [];
  const parsed = target.parsed || { kind: target.kind };
  const kind = type === 'series' ? 'series' : 'movie';

  let detailPath = target.detailPath || '';
  let subjectTitle = '';
  let subjectYear = 0;
  let subjectId = '';

  if (!detailPath) {
    if (!parsed?.imdbId) return [];
    const meta = await metadataFor(parsed, kind, opts);
    if (!meta?.title) return [];
    subjectTitle = meta.title;
    subjectYear = meta.year;

    const searchPayload = { keyword: subjectTitle, page: 1, perPage: 0, subjectType: 0 };
    let search = await postBff(
      `${api}/wefeed-h5api-bff/subject/search`,
      searchPayload,
      api, site, opts, slice(5000), config
    );
    let items = search && (Array.isArray(search.data?.items) ? search.data.items
      : Array.isArray(search.data?.list) ? search.data.list : null);
    // Un código de error del BFF (200 con code!=0) suele ser el JWT caducado:
    // se acuña uno nuevo y se reintenta la búsqueda una vez.
    if ((!items || !items.length) && search && search.code != null
      && ![0, 200].includes(Number(search.code))) {
      resetMovieBoxAuth(config);
      search = await postBff(
        `${api}/wefeed-h5api-bff/subject/search`,
        searchPayload,
        api, site, opts, slice(5000), config
      );
      items = search && (Array.isArray(search.data?.items) ? search.data.items
        : Array.isArray(search.data?.list) ? search.data.list : null);
    }
    if (!items || !items.length) {
      if (opts.trace) opts.trace.push(`${config.id}:0 streams sin resultados de búsqueda`);
      return [];
    }
    const picked = pickItem(items, kind, subjectYear, subjectTitle);
    if (!picked) {
      if (opts.trace) {
        const types = items.slice(0, 6).map((rawItem) => {
          const subj = rawItem?.subject && typeof rawItem.subject === 'object' ? rawItem.subject : rawItem;
          return subj?.subjectType ?? '-';
        }).join(',');
        opts.trace.push(`${config.id}:0 streams sin ítem que coincida (${items.length} ítems, tipos ${types})`);
      }
      return [];
    }
    detailPath = String(picked.detailPath || '');
    subjectId = String(picked.subjectId || picked.id || '');
    subjectTitle = picked.title || subjectTitle;
    if (!detailPath) return [];
  }

  // subjectId puede faltar en la búsqueda: se pide el detalle una vez.
  if (!subjectId) {
    // El detalle usa el JWT ya acuñado si lo hay (sin forzar un alta nueva).
    const cachedToken = authState(config).token;
    const detail = await fetchText(`${api}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`, {
      headers: bffHeaders(api, site, cachedToken ? { Authorization: `Bearer ${cachedToken}` } : {}),
      timeoutMs: slice(4000),
      fetchImpl: opts.fetchImpl,
      trace: opts.trace,
    });
    let subject = null;
    if (detail) {
      try { subject = JSON.parse(detail.text)?.data?.subject || null; } catch { subject = null; }
    }
    if (!subject || !subject.subjectId) {
      if (opts.trace) opts.trace.push(`${config.id}:0 streams sin detalle del subject`);
      return [];
    }
    subjectId = String(subject.subjectId);
    subjectTitle = subject.title || subjectTitle;
    const detailType = Number(subject.subjectType);
    if (detailType && ((kind === 'series' && detailType !== 2) || (kind === 'movie' && detailType !== 1))) {
      if (opts.trace) opts.trace.push(`${config.id}:0 streams tipo de subject distinto`);
      return [];
    }
  }

  const isTv = kind === 'series';
  const season = isTv ? Math.max(Number(parsed?.season) || 1, 1) : 0;
  const episode = isTv ? Math.max(Number(parsed?.episode) || 1, 1) : 0;
  const playBase = (await playerDomainOf(api, site, opts, slice(4000), config)) || api;
  const bearer = await ensureToken(api, site, opts, slice(4000), config);
  const authHeaders = bearer ? { Authorization: `Bearer ${bearer}` } : {};
  const playReferer = typeof config.playReferer === 'function'
    ? config.playReferer({ site, api, detailPath, subjectId, kind, season, episode })
    : `${playBase}/spa/videoPlayPage/movies/${detailPath}?id=${encodeURIComponent(subjectId)}&type=/movie/detail&detailSe=${season}&detailEp=${episode}&lang=en`;
  const cdnReferer = typeof config.cdnReferer === 'function'
    ? config.cdnReferer({ site, api, detailPath })
    : `${site}/`;
  const query = `subjectId=${encodeURIComponent(subjectId)}&se=${season}&ep=${episode}&detailPath=${encodeURIComponent(detailPath)}`;

  // 1) /subject/play (puede estar limitado o devolver sólo el aviso). El
  // origen de la petición es el dominio del reproductor, como en su web.
  let entries = [];
  let playInfo = '';
  // Los adaptadores de sitio se identifican por su Origin propio; el motor
  // por defecto juega en el dominio del reproductor con el suyo.
  const playOrigin = typeof config.playReferer === 'function' ? site : playBase;
  const play = await fetchText(`${playBase}/wefeed-h5api-bff/subject/play?${query}`, {
    headers: bffHeaders(api, site, { ...authHeaders, Referer: playReferer, Origin: playOrigin }),
    timeoutMs: slice(6000),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (play) {
    try {
      const parsed = JSON.parse(play.text);
      const data = parsed?.data;
      const lists = [data?.streams, data?.hls].filter(Array.isArray);
      const rawEntries = lists.flat();
      entries = lists.flatMap((list) => list).map(normalizeEntry).filter(Boolean);
      if (!entries.length) {
        let playHost = playBase;
        try { playHost = new URL(playBase).hostname; } catch { /* base opaca */ }
        playInfo = `base=${playHost} code=${parsed?.code ?? '-'} streams=${Array.isArray(data?.streams) ? data.streams.length : 0}`
          + ` hls=${Array.isArray(data?.hls) ? data.hls.length : 0}`
          + ` aviso=${rawEntries.filter((e) => isMovieBoxNotice(e)).length}`
          + ` bloqueadas=${rawEntries.filter((e) => e?.vipLocked).length} token=${bearer ? 1 : 0}`;
      }
    } catch { entries = []; }
  }

  // 2) Fallback: /subject/download por el proxy del sitio.
  let downloadInfo = '';
  if (!entries.length && left() > 1200) {
    const downloadBase = typeof config.downloadBase === 'function'
      ? config.downloadBase({ site, api, detailPath })
      : config.downloadBase || site;
    const downloadOrigin = String(downloadBase).replace(/\/+$/, '');
    const download = await fetchText(`${downloadOrigin}/wefeed-h5api-bff/subject/download?${query}`, {
      headers: bffHeaders(api, site, { ...authHeaders, Referer: playReferer, Origin: downloadOrigin }),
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
          if (!entries.length) downloadInfo = `descargables=${list.length}`;
        }
      } catch { entries = []; }
    }
  }

  if (!entries.length && Array.isArray(opts.trace)) {
    opts.trace.push(`${config.id}: play ${playInfo || 'sin respuesta'}; download ${downloadInfo || 'no intentada'}`);
  }

  // Subtítulos del primer medio con id (endpoint propio del BFF).
  let subtitles = [];
  const captionEntry = entries.find((entry) => entry.id);
  if (captionEntry && left() > 1200) {
    const caption = await fetchText(`${api}/wefeed-h5api-bff/subject/caption?format=${encodeURIComponent(captionEntry.format || 'MP4')}&id=${encodeURIComponent(captionEntry.id)}&subjectId=${encodeURIComponent(subjectId)}&detailPath=${encodeURIComponent(detailPath)}`, {
      headers: bffHeaders(api, site, authHeaders),
      timeoutMs: slice(4000),
      fetchImpl: opts.fetchImpl,
    }).catch(() => null);
    if (caption) {
      try {
        const inner = JSON.parse(caption.text)?.data;
        const list = Array.isArray(inner) ? inner : inner?.captions;
        if (Array.isArray(list)) {
          subtitles = subtitleList(list.map((c) => ({
            url: c?.url,
            language: c?.language || c?.lang || '',
            label: c?.name || c?.language || c?.lang || '',
          })), config.id || 'moviebox', site);
        }
      } catch { subtitles = []; }
    }
  }

  const seen = new Set();
  const streams = [];
  for (const entry of entries.sort((a, b) => b.resolution - a.resolution)) {
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    const label = heightLabel(entry.resolution) || mediaFormat(entry.url)?.format || entry.format || '';
    const stream = {
      name: streamDisplayName([config.label || 'MovieBox', label]),
      title: streamDisplayName([cleanText(subjectTitle, 80), label]),
      url: entry.url,
      behaviorHints: {
        bingeGroup: config.bingeGroup || config.id || 'moviebox',
        videoSize: entry.size || undefined,
        filename: `${cleanText(subjectTitle, 60)}${label ? ` ${label}` : ''}.mp4`,
        proxyHeaders: { request: { Referer: cdnReferer, 'User-Agent': UA } },
      },
    };
    if (subtitles.length) stream.subtitles = subtitles;
    streams.push(stream);
    if (streams.length >= MAX_STREAMS) break;
  }

  if (opts.trace) {
    opts.trace.push(streams.length
      ? `${config.id}: ${streams.length} streams`
      : `${config.id}:0 streams sin enlaces jugables`);
  }
  return streams;
}
