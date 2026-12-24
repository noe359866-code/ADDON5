import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import { resolveTungTube, tungBase, tungEnabled } from '../src/tungtube.js';

const BASE = 'https://media.tung.download';

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

/**
 * Router de fetch: responde según método + URL. `routes` recibe la URL y
 * devuelve el payload (o { status } para forzar un código HTTP).
 */
function router(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });
    for (const [pattern, handler] of Object.entries(routes)) {
      if (target.includes(pattern)) {
        const result = typeof handler === 'function' ? handler(target, options) : handler;
        if (result && result.__raw) return result.__raw;
        const { status = 200, ...payload } = result || {};
        return jsonResponse(payload, status);
      }
    }
    throw new Error(`URL no mockeada: ${target}`);
  };
  return { calls, fetchImpl };
}

const MATRIX_LIST = {
  items: [{
    info_hash: 'a'.repeat(40),
    magnet: 'magnet:?xt=urn:btih:aaaa',
    title: 'The.Matrix.1999.1080p.BluRay.x264',
    quality: '1080p',
    cached: true,
    size: 1234,
  }],
};

test('lista + play: contrato TMDB, cabeceras y hints', async () => {
  const trace = [];
  const { calls, fetchImpl } = router({
    '/api/streams/movie/278': MATRIX_LIST,
    '/api/title/movie/278': { title: 'The Matrix', year: 1999 },
    '/api/play': { state: 'ready', url: 'https://cdn.tung.example/file.m3u8', file: 'The.Matrix.1999.1080p.BluRay.x264.mkv', size: 1234 },
  });

  const streams = await resolveTungTube('movie', 'tmdb:278', { fetchImpl, trace });

  const listCall = calls.find((c) => c.url.includes('/api/streams/movie/278'));
  assert.ok(listCall, 'consulta de lista');
  assert.ok(listCall.url.endsWith('/api/streams/movie/278?hevc=1'), listCall.url);
  assert.equal(listCall.options.headers.Referer, `${BASE}/`);
  assert.match(listCall.options.headers['User-Agent'], /Chrome/);
  assert.equal(listCall.options.headers.Accept, 'application/json');

  const playCall = calls.find((c) => c.url.endsWith('/api/play'));
  assert.ok(playCall, 'consulta de play');
  assert.equal(playCall.options.method, 'POST');
  assert.equal(playCall.options.headers['Content-Type'], 'application/json');
  assert.equal(playCall.options.headers.Origin, BASE);
  const body = JSON.parse(playCall.options.body);
  assert.equal(body.info_hash, 'a'.repeat(40));
  assert.equal(body.magnet, 'magnet:?xt=urn:btih:aaaa');
  assert.equal(body.tmdb, '278');
  assert.equal(body.media, 'movie');
  assert.equal(body.direct, true);
  assert.equal(body.hevc, 1);

  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, 'TungTube · 1080p');
  assert.equal(streams[0].url, 'https://cdn.tung.example/file.m3u8');
  assert.equal(streams[0].behaviorHints.bingeGroup, 'tungtube');
  assert.equal(streams[0].behaviorHints.videoSize, 1234);
  assert.deepEqual(trace, ['tungtube: 1 streams']);
});

test('series:season/episode en lista y play, y archivo de otro episodio se reintenta', async () => {
  let playCalls = 0;
  const { calls, fetchImpl } = router({
    '/api/streams/tv/1399': { items: [{ info_hash: 'b'.repeat(40), magnet: 'magnet:?xt=urn:btih:bbbb', title: 'GoT.S01', quality: '1080p', cached: true }] },
    '/api/title/tv/1399': { title: 'Game of Thrones', year: 2011 },
    '/api/play': () => {
      playCalls += 1;
      // Primera respuesta: archivo de otro episodio; segunda: el correcto.
      return playCalls === 1
        ? { state: 'ready', url: 'https://cdn.tung.example/wrong.m3u8', file: 'GoT.S01E05.1080p.mkv' }
        : { state: 'ready', url: 'https://cdn.tung.example/right.m3u8', file: 'GoT.S01E02.1080p.mkv' };
    },
  });

  const streams = await resolveTungTube('series', 'tmdb:1399:1:2', { fetchImpl });

  const listCall = calls.find((c) => c.url.includes('/api/streams/tv/1399'));
  assert.ok(listCall.url.includes('season=1'), listCall.url);
  assert.ok(listCall.url.includes('episode=2'), listCall.url);
  const playCall = calls.find((c) => c.url.endsWith('/api/play'));
  const body = JSON.parse(playCall.options.body);
  assert.equal(body.season, 1);
  assert.equal(body.episode, 2);
  assert.equal(body.media, 'tv');

  assert.equal(playCalls, 2, 'reintenta con el archivo del episodio pedido');
  assert.deepEqual(streams.map((s) => s.url), ['https://cdn.tung.example/right.m3u8']);
});

test('preparando se sondea hasta que el servidor queda ready', async () => {
  let playCalls = 0;
  const { fetchImpl } = router({
    '/api/streams/movie/550': { items: [{ info_hash: 'c'.repeat(40), magnet: 'magnet:?xt=urn:btih:cccc', title: 'Fight.Club.1999.1080p', quality: '1080p', owned: true }] },
    '/api/title/movie/550': { title: 'Fight Club', year: 1999 },
    '/api/play': () => {
      playCalls += 1;
      return playCalls === 1
        ? { state: 'preparing', progress: 40 }
        : { state: 'ready', url: 'https://cdn.tung.example/ready.m3u8', file: 'Fight.Club.1999.1080p.mkv' };
    },
  });

  const streams = await resolveTungTube('movie', 'tmdb:550', { fetchImpl });
  assert.equal(playCalls, 2, 'sondeo tras preparing');
  assert.deepEqual(streams.map((s) => s.url), ['https://cdn.tung.example/ready.m3u8']);
});

test('IMDb pasa por Cinemeta y usa el TMDb resultante', async () => {
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/movie/tt0133093': { meta: { moviedb_id: '603' } },
    '/api/streams/movie/603': MATRIX_LIST,
    '/api/title/movie/603': { title: 'The Matrix', year: 1999 },
    '/api/play': { state: 'ready', url: 'https://cdn.tung.example/m.m3u8', file: 'The.Matrix.1999.1080p.mkv' },
  });

  const streams = await resolveTungTube('movie', 'tt0133093', { fetchImpl });
  assert.ok(calls.some((c) => c.url.includes('v3-cinemeta.strem.io')), 'cinemeta consultado');
  assert.ok(calls.some((c) => c.url.includes('/api/streams/movie/603')), 'lista con el tmdb de cinemeta');
  assert.equal(streams.length, 1);
});

test('403 de Cloudflare, respuestas rotas y not_out devuelven [] con trace', async () => {
  const blocked = async () => jsonResponse({ error: 'challenge' }, 403);
  const trace1 = [];
  assert.deepEqual(await resolveTungTube('movie', 'tmdb:278', { fetchImpl: blocked, trace: trace1 }), []);
  assert.ok(trace1.some((line) => line.startsWith('tungtube: 0 streams sin respuesta')), trace1.join(' | '));

  const { fetchImpl: html } = router({
    '/api/streams/': { __raw: { ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => ({}), text: async () => '<!DOCTYPE html><html>Just a moment…' } },
  });
  const trace2 = [];
  assert.deepEqual(await resolveTungTube('movie', 'tmdb:278', { fetchImpl: html, trace: trace2 }), []);
  assert.ok(trace2.some((line) => line.startsWith('tungtube: 0 streams no-JSON=')), trace2.join(' | '));

  const { fetchImpl: empty } = router({
    '/api/streams/': { items: [], not_out: true },
  });
  const trace3 = [];
  assert.deepEqual(await resolveTungTube('movie', 'tmdb:278', { fetchImpl: empty, trace: trace3 }), []);
  assert.ok(trace3.some((line) => line.includes('not_out')), trace3.join(' | '));
});

test('IDs ajenos y proveedor desactivado no tocan la red', async () => {
  for (const id of ['gnulahd:el-club-de-la-pelea', 'https://mp4hydra.org/watch/x', 'basura']) {
    const { calls, fetchImpl } = router({});
    assert.deepEqual(await resolveTungTube('movie', id, { fetchImpl }), [], id);
    assert.equal(calls.length, 0, `sin fetch para ${id}`);
  }
  const { calls, fetchImpl } = router({});
  assert.deepEqual(await resolveTungTube('movie', 'tmdb:278', { fetchImpl, tungEnabled: false }), []);
  assert.equal(calls.length, 0, 'apagado: sin red');
});

test('TUNGTUBE_BASE cambia la base y TUNGTUBE_DISABLED la apaga', async () => {
  assert.equal(tungBase({ tungBase: 'https://espejo.example/' }), 'https://espejo.example');
  assert.equal(tungBase({}), BASE);
  assert.equal(tungEnabled({}), true);
  assert.equal(tungEnabled({ tungEnabled: false }), false);

  const previous = process.env.TUNGTUBE_DISABLED;
  process.env.TUNGTUBE_DISABLED = '1';
  try {
    assert.equal(tungEnabled({}), false);
    const { calls, fetchImpl } = router({});
    assert.deepEqual(await resolveTungTube('movie', 'tmdb:278', { fetchImpl }), []);
    assert.equal(calls.length, 0, 'apagado: sin red');
  } finally {
    if (previous === undefined) delete process.env.TUNGTUBE_DISABLED;
    else process.env.TUNGTUBE_DISABLED = previous;
  }
});

test('el fan-out incluye TungTube tras el primario y deduplica', async () => {
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/movie/tt0133093': { meta: { moviedb_id: '603' } },
    '/api/streams/': MATRIX_LIST,
    '/api/title/': { title: 'The Matrix', year: 1999 },
    '/api/play': { state: 'ready', url: 'https://cdn.tung.example/unico.m3u8', file: 'The.Matrix.1999.1080p.mkv' },
  });
  const streams = await resolveStreams('movie', 'tt0133093', {
    providers: ['sevenmovies', 'dramahq', 'movy', 'cinesrc', 'oneflow', 'mp4hydra', 'tungtube'],
    fetchImpl,
    validateMs: 0,
  });
  assert.ok(calls.some((c) => c.url.includes('media.tung.download')), 'TungTube consultado');
  const hits = streams.filter((s) => s.url === 'https://cdn.tung.example/unico.m3u8');
  assert.equal(hits.length, 1, 'sin duplicados');
});
