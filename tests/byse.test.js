// Byse: el reproductor de los sitios polacos (Vestroia, Bajeczki24) no pone el
// vídeo en la página. Estas pruebas fijan el protocolo completo —detalles,
// ajustes, captcha con proof-of-work, token y payload AES-256-GCM— con un
// servidor simulado; sin red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import {
  byseCodeOf, byseEmbedUrl, byseKey, byseSources, decryptBysePlayback, extractByse, findByseEmbeds, isByseHost, solveBysePow,
} from '../src/byse.js';

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const CODE = 'do3q5bsgnfpr';
const EMBED_HOST = 'https://bysewihe.com';
const FRAME_HOST = 'https://bysekoze.com';
const PLAY = 'https://edge1-sprintcdn.example/hls2/01/08997/abc_o/master.m3u8?t=firma&s=1796961175';

// `key_parts` como en el reproductor: 30 trozos de 16 bytes y `version` que
// elige el par (17.º desde el principio y 17.º desde el final).
function fixtureParts(count = 30) {
  return Array.from({ length: count }, () => randomBytes(16).toString('base64url'));
}

function encryptedPlayback(sources, parts) {
  const version = 17;
  const key = Buffer.concat([Buffer.from(parts[version - 1], 'base64url'), Buffer.from(parts[31 - version - 1], 'base64url')]);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ sources }), 'utf8'), cipher.final()]);
  return {
    algorithm: 'AES-256-GCM',
    version,
    key_parts: parts,
    iv: iv.toString('base64url'),
    payload: Buffer.concat([body, cipher.getAuthTag()]).toString('base64url'),
  };
}

function byseServer({ sources, captcha = true, difficulty = 8, challenge = false } = {}) {
  const parts = fixtureParts();
  const calls = [];
  const solved = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([key, value]) => [key.toLowerCase(), value]));
    calls.push({ url, method: init.method || 'GET', headers, body: init.body ? JSON.parse(init.body) : null });
    const api = (suffix) => `${FRAME_HOST}/api/videos/${CODE}/embed/${suffix}`;
    if (url === `${EMBED_HOST}/api/videos/${CODE}/embed/details`) {
      return json({ id: CODE, title: 'Fixture', embed_frame_url: `${FRAME_HOST}/e/${CODE}?c=1` });
    }
    if (url === api('settings')) return json({ captcha_required: captcha, subtitles: [] });
    if (url === `${FRAME_HOST}/api/videos/access/challenge`) {
      return challenge ? json({ challenge_id: 'ch-1', nonce: 'nonce-abc' }) : json({}, 404);
    }
    if (url === `${FRAME_HOST}/api/videos/access/attest`) return json({ viewer_id: 'viewer-1', device_id: 'device-1', token: 'attest-token', confidence: 0.9 });
    if (url === api('captcha')) return json({ captcha_id: 'c-1', pow_token: 'pow-1', pow_nonce: 'nonce-42', pow_difficulty: difficulty, algorithm: 'sha256-leading-zero-bits' });
    if (url === api('captcha/verify')) {
      const counter = Number(init.body ? JSON.parse(init.body).solution : -1);
      const hash = createHash('sha256').update(`nonce-42:${counter}`).digest();
      const bits = hash[0] === 0 ? 8 + Math.clz32(hash[1]) - 24 : Math.clz32(hash[0]) - 24;
      solved.push({ counter, bits, difficulty });
      if (bits < difficulty) return json({ error: 'bad solution' }, 400);
      return json({ token: 'captcha-token-1' });
    }
    if (url === api('playback')) {
      if (headers['x-captcha-token'] !== (captcha ? 'captcha-token-1' : undefined)) return json({ error: 'captcha required' }, 403);
      return json({ playback: encryptedPlayback(sources, parts) });
    }
    return json({ error: 'not found' }, 404);
  };
  return { calls, fetchImpl, solved };
}

test('reconoce el host y normaliza /d/<code> a /e/<code>', () => {
  assert.equal(isByseHost('bysewihe.com'), true);
  assert.equal(isByseHost('bysesayeveum.com'), true);
  assert.equal(isByseHost('gn1r5n.org'), true);
  assert.equal(isByseHost('filemoon.sx'), false);
  assert.equal(byseCodeOf(`https://bysewihe.com/d/${CODE}`), CODE);
  assert.equal(byseEmbedUrl(`https://bysewihe.com/d/${CODE}`), `${EMBED_HOST}/e/${CODE}`);
  assert.equal(byseEmbedUrl(`https://bysewihe.com/e/${CODE}`), `${EMBED_HOST}/e/${CODE}`);
  // Los enlaces nuevos publican el slug después del código; no cambian el vídeo.
  const withSlug = `https://bysewihe.com/d/${CODE}/kapitan-ameryka-nowy-wspanialy-swiat-2025`;
  assert.equal(byseCodeOf(withSlug), CODE);
  assert.equal(byseEmbedUrl(withSlug), `${EMBED_HOST}/e/${CODE}`);
  assert.equal(byseEmbedUrl('https://bysewihe.com/tos'), '');
});

test('saca los embeds de Byse de un HTML (escapados, con // y sin duplicados)', () => {
  const html = `
    <a href="https://bysewihe.com/d/do3q5bsgnfpr">BYSE</a>
    <a href="https://bysewihe.com/e/do3q5bsgnfpr">otra vez</a>
    <iframe src="https:\\/\\/bysesayeveum.com\\/e\\/r2s42ntupt06"></iframe>
    <a href="https://filemoon.sx/d/xyz">FILEMOON</a>`;
  assert.deepEqual(findByseEmbeds(html, 'https://vestroiakr.blogspot.com/'), [
    `${EMBED_HOST}/e/${CODE}`,
    'https://bysesayeveum.com/e/r2s42ntupt06',
  ]);
});

test('clave AES: el par version/espejo, no la concatenación de todos los trozos', () => {
  const parts = fixtureParts();
  const key = byseKey({ version: 17, key_parts: parts });
  assert.equal(key.length, 32);
  assert.deepEqual(key.subarray(0, 16), Buffer.from(parts[16], 'base64url'));
  assert.deepEqual(key.subarray(16), Buffer.from(parts[13], 'base64url'));
  // Todas las combinaciones que no son el par no valen.
  assert.equal(byseKey({ version: 40, key_parts: parts }), null);
  assert.equal(byseKey({ version: 31, key_parts: parts }), null);
  assert.equal(byseKey({ version: 17, key_parts: parts.slice(0, 5) }), null);
});

test('descifra el payload de playback y descarta lo que no es AES-256-GCM', () => {
  const parts = fixtureParts();
  const sources = [{ quality: 'o', label: 'Original', mime_type: 'application/vnd.apple.mpegurl', url: PLAY, height: 1080 }];
  const payload = encryptedPlayback(sources, parts);
  const clear = decryptBysePlayback(payload);
  assert.equal(clear.sources[0].url, PLAY);
  assert.equal(decryptBysePlayback({ ...payload, algorithm: 'AES-128' }), null);
  const broken = { ...payload, version: 18 };
  assert.equal(decryptBysePlayback(broken), null); // el tag GCM no cuadra
});

test('las fuentes salen como HLS/MP4 públicas y sin duplicados', () => {
  const sources = byseSources({
    sources: [
      { url: PLAY, mime_type: 'application/vnd.apple.mpegurl', label: 'Original', height: 1080 },
      { url: PLAY, mime_type: 'application/vnd.apple.mpegurl' },
      { url: 'https://bysekoze.com/e/abc123', mime_type: 'text/html' },
      { url: 'http://cdn.example/x.mp4', mime_type: 'video/mp4' },
      { url: 'https://cdn.example/y.mp4', mime_type: 'video/mp4', height: 720 },
    ],
  });
  // El HTTP plano y el propio embed se caen; queda el HLS y el MP4 https.
  assert.equal(sources.length, 2);
  assert.equal(sources[0].format, 'HLS');
  assert.equal(sources[0].quality, '1080p');
  assert.equal(sources[1].format, 'MP4');
});

test('proof-of-work: la solución cumple los bits pedidos y respeta el presupuesto', async () => {
  const solution = await solveBysePow('nonce-42', 10, { budgetMs: 8000, algorithm: 'sha256' });
  const digest = createHash('sha256').update(`nonce-42:${solution}`).digest();
  const bits = digest[0] === 0 ? 8 + Math.clz32(digest[1]) - 24 : Math.clz32(digest[0]) - 24;
  assert.ok(bits >= 10, `bits=${bits}`);
  // Presupuesto 0 con una dificultad imposible: no se queda colgado.
  assert.equal(await solveBysePow('nonce-42', 64, { budgetMs: 0, algorithm: 'sha256' }), '');
  // El hash propio del bundle también resuelve (el reto de 0 bits siempre vale).
  assert.equal(await solveBysePow('nonce-42', 0, { algorithm: 'byse' }), '0');
});

test('cadena completa: detalles → ajustes → captcha → token → playback → fuentes', async () => {
  const server = byseServer({ sources: [{ url: PLAY, mime_type: 'application/vnd.apple.mpegurl', label: 'Original', height: 1080 }] });
  const sources = await extractByse(`${EMBED_HOST}/d/${CODE}`, 'https://bajeczki24.pl/filmy/swiateczne/kevin-sam-w-domu/', {
    fetchImpl: server.fetchImpl,
    bysePowBudgetMs: 8000,
  });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, PLAY);
  assert.equal(sources[0].format, 'HLS');
  const playback = server.calls.find((call) => call.url.endsWith('/embed/playback'));
  // El host del reproductor rota: se pide a la API del frame, no del embed.
  assert.equal(playback.url, `${FRAME_HOST}/api/videos/${CODE}/embed/playback`);
  // Sin estas cabeceras el servidor responde 403 «embedding from this domain».
  assert.equal(playback.headers['x-embed-origin'], 'bajeczki24.pl');
  assert.equal(playback.headers['x-embed-referer'], 'https://bajeczki24.pl/filmy/swiateczne/kevin-sam-w-domu/');
  assert.equal(playback.headers['x-captcha-token'], 'captcha-token-1');
  assert.deepEqual(playback.body, { fingerprint: {} });
});

test('la API se pide al origen del embed, no al del frame (verificado en vivo)', async () => {
  // El frame vive en otro dominio y responde 403 «embedding from this domain is
  // not allowed»; la API buena es la del embed.
  const calls = [];
  const parts = fixtureParts();
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    if (url === `${EMBED_HOST}/api/videos/${CODE}/embed/details`) {
      return json({ id: CODE, embed_frame_url: `${FRAME_HOST}/is9/${CODE}` });
    }
    if (url === `${EMBED_HOST}/api/videos/${CODE}/embed/settings`) return json({ captcha_required: false });
    if (url.startsWith(`${FRAME_HOST}/`)) return json({ error: 'embedding from this domain is not allowed for this video' }, 403);
    if (url === `${EMBED_HOST}/api/videos/${CODE}/embed/playback`) {
      return json({ playback: encryptedPlayback([{ url: PLAY, mime_type: 'application/vnd.apple.mpegurl' }], parts) });
    }
    return json({ error: 'not found' }, 404);
  };
  const trace = [];
  const sources = await extractByse(`${EMBED_HOST}/e/${CODE}`, 'https://bajeczki24.pl/filmy/x/', { fetchImpl, trace });
  assert.equal(sources.length, 1);
  assert.equal(calls.some((url) => url.startsWith(FRAME_HOST)), false);
  assert.ok(trace.some((line) => /fuentes=1/.test(line)));
});

test('sin captcha el servidor no recibe el reto; con atestación viaja la cookie de viewer', async () => {
  const plain = byseServer({ sources: [{ url: PLAY, mime_type: 'application/vnd.apple.mpegurl' }], captcha: false });
  const one = await extractByse(`${EMBED_HOST}/e/${CODE}`, 'https://site.example/movie/x/', { fetchImpl: plain.fetchImpl });
  assert.equal(one.length, 1);
  assert.equal(plain.calls.some((call) => call.url.endsWith('/embed/captcha')), false);

  const attested = byseServer({ sources: [{ url: PLAY, mime_type: 'application/vnd.apple.mpegurl' }], challenge: true });
  await extractByse(`${EMBED_HOST}/e/${CODE}`, 'https://site.example/movie/x/', { fetchImpl: attested.fetchImpl });
  const attest = attested.calls.find((call) => call.url.endsWith('/api/videos/access/attest'));
  assert.ok(attest, 'se firma el reto de acceso');
  assert.equal(typeof attest.body.signature, 'string');
  assert.equal(attest.body.public_key.crv, 'P-256');
  const playback = attested.calls.find((call) => call.url.endsWith('/embed/playback'));
  assert.match(playback.headers.cookie, /byse_viewer_id=viewer-1/);
  assert.equal(playback.body.fingerprint.viewer_id, 'viewer-1');
});

test('si el reto se rechaza no se inventan fuentes', async () => {
  const server = byseServer({ sources: [{ url: PLAY, mime_type: 'application/vnd.apple.mpegurl' }] });
  const broken = async (input, init) => {
    if (String(input).endsWith('/embed/captcha/verify')) return json({ error: 'invalid' }, 400);
    return server.fetchImpl(input, init);
  };
  const trace = [];
  assert.deepEqual(await extractByse(`${EMBED_HOST}/e/${CODE}`, 'https://site.example/x/', { fetchImpl: broken, trace, bysePowBudgetMs: 5000 }), []);
  assert.ok(trace.some((line) => /captcha sin resolver/.test(line)));
});

test('dos soluciones PoW byse en paralelo no se contaminan (buffers por intento)', async () => {
  const secuencialA = await solveBysePow('nonce-A', 14, { algorithm: 'byse' });
  const secuencialB = await solveBysePow('nonce-B', 14, { algorithm: 'byse' });
  assert.ok(secuencialA && secuencialB);
  const [parA, parB] = await Promise.all([
    solveBysePow('nonce-A', 14, { algorithm: 'byse' }),
    solveBysePow('nonce-B', 14, { algorithm: 'byse' }),
  ]);
  assert.equal(parA, secuencialA);
  assert.equal(parB, secuencialB);
});
