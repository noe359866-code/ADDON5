// Resolución del proof-of-work de Anubis (embed69.org y otros sitios protegidos).
//
// Anubis devuelve la página con un 403 y un reto incrustado:
//   <script id="anubis_challenge" type="application/json">
//     {"rules":{"algorithm":"fast","difficulty":6},
//      "challenge":{"id":"…","randomData":"…","difficulty":6,"method":"fast"}}
//   </script>
// Para pasar hay que hallar un nonce cuyo SHA-256(randomData + nonce) tenga
// `difficulty` dígitos hexadecimales a cero y enviarlo a
//   /.within.website/x/cmd/anubis/api/pass-challenge?id=&response=&nonce=&redir=&elapsedTime=
// con la cookie que acompañó el reto. La respuesta fija la cookie de acceso.
import crypto from 'node:crypto';
import { fetchRaw, navHeaders } from './http.js';

export function extractAnubisChallenge(html) {
  const text = String(html || '');
  const m = text.match(/<script[^>]*id=["']anubis_challenge["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return null;
  }
  const root = data && typeof data === 'object' ? data : {};
  const rules = root.rules && typeof root.rules === 'object' ? root.rules : {};
  const ch = root.challenge && typeof root.challenge === 'object' ? root.challenge : {};
  const randomData = ch.randomData || ch.random_data || ch.request || '';
  const difficulty = Number(ch.difficulty != null ? ch.difficulty : rules.difficulty) || 0;
  const id = ch.id || ch.challenge_id || '';
  const algorithm = String(ch.method || rules.algorithm || 'fast').toLowerCase();
  if (!randomData || !difficulty || !id) return null;
  return { randomData: String(randomData), difficulty, id: String(id), algorithm };
}

// nonce tal que sha256(randomData + nonce) empieza con `difficulty` ceros hex.
export function solveAnubisPow(randomData, difficulty) {
  const fullBytes = Math.floor(difficulty / 2);
  const oddNibble = difficulty % 2 !== 0;
  let nonce = 0;
  const limit = 50_000_000;
  while (nonce < limit) {
    const digest = crypto.createHash('sha256').update(randomData + nonce, 'utf8').digest();
    let ok = true;
    for (let i = 0; i < fullBytes; i += 1) {
      if (digest[i] !== 0) {
        ok = false;
        break;
      }
    }
    if (ok && oddNibble && (digest[fullBytes] >> 4) !== 0) ok = false;
    if (ok) return { hash: digest.toString('hex'), nonce };
    nonce += 1;
  }
  return null;
}

function solveChallenge(challenge) {
  const started = Date.now();
  if (challenge.algorithm === 'fast' || challenge.algorithm === 'slow') {
    const solved = solveAnubisPow(challenge.randomData, challenge.difficulty);
    if (!solved) return null;
    return { response: solved.hash, nonce: solved.nonce, waitMs: 0 };
  }
  if (challenge.algorithm === 'preact') {
    return {
      response: crypto.createHash('sha256').update(challenge.randomData, 'utf8').digest('hex'),
      nonce: 0,
      waitMs: 0,
    };
  }
  if (challenge.algorithm === 'metarefresh') {
    return { response: challenge.randomData, nonce: 0, waitMs: Math.min(challenge.difficulty * 800, 5000) };
  }
  return null;
}

// Descarga una página resolviendo el reto de Anubis si lo hubiera. Devuelve
// { text, status, url, headers } o null, igual que fetchText.
export async function fetchWithAnubis(url, opts = {}) {
  const { referer, headers = {}, timeoutMs = 20000, fetchImpl = globalThis.fetch, trace } = opts;
  const h = { ...navHeaders(), ...headers };
  const jar = {};
  const startedAt = Date.now();
  const first = await fetchRaw(url, { referer, headers: h, timeoutMs, fetchImpl, cookieJar: jar, trace });
  if (!first) return null;
  const challenge = extractAnubisChallenge(first.text);
  if (!challenge) return first;

  const solved = solveChallenge(challenge);
  if (!solved) return first;
  if (solved.waitMs) await new Promise((resolve) => setTimeout(resolve, solved.waitMs));

  let u;
  try {
    u = new URL(url);
  } catch {
    return first;
  }
  const origin = `${u.protocol}//${u.host}`;
  const passUrl = `${origin}/.within.website/x/cmd/anubis/api/pass-challenge`
    + `?id=${encodeURIComponent(challenge.id)}`
    + `&response=${encodeURIComponent(solved.response)}`
    + `&nonce=${solved.nonce}`
    + `&redir=${encodeURIComponent(url)}`
    + `&elapsedTime=${Date.now() - startedAt}`;

  const pass = await fetchRaw(passUrl, {
    referer,
    headers: h,
    timeoutMs,
    fetchImpl,
    cookieJar: jar,
    redirect: 'manual',
    trace,
  });
  if (!pass) return first;

  const second = await fetchRaw(url, { referer, headers: h, timeoutMs, fetchImpl, cookieJar: jar, trace });
  return second || first;
}
