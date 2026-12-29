// VidFast (vidfast.vc): agregador en inglés por IMDb/TMDb con HLS directo.
// Flujo (el mismo que el reproductor público, documentado en
// docs.vidfast.vc/openapi.json y en extractores públicos):
//   1. GET {base}/{movie|tv}/{imdb|tmdb}[/s/e] → la página trae el token
//      cifrado («en») del título.
//   2. El worker público de descifrado (VIDFAST_WORKER_URL, sobreescribible)
//      da la configuración de rutas ({static_path, server_path, stream_path}
//      y cabeceras) y genera el payload sellado con el token.
//   3. POST {base}/{static}/{server}/{payload} → lista de servidores cifrada;
//      el worker la descifra ({name, data} por servidor).
//   4. POST {base}/{static}/{stream}/{serverId} → fuente cifrada; el worker
//      la descifra ({url, tracks}) y de ahí sale el máster HLS/MP4 directo.
// Sin máster utilizable se devuelve []: nunca se entrega la página embed.
// Opt-in (CONDITIONAL_PROVIDERS): el worker es de terceros y algunos
// endpoints del sitio responden 404 a IPs de centro de datos; el doctor de
// CI decide si pasa a la lista por defecto.
import {
  cappedTimeoutMs, knownHeightLabel, leftMs, mediaFormat, providerDeadlineAt,
  publicUrl, streamDisplayName, streamOf, subtitleList,
} from './provider-common.js';
import { guardedFetch, USER_AGENT } from './http.js';
import { parsePrefixedId } from './genericids.js';

export const VIDFAST_BASE = 'https://vidfast.vc';
const DEFAULT_WORKER = 'https://vidfast.yogeshkumarjamre1.workers.dev';
const UA = USER_AGENT;
const MAX_SERVERS = 4;

export function vidfastBase(opts = {}) {
  return String(opts.vidfastBase || process.env.VIDFAST_BASE || VIDFAST_BASE).replace(/\/+$/, '');
}

export function vidfastWorkerUrl(opts = {}) {
  return String(opts.vidfastWorkerUrl || process.env.VIDFAST_WORKER_URL || DEFAULT_WORKER).replace(/\/+$/, '');
}

/** ID genérico o propio («vidfast:550», «tmdb:550», tt…) → parseo común. */
export function parseVidfastId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'vidfast');
}

/** Token «en» de la página del título (JSON escapado o plano). Exportado para tests. */
export function extractVidfastToken(html) {
  const text = String(html || '');
  const escaped = text.match(/\\"en\\":\\"([^"]+)\\"/)?.[1];
  if (escaped) return escaped;
  return text.match(/"en"\s*:\s*"([^"]+)"/)?.[1] || '';
}

/** Ruta de la página del título: prefiere IMDb (la que usa el reproductor). */
export function vidfastPagePath(generic) {
  const id = generic?.imdbId || generic?.tmdbId || '';
  if (!id) return '';
  return generic.kind === 'series'
    ? `/tv/${id}/${generic.season ?? 1}/${generic.episode ?? 1}`
    : `/movie/${id}`;
}

async function request(url, { method = 'GET', body, headers = {}, opts, deadlineAt, asJson = false }) {
  const timeoutMs = cappedTimeoutMs(opts.vidfastTimeoutMs || 7000, deadlineAt);
  if (timeoutMs <= 0) return null;
  const res = await guardedFetch(url, {
    method,
    body,
    headers: { 'User-Agent': UA, ...headers },
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
    signal: opts.signal,
    deadlineAt,
  }).catch(() => null);
  if (!res?.ok) {
    if (Array.isArray(opts.trace)) opts.trace.push(`vidfast ${res?.status || 'sin respuesta'} ${url}`);
    return null;
  }
  return asJson ? (res.json ?? null) : (res.text || '');
}

function postJson(url, payload, headers, ctx) {
  return request(url, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: { 'Content-Type': 'application/json', ...headers },
    asJson: true,
    ...ctx,
  });
}

// POST sin cuerpo ni Content-Type: así llama el reproductor a los
// endpoints del sitio (un `{}` con tipo JSON los hace responder 404).
function postEmpty(url, headers, ctx) {
  return request(url, { method: 'POST', headers, ...ctx });
}

/** Cabeceras de la route-config, saneadas para reenviarlas al sitio. */
export function vidfastRouteHeaders(cfg) {
  const out = {};
  const source = cfg?.headers && typeof cfg.headers === 'object' ? cfg.headers : {};
  for (const [name, value] of Object.entries(source)) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || /^(?:host|content-length|cookie)$/i.test(name)) continue;
    const text = String(value ?? '').trim().slice(0, 400);
    if (text) out[name] = text;
  }
  return out;
}

function routesOf(cfg) {
  const data = cfg?.data && typeof cfg.data === 'object' ? cfg.data : cfg;
  const staticPath = String(data?.static_path || '').replace(/^\/+|\/+$/g, '');
  const serverPath = String(data?.server_path || '').replace(/^\/+|\/+$/g, '');
  const streamPath = String(data?.stream_path || '').replace(/^\/+|\/+$/g, '');
  return staticPath && serverPath && streamPath ? { staticPath, serverPath, streamPath } : null;
}

/** Lista de servidores utilizables de una respuesta descifrada. */
export function vidfastServers(decrypted) {
  const data = decrypted?.data ?? decrypted;
  const list = Array.isArray(data) ? data : (Array.isArray(data?.servers) ? data.servers : []);
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.data || item.id || item.token || item.serverId || '').trim().replace(/^\/+|\/+$/g, '');
    if (!id) continue;
    out.push({ name: String(item.name || item.label || 'Server').trim() || 'Server', id });
    if (out.length >= MAX_SERVERS) break;
  }
  return out;
}

async function decrypt(encrypted, worker, headers, ctx) {
  if (typeof encrypted !== 'string' || !encrypted.trim()) return null;
  // Una respuesta ya plana (JSON con url/data) no necesita el worker.
  try {
    const parsed = JSON.parse(encrypted);
    if (parsed && typeof parsed === 'object' && ('url' in parsed || 'data' in parsed || Array.isArray(parsed.servers))) return parsed;
  } catch { /* cifrado opaco: al worker */ }
  return postJson(`${worker}/decrypt`, { response: encrypted }, headers, ctx);
}

export async function resolveVidfast(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 15000);
  const generic = parseVidfastId(rawId, type);
  if (!generic || generic.slug) return [];
  const pagePath = vidfastPagePath(generic);
  if (!pagePath || leftMs(deadlineAt) <= 0) return [];
  const base = vidfastBase(opts);
  const worker = vidfastWorkerUrl(opts);
  const ctx = { opts, deadlineAt };

  const [html, cfg] = await Promise.all([
    request(`${base}${pagePath}`, {
      headers: { Referer: `${base}/`, Accept: 'text/html,*/*' },
      ...ctx,
    }),
    postJson(`${worker}/route-config`, {}, {}, ctx).catch(() => null),
  ]);
  const token = extractVidfastToken(html);
  let routes = routesOf(cfg);
  let routeCfg = cfg;
  if (!routes) {
    // El worker también sirve la configuración por GET (la vía del extractor
    // público de referencia); se intenta cuando el POST no la trae, y sus
    // cabeceras pasan a ser las del sitio.
    const text = await request(`${worker}/route-config`, { headers: {}, ...ctx }).catch(() => null);
    if (typeof text === 'string' && text.trim()) {
      try {
        const parsed = JSON.parse(text);
        routes = routesOf(parsed);
        if (routes) routeCfg = parsed;
      } catch { routes = null; }
    }
  }
  if (!token || !routes || leftMs(deadlineAt) <= 0) return [];
  const routeHeaders = vidfastRouteHeaders(routeCfg);

  const generated = await postJson(`${worker}/generate`, { siteData: token }, {}, ctx).catch(() => null);
  const payload = String(generated?.payload || generated?.data?.payload || generated?.token || '').trim().replace(/^\/+|\/+$/g, '');
  if (!payload || leftMs(deadlineAt) <= 0) return [];

  const encryptedServers = await postEmpty(`${base}/${routes.staticPath}/${routes.serverPath}/${payload}`, routeHeaders, ctx);
  const clearServers = await decrypt(encryptedServers, worker, {}, ctx).catch(() => null);
  const servers = vidfastServers(clearServers);
  if (!servers.length || leftMs(deadlineAt) <= 0) return [];

  const streams = await Promise.all(servers.map(async (server) => {
    try {
      const encrypted = await postEmpty(`${base}/${routes.staticPath}/${routes.streamPath}/${server.id}`, routeHeaders, ctx);
      const clear = await decrypt(encrypted, worker, {}, ctx).catch(() => null);
      const data = clear?.data && typeof clear.data === 'object' ? clear.data : clear;
      const url = publicUrl(String(data?.url || ''));
      if (!url) return null;
      const format = mediaFormat(url.href, data?.type || data?.format)?.format || '';
      if (format !== 'HLS' && format !== 'MP4') return null;
      const quality = knownHeightLabel(data?.quality) || knownHeightLabel(data?.height) || '';
      const tracks = (Array.isArray(data?.tracks) ? data.tracks : [])
        .filter((track) => !track?.kind || /caption|subtitle/i.test(String(track.kind)));
      const stream = streamOf({
        site: 'vidfast', url: url.href, format, quality, provider: server.name,
        kind: generic.kind, season: generic.season, episode: generic.episode,
        headers: { Referer: `${base}/`, Origin: base },
        subtitles: subtitleList(tracks, 'vidfast', base),
      });
      stream.name = streamDisplayName(['VidFast', server.name, format, quality]);
      return stream;
    } catch {
      return null;
    }
  }));
  return streams.filter(Boolean);
}
