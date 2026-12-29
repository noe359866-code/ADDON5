// Extractores directos HLS/MP4: Kaizoku (api.kaizoku.site), FrameXTV
// (api.framextv.cc) y Cinejoy (puerta wing con crush.wasm). Fixtures locales:
// certifican el protocolo y el mapeo a streams, no la disponibilidad real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';
import { parseMappleUrl } from '../src/mapple.js';
import { resolveFrameXTV } from '../src/framextv.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  }
  const buf = Buffer.alloc(64, 0);
  buf.write('ftypisom', 4, 'ascii');
  return new Response(buf, { status: 206, headers: { 'content-type': 'video/mp4' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return json(route);
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  return { calls, fetchImpl };
}

// ——— Kaizoku: API por rondas de servidores ———

test('Kaizoku directo: polaris entrega HLS y MP4 con calidad y subtítulos', async () => {
  const { fetchImpl, calls } = mock({
    'api.kaizoku.site/api/streams/movies/sources/278': {
      data: {
        sources: [
          { url: 'https://cdn.example/zorya/master.m3u8', type: 'hls', quality: '1080p' },
          { url: 'https://cdn.example/zorya/movie.mp4', type: 'mp4', quality: '720p' },
        ],
        subtitles: [
          { file: 'https://subs.example/es.vtt', label: 'Spanish' },
          { file: 'https://subs.example/en.vtt', label: 'English' },
        ],
      },
    },
  });
  const streams = await resolveStreams('movie', 'tmdb:278', { providers: ['kaizoku'], fetchImpl, validateMs: 0 });
  const mine = streams.filter((s) => s.name.startsWith('Kaizoku'));
  assert.equal(mine.length, 2);
  const byUrl = Object.fromEntries(mine.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.example/zorya/master.m3u8'].name, 'Kaizoku · HLS · 1080p');
  assert.equal(byUrl['https://cdn.example/zorya/movie.mp4'].name, 'Kaizoku · MP4 · 720p');
  assert.equal(byUrl['https://cdn.example/zorya/master.m3u8'].subtitles.length, 2);
  assert.match(byUrl['https://cdn.example/zorya/master.m3u8'].title, /polaris/);
  assert.equal(byUrl['https://cdn.example/zorya/master.m3u8'].behaviorHints.notWebReady, true);
  assert.equal(byUrl['https://cdn.example/zorya/master.m3u8'].behaviorHints.proxyHeaders.request.Referer, 'https://kaizoku.site/');
  const apiCalls = calls.filter(({ url }) => url.host === 'api.kaizoku.site');
  assert.equal(apiCalls.length, 1, 'la primera ronda (polaris) basta');
  assert.equal(apiCalls[0].url.searchParams.get('provider'), 'polaris');
  assert.equal(apiCalls[0].url.searchParams.get('type'), 'movie');
});

test('Kaizoku directo: si polaris viene vacío se baja a la segunda ronda y pide S/E', async () => {
  const { fetchImpl, calls } = mock({
    'api.kaizoku.site/api/streams/movies/sources/1399': (url) => {
      const provider = url.searchParams.get('provider');
      if (provider === 'spica') {
        return json({
          data: {
            sources: [{ url: 'https://cdn.example/spica/ep.mp4', type: 'mp4', quality: 1080 }],
            subtitles: [],
          },
        });
      }
      return json({ data: { sources: [], subtitles: [] } });
    },
  });
  const streams = await resolveStreams('series', 'kaizoku:1399:1:2', { providers: ['kaizoku'], fetchImpl, validateMs: 0 });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/spica/ep.mp4');
  assert.equal(streams[0].name, 'Kaizoku · MP4 · 1080p');
  const spica = calls.find(({ url }) => url.host === 'api.kaizoku.site' && url.searchParams.get('provider') === 'spica');
  assert.equal(spica.url.searchParams.get('type'), 'tv');
  assert.equal(spica.url.searchParams.get('season'), '1');
  assert.equal(spica.url.searchParams.get('episode'), '2');
});

// ——— FrameXTV: /api/providers → /api/stream por servidor ———

test('FrameXTV directo: lista de proveedores disponibles y fuentes por servidor', async () => {
  const { fetchImpl, calls } = mock({
    'api.framextv.cc/api/providers': {
      providers: [
        { id: 'sparky', status: 'available' },
        { id: 'bowler', status: 'down' },
        { id: 'titan', status: 'available' },
      ],
    },
    'api.framextv.cc/api/stream': (url) => {
      if (url.searchParams.get('provider') === 'sparky') {
        return json({
          success: true,
          provider: 'sparky',
          sources: [
            { url: 'https://cdn.example/fx/master.m3u8', type: 'hls', quality: '1080p', server: 'Sparky' },
            { url: 'https://cdn.example/fx/movie.mp4', type: 'mp4', quality: '720p', server: 'Sparky', skipProxy: true },
          ],
          subtitles: [{ url: 'https://subs.example/en.vtt', language: 'english' }],
        });
      }
      return json({ success: false });
    },
  });
  const streams = await resolveStreams('movie', 'tmdb:278', { providers: ['framextv'], fetchImpl, validateMs: 0 });
  const mine = streams.filter((s) => s.name.startsWith('FrameXTV'));
  assert.equal(mine.length, 2);
  const byUrl = Object.fromEntries(mine.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.example/fx/master.m3u8'].name, 'FrameXTV · HLS · 1080p');
  assert.equal(byUrl['https://cdn.example/fx/movie.mp4'].name, 'FrameXTV · MP4 · 720p');
  assert.match(byUrl['https://cdn.example/fx/master.m3u8'].title, /Sparky/);
  assert.match(byUrl['https://cdn.example/fx/movie.mp4'].title, /Direct/);
  assert.equal(byUrl['https://cdn.example/fx/master.m3u8'].subtitles.length, 1);
  assert.equal(byUrl['https://cdn.example/fx/master.m3u8'].behaviorHints.proxyHeaders.request.Origin, 'https://framextv.cc');
  const streamCalls = calls.filter(({ url }) => url.pathname === '/api/stream');
  assert.ok(streamCalls.every(({ url }) => url.searchParams.get('provider') !== 'bowler'), 'el servidor caído no se consulta');
  assert.ok(streamCalls.some(({ url }) => url.searchParams.get('provider') === 'sparky'));
});

test('FrameXTV descarta el bumper y conserva los HLS/MP4 reales', async () => {
  const { fetchImpl } = mock({
    'api.framextv.cc/api/providers': {
      providers: [{ id: 'vega', status: 'available' }],
    },
    'api.framextv.cc/api/stream': () => json({
      success: true,
      provider: 'vega',
      sources: [
        { url: 'https://edge2.framextv.app/bumper.m3u8', type: 'hls', quality: '1080p', server: 'Vega' },
        { url: 'https://cdn.example/fx/master.m3u8', type: 'hls', quality: '1080p', server: 'Vega' },
        { url: 'https://cdn.example/fx/movie.mp4', type: 'mp4', quality: '720p', server: 'Vega' },
      ],
      subtitles: [],
    }),
  });

  const streams = await resolveFrameXTV('movie', 'tmdb:278', { fetchImpl });

  assert.deepEqual(streams.map((s) => s.url).sort(), [
    'https://cdn.example/fx/master.m3u8',
    'https://cdn.example/fx/movie.mp4',
  ]);
  assert.ok(!streams.some((s) => s.url.includes('bumper')));
});

test('FrameXTV directo: sin /api/providers usa la lista de reserva y manda S/E en series', async () => {
  const { fetchImpl, calls } = mock({
    'api.framextv.cc/api/providers': () => json({ error: 'boom' }, 500),
    'api.framextv.cc/api/stream': (url) => {
      if (url.searchParams.get('provider') === 'sparky') {
        return json({
          success: true,
          sources: [{ url: 'https://cdn.example/fx/ep.m3u8', type: 'hls', quality: '1080p' }],
          subtitles: [],
        });
      }
      return json({ success: false });
    },
  });
  const streams = await resolveStreams('series', 'framextv:1399:2:5', { providers: ['framextv'], fetchImpl, validateMs: 0 });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/fx/ep.m3u8');
  const sparky = calls.find(({ url }) => url.pathname === '/api/stream' && url.searchParams.get('provider') === 'sparky');
  assert.equal(sparky.url.searchParams.get('type'), 'tv');
  assert.equal(sparky.url.searchParams.get('season'), '2');
  assert.equal(sparky.url.searchParams.get('episode'), '5');
});

test('FrameXTV: primero sin provider y filtro de categoría movie_tv', async () => {
  const { fetchImpl, calls } = mock({
    'api.framextv.cc/api/providers': {
      providers: [
        { id: 'anime-uno', status: 'available', category: 'anime' },
        { id: 'sparky', status: 'available', category: 'movie_tv' },
      ],
    },
    'api.framextv.cc/api/stream': (url) => {
      if (!url.searchParams.get('provider')) {
        return json({ success: true, provider: 'sparky', sources: [{ url: 'https://cdn.example/fx/default.m3u8', type: 'hls', quality: '1080p' }], subtitles: [] });
      }
      return json({ success: false });
    },
  });
  const streams = await resolveFrameXTV('movie', 'tmdb:278', { fetchImpl });
  assert.ok(streams.some((st) => st.url === 'https://cdn.example/fx/default.m3u8'), JSON.stringify(streams));
  assert.ok(!calls.some(({ url }) => url.searchParams.get('provider') === 'anime-uno'), 'la categoría anime no se consulta');
});

// ——— Cinejoy: puerta wing (WASM falso con el mismo contrato + AES-GCM) ———

function fakeCrushWasm() {
  const memory = new WebAssembly.Memory({ initial: 2 });
  let bump = 1024;
  const state = { lastKey: null, lastKeyId: 0, lastEphemeral: null };
  const alloc = (size) => {
    const ptr = bump;
    bump += Math.max(8, Math.ceil(size / 8) * 8) + 64;
    return ptr;
  };
  const view = () => new Uint8Array(memory.buffer);
  const seal_request = (inputPtr, inputLen, keyPtr, keyLen, outputPtr, outputCap) => {
    const keyMaterial = view().slice(keyPtr, keyPtr + keyLen);
    const body = view().slice(inputPtr, inputPtr + inputLen);
    const responseKey = keyMaterial.slice(0, 32);
    const keyId = 7;
    const ephemeral = new Uint8Array(65);
    ephemeral[0] = 4;
    ephemeral.set(keyMaterial.slice(0, 64), 1);
    state.lastKey = responseKey;
    state.lastKeyId = keyId;
    state.lastEphemeral = ephemeral;
    const total = 98 + body.length;
    if (total > outputCap) return -1;
    const out = view();
    out.set(responseKey, outputPtr);
    out[outputPtr + 32] = keyId;
    out.set(ephemeral, outputPtr + 33);
    out.set(body, outputPtr + 98);
    return total;
  };
  return {
    exports: { memory, alloc, dealloc: () => {}, seal_request },
    state,
  };
}

async function wingGateResponse(state, plaintext) {
  const additionalData = new Uint8Array([
    ...new TextEncoder().encode('lumen-gate-v2'),
    0, 2, state.lastKeyId,
    ...state.lastEphemeral,
  ]);
  const key = await globalThis.crypto.subtle.importKey('raw', state.lastKey, 'AES-GCM', false, ['encrypt']);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const cipher = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
    key,
    new TextEncoder().encode(JSON.stringify(plaintext)),
  );
  const out = new Uint8Array(12 + cipher.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(cipher), 12);
  return new Response(out, { status: 200 });
}

test('Cinejoy directo: orden 4K→Nebula, salta el máster 404 y entrega HLS con subtítulos', async () => {
  const wasm = fakeCrushWasm();
  const seenPaths = [];
  const { fetchImpl } = mock({
    'api.wing.st/servers': () => json([
      { name: 'Nebula', status: 'ok' },
      { name: 'Alpha', status: 'ok', '4k': true },
      { name: 'Dead', status: 'down' },
    ]),
    'api.wing.st/g': async (url, init) => {
      const request = JSON.parse(new TextDecoder().decode(init.body));
      seenPaths.push(request.path);
      if (request.path === '/Alpha/movie') {
        return wingGateResponse(wasm.state, {
          status: 200,
          data: { stream: [{ playlist: 'https://cdn.example/cj/dead.m3u8', captions: [] }] },
        });
      }
      return wingGateResponse(wasm.state, {
        status: 200,
        data: {
          stream: [{
            playlist: 'https://cdn.example/cj/master.m3u8',
            captions: [
              { type: 'vtt', id: 'English', url: 'https://subs.example/en.vtt', language: 'en' },
              { type: 'vtt', id: 'Spanish', url: 'https://subs.example/es.vtt', language: 'es' },
              { type: 'srt', id: 'Bad', url: 'https://subs.example/bad.srt', language: 'fr' },
            ],
          }],
        },
      });
    },
    'cdn.example/cj/dead.m3u8': () => new Response('gone', { status: 404 }),
  });
  const streams = await resolveStreams('movie', 'tmdb:278', {
    providers: ['cinejoy'], fetchImpl, validateMs: 0, cinejoyWasm: wasm.exports,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, 'Cinejoy · HLS');
  assert.equal(streams[0].url, 'https://cdn.example/cj/master.m3u8');
  assert.match(streams[0].title, /Nebula/);
  assert.equal(streams[0].subtitles.length, 2);
  assert.deepEqual(seenPaths, ['/Alpha/movie', '/Nebula/movie']);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://cinejoy.pk/');
});

test('Cinejoy directo: en series manda S/E como strings a /{servidor}/series', async () => {
  const wasm = fakeCrushWasm();
  const seen = [];
  const { fetchImpl } = mock({
    'api.wing.st/servers': () => json([{ name: 'Nebula', status: 'ok' }]),
    'api.wing.st/g': async (url, init) => {
      const request = JSON.parse(new TextDecoder().decode(init.body));
      seen.push(request);
      return wingGateResponse(wasm.state, {
        status: 200,
        data: { stream: [{ playlist: 'https://cdn.example/cj/ep.m3u8', captions: [] }] },
      });
    },
  });
  const streams = await resolveStreams('series', 'cinejoy:1399:1:2', {
    providers: ['cinejoy'], fetchImpl, validateMs: 0, cinejoyWasm: wasm.exports,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/cj/ep.m3u8');
  assert.deepEqual(seen, [{ path: '/Nebula/series', payload: { tmdb: 1399, season: '1', episode: '2' } }]);
});

// ——— Mapple: sesión con cookies, PoW, hosters propios y subtítulos Wyzie ———

function leadingZeroBits(bytes) {
  let count = 0;
  for (const byte of bytes) {
    if (byte === 0) { count += 8; continue; }
    for (let bit = 7; bit >= 0; bit -= 1) {
      if ((byte & (1 << bit)) !== 0) return count;
      count += 1;
    }
    return count;
  }
  return count;
}

function mappleRoutes(seen, { withPow = true } = {}) {
  return {
    'mapple.fun/': () => new Response('<html>mapple</html>', { headers: { 'set-cookie': 'session=s1; Path=/; HttpOnly' } }),
    'mapple.fun/api/request-token': (url, init) => {
      seen.tokenInits.push(init);
      return json({ token: 'rt-1' });
    },
    'mapple.fun/api/playback-init': (url, init) => {
      const body = JSON.parse(init.body);
      seen.initBodies.push(body);
      if (body.pow) return json({ success: true, token: 'pb-1' });
      if (withPow) return json({ requiresPow: true, pow: { challenge: 'reto-maple', difficulty: 10, challengeId: 'cid-9' } });
      return json({ success: true, token: 'pb-1' });
    },
    'mapple.fun/api/encrypt': (url, init) => {
      const body = JSON.parse(init.body);
      seen.encryptBodies.push(body);
      if (body.data.source === 'mapple') return json({ url: '/api/stream-encrypted?source=mapple' });
      if (body.data.source === 's25') return json({ url: '/api/stream-encrypted?source=s25' });
      return json({});
    },
    'mapple.fun/api/stream-encrypted': (url) => {
      seen.streamUrls.push(url);
      if (url.searchParams.get('source') === 'mapple') {
        return json({ success: true, data: { stream_url: 'https://cdn.example/mapple/zeus.m3u8' } });
      }
      return json({ success: true, data: { stream_url: 'https://cdn.example/mapple/poseidon.mp4' } });
    },
    'sub.wyzie.io/search': (url) => {
      seen.subCalls.push(url);
      return json([
        { url: 'https://subs.example/en.vtt', language: 'english', isHearingImpaired: false },
        { url: 'https://subs.example/es.vtt', language: 'spanish', isHearingImpaired: true },
      ]);
    },
  };
}

function newMappleSeen() {
  return { tokenInits: [], initBodies: [], encryptBodies: [], streamUrls: [], subCalls: [] };
}

test('Mapple directo: sesión, reto PoW, hosters Zeus/Poseidon y subtítulos', async () => {
  const seen = newMappleSeen();
  const { fetchImpl } = mock(mappleRoutes(seen));
  const streams = await resolveStreams('movie', 'tmdb:278', { providers: ['mapple'], fetchImpl, validateMs: 0 });
  const mine = streams.filter((s) => s.name.startsWith('Mapple'));
  assert.equal(mine.length, 2);
  const byUrl = Object.fromEntries(mine.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.example/mapple/zeus.m3u8'].name, 'Mapple · HLS');
  assert.equal(byUrl['https://cdn.example/mapple/poseidon.mp4'].name, 'Mapple · MP4');
  assert.match(byUrl['https://cdn.example/mapple/zeus.m3u8'].title, /Zeus/);
  assert.match(byUrl['https://cdn.example/mapple/poseidon.mp4'].title, /Poseidon/);
  assert.deepEqual(mine[0].subtitles.map((s) => s.lang).sort(), ['en', 'es']);
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, 'https://mapple.fun/');
  // Sesión: la cookie de la portada acompaña al token de petición.
  assert.match(seen.tokenInits[0].headers.Cookie || '', /session=s1/);
  assert.equal(seen.tokenInits[0].method, 'POST');
  assert.equal(seen.tokenInits[0].body, '');
  // PoW: segunda llamada con challengeId y nonce que cumple la dificultad.
  assert.equal(seen.initBodies.length, 2);
  assert.equal(seen.initBodies[1].pow.challengeId, 'cid-9');
  const hash = createHash('sha256').update(`reto-maple${seen.initBodies[1].pow.nonce}`).digest();
  assert.ok(leadingZeroBits(hash) >= 10, 'el nonce resuelve el reto');
  // Firma por hoster y URL de stream con ambos tokens.
  const zeusSign = seen.encryptBodies.find((b) => b.data.source === 'mapple');
  assert.equal(zeusSign.endpoint, 'stream-encrypted');
  assert.equal(zeusSign.requestToken, 'rt-1');
  assert.deepEqual(
    { mediaId: zeusSign.data.mediaId, mediaType: zeusSign.data.mediaType, tv_slug: zeusSign.data.tv_slug },
    { mediaId: 278, mediaType: 'movie', tv_slug: '' },
  );
  assert.ok(seen.streamUrls.every((u) => u.searchParams.get('requestToken') === 'rt-1' && u.searchParams.get('token') === 'pb-1'));
  assert.equal(seen.subCalls[0].searchParams.get('id'), '278');
});

test('Mapple: el token sale de /api/ui/session si el reproductor lo sirve', async () => {
  const seen = newMappleSeen();
  const routes = {
    ...mappleRoutes(seen, { withPow: false }),
    'mapple.fun/api/ui/session': () => json({ token: 'rt-ui' }),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveStreams('movie', 'tmdb:278', { providers: ['mapple'], fetchImpl, validateMs: 0 });
  assert.ok(streams.some((st) => st.url === 'https://cdn.example/mapple/zeus.m3u8'));
  const sign = seen.encryptBodies.find((b) => b.data.source === 'mapple');
  assert.equal(sign.requestToken, 'rt-ui');
  assert.equal(seen.tokenInits.length, 0, 'el endpoint antiguo no hizo falta');
});

test('Mapple directo: serie sin PoW manda tv_slug y S/E a Wyzie', async () => {
  const seen = newMappleSeen();
  const { fetchImpl } = mock(mappleRoutes(seen, { withPow: false }));
  const streams = await resolveStreams('series', 'mapple:1399:1:2', { providers: ['mapple'], fetchImpl, validateMs: 0 });
  assert.ok(streams.some((s) => s.url === 'https://cdn.example/mapple/zeus.m3u8'));
  assert.equal(seen.initBodies.length, 1, 'sin reto no hay segunda llamada');
  const sign = seen.encryptBodies.find((b) => b.data.source === 'mapple');
  assert.deepEqual(
    { mediaType: sign.data.mediaType, tv_slug: sign.data.tv_slug },
    { mediaType: 'tv', tv_slug: '1-2' },
  );
  assert.equal(seen.subCalls[0].searchParams.get('season'), '1');
  assert.equal(seen.subCalls[0].searchParams.get('episode'), '2');
});

test('Mapple sin sesión no entrega el enlace externo (embeds prohibidos)', async () => {
  const sinRed = async () => { throw new Error('sin red'); };
  assert.deepEqual(await resolveStreams('movie', 'tmdb:278', { providers: ['mapple'], fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveStreams('series', 'mapple:1399:2:5', { providers: ['mapple'], fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveStreams('series', 'https://mapple.fun/watch/tv/1399-1-1', { providers: ['mapple'], fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveStreams('movie', 'https://mapple.fun/movie/278', { providers: ['mapple'], fetchImpl: sinRed }), []);
  // El parseo de las formas de URL sigue vivo aunque no se entregue enlace.
  assert.deepEqual(parseMappleUrl('https://mapple.fun/watch/tv/1399-1-1'), { tmdbId: '1399', kind: 'series', season: 1, episode: 1 });
  assert.deepEqual(parseMappleUrl('https://mapple.fun/movie/278'), { tmdbId: '278', kind: 'movie', season: undefined, episode: undefined });
});

test('Mapple convierte IMDb con Cinemeta antes de abrir la sesión', async () => {
  const seen = newMappleSeen();
  const { fetchImpl } = mock({
    ...mappleRoutes(seen, { withPow: false }),
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });
  const streams = await resolveStreams('movie', 'tt0111161', { providers: ['mapple'], fetchImpl, validateMs: 0 });
  assert.ok(streams.some((s) => s.url === 'https://cdn.example/mapple/zeus.m3u8'));
  assert.equal(seen.initBodies[0].mediaId, 278);
});
