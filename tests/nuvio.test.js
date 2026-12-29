import test from 'node:test';
import assert from 'node:assert/strict';
import { nuvioMeta } from '../src/nuvio.js';
import { getTitleInfo, getTitleInfoByTmdb } from '../src/titleinfo.js';
import { cinemetaMeta } from '../src/tmdbmap.js';
import { localizedTitleAliases } from '../src/lamovie.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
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
    return json({ error: true }, 404);
  };
  return { calls, fetchImpl };
}

function nuvioResponse({ id = 'tt0137523', type = 'movie', name = 'El club de la lucha', tmdb = '550', imdb = id, year = '1999' } = {}) {
  return {
    meta: {
      id,
      type,
      name,
      releaseInfo: year,
      links: [
        ...(tmdb ? [{ name: 'TMDB', category: 'source', url: `https://www.themoviedb.org/${type === 'series' ? 'tv' : 'movie'}/${tmdb}` }] : []),
        ...(imdb ? [{ name: 'IMDb', category: 'source', url: `https://www.imdb.com/title/${imdb}/` }] : []),
      ],
    },
  };
}

const BASE = 'https://nuvio.test';
const opts = (fetchImpl) => ({ fetchImpl, nuvioBase: BASE });

function withoutTmdbToken(t) {
  const token = process.env.TMDB_TOKEN;
  const key = process.env.TMDB_API_KEY;
  delete process.env.TMDB_TOKEN;
  delete process.env.TMDB_API_KEY;
  t.after(() => {
    if (token === undefined) delete process.env.TMDB_TOKEN; else process.env.TMDB_TOKEN = token;
    if (key === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = key;
  });
}

test('Nuvio normaliza ficha IMDb, título localizado y enlace TMDb', async () => {
  const { calls, fetchImpl } = mock({ 'nuvio.test/meta/movie/tt0137523.json': nuvioResponse() });
  const info = await nuvioMeta('movie', 'tt0137523', opts(fetchImpl));
  assert.equal(info.names[0], 'El club de la lucha');
  assert.equal(info.tmdbId, '550');
  assert.equal(info.imdbId, 'tt0137523');
  assert.equal(info.year, '1999');
  assert.equal(calls[0].url.pathname, '/meta/movie/tt0137523.json');
});

test('getTitleInfoByTmdb resuelve tmdb: sin token y devuelve el IMDb canónico', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({ 'nuvio.test/meta/movie/tmdb:550.json': nuvioResponse() });
  const info = await getTitleInfoByTmdb('550', 'movie', opts(fetchImpl));
  assert.deepEqual(info.names, ['El club de la lucha']);
  assert.equal(info.tmdbId, '550');
  assert.equal(info.imdbId, 'tt0137523');
  assert.equal(info.year, 1999);
  const prefixed = await nuvioMeta('movie', 'tmdb:550', opts(fetchImpl));
  assert.equal(prefixed.imdbId, 'tt0137523');
  assert.equal(prefixed.tmdbId, '550');
});

test('TMDB con token tiene prioridad y no consulta los respaldos', async () => {
  const details = {
    id: 550,
    title: 'El club de la lucha',
    original_title: 'Fight Club',
    release_date: '1999-10-15',
  };
  const numeric = mock({
    'api.themoviedb.org/3/movie/550': details,
    'api.themoviedb.org/3/movie/550/external_ids': { imdb_id: 'tt0137523' },
    'nuvio.test/meta/movie/tmdb:550.json': new Error('no debe consultarse Nuvio'),
  });
  const byTmdb = await getTitleInfoByTmdb('tmdb:550', 'movie', {
    ...opts(numeric.fetchImpl), tmdbToken: 'token-de-prueba',
  });
  assert.deepEqual(byTmdb.names, ['El club de la lucha', 'Fight Club']);
  assert.equal(byTmdb.imdbId, 'tt0137523');
  assert.ok(!numeric.calls.some(({ url }) => url.host === 'nuvio.test'));

  const byImdb = mock({
    'api.themoviedb.org/3/find/tt0137523': { movie_results: [{ id: 550 }] },
    'api.themoviedb.org/3/movie/550': details,
    'api.themoviedb.org/3/movie/550/external_ids': { imdb_id: 'tt0137523' },
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': new Error('no debe consultarse Cinemeta'),
    'nuvio.test/meta/movie/tt0137523.json': new Error('no debe consultarse Nuvio'),
  });
  const info = await getTitleInfo('tt0137523', 'movie', {
    ...opts(byImdb.fetchImpl), tmdbToken: 'token-de-prueba',
  });
  assert.deepEqual(info.names, ['El club de la lucha', 'Fight Club']);
  assert.equal(info.imdbId, 'tt0137523');
  assert.ok(!byImdb.calls.some(({ url }) => url.host === 'nuvio.test' || url.host === 'v3-cinemeta.strem.io'));
});

test('getTitleInfo conserva el original de Cinemeta y añade el alias cuando se pide completar', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': {
      meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
    },
    'nuvio.test/meta/movie/tt0137523.json': nuvioResponse(),
  });
  const info = await getTitleInfo('tt0137523', 'movie', { ...opts(fetchImpl), nuvioFallback: true });
  assert.deepEqual(info.names, ['Fight Club', 'El club de la lucha']);
  assert.equal(info.tmdbId, '550');
  assert.equal(info.year, 1999);
});

test('un año contradictorio no mezcla las fichas de Cinemeta y Nuvio', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': {
      meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
    },
    'nuvio.test/meta/movie/tt0137523.json': nuvioResponse({ year: '2001' }),
  });
  const info = await getTitleInfo('tt0137523', 'movie', { ...opts(fetchImpl), nuvioFallback: true });
  assert.deepEqual(info.names, ['Fight Club']);
  assert.equal(info.year, 1999);
});

test('Cinemeta completa el TMDb desde Nuvio cuando no lo declara', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': {
      meta: { name: 'Fight Club', releaseInfo: '1999' },
    },
    'nuvio.test/meta/movie/tt0137523.json': nuvioResponse(),
  });
  const meta = await cinemetaMeta('movie', 'tt0137523', opts(fetchImpl));
  assert.equal(meta.tmdbId, '550');
  assert.equal(meta.imdbId, 'tt0137523');
  assert.ok(meta.names.includes('El club de la lucha'));
});

test('las series usan /tv/<id> y validan el tipo de la ficha', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'nuvio.test/meta/series/tmdb:1396.json': nuvioResponse({ id: 'tt0903747', type: 'series', name: 'Breaking Bad', tmdb: '1396', imdb: 'tt0903747', year: '2008' }),
  });
  const info = await getTitleInfoByTmdb('1396', 'series', opts(fetchImpl));
  assert.equal(info.imdbId, 'tt0903747');
  assert.equal(info.tmdbId, '1396');
  assert.equal(info.year, 2008);
});

test('Nuvio rechaza IDs, enlaces o tipos contradictorios', async () => {
  const wrongImdb = mock({ 'nuvio.test/meta/movie/tt0137523.json': nuvioResponse({ id: 'tt0000000', imdb: 'tt0000000' }) });
  assert.equal(await nuvioMeta('movie', 'tt0137523', opts(wrongImdb.fetchImpl)), null);

  const wrongTmdb = mock({ 'nuvio.test/meta/movie/tmdb:550.json': nuvioResponse({ tmdb: '551' }) });
  assert.equal(await nuvioMeta('movie', '550', opts(wrongTmdb.fetchImpl)), null);

  const wrongType = mock({ 'nuvio.test/meta/movie/tt0137523.json': nuvioResponse({ type: 'series', tmdb: '1396' }) });
  assert.equal(await nuvioMeta('movie', 'tt0137523', opts(wrongType.fetchImpl)), null);
});

test('localizedTitleAliases usa Nuvio solo si MovieMaster no da un alias', async () => {
  const { calls, fetchImpl } = mock({
    'nuvio.test/meta/movie/tt0137523.json': nuvioResponse(),
    'demo.moviemaster.lat/api/suggest': { titles: [] },
  });
  const aliases = await localizedTitleAliases({
    names: ['Fight Club'], year: 1999, imdbId: 'tt0137523', tmdbId: '550',
  }, 'movie', opts(fetchImpl));
  assert.deepEqual(aliases, ['El club de la lucha']);
  assert.ok(calls.some(({ url }) => url.host === 'demo.moviemaster.lat'));
  assert.ok(calls.some(({ url }) => url.host === 'nuvio.test'));
});

test('getTitleInfo: la variante localizada no reutiliza la caché primaria', async (t) => {
  withoutTmdbToken(t);
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url.href);
    if (url.host === 'v3-cinemeta.strem.io') {
      return json({ meta: { id: 'tt0944947', name: 'Game of Thrones', moviedb_id: '1399', releaseInfo: '2011' } });
    }
    if (url.host === 'nuvio.test') {
      return json(nuvioResponse({ id: 'tt0944947', type: 'series', name: 'Juego de tronos', tmdb: '1399', year: '2011' }));
    }
    return json({ error: true }, 404);
  };
  t.after(() => { globalThis.fetch = previousFetch; });
  const primary = await getTitleInfo('tt0944947', 'series', { nuvioBase: BASE });
  const localized = await getTitleInfo('tt0944947', 'series', { nuvioBase: BASE, nuvioFallback: true });
  assert.deepEqual(primary.names, ['Game of Thrones']);
  assert.ok(localized.names.includes('Juego de tronos'), `localizado: ${localized.names}`);
  assert.ok(calls.some((href) => href.includes('catalog') || href.includes('nuvio.test')));
});
