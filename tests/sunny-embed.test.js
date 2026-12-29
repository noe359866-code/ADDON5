// Tests del extractor "sunny" (shell JS de VidHigh/StreamWish nueva
// generación): el medio llega por /api/stream?s=<slug> -> data.stream.
// Fixtures locales: acreditan el cableado y el orden de preferencia del
// bundle, no la disponibilidad real de los hosts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHostStream, hostLabelOf, isVidHighHost } from '../src/hostextract.js';

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function json(data) {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
}
function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    return html('', 404);
  };
  return { calls, fetchImpl };
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

test('VidHigh: reconocimiento de host y etiqueta', () => {
  assert.equal(isVidHighHost('vidhigh-player.com'), true);
  assert.equal(isVidHighHost('vidhigh-stream.com'), true);
  assert.equal(isVidHighHost('vidhide.com'), false);
  assert.equal(hostLabelOf('https://vidhigh-stream.com/e/x'), 'VidHigh');
  assert.equal(hostLabelOf('https://vibuxer.com/e/x'), 'Streamwish');
});

test('VidHigh: /api/stream con prefer hls resuelve la mejor variante del master', async () => {
  const { fetchImpl } = mock({
    'vidhigh-player.com/api/stream': () => json({
      data: { title: 'x', stream: { prefer: 'hls', hls: 'https://cdn.example/v/master.m3u8', tiktok: 'https://cdn.example/v/t.mp4' } },
    }),
    'cdn.example/v/master.m3u8': () => new Response(MASTER),
    'cdn.example/v/high.m3u8': () => new Response('#EXTM3U\n#EXT-X-ENDLIST\n'),
  });
  const out = await extractHostStream('https://vidhigh-player.com/eAbC123xYz9', 'https://pelispedia.mov/vidurl/tt0137523', { fetchImpl });
  assert.equal(out?.url, 'https://cdn.example/v/high.m3u8');
  assert.equal(out?.label, 'VidHigh');
  assert.equal(out?.height, 1080);
});

test('VidHigh: sin prefer manda tiktok (orden del bundle)', async () => {
  const { fetchImpl } = mock({
    'vidhigh-player.com/api/stream': () => json({
      data: { stream: { tiktok: 'https://cdn.example/v/t.mp4', hls: 'https://cdn.example/v/master.m3u8' } },
    }),
  });
  const out = await extractHostStream('https://vidhigh-player.com/eAbC123xYz9', 'https://x.test/', { fetchImpl });
  assert.equal(out?.url, 'https://cdn.example/v/t.mp4');
});

test('VidHigh: config sin stream en el origen corta los espejos (retención idéntica)', async () => {
  const cfg = () => json({ data: { title: 'x', poster: 'https://vidhigh-stream.com/img/a/b/poster.jpg' } });
  const { fetchImpl, calls } = mock({
    'vidhigh-player.com/api/stream': cfg,
    'vidhigh-stream.com/api/stream': cfg,
    'vidhigh-embed.com/api/stream': cfg,
  });
  const out = await extractHostStream('https://vidhigh-player.com/eAbC123xYz9', 'https://x.test/', { fetchImpl });
  assert.equal(out, null);
  // Una sola llamada: la config sin stream es retención anti-bot y los
  // espejos devuelven la misma forma; insistir quema el presupuesto.
  assert.equal(calls.filter(({ url }) => url.pathname === '/api/stream').length, 1);
});

test('VidHigh: tras error en el origen sí se prueba el espejo', async () => {
  const { fetchImpl, calls } = mock({
    'vidhigh-player.com/api/stream': () => html('', 404),
    'vidhigh-stream.com/api/stream': () => json({ data: { stream: { direct: 'https://cdn.example/v/mirror.mp4' } } }),
  });
  const out = await extractHostStream('https://vidhigh-player.com/eAbC123xYz9', 'https://x.test/', { fetchImpl });
  assert.equal(out?.url, 'https://cdn.example/v/mirror.mp4');
  assert.equal(out?.label, 'VidHigh');
  assert.equal(calls.filter(({ url }) => url.pathname === '/api/stream').length, 2);
});

test('StreamWish nueva generación: sin links/file, el medio llega por /api/stream', async () => {
  const { fetchImpl } = mock({
    'vibuxer.com/e/CODE123ab': () => html('<html><title>Loading</title><script src="/assets/index-x.js"></script></html>'),
    'vibuxer.com/api/stream': () => json({ data: { stream: { direct: 'https://cdn.example/movie.mp4' } } }),
  });
  const out = await extractHostStream('https://vibuxer.com/e/CODE123ab', 'https://entrepeliculasyseries.nz/vidurl/tt0137523', { fetchImpl });
  assert.equal(out?.url, 'https://cdn.example/movie.mp4');
  assert.equal(out?.label, 'Streamwish');
});

test('hglink.to: el legado (rewrite a vibuxer) sin medio cae a la API sunny propia', async () => {
  const { fetchImpl } = mock({
    'vibuxer.com/e/CODE123ab': () => html('<html>shell</html>'),
    'hglink.to/e/CODE123ab': () => html('<html>Loading</html>'),
    'hglink.to/api/stream': () => html('', 522),
    'vibuxer.com/api/stream': () => json({ data: { stream: { prefer: 'hls', hls: 'https://cdn.example/v/master.m3u8' } } }),
    'cdn.example/v/master.m3u8': () => new Response(MASTER),
    'cdn.example/v/high.m3u8': () => new Response('#EXTM3U\n#EXT-X-ENDLIST\n'),
  });
  const out = await extractHostStream('https://hglink.to/e/CODE123ab', 'https://x.test/', { fetchImpl });
  assert.equal(out?.url, 'https://cdn.example/v/high.m3u8');
  assert.equal(out?.label, 'Streamwish');
});
