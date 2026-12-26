import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSeriesMetroOptions, parseSeriesMetroSearch, resolveSeriesMetro,
  seriesmetroIdentityOkay, seriesmetroLanguage,
} from '../src/seriesmetro.js';
import { EXTRA_PROVIDERS, resolveStreams } from '../src/resolve.js';

const BASE = 'https://www3.seriesmetro.net';
const MOVIE_URL = `${BASE}/pelicula/el-club-de-la-lucha/`;
const SERIES_URL = `${BASE}/serie/breaking-bad/`;
const EPISODE_URL = `${BASE}/capitulo/breaking-bad-temporada-1-capitulo-1/`;

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', {
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  }
  if (/\.mpd$/i.test(pathname)) {
    return new Response('<?xml version="1.0"?><MPD></MPD>', { headers: { 'content-type': 'application/dash+xml' } });
  }
  const buffer = Buffer.alloc(64, 0);
  buffer.write('ftypisom', 4, 'ascii');
  return new Response(buffer, { status: 206, headers: { 'content-type': 'video/mp4' } });
}

function nuvioFixture(type, id, meta) {
  const config = encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'US' }));
  return {
    [`catalog.nuvio.tv/${config}/meta/${type}/${id}.json`]: () => json({ meta }),
  };
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) {
      return route && typeof route === 'object' ? json(route) : html(String(route));
    }
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}

function packEval(js, words) {
  let packed = js;
  words.forEach((word, i) => { packed = packed.split(word).join(i.toString(36)); });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

function optionsHtml(trid, trtype) {
  const labels = ['Latino', 'Castellano', 'VOSE'];
  return labels.map((label, index) => `
    <a href="#options-${index}"><span class="server">Fastream - ${label}</span></a>
    <div id="options-${index}" class="video aa-tb hdd">
      <iframe src="${BASE}/" data-src="${BASE}/?trembed=${index}&amp;trid=${trid}&amp;trtype=${trtype}"></iframe>
    </div>`).join('');
}

const MOVIE_PAGE = `<html><body><h1>El club de la lucha (1999)</h1>
  <span class="year fa-calendar">1999</span>${optionsHtml('10627', '1')}</body></html>`;
const SERIES_PAGE = `<html><body><h1>Ver Breaking Bad Serie Completa en Espanol Latino - SeriesMetro</h1>
  <span class="year">2008</span><a data-post="10456" data-season="1">Season 1</a>
  <a href="${EPISODE_URL}">1x1</a></body></html>`;
const EPISODE_PAGE = `<html><body><h1>Breaking Bad Temporada 1 Capitulo 1</h1>
  <span class="year">2008</span>${optionsHtml('25241', '2')}</body></html>`;
const MOVIE_SEARCH = `<article><a href="/pelicula/el-club-de-la-lucha/"><h2>El club de la lucha</h2></a><span class="year">1999</span></article>`;
const SERIES_SEARCH = `<article><a href="/serie/breaking-bad/"><h2>Breaking Bad</h2></a><span class="year">2008</span></article>`;

function fastreamRoutes() {
  const routes = {};
  for (const [name, path] of Object.entries({ lat: 'lat', cast: 'cast', sub: 'sub', episode: 'episode' })) {
    const master = `https://cdn.example/hls/${path}/master.m3u8`;
    routes[`fastream.to/embed-${name}.html`] = packEval(`file:"${master}";`, [master, 'file']);
    routes[`cdn.example/hls/${path}/master.m3u8`] = MASTER;
  }
  return routes;
}

function movieRoutes() {
  return {
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': () => json({ meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' } }),
    ...nuvioFixture('movie', 'tt0137523', {
      id: 'tt0137523', type: 'movie', name: 'El club de la lucha', releaseInfo: '1999',
      links: [
        { category: 'source', url: 'https://www.themoviedb.org/movie/550' },
        { category: 'source', url: 'https://www.imdb.com/title/tt0137523/' },
      ],
    }),
    'www3.seriesmetro.net/': (url) => {
      if (url.searchParams.has('trembed')) {
        const names = { 0: 'lat', 1: 'cast', 2: 'sub' };
        return html(`<div class="Video"><iframe src="https://fastream.to/embed-${names[url.searchParams.get('trembed')]}.html"></iframe></div>`);
      }
      return html(MOVIE_SEARCH);
    },
    'www3.seriesmetro.net/pelicula/el-club-de-la-lucha/': html(MOVIE_PAGE),
    ...fastreamRoutes(),
  };
}

function seriesRoutes() {
  return {
    'v3-cinemeta.strem.io/meta/series/tt0903747.json': () => json({ meta: { name: 'Breaking Bad', moviedb_id: '1396', releaseInfo: '2008' } }),
    ...nuvioFixture('series', 'tt0903747', {
      id: 'tt0903747', type: 'series', name: 'Breaking Bad', releaseInfo: '2008',
      links: [
        { category: 'source', url: 'https://www.themoviedb.org/tv/1396' },
        { category: 'source', url: 'https://www.imdb.com/title/tt0903747/' },
      ],
    }),
    'www3.seriesmetro.net/': (url) => {
      if (url.searchParams.has('trembed')) {
        const names = { 0: 'episode', 1: 'cast', 2: 'sub' };
        return html(`<div class="Video"><iframe src="https://fastream.to/embed-${names[url.searchParams.get('trembed')]}.html"></iframe></div>`);
      }
      return html(SERIES_SEARCH);
    },
    'www3.seriesmetro.net/serie/breaking-bad/': html(SERIES_PAGE),
    'www3.seriesmetro.net/wp-admin/admin-ajax.php': (url, init) => {
      assert.equal(init.method, 'POST');
      assert.match(String(init.body), /action=action_select_season/);
      assert.match(String(init.body), /post=10456/);
      assert.match(String(init.body), /season=1/);
      return html(`<a href="${EPISODE_URL}">1x1</a>`);
    },
    'www3.seriesmetro.net/capitulo/breaking-bad-temporada-1-capitulo-1/': html(EPISODE_PAGE),
    ...fastreamRoutes(),
  };
}

test('SeriesMetro parser conserva trembed, prioriza data-src y distingue VOSE', () => {
  const options = parseSeriesMetroOptions(MOVIE_PAGE, BASE);
  assert.deepEqual(options.map((option) => [option.id, option.lang]), [
    ['0', 'Latino'], ['1', 'Castellano'], ['2', null],
  ]);
  assert.equal(options[0].url, `${BASE}/?trembed=0&trid=10627&trtype=1`);
  assert.equal(seriesmetroLanguage('Fastream -Latino'), 'Latino');
  assert.equal(seriesmetroLanguage('Fastream -Castellano'), 'Castellano');
  assert.equal(seriesmetroLanguage('Español Latino'), 'Latino');
  assert.equal(seriesmetroLanguage('Lat / Cast / Sub'), null);
  assert.equal(seriesmetroLanguage('Latino / Sub'), null);
  assert.equal(seriesmetroLanguage('VOSE'), null);
  const results = parseSeriesMetroSearch(MOVIE_SEARCH, BASE, 'movie');
  assert.equal(results.length, 1);
  assert.equal(results[0].url, MOVIE_URL);
  assert.equal(results[0].year, '1999');
});

test('SeriesMetro reconstruye placeholders sólo con parámetros compartidos', () => {
  const labels = ['Fastream -Latino', 'Fastream -Castellano', 'Fastream -VOSE'];
  const page = `${labels.map((label, index) => `<a href="#options-${index + 1}"><span class="server">${label}</span></a>`).join('')}
    ${labels.map((_, index) => `<div id="options-${index + 1}"><iframe data-src="${BASE}/"></iframe></div>`).join('')}
    <script>var player = "${BASE}/?trembed=0&amp;trid=10627&amp;trtype=1";</script>`;
  const options = parseSeriesMetroOptions(page, BASE);
  assert.deepEqual(options.map((option) => [option.id, option.trembed, option.lang]), [
    ['1', '0', 'Latino'], ['2', '1', 'Castellano'], ['3', '2', null],
  ]);
  assert.equal(options[0].url, `${BASE}/?trembed=0&trid=10627&trtype=1`);
  assert.deepEqual(parseSeriesMetroOptions(page.replace('?trembed=0&amp;trid=10627&amp;trtype=1', ''), BASE), []);
});

test('SeriesMetro exige identidad compatible antes de aceptar una ficha', () => {
  const info = { names: ['Fight Club', 'El club de la lucha'], year: 1999, tmdbId: '550' };
  assert.equal(seriesmetroIdentityOkay({ title: 'El club de la lucha', year: '1999' }, info, 'movie'), true);
  assert.equal(seriesmetroIdentityOkay({ title: 'Otra pelicula', year: '2005' }, info, 'movie'), false);
  assert.equal(seriesmetroIdentityOkay({ title: 'Fight Club', year: '2005' }, info, 'movie'), false);
  assert.equal(seriesmetroIdentityOkay({ title: 'El club de la lucha' }, info, 'movie'), false);
  assert.equal(seriesmetroIdentityOkay({ title: 'Breaking Bad Temporada 1 Capitulo 1', year: '2008' }, { names: ['Breaking Bad'], year: 2008 }, 'series'), true);
});

test('SeriesMetro película: ficha → trembed → Fastream → HLS, sin pedir VOSE', async () => {
  const { calls, fetchImpl } = mock(movieRoutes());
  const streams = await resolveStreams('movie', 'tt0137523', {
    providers: ['seriesmetro'], fetchImpl, nuvioFallback: false,
  });
  const mine = streams.filter((stream) => stream.name.startsWith('SeriesMetro'));
  assert.equal(mine.length, 2, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdn.example/hls/lat/high.m3u8');
  assert.equal(mine[1].url, 'https://cdn.example/hls/cast/high.m3u8');
  assert.match(mine[0].name, /Latino/);
  assert.match(mine[1].name, /Castellano/);
  assert.equal(mine[0].audioLanguage, 'es');
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, MOVIE_URL);
  assert.match(mine[0].behaviorHints.proxyHeaders.request['Accept-Language'], /es-ES/);
  assert.ok(!calls.some(({ url }) => url.searchParams.get('trembed') === '2'), 'VOSE no debe pedirse');
  assert.ok(calls.some(({ url }) => url.hostname === 'catalog.nuvio.tv'), 'debe obtener el alias localizado para el IMDb');
  assert.equal(typeof EXTRA_PROVIDERS.seriesmetro, 'function');
});

test('SeriesMetro serie: admin-ajax elige S01E01 y entrega el episodio', async () => {
  const { calls, fetchImpl } = mock(seriesRoutes());
  const streams = await resolveSeriesMetro('series', 'tt0903747:1:1', { fetchImpl, nuvioFallback: false });
  assert.equal(streams.length, 2, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdn.example/hls/episode/high.m3u8');
  assert.match(streams[0].title, /S01E01/);
  const ajax = calls.find(({ url }) => url.pathname === '/wp-admin/admin-ajax.php');
  assert.ok(ajax, 'debe consultar action_select_season');
  assert.ok(calls.some(({ url }) => url.pathname === '/capitulo/breaking-bad-temporada-1-capitulo-1/'));
  assert.ok(calls.some(({ url }) => url.hostname === 'catalog.nuvio.tv'), 'debe consultar el alias de la serie');
  assert.ok(!calls.some(({ url }) => url.searchParams.get('trembed') === '2'));
});

test('SeriesMetro acepta un slug propio y hereda el año validado de la serie', async () => {
  const movie = mock(movieRoutes());
  const movieStreams = await resolveSeriesMetro('movie', 'seriesmetro:el-club-de-la-lucha', {
    fetchImpl: movie.fetchImpl, nuvioFallback: false,
  });
  assert.equal(movieStreams.length, 2, JSON.stringify(movieStreams));

  const routes = seriesRoutes();
  routes['www3.seriesmetro.net/capitulo/breaking-bad-temporada-1-capitulo-1/'] = html(
    EPISODE_PAGE.replace('<span class="year">2008</span>', ''),
  );
  const episode = mock(routes);
  const episodeStreams = await resolveSeriesMetro('series', 'tt0903747:1:1', {
    fetchImpl: episode.fetchImpl, nuvioFallback: false,
  });
  assert.equal(episodeStreams.length, 2, JSON.stringify(episodeStreams));
});

test('SeriesMetro rechaza una ficha de otro título/año sin pedir embeds', async () => {
  const routes = movieRoutes();
  routes['www3.seriesmetro.net/pelicula/el-club-de-la-lucha/'] = html(`<h1>Otra pelicula (2005)</h1><span class="year">2005</span>${optionsHtml('10627', '1')}`);
  const { calls, fetchImpl } = mock(routes);
  const streams = await resolveSeriesMetro('movie', 'tt0137523', { fetchImpl, nuvioFallback: false });
  assert.deepEqual(streams, []);
  assert.ok(!calls.some(({ url }) => url.searchParams.has('trembed')));
});

test('SeriesMetro sin red devuelve [] y no entrega embeds externos', async () => {
  const fetchImpl = async () => { throw new Error('sin red'); };
  assert.deepEqual(await resolveSeriesMetro('movie', 'tt0137523', { fetchImpl }), []);
});
