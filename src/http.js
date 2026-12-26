// Cliente HTTP mínimo sobre el fetch global, con User-Agent y referer propios.
import { AsyncLocalStorage } from 'node:async_hooks';

// Contexto implícito del proveedor en curso (lo fija el resolver al invocar
// cada extra, con su AbortController y deadline). Permite que cualquier
// fetcher — fetchGuarded, fetchText/postJson/postForm y los wrappers
// manuales de cada proveedor — cancele su trabajo en cuanto vence el
// presupuesto, sin que cada llamada tenga que pasar la señal a mano. Fuera
// del fan-out (primario, rutas web, pruebas directas) no hay contexto y el
// comportamiento es el de siempre.
export const providerRequestContext = new AsyncLocalStorage();

export function currentProviderSignal() {
  return providerRequestContext.getStore()?.signal || undefined;
}

// Puente entre una señal externa (la del resolver, la del timeout propio o
// la del llamante) y el AbortController de una petición: devuelve la función
// para retirar el listener y no dejar fugas. Nunca lanza.
function relayAbortSignal(signal, controller) {
  if (!signal || typeof signal.addEventListener !== 'function' || !controller) return () => {};
  if (signal.aborted) { controller.abort(); return () => {}; }
  const onAbort = () => { try { controller.abort(); } catch { /* ya abortado */ } };
  signal.addEventListener('abort', onAbort, { once: true });
  return () => { try { signal.removeEventListener?.('abort', onAbort); } catch { /* noop */ } };
}

export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

export function defaultHeaders() {
  return {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
  };
}

// Tope de tamaño de cuerpo de proveedor: estos sitios devuelven HTML/JSON de
// kilobytes, así que un cuerpo desbocado (origen comprometido, bucle de
// redirección a un binario…) no debe llegar a agotar la memoria del proceso.
// 8 MB es un margen holgado; al superarlo la lectura se cancela y se trata
// como «sin respuesta», igual que un HTTP no-2xx.
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

// ——— Guarda SSRF ———
//
// Las URLs que se fetchean vienen de sitios de terceros (páginas de
// proveedores, playlists, embeds): un origen comprometido —o simplemente
// hostil— puede apuntar a 169.254.169.254 (metadatos cloud), a localhost o
// a la red interna del contenedor, y una redirección 3xx puede llevar ahí
// un salto después de una URL inicial perfectamente pública. Defensa en
// dos capas:
//   1. `isPublicFetchUrl` rechaza literalmente hosts internos/de red
//      (loopback, privadas RFC1918, link-local, CGNAT, multicast, .local,
//      .internal, localhost, IPv6 únicas locales/de enlace, mapeadas v4).
//      Los literales extraños (0x7f000001, 2130706433…) llegan ya
//      normalizados a dotted-decimal por el parser WHATWG de URL.
//   2. `fetchGuarded` sigue las redirecciones a mano (redirect: 'manual')
//      y revalida CADA salto; si un salto apunta a un host bloqueado la
//      petición entera devuelve null, como un fallo de red.
// Limitación honesta: un nombre DNS público que resuelva a una IP privada
// (rebinding/DNS-rebinding) no se bloquea aquí sin fijar la resolución,
// lo que rompería proxies legítimos; el literal y la cadena de
// redirecciones —superficie real de los proveedores— quedan cerrados.

function ipv4Blocked(a, b) {
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127) // CGNAT 100.64/10
    || (a === 169 && b === 254) // link-local
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || a >= 224; // multicast y reservado
}

function dottedV4Blocked(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return true; // literal malformado: fuera
  return ipv4Blocked(octets[0], octets[1]);
}

/** ¿El hostname es interno/local/no enrutable y debe bloquearse el fetch? */
export function isBlockedHost(rawHost) {
  const host = String(rawHost || '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host === 'metadata' || host.endsWith('.localhost')
    || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true;
    const first = host.split(':')[0];
    const firstValue = first ? parseInt(first, 16) : 0;
    if (first && ((firstValue & 0xfe00) === 0xfc00 || (firstValue & 0xffc0) === 0xfe80)) return true;
    // ::ffff:a.b.c.d (y su forma normalizada ::ffff:xxxx:xxxx): la v4 embebida manda.
    if (host.startsWith('::ffff:')) {
      const rest = host.slice('::ffff:'.length);
      if (rest.includes('.')) return dottedV4Blocked(rest);
      const parts = rest.split(':').map((p) => parseInt(p || '0', 16));
      if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
        return ipv4Blocked((parts[0] >> 8) & 255, parts[0] & 255);
      }
      return true;
    }
    return false;
  }
  return dottedV4Blocked(host);
}

/** URL http(s) sin credenciales y con host público (ver guarda SSRF). */
export function isPublicFetchUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch { return false; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  return !isBlockedHost(url.hostname);
}

function locationOf(res) {
  try {
    if (typeof res?.headers?.get === 'function') return res.headers.get('location') || '';
    if (res?.headers && typeof res.headers === 'object') {
      for (const [key, value] of Object.entries(res.headers)) {
        if (key.toLowerCase() === 'location') return String(value || '');
      }
    }
  } catch { /* cabeceras opacas: sin salto */ }
  return '';
}

/**
 * fetch con redirecciones manuales validadas salto a salto (guarda SSRF).
 * Devuelve la respuesta final tal cual (mismo contrato que fetch), null si
 * la URL inicial o cualquier salto es no pública, y propaga los errores de
 * red (los llamantes ya los tratan). 301/302/303 pasan a GET sin cuerpo;
 * 307/308 conservan método y cuerpo, como manda HTTP.
 */
export async function fetchGuarded(url, init = {}, { fetchImpl = globalThis.fetch, maxRedirects = 5 } = {}) {
  if (typeof fetchImpl !== 'function') return null;
  // Se combinan las dos señales posibles: la del llamante (su timeout
  // propio, en los wrappers manuales) y la del contexto del resolver (el
  // presupuesto del proveedor). Basta que una aborte para cortar el fetch;
  // sin contexto del resolver no se toca la señal del llamante.
  const contextSignal = currentProviderSignal();
  let cleanupAbort = () => {};
  let effectiveInit = init;
  if (contextSignal && contextSignal !== init.signal) {
    const relayController = new AbortController();
    const cleanupCaller = relayAbortSignal(init.signal, relayController);
    const cleanupContext = relayAbortSignal(contextSignal, relayController);
    cleanupAbort = () => { cleanupCaller(); cleanupContext(); };
    effectiveInit = { ...init, signal: relayController.signal };
  }
  try {
    let current = String(url);
    let method = String(effectiveInit.method || 'GET').toUpperCase();
    let { body } = effectiveInit;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (!isPublicFetchUrl(current)) return null;
      const res = await fetchImpl(current, { ...effectiveInit, method, body, redirect: 'manual' });
      if (!res || typeof res.status !== 'number') return res ?? null;
      const location = locationOf(res);
      if (res.status < 300 || res.status >= 400 || !location) return res;
      if (hop === maxRedirects) return res;
      // Hay que consumir o cancelar el cuerpo del salto antes de seguirlo:
      // en fetch real libera la conexión en vez de dejarla colgada.
      try { await res.body?.cancel?.(); } catch { /* ya terminado */ }
      let next;
      try { next = new URL(location, current).href; } catch { return res; }
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        method = 'GET';
        body = undefined;
      }
      current = next;
    }
    return null;
  } finally {
    cleanupAbort();
  }
}

// Lee el cuerpo con tope: Buffer, o null si supera el máximo o la lectura
// falla. Acepta respuestas reales (stream web) y stubs mínimos { text() }
// que usan las pruebas.
export async function readBytesCapped(res, maxBytes = MAX_BODY_BYTES) {
  if (!res) return null;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, total);
    } catch {
      return null;
    } finally {
      try { reader.releaseLock(); } catch { /* ya liberado */ }
    }
  }
  if (typeof res.arrayBuffer === 'function') {
    // Respaldo para stubs sin stream: el cuerpo ya está en memoria, pero al
    // menos se aplica el mismo tope antes de entregarlo.
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  }
  if (typeof res.text === 'function') {
    const text = await res.text();
    if (typeof text !== 'string') return null;
    const buf = Buffer.from(text, 'utf8');
    return buf.length > maxBytes ? null : buf;
  }
  return null;
}

export async function readTextCapped(res, maxBytes = MAX_BODY_BYTES) {
  const buf = await readBytesCapped(res, maxBytes);
  return buf === null ? null : buf.toString('utf8');
}

// Como readBytesCapped pero truncando en vez de anular: se lee en streaming
// hasta el tope y se devuelve lo leído (recorte parcial). Sustituye al
// patrón «await res.text(), luego slice» de varios proveedores, que cargaba
// el cuerpo entero en memoria antes de recortarlo: un origen desbocado
// (cientos de MB) agotaba el proceso antes de llegar al slice. Con los
// stubs { text() } de las pruebas el cuerpo ya está en memoria y el
// recorte es el de siempre. Nunca lanza; sin cuerpo legible devuelve vacío.
export async function readBytesTruncated(res, maxBytes = MAX_BODY_BYTES) {
  if (!res) return Buffer.alloc(0);
  const cap = Math.max(0, Math.floor(Number(maxBytes) || 0));
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (total < cap) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        total += value.byteLength;
      }
    } catch { /* se entrega lo leído hasta aquí */ }
    try { await reader.cancel(); } catch { /* ya terminado */ }
    try { reader.releaseLock(); } catch { /* ya liberado */ }
    return Buffer.concat(chunks).subarray(0, cap);
  }
  if (typeof res.arrayBuffer === 'function') {
    try { return Buffer.from(await res.arrayBuffer()).subarray(0, cap); } catch { return Buffer.alloc(0); }
  }
  if (typeof res.text === 'function') {
    try { return Buffer.from(await res.text(), 'utf8').subarray(0, cap); } catch { return Buffer.alloc(0); }
  }
  return Buffer.alloc(0);
}

export async function readTextTruncated(res, maxBytes = MAX_BODY_BYTES) {
  return (await readBytesTruncated(res, maxBytes)).toString('utf8');
}

// Cookies de `Set-Cookie` de una respuesta, en crudo y normalizadas. Stubs
// de prueba sin cabeceras devuelven [].
function setCookieLinesOf(res) {
  const headers = res?.headers;
  try {
    if (typeof headers?.getSetCookie === 'function') {
      const lines = headers.getSetCookie();
      if (Array.isArray(lines) && lines.length) return lines.map((line) => String(line));
    }
  } catch { /* cae a la cabecera combinada */ }
  try {
    const combined = typeof headers?.get === 'function' ? headers.get('set-cookie') : '';
    return combined ? [String(combined)] : [];
  } catch {
    return [];
  }
}

/**
 * Transporte acotado común de los proveedores que necesitan la respuesta tal
 * cual (status, cabeceras, cookies o bytes cifrados) en vez del parseo de
 * fetchText/postJson. Concentra el patrón que cada proveedor copiaba a mano:
 * timeout propio acotado al deadline del resolver, señal del contexto (para
 * que el presupuesto aborte el fetch en vuelo), tope de cuerpo y nunca
 * lanzar. Devuelve null si no hay respuesta o falla la red.
 *
 * `{ status, ok, text, json, bytes, cookies, setCookies, url, headers }`
 *  - text/json: cuerpo como texto y su parseo (json: false lo omite).
 *  - bytes: solo con `binary: true` (WASM, respuestas cifradas).
 *  - cookies: `a=1; b=2` listo para la cabecera Cookie.
 */
export async function guardedFetch(url, {
  method = 'GET',
  body,
  headers = {},
  timeoutMs = 3000,
  capBytes = MAX_BODY_BYTES,
  fetchImpl = globalThis.fetch,
  trace,
  signal,
  deadlineAt,
  binary = false,
  json = true,
} = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  let budget = Math.max(1, Number(timeoutMs) || 1);
  if (Number.isFinite(deadlineAt)) budget = Math.min(budget, deadlineAt - Date.now());
  // Sin margen restante no se lanza la petición: gastaría un fetch que el
  // presupuesto del proveedor va a abortar de todos modos.
  if (!(budget > 0)) return null;
  const controller = new AbortController();
  const cleanupAbort = relayAbortSignal(signal || currentProviderSignal(), controller);
  const timer = setTimeout(() => controller.abort(), budget);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const init = { method, headers, signal: controller.signal };
    if (body !== undefined) init.body = body;
    const res = await fetchGuarded(String(url), init, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    const raw = binary ? await readBytesTruncated(res, capBytes) : await readTextTruncated(res, capBytes);
    const text = binary ? '' : String(raw);
    let payload = null;
    if (!binary && json && text) {
      try { payload = JSON.parse(text); } catch { payload = null; }
    }
    const setCookies = setCookieLinesOf(res);
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      text,
      json: payload,
      ...(binary ? { bytes: raw } : {}),
      setCookies,
      cookies: setCookies.map((line) => line.split(';')[0].trim()).filter(Boolean).join('; '),
      url: String(res.url || url),
      headers: res.headers,
    };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    cleanupAbort();
    clearTimeout(timer);
  }
}

// Devuelve { text, status, url, headers } o null. Nunca lanza.
export async function fetchText(url, opts = {}) {
  const {
    referer,
    headers = {},
    timeoutMs = 12000,
    fetchImpl = globalThis.fetch,
    signal,
  } = opts;
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const cleanupAbort = relayAbortSignal(signal || currentProviderSignal(), controller);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchGuarded(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { ...defaultHeaders(), ...(referer ? { Referer: referer } : {}), ...headers },
    }, { fetchImpl });
    if (!res || res.status < 200 || res.status >= 300) {
      if (opts.trace) opts.trace.push(`fetch ${res ? res.status : 'sin respuesta'} ${url}`);
      return null;
    }
    const text = await readTextCapped(res);
    if (text === null) {
      if (opts.trace) opts.trace.push(`fetch cuerpo demasiado grande ${url}`);
      return null;
    }
    return { text, status: res.status, url: res.url || url, headers: res.headers };
  } catch (err) {
    if (opts.trace) opts.trace.push(`fetch error ${url} ${String(err && err.message ? err.message : err)}`);
    return null;
  } finally {
    cleanupAbort();
    clearTimeout(timer);
  }
}

// POST application/json, devuelve el objeto parseado o null.
export async function postJson(url, body, {
  referer,
  headers = {},
  timeoutMs = 12000,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const cleanupAbort = relayAbortSignal(signal || currentProviderSignal(), controller);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchGuarded(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        ...defaultHeaders(),
        'Content-Type': 'application/json',
        ...(referer ? { Referer: referer } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    }, { fetchImpl });
    if (!res || res.status < 200 || res.status >= 300) return null;
    const text = await readTextCapped(res);
    if (text === null) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    cleanupAbort();
    clearTimeout(timer);
  }
}

// POST application/x-www-form-urlencoded, devuelve el texto o null.
export async function postForm(url, body, {
  referer,
  headers = {},
  timeoutMs = 12000,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const cleanupAbort = relayAbortSignal(signal || currentProviderSignal(), controller);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchGuarded(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        ...defaultHeaders(),
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(referer ? { Referer: referer } : {}),
        ...headers,
      },
      body,
    }, { fetchImpl });
    if (!res || res.status < 200 || res.status >= 300) return null;
    const text = await readTextCapped(res);
    if (text === null) return null;
    return { text, status: res.status, url: res.url || url, headers: res.headers };
  } catch {
    return null;
  } finally {
    cleanupAbort();
    clearTimeout(timer);
  }
}

export function originOf(url) {
  const m = String(url || '').match(/^(https?:\/\/[^/]+)/i);
  return m ? m[1] : '';
}

// Resuelve una URL relativa contra una base.
export function resolveUrl(base, relative) {
  const value = String(relative || '');
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('//')) return 'https:' + value;
  const origin = originOf(base);
  if (value.startsWith('/')) return origin + value;
  const clean = String(base).split('?')[0].split('#')[0];
  const slash = clean.lastIndexOf('/');
  return clean.slice(0, slash + 1) + value;
}

const ENTITIES = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#039;': "'",
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&amp;': '&',
};

export function decodeEntities(value) {
  return String(value || '')
    .replace(/&lt;|&gt;|&quot;|&#039;|&#39;|&apos;|&nbsp;|&amp;/g, (m) => ENTITIES[m] ?? m);
}
