// Pruebas de MP4Hydra: búsqueda por título con failover entre .org/.top,
// POST /info2 y servidores en orden (auto primero). Solo películas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

// La validación de streams sondea las URLs finales: las rutas de medio no
// declaradas sirven un medio válido mínimo (playlist o cabecera MP4) para
// que la sonda las verifique como vivas, igual que un CDN real.
const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  }
  if (/\.mpd$/i.test(pathname)) {
    return new Response('<?xml version="1.0"?><MPD></MPD>', { headers: { 'content-type': 'application/dash+xml' } });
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
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return json(route);
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false, streams: [] });
  };
  return { calls, fetchImpl };
}

const SEARCH_HTML = (slug, title, year) => `
<div class="search-details"><a href="https://mp4hydra.org/watch/${slug}">${title} (${year})</a></div>
<div class="search-details"><a href="https://mp4hydra.org/watch/other-film">Other Film (2001)</a></div>`;

const INFO = {
  playlist: [{ src: '/video/abc123.mp4', label: '1080p' }],
  servers: {
    srv1: 'https://mp4hydra.org',
    srv2: 'https://cdn2.example',
    auto: 'srv1',
  },
};

test('mp4hydra busca por título (IMDb vía Cinemeta) y monta los servidores con auto primero', async () => {
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': { meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } },
    'mp4hydra.org/search': (url) => {
      assert.equal(url.searchParams.get('q'), 'The Matrix');
      return html(SEARCH_HTML('the-matrix-1999', 'The Matrix', '1999'));
    },
    'mp4hydra.org/info2': (url, init) => {
      assert.equal(init.method, 'POST');
      assert.match(String(init.body), /%7B%22s%22%3A%22the-matrix-1999%22%2C%22t%22%3A%22movie%22%7D/);
      assert.equal(url.searchParams.get('v'), '8');
      return json(INFO);
    },
  });
  const streams = await resolveStreams('movie', 'tt0133093', { providers: ['mp4hydra'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('MP4Hydra'));
  assert.equal(mine.length, 2, 'servidor auto + el resto');
  assert.equal(mine[0].name, 'MP4Hydra · 1080p');
  assert.equal(mine[0].url, 'https://mp4hydra.org/video/abc123.mp4');
  assert.equal(mine[1].url, 'https://cdn2.example/video/abc123.mp4');
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, 'https://mp4hydra.org/');
  const order = calls.filter(({ url }) => url.pathname === '/search' || url.pathname === '/info2').map(({ url }) => url.pathname);
  assert.deepEqual(order, ['/search', '/info2']);
});

test('mp4hydra hace failover a mp4hydra.top si .org no responde', async () => {
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': { meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } },
    'mp4hydra.org/search': () => html('Please wait while we rebuild...', 503),
    'mp4hydra.top/search': (url) => html(SEARCH_HTML('the-matrix-1999', 'The Matrix', '1999')),
    'mp4hydra.top/info2': () => json({ ...INFO, servers: { srv1: 'https://mp4hydra.top', auto: 'srv1' } }),
  });
  const streams = await resolveStreams('movie', 'tt0133093', { providers: ['mp4hydra'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('MP4Hydra'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].url, 'https://mp4hydra.top/video/abc123.mp4');
  const hosts = calls.filter(({ url }) => url.pathname === '/search').map(({ url }) => url.host);
  assert.deepEqual(hosts, ['mp4hydra.org', 'mp4hydra.top'], 'primero .org, luego .top');
});

test('mp4hydra acepta enlaces /watch directos y no resuelve series', async () => {
  const direct = mock({
    'mp4hydra.top/info2': () => json(INFO),
  });
  const streams = await resolveStreams('movie', 'https://mp4hydra.top/watch/inception-2010', {
    providers: ['mp4hydra'], fetchImpl: direct.fetchImpl,
  });
  assert.ok(streams.some((s) => s.url === 'https://mp4hydra.org/video/abc123.mp4'));
  assert.ok(!direct.calls.some(({ url }) => url.pathname === '/search'), 'sin búsqueda con slug directo');

  const series = mock({});
  const none = await resolveStreams('series', 'tt0944947:1:1', { providers: ['mp4hydra'], fetchImpl: series.fetchImpl });
  assert.deepEqual(none, []);
  assert.ok(!series.calls.some(({ url }) => url.host.includes('mp4hydra')), 'las series no existen en el sitio');
});
