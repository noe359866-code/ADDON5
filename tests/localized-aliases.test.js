// Regresiones para catálogos latinos que indexan el nombre localizado, no el
// título original devuelto por Cinemeta. Todo el tráfico es un mock local.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLaMovie, titleInfoFromSlug } from '../src/lamovie.js';
import { findPelispandaItem } from '../src/pelispanda.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function packEval(js, words) {
  let packed = js;
  words.forEach((word, i) => { packed = packed.split(word).join(i.toString(36)); });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url);
    if (route !== undefined) return html(String(route));
    return html('', 404);
  };
  return { calls, fetchImpl };
}

const CINEMETA_FIGHT = () => json({
  meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
});

const SUGGEST_FIGHT = () => json({
  titles: [{ title: 'El Club de la Pelea', url: '/movie/el-club-de-la-pelea-1999', year: 1999, type: 'movie' }],
});

test('slugs de catálogo separan el año de la consulta de búsqueda', () => {
  assert.deepEqual(titleInfoFromSlug('el-club-de-la-pelea-1999'), {
    names: ['el club de la pelea'], year: 1999,
  });
  assert.deepEqual(titleInfoFromSlug('matrix'), { names: ['matrix'], year: undefined });
});

test('LaMovie usa el alias localizado sólo tras fallar el título original y valida año/tipo', async () => {
  const searches = [];
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'demo.moviemaster.lat/api/suggest': SUGGEST_FIGHT,
    'lamovie.org/wp-api/v1/search': (url) => {
      const q = url.searchParams.get('q');
      searches.push(q);
      if (q === 'Fight Club') return json({ error: true, message: 'empty' });
      if (q === 'El Club de la Pelea') {
        return json({ data: { posts: [{
          _id: '26724', type: 'movies', title: 'El Club de la Pelea (1999)',
          original_title: 'Fight Club', slug: 'el-club-de-la-pelea-1999', release_date: '1999-10-15',
        }] } });
      }
      return json({ error: true, message: 'empty' });
    },
    'lamovie.org/wp-api/v1/player': (url) => json({
      data: { embeds: url.searchParams.get('postId') === '26724'
        ? [{ url: 'https://hlswish.com/e/alias', lang: 'Latino', quality: '1080p' }]
        : [] },
    }),
    'hlswish.com/e/alias': packEval('file:"https://cdnlm.example/alias.mp4";', ['https://cdnlm.example/alias.mp4', 'file']),
  });

  const streams = await resolveLaMovie('movie', 'lamovie:tt0137523', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnlm.example/alias.mp4');
  assert.deepEqual(searches, ['Fight Club', 'El Club de la Pelea']);
  assert.ok(calls.some((url) => url.host === 'demo.moviemaster.lat' && url.searchParams.get('q') === 'Fight Club'));
  assert.ok(calls.some((url) => url.pathname === '/wp-api/v1/player' && url.searchParams.get('postId') === '26724'));
});

test('LaMovie no acepta una coincidencia localizada con otro año', async () => {
  let playerRequested = false;
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'demo.moviemaster.lat/api/suggest': SUGGEST_FIGHT,
    'lamovie.org/wp-api/v1/search': (url) => url.searchParams.get('q') === 'Fight Club'
      ? json({ error: true, message: 'empty' })
      : json({ data: { posts: [{
        _id: 'wrong', type: 'movies', title: 'El Club de la Pelea (2001)',
        original_title: 'Fight Club', release_date: '2001-01-01',
      }] } }),
    'lamovie.org/wp-api/v1/player': () => { playerRequested = true; return json({ data: { embeds: [] } }); },
  });

  assert.deepEqual(await resolveLaMovie('movie', 'lamovie:tt0137523', { fetchImpl }), []);
  assert.equal(playerRequested, false);
});

test('Pelispanda comparte el fallback de alias sin abandonar el tmdb_id exacto', async () => {
  const searches = [];
  const { fetchImpl } = mock({
    'demo.moviemaster.lat/api/suggest': SUGGEST_FIGHT,
    'pelispanda.org/wp-json/wpreact/v1/search': (url) => {
      const q = url.searchParams.get('query');
      searches.push(q);
      if (q === 'Fight Club') return json({ results: [] });
      return json({ results: [{
        slug: 'el-club-de-la-pelea-1999', title: 'El Club de la Pelea', original_title: 'Fight Club',
        year: '1999', type: 'pelicula', tmdb_id: '550',
      }] });
    },
  });

  const item = await findPelispandaItem('https://pelispanda.org', {
    names: ['Fight Club'], year: 1999, imdbId: 'tt0137523', tmdbId: '550',
  }, 'movie', { fetchImpl });
  assert.equal(item.slug, 'el-club-de-la-pelea-1999');
  assert.deepEqual(searches, ['Fight Club', 'El Club de la Pelea']);
});
