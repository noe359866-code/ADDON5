// PlayLatinSRC: ficha con token → /api/resolve → embed empaquetado → HLS/MP4
// directo con el Referer del hoster. Todo con respuestas simuladas.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  playlatinsrcBase,
  playlatinsrcLanguage,
  playlatinsrcMedia,
  playlatinsrcPageUrl,
  playlatinsrcResolveBody,
  playlatinsrcSources,
  playlatinsrcToken,
  resolvePlaylatinsrc,
} from '../src/playlatinsrc.js';
import { EXTRA_PROVIDERS } from '../src/resolve.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', {
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  }
  const buf = Buffer.alloc(64, 0);
  buf.write('ftypisom', 4, 'ascii');
  return new Response(buf, { status: 206, headers: { 'content-type': 'video/mp4' } });
}

function packEval(js, words) {
  let packed = js;
  words.forEach((word, i) => {
    packed = packed.split(word).join(i.toString(36));
  });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts)$/i;

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}

const FICHA_HTML = '<html><body><div id="player" data-resolve-token="bW92aWV8dHQwMTM3NTIzfDE3OTgyNTgxMDA"></div></body></html>';
const FICHA_MOVIE = html(FICHA_HTML);
const EMBED_HLS = packEval('var l={"hls4":"https://r1.dropcdn.io/hls2/03/00017/kuh2wg9o4af7_o/master.m3u8?t=abc"};', [
  'https://r1.dropcdn.io/hls2/03/00017/kuh2wg9o4af7_o/master.m3u8?t=abc',
  'hls4',
]);
const EMBED_MP4 = packEval('MDCore.wurl="//mxcontent.net/v/abc123.mp4";', ['//mxcontent.net/v/abc123.mp4']);

test('rutas, token y cuerpo de la API', () => {
  assert.equal(playlatinsrcBase({ playlatinsrcBase: 'https://playlatinsrc.co/' }), 'https://playlatinsrc.co');
  assert.equal(
    playlatinsrcPageUrl('https://playlatinsrc.co', { kind: 'movie', id: 'tt0137523' }),
    'https://playlatinsrc.co/custom/movie/tt0137523?lang=latino',
  );
  assert.equal(
    playlatinsrcPageUrl('https://playlatinsrc.co/', { kind: 'series', id: 'tt0944947', season: 1, episode: 2 }),
    'https://playlatinsrc.co/custom/serial/tt0944947/1/2?lang=latino',
  );
  assert.equal(playlatinsrcToken(FICHA_HTML), 'bW92aWV8dHQwMTM3NTIzfDE3OTgyNTgxMDA');
  assert.equal(playlatinsrcToken('<div data-resolve-token="a&amp;b"></div>'), 'a&b');
  assert.equal(playlatinsrcToken('<div>sin token</div>'), '');
  assert.deepEqual(playlatinsrcResolveBody({ kind: 'series', id: 'tt0944947', season: 2, episode: 3, token: 'T' }), {
    type: 'tv',
    id: 'tt0944947',
    season: '2',
    episode: '3',
    mode: 'custom',
    token: 'T',
  });
  assert.deepEqual(playlatinsrcResolveBody({ kind: 'movie', id: 'tt1', season: 9, episode: 9, token: 'T' }), {
    type: 'movie',
    id: 'tt1',
    season: '1',
    episode: '1',
    mode: 'custom',
    token: 'T',
  });
  assert.equal(playlatinsrcLanguage('latino'), 'Latino');
  assert.equal(playlatinsrcLanguage(''), 'Latino');
  assert.equal(playlatinsrcLanguage('castellano'), 'Castellano');
  assert.equal(playlatinsrcLanguage('subtitulado'), '');
  assert.ok(EXTRA_PROVIDERS.playlatinsrc, 'playlatinsrc debe estar registrado');
});

test('sources: latino antes que castellano, por rank, sin basura', () => {
  const payload = {
    sources: [
      { url: 'https://mxdrop.to/e/cast', version: 'castellano', rank: 1, name: 'mixdrop.ag' },
      { url: 'https://superplayer.ws/e/lat2', version: 'latino', rank: 2, name: 'supervideo.tv' },
      { url: 'https://dr0pstream.com/e/lat1', version: 'latino', rank: 1, name: 'dropload.io' },
      { url: 'https://dr0pstream.com/e/lat1', version: 'latino', rank: 1, name: 'dropload.io' },
      { url: 'https://doodstream.com/e/sub', version: 'subtitulado', rank: 1, name: 'doodstream.com' },
      { url: 'magnet:?xt=urn:btih:deadbeef', version: 'latino', rank: 1 },
    ],
  };
  assert.deepEqual(
    playlatinsrcSources(payload, 'movie').map((s) => s.url),
    ['https://dr0pstream.com/e/lat1', 'https://superplayer.ws/e/lat2', 'https://mxdrop.to/e/cast'],
  );
  const many = { sources: Array.from({ length: 9 }, (_, i) => ({ url: `https://h${i}.example/e/x`, version: 'latino', rank: i })) };
  assert.equal(playlatinsrcSources(many, 'movie').length, 6);
  const episodic = {
    sources: [
      { url: 'https://h1.example/e/s1e1', version: 'latino', season: 1, episode: 1 },
      { url: 'https://h1.example/e/s1e2', version: 'latino', season: 1, episode: 2 },
    ],
  };
  assert.deepEqual(playlatinsrcSources(episodic, 'series', 1, 2).map((s) => s.url), ['https://h1.example/e/s1e2']);
});

test('medio dentro del embed: packer con m3u8, wurl de mixdrop y vacío', () => {
  assert.deepEqual(playlatinsrcMedia(EMBED_HLS), {
    url: 'https://r1.dropcdn.io/hls2/03/00017/kuh2wg9o4af7_o/master.m3u8?t=abc',
    format: 'HLS',
  });
  assert.deepEqual(playlatinsrcMedia(EMBED_MP4), { url: 'https://mxcontent.net/v/abc123.mp4', format: 'MP4' });
  assert.equal(playlatinsrcMedia('<html>cargando…</html>'), null);
});

test('película: ficha → API → HLS del CDN y MP4 de mixdrop', async () => {
  const routes = {
    'playlatinsrc.co/custom/movie/tt0137523': FICHA_MOVIE,
    'playlatinsrc.co/api/resolve': json({
      ok: true,
      imdb_id: 'tt0137523',
      title: 'El club de la lucha',
      sources: [
        { name: 'dropload.io', url: 'https://dr0pstream.com/e/kuh2wg9o4af7', version: 'latino', rank: 1 },
        { name: 'mixdrop.ag', url: 'https://mxdrop.to/e/r6d9opwzu66jrl', version: 'latino', rank: 4 },
      ],
    }),
    'dr0pstream.com/e/kuh2wg9o4af7': EMBED_HLS,
    'mxdrop.to/e/r6d9opwzu66jrl': EMBED_MP4,
    'r1.dropcdn.io/hls2/03/00017/kuh2wg9o4af7_o/master.m3u8': MASTER,
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolvePlaylatinsrc('movie', 'playlatinsrc:tt0137523', { fetchImpl });
  assert.equal(streams.length, 2, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://r1.dropcdn.io/hls2/03/00017/kuh2wg9o4af7_o/high.m3u8');
  assert.equal(streams[0].name, 'PlayLatinSRC · Latino · 1080p · HLS');
  assert.match(streams[0].title, /dr0pstream\.com/);
  assert.equal(streams[0].audioLanguage, 'es');
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://dr0pstream.com/');
  assert.equal(streams[1].url, 'https://mxcontent.net/v/abc123.mp4');
  assert.equal(streams[1].behaviorHints.proxyHeaders.request.Referer, 'https://mxdrop.to/');
  const apiCall = calls.find((c) => c.url.pathname === '/api/resolve');
  assert.equal(apiCall.init.method, 'POST');
  assert.equal(JSON.parse(apiCall.init.body).imdb_id, undefined);
  assert.equal(JSON.parse(apiCall.init.body).token.length > 0, true);
});

test('la API sirve otra película: no se entrega nada', async () => {
  const routes = {
    'playlatinsrc.co/custom/movie/tt0137523': FICHA_MOVIE,
    'playlatinsrc.co/api/resolve': json({
      ok: true,
      imdb_id: 'tt0085862',
      sources: [{ name: 'dropload.io', url: 'https://dr0pstream.com/e/otra', version: 'latino', rank: 1 }],
    }),
    'dr0pstream.com/e/otra': EMBED_HLS,
  };
  const { fetchImpl } = mock(routes);
  assert.deepEqual(await resolvePlaylatinsrc('movie', 'playlatinsrc:tt0137523', { fetchImpl }), []);
});

test('serie: el episodio pedido, con sources sin versión (se asumen latino)', async () => {
  const routes = {
    'playlatinsrc.co/custom/serial/tt0944947/1/1': html('<div data-resolve-token="dHZ8dHQwOTQ0OTQ3"></div>'),
    'playlatinsrc.co/api/resolve': json({
      ok: true,
      imdb_id: 'tt0944947',
      season: 1,
      episode: 1,
      title: 'Juego de tronos Se acerca el invierno',
      sources: [{ name: 'dropload.io', url: 'https://dr0pstream.com/e/46ffnt2tnwxv', rank: 1 }],
    }),
    'dr0pstream.com/e/46ffnt2tnwxv': packEval('var l={"hls2":"https://r1.dropcdn.io/hls2/03/00030/46ffnt2tnwxv_n/master.m3u8"}', [
      'https://r1.dropcdn.io/hls2/03/00030/46ffnt2tnwxv_n/master.m3u8',
      'hls2',
    ]),
    'r1.dropcdn.io/hls2/03/00030/46ffnt2tnwxv_n/master.m3u8': MASTER,
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolvePlaylatinsrc('series', 'playlatinsrc:tt0944947:1:1', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].title, /S01E01/);
  assert.equal(streams[0].audiolanguage ?? streams[0].audioLanguage, 'es');

  const wrong = {
    ...routes,
    'playlatinsrc.co/api/resolve': json({
      ok: true,
      imdb_id: 'tt0944947',
      season: 1,
      episode: 5,
      sources: [{ name: 'dropload.io', url: 'https://dr0pstream.com/e/46ffnt2tnwxv', rank: 1 }],
    }),
  };
  const second = mock(wrong);
  assert.deepEqual(await resolvePlaylatinsrc('series', 'playlatinsrc:tt0944947:1:1', { fetchImpl: second.fetchImpl }), []);
});

test('sin token, sin fuentes o sin medio directo no se devuelve nada', async () => {
  const sinToken = mock({ 'playlatinsrc.co/custom/movie/tt0137523': html('<div>sin player</div>') });
  assert.deepEqual(await resolvePlaylatinsrc('movie', 'playlatinsrc:tt0137523', { fetchImpl: sinToken.fetchImpl }), []);

  const sinFuentes = mock({
    'playlatinsrc.co/custom/movie/tt0137523': FICHA_MOVIE,
    'playlatinsrc.co/api/resolve': json({ ok: false, error: 'not_found' }),
  });
  assert.deepEqual(await resolvePlaylatinsrc('movie', 'playlatinsrc:tt0137523', { fetchImpl: sinFuentes.fetchImpl }), []);

  const embedRoto = mock({
    'playlatinsrc.co/custom/movie/tt0137523': FICHA_MOVIE,
    'playlatinsrc.co/api/resolve': json({
      ok: true,
      imdb_id: 'tt0137523',
      sources: [{ name: 'dropload.io', url: 'https://dr0pstream.com/e/roto', version: 'latino', rank: 1 }],
    }),
    'dr0pstream.com/e/roto': html('<html>File not found</html>'),
  });
  assert.deepEqual(await resolvePlaylatinsrc('movie', 'playlatinsrc:tt0137523', { fetchImpl: embedRoto.fetchImpl }), []);
});

test('un TMDb sin IMDb asociado no se inventa', async () => {
  const sinKey = mock({});
  assert.deepEqual(await resolvePlaylatinsrc('movie', 'playlatinsrc:603', { fetchImpl: sinKey.fetchImpl }), []);
});

test('series sin temporada/episodio no resuelven', async () => {
  const { fetchImpl } = mock({});
  assert.deepEqual(await resolvePlaylatinsrc('series', 'playlatinsrc:tt0944947', { fetchImpl }), []);
});
