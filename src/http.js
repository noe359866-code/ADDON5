// Cliente HTTP mínimo sobre el fetch global, con User-Agent y referer propios.
export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

export function defaultHeaders() {
  return {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
  };
}

// Cabeceras de una navegación real: embed69.org (Cloudflare/Anubis) rechaza
// peticiones que no parecen venir de un navegador.
export function navHeaders() {
  return {
    'User-Agent': USER_AGENT,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'cross-site',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
  };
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
    const text = await res.text();
    return { text, status: res.status, url: res.url || url, headers: res.headers };
  } catch (err) {
    if (opts.trace) opts.trace.push(`fetch error ${url} ${String(err && err.message ? err.message : err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// FETCH "en crudo": devuelve estado, cuerpo y cabeceras sin lanzar y sin
// descartar los códigos de error (imprescindible para leer páginas protegidas
// por Anubis/Cloudflare, que devuelven el reto junto a un 403).
export async function fetchRaw(url, opts = {}) {
  const {
    referer,
    headers = {},
    timeoutMs = 15000,
    fetchImpl = globalThis.fetch,
    cookieJar,
    redirect = 'follow',
    trace,
  } = opts;
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const h = { ...defaultHeaders(), ...(referer ? { Referer: referer } : {}), ...headers };
    if (cookieJar && Object.keys(cookieJar).length) {
      h.Cookie = Object.entries(cookieJar).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect,
      signal: controller.signal,
      headers: h,
    });
    const text = await res.text();
    const setCookies = res.headers && typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers && res.headers.raw ? (res.headers.raw()['set-cookie'] || []) : []);
    if (cookieJar) {
      for (const sc of setCookies) {
        const pair = String(sc).split(';')[0];
        const idx = pair.indexOf('=');
        if (idx > 0) cookieJar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
    }
    if (trace) trace.push(`fetch ${res.status} ${url}`);
    return { text, status: res.status, url: res.url || url, headers: res.headers };
  } catch (err) {
    if (trace) trace.push(`fetch error ${url} ${String(err && err.message ? err.message : err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, opts = {}) {
  const res = await fetchText(url, {
    ...opts,
    headers: { Accept: 'application/json, text/plain, */*', ...(opts.headers || {}) },
  });
  if (!res) return null;
  try {
    return JSON.parse(res.text);
  } catch {
    return null;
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
    return JSON.parse(await res.text());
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
    return { text: await res.text(), status: res.status, url: res.url || url, headers: res.headers };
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
