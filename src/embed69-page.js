// Transporte de páginas Embed69 con reto Anubis. No ejecuta JavaScript:
// resuelve el PoW SHA-256, guarda las cookies y reintenta la misma URL.
import { createHash } from 'node:crypto';
import { defaultHeaders, isPublicFetchUrl, readTextCapped } from './http.js';

const MAX_REDIRECTS = 5;
const MAX_POW_DIFFICULTY = 4;
const MAX_POW_NONCES = 250000;

function cookieLines(headers) {
  try {
    if (typeof headers?.getSetCookie === 'function') return headers.getSetCookie().map(String);
  } catch { /* cabeceras de stub */ }
  try {
    const value = headers?.get?.('set-cookie') || '';
    return value ? [String(value)] : [];
  } catch { return []; }
}

function addCookies(jar, lines) {
  for (const line of lines) {
    const pair = String(line || '').split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
}

function locationOf(res) {
  try { return res?.headers?.get?.('location') || ''; } catch { return ''; }
}

async function request(url, { follow = true, headers = {}, fetchImpl, timeoutMs = 7000, signal, jar = new Map() } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function' || !isPublicFetchUrl(url) || signal?.aborted) return null;
  let current = String(url);
  const requestHeaders = { ...defaultHeaders(), ...headers };
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isPublicFetchUrl(current) || signal?.aborted) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    if (typeof timer.unref === 'function') timer.unref();
    const onAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      const res = await doFetch(current, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { ...requestHeaders, ...(jar.size ? { Cookie: cookieHeader(jar) } : {}) },
      });
      if (!res || typeof res.status !== 'number') return null;
      addCookies(jar, cookieLines(res.headers));
      const location = locationOf(res);
      if (follow && res.status >= 300 && res.status < 400 && location) {
        if (hop === MAX_REDIRECTS) return null;
        try { await res.body?.cancel?.(); } catch { /* ya liberado */ }
        let next;
        try { next = new URL(location, current).href; } catch { return null; }
        current = next;
        continue;
      }
      const text = await readTextCapped(res);
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        text: text || '',
        url: String(res.url || current),
        headers: res.headers,
        cookies: cookieHeader(jar),
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    }
  }
  return null;
}

/** Challenge JSON del bloque `script#anubis_challenge`. */
export function extractAnubisChallenge(html) {
  const match = String(html || '').match(/<script\b[^>]*\bid=["']anubis_challenge["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    const challenge = parsed?.challenge || parsed;
    if (!challenge?.id || !challenge?.randomData || challenge?.difficulty == null) return null;
    return {
      id: String(challenge.id), randomData: String(challenge.randomData),
      difficulty: Number(challenge.difficulty),
    };
  } catch { return null; }
}

/** PoW de Anubis: difficulty bits iniciales en cero, no ceros hexadecimales. */
export function solveAnubisChallenge(randomData, difficulty, deadlineAt = Date.now() + 3000) {
  const diff = Number(difficulty);
  if (!randomData || !Number.isInteger(diff) || diff < 0 || diff > MAX_POW_DIFFICULTY) return null;
  const fullBytes = Math.floor(diff / 2);
  const halfByte = diff % 2 !== 0;
  for (let nonce = 0; nonce <= MAX_POW_NONCES; nonce += 1) {
    if ((nonce & 8191) === 0 && Date.now() >= deadlineAt) return null;
    const digest = createHash('sha256').update(`${randomData}${nonce}`, 'utf8').digest();
    let valid = true;
    for (let i = 0; i < fullBytes; i += 1) if (digest[i] !== 0) { valid = false; break; }
    if (valid && halfByte && (digest[fullBytes] >> 4) !== 0) valid = false;
    if (valid) return { hash: digest.toString('hex'), nonce };
  }
  return null;
}

/**
 * Descarga una página de reproductor. Si aparece Anubis, resuelve el reto con
 * un presupuesto propio y reintenta conservando las cookies; nunca entrega el
 * HTML del desafío como si fuera un reproductor.
 */
export async function fetchEmbed69Page(url, opts = {}) {
  const jar = new Map();
  const referer = opts.referer || '';
  const first = await request(url, {
    follow: true, fetchImpl: opts.fetchImpl, signal: opts.signal,
    timeoutMs: opts.timeoutMs || 7000, jar,
    headers: { ...(referer ? { Referer: referer } : {}), Accept: 'text/html,*/*;q=0.8' },
  });
  if (!first) return null;
  const challenge = extractAnubisChallenge(first.text);
  if (!challenge) return first.ok ? first : null;
  const started = Date.now();
  const solved = solveAnubisChallenge(challenge.randomData, challenge.difficulty, started + Math.min(opts.timeoutMs || 7000, 3000));
  if (!solved) return null;
  const target = new URL(first.url || url);
  const pass = new URL('/.within.website/x/cmd/anubis/api/pass-challenge', target.origin);
  pass.searchParams.set('id', challenge.id);
  pass.searchParams.set('response', solved.hash);
  pass.searchParams.set('nonce', String(solved.nonce));
  pass.searchParams.set('redir', `${target.pathname}${target.search}`);
  pass.searchParams.set('elapsedTime', String(Math.max(1, Math.min(Date.now() - started, 60000))));
  const answer = await request(pass.href, {
    follow: false, fetchImpl: opts.fetchImpl, signal: opts.signal,
    timeoutMs: Math.min(opts.timeoutMs || 7000, 6000), jar,
    headers: { ...(referer ? { Referer: referer } : {}), Accept: 'text/html,*/*;q=0.8' },
  });
  if (!answer || !jar.size) return null;
  return request(url, {
    follow: true, fetchImpl: opts.fetchImpl, signal: opts.signal,
    timeoutMs: opts.timeoutMs || 7000, jar,
    headers: { ...(referer ? { Referer: referer } : {}), Accept: 'text/html,*/*;q=0.8' },
  });
}
