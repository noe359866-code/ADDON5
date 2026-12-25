// Cinejoy (cinejoy.pk) — extractor directo HLS vía la puerta `api.wing.st`:
// el propio reproductor sella cada petición con crush.wasm (ECIES mínimo:
// clave efímera de 44 bytes, cabecera de 98) y descifra la respuesta con
// AES-GCM (AAD «lumen-gate-v2»), que trae la playlist .m3u8 y los subtítulos
// del servidor elegido (4K primero, luego Nebula, luego el resto). Los
// .mkv crudos de algunos servidores no son HLS reproducible: solo .m3u8.
//
// Si la puerta no responde o ningún servidor da playlist válida, no se
// entrega nada: el resolver descarta cualquier externalUrl (embeds
// prohibidos). Los IDs IMDb pasan por Cinemeta para obtener el TMDb.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';
import { streamOf, mediaFormat, streamDisplayName } from './provider-common.js';

const SITE_RE = /^https?:\/\/(?:www\.)?cinejoy\.pk\/(?:watch\/)?(movie|tv|series)\/(\d{1,10})(?:-[^/?#]*)?(?:\/(\d{1,4})(?:\/(\d{1,4}))?)?(?:[/?#]|$)/i;
// Mismo UA con el que el reproductor habla con la puerta wing.
const WING_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const PLAYLIST_RE = /^https?:\/\/[^\s]+\.m3u8\/?(?:[?#].*)?$/i;

export function cinejoyBase(opts = {}) {
  return String(opts.cinejoyBase || process.env.CINEJOY_BASE || 'https://cinejoy.pk').replace(/\/+$/, '');
}

function wingApiBase(opts = {}) {
  return String(opts.cinejoyApiBase || process.env.CINEJOY_API_BASE || 'https://api.wing.st').replace(/\/+$/, '');
}

/** URL de Cinejoy (ficha o watch) → { tmdbId, kind, season, episode }. */
export function parseCinejoyUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const params = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?')) : '');
  const posInt = (value) => {
    if (value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'movie' ? 'movie' : 'series',
    season: match[3] ? Number(match[3]) : posInt(params.get('s') ?? params.get('season')),
    episode: match[4] ? Number(match[4]) : posInt(params.get('e') ?? params.get('episode')),
  };
}

export function cinejoyUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/watch/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/watch/movie/${tmdbId}`;
}

// ——— Transporte acotado (binario: el WASM y la respuesta cifrada) ———

async function readBytesCapped(res, cap) {
  if (typeof res?.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > cap ? buf.subarray(0, cap) : buf;
  }
  if (typeof res?.text === 'function') return Buffer.from(await res.text()).subarray(0, cap);
  return Buffer.alloc(0);
}

async function fetchWing(url, { method = 'GET', body = undefined, headers = {}, timeoutMs = 5000, fetchImpl, trace, capBytes = 1048576 } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await doFetch(String(url), { method, body, signal: controller.signal, headers });
    if (!res || typeof res.status !== 'number') return null;
    const bytes = await readBytesCapped(res, capBytes);
    return { status: res.status, ok: res.status >= 200 && res.status < 300, bytes };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ——— crush.wasm: sellado de peticiones y apertura de respuestas ———

let cachedWasm = null;

async function loadWasm(opts, apiBase, base) {
  if (opts.cinejoyWasm && typeof opts.cinejoyWasm === 'object') return opts.cinejoyWasm;
  if (!cachedWasm) {
    cachedWasm = (async () => {
      const timeoutMs = opts.cinejoyTimeoutMs || 5000;
      const got = await fetchWing(`${apiBase}/crush.wasm`, {
        headers: { 'User-Agent': WING_UA, Referer: `${base}/` },
        timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace, capBytes: 4 * 1048576,
      });
      if (!got?.ok) throw new Error(`crush.wasm HTTP ${got?.status ?? 'sin respuesta'}`);
      const { instance } = await WebAssembly.instantiate(got.bytes, {});
      const exports = instance.exports;
      if (typeof exports.alloc !== 'function' || typeof exports.dealloc !== 'function'
        || typeof exports.seal_request !== 'function' || !exports.memory) {
        throw new Error('crush.wasm sin la ABI esperada');
      }
      return exports;
    })().catch((error) => { cachedWasm = null; throw error; });
  }
  return cachedWasm;
}

async function sealCinejoyRequest(payload, wasm) {
  const inputBytes = new TextEncoder().encode(JSON.stringify(payload));
  const keyMaterial = new Uint8Array(44);
  globalThis.crypto.getRandomValues(keyMaterial);
  const inputPtr = wasm.alloc(inputBytes.length);
  const keyPtr = wasm.alloc(keyMaterial.length);
  const outputCapacity = inputBytes.length + 512;
  const outputPtr = wasm.alloc(outputCapacity);
  try {
    new Uint8Array(wasm.memory.buffer).set(inputBytes, inputPtr);
    new Uint8Array(wasm.memory.buffer).set(keyMaterial, keyPtr);
    const sealedLength = wasm.seal_request(
      inputPtr, inputBytes.length, keyPtr, keyMaterial.length, outputPtr, outputCapacity,
    );
    if (!Number.isInteger(sealedLength) || sealedLength < 98 || sealedLength > outputCapacity) {
      throw new Error('El sellado de la petición falló');
    }
    const sealed = new Uint8Array(wasm.memory.buffer).slice(outputPtr, outputPtr + sealedLength);
    return {
      responseKey: sealed.slice(0, 32),
      keyId: sealed[32],
      ephemeralPublic: sealed.slice(33, 98),
      body: sealed.slice(98),
    };
  } finally {
    wasm.dealloc(inputPtr, inputBytes.length);
    wasm.dealloc(keyPtr, keyMaterial.length);
    wasm.dealloc(outputPtr, outputCapacity);
  }
}

async function openCinejoyResponse(responseBytes, request) {
  if (!responseBytes || responseBytes.length < 28) throw new Error('Respuesta de la puerta demasiado corta');
  const additionalData = new Uint8Array([
    ...new TextEncoder().encode('lumen-gate-v2'),
    0, 2, request.keyId,
    ...request.ephemeralPublic,
  ]);
  const cryptoKey = await globalThis.crypto.subtle.importKey('raw', request.responseKey, 'AES-GCM', false, ['decrypt']);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: responseBytes.slice(0, 12), additionalData, tagLength: 128 },
    cryptoKey,
    responseBytes.slice(12),
  );
  const result = JSON.parse(new TextDecoder().decode(plaintext));
  if (!result || typeof result.status !== 'number' || !('data' in result)) {
    throw new Error('Formato de respuesta de la puerta inválido');
  }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`La puerta wing devolvió HTTP ${result.status}`);
  }
  return result.data;
}

// ——— Resolución por servidores ———

function sanitizeCinejoySubtitles(entry) {
  const captions = Array.isArray(entry?.captions) ? entry.captions : [];
  const entries = [];
  const seenUrls = new Set();
  const seenLanguages = new Set();
  for (const caption of captions) {
    if (!caption || typeof caption !== 'object') continue;
    const url = typeof caption.url === 'string' ? caption.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const type = String(caption.type || '').trim().toLowerCase();
    let path = '';
    try { path = new URL(url).pathname.toLowerCase(); } catch { continue; }
    if (type !== 'vtt' && !path.endsWith('.vtt')) continue;
    const language = String(caption.language || caption.id || '').slice(0, 16);
    const display = String(caption.id || caption.language || 'subtitle').slice(0, 80);
    if (seenUrls.has(url) || (language && seenLanguages.has(language))) continue;
    seenUrls.add(url);
    if (language) seenLanguages.add(language);
    const sub = { id: `cinejoy-${language || 'und'}-${entries.length + 1}`, url, lang: language || 'und' };
    if (display && display !== language) sub.label = display;
    entries.push(sub);
    if (entries.length >= 80) break;
  }
  return entries;
}

async function tryWingDirect(target, opts) {
  const apiBase = wingApiBase(opts);
  const base = cinejoyBase(opts);
  const timeoutMs = opts.cinejoyTimeoutMs || 5000;
  const headers = { 'User-Agent': WING_UA, Referer: `${base}/`, Origin: base };

  const serversGot = await fetchWing(`${apiBase}/servers`, {
    headers, timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
  });
  if (!serversGot?.ok) throw new Error(`wing /servers HTTP ${serversGot?.status ?? 'sin respuesta'}`);
  let payload;
  try { payload = JSON.parse(serversGot.bytes.toString('utf8')); } catch { payload = null; }
  const allServers = (Array.isArray(payload) ? payload : payload?.servers) || [];
  const servers = allServers.filter((s) => s && typeof s.name === 'string' && s.name && s.status === 'ok');
  if (!servers.length) throw new Error('wing sin servidores activos');
  // Orden del reproductor: primero los 4K, luego Nebula, luego el resto.
  const with4k = servers.filter((s) => s['4k'] === true);
  const nebula = servers.filter((s) => s.name === 'Nebula');
  const seenNames = new Set();
  const candidates = [];
  for (const server of [...with4k, ...nebula, ...servers]) {
    if (seenNames.has(server.name)) continue;
    seenNames.add(server.name);
    candidates.push(server);
  }

  const wasm = await loadWasm(opts, apiBase, base);
  const isMovie = target.kind === 'movie';
  const requestPath = isMovie ? 'movie' : 'series';
  const requestPayload = isMovie
    ? { tmdb: Number(target.tmdbId) }
    : { tmdb: Number(target.tmdbId), season: String(target.season ?? 1), episode: String(target.episode ?? 1) };

  let lastError = null;
  const startedAt = Date.now();
  const budgetMs = opts.cinejoyBudgetMs || 8000;
  for (const server of candidates) {
    if (Date.now() - startedAt > budgetMs) {
      lastError = new Error('Cinejoy wing: presupuesto agotado');
      break;
    }
    try {
      const sealed = await sealCinejoyRequest({ path: `/${server.name}/${requestPath}`, payload: requestPayload }, wasm);
      const got = await fetchWing(`${apiBase}/g`, {
        method: 'POST',
        body: sealed.body,
        headers: { ...headers, 'Content-Type': 'text/plain;charset=UTF-8' },
        timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace,
      });
      if (!got?.ok) throw new Error(`puerta wing HTTP ${got?.status ?? 'sin respuesta'}`);
      const data = await openCinejoyResponse(got.bytes, sealed);
      const entries = Array.isArray(data?.stream) ? data.stream : [];
      const entry = entries.find((e) => PLAYLIST_RE.test(String(e?.playlist || '').trim())) || entries[0];
      const playlistUrl = String(entry?.playlist || '').trim();
      if (!PLAYLIST_RE.test(playlistUrl)) continue;
      // Comprobación ligera previa (como el reproductor): un máster 404/410
      // se salta al siguiente servidor; el anfitrión estricto conocido debe
      // responder 2xx. La validación completa la hace la sonda de entrega.
      const strictHost = playlistUrl.includes('cheaptruckrepairs.cc');
      const check = await fetchWing(playlistUrl, {
        headers, timeoutMs: Math.min(timeoutMs, 3000), fetchImpl: opts.fetchImpl, trace: opts.trace, capBytes: 4096,
      });
      const status = check?.status ?? 0;
      if (status === 404 || status === 410 || (strictHost && (!check || status < 200 || status >= 300))) {
        lastError = new Error(`Cinejoy: ${server.name} devolvió HTTP ${status || 'sin respuesta'}`);
        continue;
      }
      const format = mediaFormat(playlistUrl)?.format || '';
      const stream = streamOf({
        site: 'cinejoy', url: playlistUrl, format, quality: '',
        provider: server.name, kind: target.kind, season: target.season, episode: target.episode,
        headers, subtitles: sanitizeCinejoySubtitles(entry),
      });
      stream.name = streamDisplayName(['Cinejoy', format]);
      if (Array.isArray(opts.trace)) opts.trace.push(`cinejoy wing: directo vía ${server.name}`);
      return stream;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Cinejoy wing sin resultado');
}

function externalStream(base, tmdbId, kind, season, episode) {
  const title = kind === 'series'
    ? `Serie · TMDb ${tmdbId} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : `Película · TMDb ${tmdbId}`;
  return [{
    name: 'Cinejoy',
    title,
    externalUrl: cinejoyUrl(base, tmdbId, kind, season, episode),
  }];
}

export async function resolveCinejoy(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseCinejoyUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'cinejoy');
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

  // Primero el directo (HLS de la puerta wing); si no sale, el externo.
  try {
    const direct = await tryWingDirect({ tmdbId, kind, season, episode }, opts);
    if (direct) return [direct];
  } catch (error) {
    if (Array.isArray(opts.trace)) opts.trace.push(`cinejoy wing: sin directo (${error?.message || error}); sin directo (embeds prohibidos)`);
  }
  return externalStream(cinejoyBase(opts), tmdbId, kind, season, episode);
}

