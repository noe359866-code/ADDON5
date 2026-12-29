// HDPlay4u (hdplay4u.tv/.net): sello «pa!~» (base64url + XOR), desafío v2
// (PoW SHA-256 + parches JSON), payloads __PA_PLAY__/__PA_SERIES__ y entrega
// con Referer del sitio. Todo con fixtures locales: certifican el protocolo,
// no la disponibilidad del sitio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  HDPLAY4U_SEAL_KEY,
  HDPLAY4U_UNLOCK_PEPPER,
  extractWindowJson,
  hdplay4uBases,
  hdplay4uPageUrl,
  hdplay4uSealKey,
  hdplay4uStreams,
  resolveHdplay4u,
  unsealHdplay4uUrl,
  unlockHdplay4uPayload,
} from '../src/hdplay4u.js';
import { EXTRA_PROVIDERS } from '../src/resolve.js';

const BASE = 'https://hdplay4u.tv';

function seal(url, key = HDPLAY4U_SEAL_KEY) {
  const buf = Buffer.from(url, 'utf8');
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i += 1) out[i] = buf[i] ^ key.charCodeAt(i % key.length);
  return `pa!~${out.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route === undefined) return html('', 404);
    if (route instanceof Error) throw route;
    return typeof route === 'function' ? route(url, init) : route;
  };
  return { calls, fetchImpl };
}

/** Payload tal como lo imprime el sitio. */
function page(payload, extra = '') {
  return `<html><head><script>
    window.__PA_SEAL_KEY__ = "${HDPLAY4U_SEAL_KEY}";
    window.__PA_PLAY__ = ${JSON.stringify(payload)};
    ${extra}
  </script></head><body>player</body></html>`;
}

test('sello pa!~: ida y vuelta con la clave de la página', () => {
  const master = 'https://furiosamedia.vip/stream/fight-club/master.m3u8?token=abc';
  const sealed = seal(master);
  assert.ok(sealed.startsWith('pa!~'));
  assert.equal(unsealHdplay4uUrl(sealed), master);
  assert.equal(unsealHdplay4uUrl(seal(master, 'otra-clave'), 'otra-clave'), master);
  assert.equal(unsealHdplay4uUrl(master), master, 'una URL sin sellar pasa tal cual');
  assert.equal(unsealHdplay4uUrl('pa!~@@@'), '');
  assert.equal(unsealHdplay4uUrl('/relativa/master.m3u8'), '', 'lo que no es URL absoluta no se entrega');
  assert.equal(unsealHdplay4uUrl('ftp://x/y.m3u8'), '');
});

test('clave de sello y JSON de window con llaves y comillas anidadas', () => {
  const inner = page({ item: { title: 'Fight Club', languages: ['English'] } });
  assert.equal(hdplay4uSealKey(inner), HDPLAY4U_SEAL_KEY);
  assert.equal(hdplay4uSealKey('<html></html>'), HDPLAY4U_SEAL_KEY);
  const parsed = extractWindowJson(inner, '__PA_PLAY__');
  assert.equal(parsed.item.title, 'Fight Club');
  const trick = '<script>window.__PA_PLAY__ = {"item":{"title":"a } b \\" c"},"streams":[]};</script>';
  assert.equal(extractWindowJson(trick, '__PA_PLAY__').item.title, 'a } b " c');
  assert.equal(extractWindowJson('<html></html>', '__PA_PLAY__'), null);
});

test('desafío v2: PoW SHA-256, descifrado y parches aplicados', () => {
  const salt = 'sal-123';
  const nonce = 11;
  const challenge = {
    v: 2,
    s: salt,
    c: createHash('sha256').update(`${salt}${nonce}`).digest('hex'),
    m: 64,
  };
  const patches = [[['p', 'streams'], [{ m3u8_url: seal('https://neopulse.vip/x/master.m3u8') }]]];
  const key = createHash('sha256').update(`${salt}:${nonce}:${HDPLAY4U_UNLOCK_PEPPER}`).digest();
  const plain = Buffer.from(JSON.stringify(patches), 'utf8');
  const cipher = Buffer.alloc(plain.length);
  const counter = Buffer.allocUnsafe(4);
  for (let offset = 0, block = 0; offset < plain.length; offset += 32, block += 1) {
    counter.writeUInt32BE(block >>> 0, 0);
    const pad = createHash('sha256').update(key).update(counter).digest();
    for (let j = 0; j < Math.min(32, plain.length - offset); j += 1) cipher[offset + j] = plain[offset + j] ^ pad[j];
  }
  challenge.b = cipher.toString('base64');

  const target = { p: { item: { title: 'Fight Club' }, streams: [] } };
  assert.equal(unlockHdplay4uPayload(target, challenge), true);
  assert.equal(target.p.streams.length, 1);
  assert.equal(unsealHdplay4uUrl(target.p.streams[0].m3u8_url), 'https://neopulse.vip/x/master.m3u8');

  // Nonce fuera del rango declarado: no se abre y no se toca el payload.
  assert.equal(unlockHdplay4uPayload({ p: {} }, { ...challenge, m: 3 }), false);
  assert.equal(unlockHdplay4uPayload({ p: {} }, { v: 1 }), false);
});

test('URLs del sitio: película y episodio, y bases con espejo', () => {
  assert.equal(hdplay4uPageUrl(BASE, 'movie', 'tt0137523'), `${BASE}/watch/tt0137523`);
  assert.equal(hdplay4uPageUrl(BASE, 'series', 'tt0944947', 1, 2), `${BASE}/series/tt0944947/s-01/ep-02`);
  assert.equal(hdplay4uPageUrl(BASE, 'movie', 'no-imdb'), '');
  const bases = hdplay4uBases({ hdplay4uBase: 'https://hdplay4u.net/' });
  assert.deepEqual(bases, ['https://hdplay4u.net', 'https://play4u.org', 'https://hdplay4u.tv']);
  assert.ok(EXTRA_PROVIDERS.hdplay4u, 'hdplay4u debe estar registrado');
});

test('película: __PA_PLAY__ sellado → HLS con Referer y audio declarado', async () => {
  const body = page({
    item: { title: 'Fight Club', languages: ['English', 'Hindi'], qualities: ['1080p', '720p'] },
    streams: [
      { m3u8_url: seal('https://furiosamedia.vip/fc/master.m3u8'), languages: ['English', 'Hindi'], qualities: ['1080p'] },
    ],
  });
  const { fetchImpl, calls } = mock({ 'hdplay4u.tv/watch/tt0137523': html(body) });
  const streams = await resolveHdplay4u('movie', 'hdplay4u:tt0137523', { fetchImpl, hdplay4uBase: BASE });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://furiosamedia.vip/fc/master.m3u8');
  assert.equal(streams[0].name, 'HDPlay4u · English+Hindi · 1080p · HLS');
  assert.equal(streams[0].audioLanguage, 'en');
  assert.deepEqual(streams[0].behaviorHints.proxyHeaders.request, { Referer: `${BASE}/` });
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.equal(calls[0].init.headers.Referer, `${BASE}/`);
});

test('serie: solo el episodio pedido y sin caer en el que el sitio devuelve por defecto', async () => {
  const series = {
    title: 'Game of Thrones',
    seasons: { 1: { episodes: { 2: { hls: seal('https://neopulse.vip/got/s01e02.m3u8') } } } },
  };
  const body = page(
    { item: { title: 'Game of Thrones', season: 1, episode: 5, languages: ['English'] }, streams: [{ m3u8_url: seal('https://neopulse.vip/got/s01e05.m3u8') }] },
    `window.__PA_SERIES__ = ${JSON.stringify(series)};`,
  );
  const { fetchImpl } = mock({ 'hdplay4u.tv/series/tt0944947/s-01/ep-02': html(body) });
  const streams = await resolveHdplay4u('series', 'hdplay4u:tt0944947:1:2', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://neopulse.vip/got/s01e02.m3u8', 'gana el episodio de __PA_SERIES__');
  assert.match(streams[0].title, /S01E02/);

  // Episodio inexistente: el sitio responde otra cosa y no se entrega nada.
  const miss = page({ item: { season: 1, episode: 5, languages: ['English'] }, streams: [{ m3u8_url: seal('https://neopulse.vip/got/s01e05.m3u8') }] }, `window.__PA_SERIES__ = ${JSON.stringify({ seasons: {} })};`);
  const only = mock({ 'hdplay4u.tv/series/tt0944947/s-01/ep-09': html(miss) });
  assert.deepEqual(await resolveHdplay4u('series', 'hdplay4u:tt0944947:1:9', { fetchImpl: only.fetchImpl }), []);
});

test('espejo: si el primer dominio no trae payload se prueba el siguiente', async () => {
  const body = page({ item: { languages: ['Tamil'] }, streams: [{ m3u8_url: seal('https://cdn.example/ta/master.m3u8') }] });
  const { fetchImpl, calls } = mock({
    'hdplay4u.tv/watch/tt38686316': html('<html>sin reproductor</html>'),
    'hdplay4u.net/watch/tt38686316': html(body),
  });
  const streams = await resolveHdplay4u('movie', 'hdplay4u:tt38686316', { fetchImpl, hdplay4uBase: 'https://hdplay4u.tv' });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].name, 'HDPlay4u · Tamil · HLS');
  assert.equal(streams[0].audioLanguage, 'ta');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://hdplay4u.net/');
  assert.equal(calls.length, 3, 'tv y play4u.org sin payload; .net con payload');
});

test('sin payload, sin IMDb o sin red → []', async () => {
  assert.deepEqual(await resolveHdplay4u('movie', 'hdplay4u:tt0137523', {
    fetchImpl: mock({ 'hdplay4u.tv/watch/tt0137523': html('<html></html>'), 'hdplay4u.net/watch/tt0137523': html('<html></html>') }).fetchImpl,
  }), []);
  assert.deepEqual(await resolveHdplay4u('movie', 'tt0137523', { fetchImpl: async () => { throw new Error('sin red'); } }), []);
  const sinRed = async () => { throw new Error('sin red'); };
  assert.deepEqual(await resolveHdplay4u('movie', 'hdplay4u:tt0137523', { fetchImpl: sinRed }), []);
});

test('hdplay4uStreams: el embeds sin sello no se entregan', () => {
  const streams = hdplay4uStreams(
    { item: { languages: ['English'] }, streams: [{ m3u8_url: 'pa!~@@@' }, { m3u8_url: seal('https://cdn.example/a/master.m3u8') }] },
    null, 'movie', undefined, undefined, HDPLAY4U_SEAL_KEY, `${BASE}/watch/tt1`,
  );
  assert.deepEqual(streams.map((s) => s.url), ['https://cdn.example/a/master.m3u8']);
});

test('video_url del ítem (rellenado por el desafío) también se entrega', async () => {
  const body = page({
    item: { title: 'Fight Club', languages: ['Hindi'], qualities: ['1080p'], video_url: seal('https://cdn.example/range/fc/master.m3u8') },
    streams: [],
  });
  const { fetchImpl } = mock({ 'hdplay4u.tv/watch/tt0137523': html(body) });
  const streams = await resolveHdplay4u('movie', 'hdplay4u:tt0137523', { fetchImpl, hdplay4uBase: BASE });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdn.example/range/fc/master.m3u8');
  assert.equal(streams[0].audioLanguage, 'hi');
});

test('sin streams en el payload: másteres /range/ en claro del HTML', async () => {
  const body = page({ item: { title: 'X' }, streams: [] })
    + '<script>const a="https://cdn.example/other/master.m3u8";const b="https://cdn.example/range/x/master.m3u8";</script>';
  const { fetchImpl } = mock({ 'hdplay4u.tv/watch/tt0137523': html(body) });
  const streams = await resolveHdplay4u('movie', 'hdplay4u:tt0137523', { fetchImpl, hdplay4uBase: BASE });
  assert.equal(streams.length, 2, JSON.stringify(streams));
  assert.match(streams[0].url, /\/range\//);
});
