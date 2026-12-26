// Pelispanda (pelispanda.org, tema «wpreact»): casado por tmdb_id/score,
// embeds vimeos/VOE a directo, solo Latino/Castellano y selección del
// episodio pedido. Todo con respuestas simuladas, sin salir a la red.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PELISPANDA_MIN_SCORE,
  findPelispandaItem,
  pelispandaApi,
  pelispandaBase,
  pelispandaEmbeds,
  pelispandaItemType,
  pelispandaRelatedKind,
  resolvePelispanda,
} from '../src/pelispanda.js';
import { resolveStreams, EXTRA_PROVIDERS } from '../src/resolve.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;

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
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

const CINEMETA_FIGHT = () => json({
  meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
});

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
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}

const API = 'pelispanda.org/wp-json/wpreact/v1';

test('rutas y tipos del sitio (API wpreact)', () => {
  assert.equal(pelispandaBase({ pelispandaBase: 'https://pelispanda.org/' }), 'https://pelispanda.org');
  assert.equal(pelispandaApi('https://pelispanda.org'), 'https://pelispanda.org/wp-json/wpreact/v1');
  assert.deepEqual(pelispandaItemType('movie'), ['pelicula', 'película']);
  assert.deepEqual(pelispandaItemType('series'), ['serie', 'anime']);
  assert.equal(pelispandaRelatedKind('pelicula'), 'movie');
  assert.equal(pelispandaRelatedKind('serie'), 'serie');
  assert.equal(pelispandaRelatedKind('anime'), 'anime');
  assert.ok(EXTRA_PROVIDERS.pelispanda, 'pelispanda debe estar registrado');
});

test('embeds: solo Latino/Castellano y solo el episodio pedido', () => {
  const related = {
    embeds: [
      { url: 'https://vimeos.net/embed-lat.html', lang: 'Latino', quality: 'Full HD' },
      { url: 'https://vimeos.net/embed-cast.html', lang: 'Castellano', quality: '1080p' },
      { url: 'https://vimeos.net/embed-sub.html', lang: 'Subtitulado', quality: '1080p' },
      { url: 'https://vimeos.net/embed-eng.html', lang: 'Inglés' },
      { url: 'magnet:?xt=urn:btih:deadbeef', lang: 'Latino' },
    ],
  };
  const movie = pelispandaEmbeds(related, 'movie', undefined, undefined);
  assert.deepEqual(movie.map((e) => e.url), ['https://vimeos.net/embed-lat.html', 'https://vimeos.net/embed-cast.html']);
  const ep = pelispandaEmbeds({ embeds: [
    { url: 'https://vimeos.net/embed-s1e1.html', lang: 'Latino', season: 1, episode: 1 },
    { url: 'https://vimeos.net/embed-s1e2.html', lang: 'Latino', season: 1, episode: 2 },
  ] }, 'series', 1, 2);
  assert.deepEqual(ep.map((e) => e.url), ['https://vimeos.net/embed-s1e2.html']);
});

test('Pelispanda: película por slug → vimeos a HLS directo', async () => {
  const routes = {
    [`${API}/search`]: json({
      results: [
        { slug: 'matrix', title: 'Matrix', original_title: 'The Matrix', year: '1999', type: 'pelicula', tmdb_id: '603' },
        { slug: 'matrix-recargado', title: 'Matrix recargado', original_title: 'The Matrix Reloaded', year: '2003', type: 'pelicula', tmdb_id: '604' },
      ],
    }),
    [`${API}/movie/matrix/related`]: json({
      embeds: [
        { url: 'https://vimeos.net/embed-lat.html', lang: 'Latino', quality: 'Full HD' },
        { url: 'https://vimeos.net/embed-sub.html', lang: 'Subtitulado', quality: 'Full HD' },
      ],
    }),
    'vimeos.net/embed-lat.html': packEval('var links={"hls4":"https://cdnpp.example/hls/master.m3u8"};', [
      'https://cdnpp.example/hls/master.m3u8',
      'hls4',
    ]),
    'cdnpp.example/hls/master.m3u8': MASTER,
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolvePelispanda('movie', 'pelispanda:matrix', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnpp.example/hls/high.m3u8');
  assert.equal(streams[0].name, 'Pelispanda · Latino · 1080p · HLS');
  assert.match(streams[0].title, /Latino/);
  assert.match(streams[0].title, /Vimeos/);
  assert.equal(streams[0].audioLanguage, 'es');
});

test('Pelispanda: serie por slug entrega solo el episodio pedido', async () => {
  const routes = {
    [`${API}/search`]: json({
      results: [{ slug: 'breaking-bad', title: 'Breaking Bad', year: '2008', type: 'serie', tmdb_id: '1396' }],
    }),
    [`${API}/serie/breaking-bad/related`]: json({
      embeds: [
        { url: 'https://vimeos.net/embed-s1e1.html', lang: 'Latino', quality: '1080p', season: 1, episode: 1 },
        { url: 'https://vimeos.net/embed-s1e3.html', lang: 'Latino', quality: '1080p', season: 1, episode: 3 },
      ],
      downloads: [{ url: 'magnet:?xt=urn:btih:deadbeef', lang: 'Latino' }],
    }),
    'vimeos.net/embed-s1e3.html': packEval('file:"https://cdnpp.example/s1e3.mp4";', ['https://cdnpp.example/s1e3.mp4', 'file']),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolvePelispanda('series', 'pelispanda:breaking-bad:1:3', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnpp.example/s1e3.mp4');
  assert.equal(streams[0].name, 'Pelispanda · Latino · 1080p · MP4');
  assert.match(streams[0].title, /S01E03/);
});

test('Pelispanda: sin coincidencia clara no se entrega nada', async () => {
  const routes = {
    [`${API}/search`]: json({
      results: [{ slug: 'otra-cosa', title: 'Otra cosa completamente distinta', year: '2015', type: 'pelicula' }],
    }),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolvePelispanda('movie', 'pelispanda:matrix', { fetchImpl });
  assert.deepEqual(streams, []);
  assert.ok(!calls.some((c) => c.url.pathname.includes('/related')), 'no debe pedir embeds sin coincidencia');
});

test('Pelispanda: el embed externo nunca sale si no hay medio directo', async () => {
  const routes = {
    [`${API}/search`]: json({ results: [{ slug: 'matrix', title: 'Matrix', year: '1999', type: 'pelicula' }] }),
    [`${API}/movie/matrix/related`]: json({
      embeds: [{ url: 'https://desconocido.example/e/abc', lang: 'Latino', quality: '1080p' }],
    }),
    'desconocido.example/e/abc': html('<html><body>sin reproductor</body></html>'),
  };
  const { fetchImpl } = mock(routes);
  assert.deepEqual(await resolvePelispanda('movie', 'pelispanda:matrix', { fetchImpl }), []);
});

test('Pelispanda: sin red devuelve [] (nunca el embed)', async () => {
  const sinRed = async () => { throw new Error('sin red'); };
  assert.deepEqual(await resolvePelispanda('movie', 'pelispanda:tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolvePelispanda('series', 'pelispanda:tt0944947:1:1', { fetchImpl: sinRed }), []);
});

test('Pelispanda: ID por IMDb casa por tmdb_id de Cinemeta y entra al fan-out', async () => {
  const routes = {
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    [`${API}/search`]: json({
      results: [
        { slug: 'el-club-de-la-pelea', title: 'El club de la pelea', original_title: 'Fight Club', year: '1999', type: 'pelicula', tmdb_id: '550' },
        { slug: 'fight-club-2', title: 'Fight Club 2', year: '2024', type: 'pelicula', tmdb_id: '999' },
      ],
    }),
    [`${API}/movie/el-club-de-la-pelea/related`]: json({
      embeds: [{ url: 'https://vimeos.net/embed-fc.html', lang: 'Latino', quality: '1080p' }],
    }),
    'vimeos.net/embed-fc.html': packEval('var links={"hls4":"https://cdnfc.example/hls/master.m3u8"};', [
      'https://cdnfc.example/hls/master.m3u8',
      'hls4',
    ]),
    'cdnfc.example/hls/master.m3u8': MASTER,
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['pelispanda'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Pelispanda'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.equal(mine[0].url, 'https://cdnfc.example/hls/high.m3u8');
});

test('Pelispanda: findPelispandaItem usa el score mínimo y el tipo pedido', async () => {
  const routes = {
    [`${API}/search`]: json({
      results: [
        { slug: 'matrix-serie', title: 'Matrix', year: '1999', type: 'serie' },
        { slug: 'matrix', title: 'Matrix', year: '1999', type: 'pelicula' },
      ],
    }),
  };
  const { fetchImpl } = mock(routes);
  const info = { names: ['Matrix'], year: 1999 };
  const item = await findPelispandaItem('https://pelispanda.org', info, 'movie', { fetchImpl });
  assert.equal(item.slug, 'matrix');
  assert.ok(PELISPANDA_MIN_SCORE > 0);
});
