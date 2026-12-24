// Cliente HTTP mínimo sobre el fetch global, con User-Agent y referer propios.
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

// Devuelve { text, status, url, headers } o null. Nunca lanza.
export async function fetchText(url, opts = {}) {
  const {
    referer,
    headers = {},
    timeoutMs = 12000,
    fetchImpl = globalThis.fetch,
  } = opts;
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { ...defaultHeaders(), ...(referer ? { Referer: referer } : {}), ...headers },
    });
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
    clearTimeout(timer);
  }
}

// POST application/json, devuelve el objeto parseado o null.
export async function postJson(url, body, {
  referer,
  headers = {},
  timeoutMs = 12000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        ...defaultHeaders(),
        'Content-Type': 'application/json',
        ...(referer ? { Referer: referer } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    if (!res || res.status < 200 || res.status >= 300) return null;
    const text = await readTextCapped(res);
    if (text === null) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// POST application/x-www-form-urlencoded, devuelve el texto o null.
export async function postForm(url, body, {
  referer,
  headers = {},
  timeoutMs = 12000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        ...defaultHeaders(),
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(referer ? { Referer: referer } : {}),
        ...headers,
      },
      body,
    });
    if (!res || res.status < 200 || res.status >= 300) return null;
    const text = await readTextCapped(res);
    if (text === null) return null;
    return { text, status: res.status, url: res.url || url, headers: res.headers };
  } catch {
    return null;
  } finally {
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
