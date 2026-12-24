import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import { resolveTungTube, tungBase, tungEnabled } from '../src/tungtube.js';

const BASE = 'https://media.tung.download';

function jsonResponse(payload, init = {}) {
  return {
    ok: init.status ? init.status < 400 : true,
    status: init.status || 200,
    headers: { get: () => 'application/json' },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function recorder(payload, init) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return typeof payload === 'function' ? payload(String(url)) : jsonResponse(payload, init);
  };
  return { calls, fetchImpl };
}

test('la consulta usa el contrato /api/streams con IMDb y cabeceras de navegador', async () => {
  const { calls, fetchImpl } = recorder({ streams: [{ url: 'https://cdn.tung.example/1080.m3u8', name: '1080p' }] });
  const streams = await resolveTungTube('movie', 'tt0133093', { fetchImpl });

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(`${url.origin}${url.pathname}`, `${BASE}/api/streams`);
  assert.equal(url.searchParams.get('type'), 'movie');
  assert.equal(url.searchParams.get('imdb'), 'tt0133093');
  const headers = calls[0].options.headers;
  assert.match(headers['User-Agent'], /Chrome/);
  assert.equal(headers.Accept, 'application/json');
  assert.equal(headers.Referer, `${BASE}/`);
  assert.equal(headers.Origin, BASE);

  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, 'TungTube · 1080p');
  assert.equal(streams[0].url, 'https://cdn.tung.example/1080.m3u8');
});

test('las series envían temporada y episodio', async () => {
  const { calls, fetchImpl } = recorder({ streams: [] });
  await resolveTungTube('series', 'tt0944947:1:2', { fetchImpl });
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('type'), 'series');
  assert.equal(url.searchParams.get('imdb'), 'tt0944947');
  assert.equal(url.searchParams.get('season'), '1');
  assert.equal(url.searchParams.get('episode'), '2');
});

test('sanea títulos, hints y subtítulos; deduplica y corta en5', async () => {
  const payload = {
    streams: [
      { url: 'https://cdn.tung.example/a.m3u8', name: '1080p', title: '<b>Latino</b> · 1080p', behaviorHints: { notWebReady: true, evil: 'x', videoSize: 'no' }, subtitles: [{ url: 'https://cdn.tung.example/a.es.vtt', language: 'es' }] },
      { url: 'https://cdn.tung.example/a.m3u8', name: 'duplicado' },
      { url: 'http://inseguro.example/a.m3u8', name: 'sin https' },
      { url: 'https://cdn.tung.example/b.mp4', name: '720p' },
      { url: 'https://cdn.tung.example/c.m3u8', name: '4K' },
      { url: 'https://cdn.tung.example/d.m3u8', name: 'otra' },
      { url: 'https://cdn.tung.example/e.m3u8', name: 'quinta' },
      { url: 'https://cdn.tung.example/f.m3u8', name: 'sexta' },
    ],
  };
  const { fetchImpl } = recorder(payload);
  const streams = await resolveTungTube('movie', 'tt0133093', { fetchImpl });

  assert.equal(streams.length, 5, 'máximo5 streams');
  assert.deepEqual(streams.map((s) => s.url), [
    'https://cdn.tung.example/a.m3u8',
    'https://cdn.tung.example/b.mp4',
    'https://cdn.tung.example/c.m3u8',
    'https://cdn.tung.example/d.m3u8',
    'https://cdn.tung.example/e.m3u8',
  ]);
  assert.equal(streams[0].title, 'Latino · 1080p');
  assert.deepEqual(streams[0].behaviorHints, { notWebReady: true }, 'solo claves válidas');
  assert.equal(streams[0].subtitles[0].lang, 'es');
  assert.equal(streams[2].name, 'TungTube · 4K');
});

test('IDs TMDb, slugs y cadenas rotas devuelven [] sin red', async () => {
  for (const id of ['tmdb:278', 'gnulahd:el-club-de-la-pelea', 'https://mp4hydra.org/watch/x', '4movie:550']) {
    const { calls, fetchImpl } = recorder({ streams: [] });
    const streams = await resolveTungTube('movie', id, { fetchImpl });
    assert.deepEqual(streams, [], id);
    assert.equal(calls.length, 0, `sin fetch para ${id}`);
  }
  const { fetchImpl } = recorder({ streams: [] });
  assert.deepEqual(await resolveTungTube('movie', 'tt0133093', { fetchImpl, tungEnabled: false }), []);
  assert.deepEqual(await resolveTungTube('movie', 'basura', { fetchImpl }), []);
});

test('respuestas rotas,500 o sin streams devuelven []', async () => {
  for (const payload of [null, {}, { streams: 'no' }, { streams: [{ url: 'javascript:alert(1)' }] }]) {
    const { fetchImpl } = recorder(payload);
    assert.deepEqual(await resolveTungTube('movie', 'tt0133093', { fetchImpl }), []);
  }
  const { fetchImpl } = recorder({}, { status: 500 });
  assert.deepEqual(await resolveTungTube('movie', 'tt0133093', { fetchImpl }), []);
  const failing = async () => { throw new Error('red caída'); };
  assert.deepEqual(await resolveTungTube('movie', 'tt0133093', { fetchImpl: failing }), []);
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
    const { calls, fetchImpl } = recorder({ streams: [] });
    assert.deepEqual(await resolveTungTube('movie', 'tt0133093', { fetchImpl }), []);
    assert.equal(calls.length, 0, 'apagado: sin red');
  } finally {
    if (previous === undefined) delete process.env.TUNGTUBE_DISABLED;
    else process.env.TUNGTUBE_DISABLED = previous;
  }
});

test('el trace anota la aportación de TungTube', async () => {
  const okTrace = [];
  const { fetchImpl } = recorder({ streams: [{ url: 'https://cdn.tung.example/x.m3u8', name: '1080p' }] });
  await resolveTungTube('movie', 'tt0133093', { fetchImpl, trace: okTrace });
  assert.deepEqual(okTrace, ['tungtube: 1 streams']);

  const errTrace = [];
  const failing = async () => { throw new Error('500 del servidor'); };
  await resolveTungTube('movie', 'tt0133093', { fetchImpl: failing, trace: errTrace });
  // fetchText nunca lanza: queda la línea propia de「sin respuesta」más el
  // detalle de http.js en el trace.
  assert.ok(errTrace.some((line) => /^tungtube: 0 streams sin respuesta$/.test(line)), `trace: ${errTrace.join(' | ')}`);
  assert.ok(errTrace.some((line) => line.includes('media.tung.download')), `trace: ${errTrace.join(' | ')}`);
});

test('el fan-out incluye TungTube tras el primario y deduplica', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    if (String(url).includes('tung')) {
      return jsonResponse({ streams: [{ url: 'https://cdn.tung.example/único.m3u8', name: '1080p' }] });
    }
    return jsonResponse({ streams: [] });
  };
  const streams = await resolveStreams('movie', 'tt0133093', {
    providers: ['sevenmovies', 'dramahq', 'movy', 'cinesrc', 'oneflow', 'mp4hydra', 'tungtube'],
    fetchImpl,
  });
  assert.ok(seen.some((url) => url.includes('media.tung.download')), 'TungTube consultado');
  assert.ok(streams.some((s) => s.url === 'https://cdn.tung.example/único.m3u8'));
  assert.equal(streams.filter((s) => s.url === 'https://cdn.tung.example/único.m3u8').length, 1);
});
