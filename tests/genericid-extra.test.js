// Proveedores indexados por TMDb que antes solo respondían con su propio
// prefijo (`cinemaos:550`, `svstream:550`): con un ID IMDb devolvían [] sin
// una sola petición de red, así que Stremio (que siempre manda IMDb) nunca
// los veía. Ahora se registran como proveedores extra, convierten con
// Cinemeta y consultan su API de verdad.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTRA_PROVIDERS, PRIMARY_PROVIDER_IDS, providerIdHints, resolveStreams } from '../src/resolve.js';
import { resolveCinemaOsExtra } from '../src/cinemaos.js';
import { resolveSvStreamExtra } from '../src/svstream.js';

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const html = (value, status = 200) => new Response(value, { status, headers: { 'content-type': 'text/html' } });
const CINEMETA = 'https://v3-cinemeta.strem.io/meta/';

function cinemeta(kind, imdb, tmdbId, name, year) {
  return json({ meta: { id: imdb, type: kind, name, releaseInfo: String(year), moviedb_id: Number(tmdbId) } });
}

function svstreamMock() {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith(`${CINEMETA}movie/tt0137523`)) return cinemeta('movie', 'tt0137523', 550, 'Fight Club', 1999);
    if (url.startsWith(`${CINEMETA}series/tt0944947`)) return cinemeta('series', 'tt0944947', 1399, 'Game of Thrones', 2011);
    if (url.startsWith('https://streamstart.cfd/Zelos/')) {
      return json({
        title: 'Fixture',
        providers: [{ provider: 'Zelos', sources: [{ url: 'https://lapdog.cfd/x/auto', type: 'hls', quality: 'auto', language: 'English' }] }],
      });
    }
    return html('');
  };
  return { calls, fetchImpl };
}

test('SvStream con ID IMDb: convierte con Cinemeta y consulta su API (película y episodio)', async () => {
  const movie = svstreamMock();
  // strictProviders deja fuera el primario 4movie: aquí se mide solo SvStream.
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['svstream'], strictProviders: ['svstream'], fetchImpl: movie.fetchImpl, validateMs: 0 });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /SvStream/);
  assert.deepEqual(movie.calls.map((call) => call.url), [
    `${CINEMETA}movie/tt0137523.json`,
    'https://streamstart.cfd/Zelos/movie/550?verify=false&b=svstream',
  ]);

  const series = svstreamMock();
  const episodes = await resolveStreams('series', 'tt0944947:1:2', { providers: ['svstream'], strictProviders: ['svstream'], fetchImpl: series.fetchImpl, validateMs: 0 });
  assert.equal(episodes.length, 1);
  assert.match(episodes[0].title, /S01E02/);
  assert.deepEqual(series.calls.map((call) => call.url), [
    `${CINEMETA}series/tt0944947.json`,
    'https://streamstart.cfd/Zelos/tv/1399/1/2?verify=false&b=svstream',
  ]);
});

test('SvStream acepta TMDb con prefijo genérico sin pasar por Cinemeta', async () => {
  const mock = svstreamMock();
  const streams = await resolveSvStreamExtra('movie', 'tmdb:550', { fetchImpl: mock.fetchImpl });
  assert.equal(streams.length, 1);
  assert.deepEqual(mock.calls.map((call) => call.url), ['https://streamstart.cfd/Zelos/movie/550?verify=false&b=svstream']);
});

test('SvStream con su propio prefijo deja el trabajo al primario (cero red)', async () => {
  const sinRed = async (url) => { throw new Error(`no debe consultarse ${url}`); };
  for (const id of ['svstream:550', 'svstream:tv:1399:1:2', 'https://svstream.cc/watch/movie/550']) {
    assert.deepEqual(await resolveSvStreamExtra('movie', id, { fetchImpl: sinRed }), [], id);
  }
});

test('CinemaOS con ID IMDb: convierte con Cinemeta y abre el reproductor correcto', async () => {
  const calls = [];
  const player = 'https://cinemaos.live/player/278';
  const fetchImpl = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith(`${CINEMETA}movie/tt0111161`)) return cinemeta('movie', 'tt0111161', 278, 'The Shawshank Redemption', 1994);
    if (url.startsWith(`${CINEMETA}series/tt0944947`)) return cinemeta('series', 'tt0944947', 1399, 'Game of Thrones', 2011);
    if (url === player) return html('[Video 1](https://bcdnt.example.com/resource/movie-fixture.mp4?sign=a)');
    if (url === 'https://cinemaos.live/player/1399/1/2') return html('[Video 1](https://bcdnt.example.com/resource/episode-fixture.mp4?sign=b)');
    return html('');
  };
  const movie = await resolveCinemaOsExtra('movie', 'tt0111161', { fetchImpl });
  assert.equal(movie.length, 1);
  assert.match(movie[0].url, /movie-fixture\.mp4/);
  assert.ok(calls.includes(player), 'pide el reproductor por TMDb');

  const episode = await resolveCinemaOsExtra('series', 'tt0944947:1:2', { fetchImpl });
  assert.equal(episode.length, 1);
  assert.match(episode[0].url, /episode-fixture\.mp4/);
  assert.ok(calls.includes('https://cinemaos.live/player/1399/1/2'));
});

test('CinemaOS con su propio prefijo o URL no duplica al primario', async () => {
  const sinRed = async (url) => { throw new Error(`no debe consultarse ${url}`); };
  for (const id of ['cinemaos:278', 'cinemaos:tv:1399:1:2', 'https://cinemaos.live/player/278']) {
    assert.deepEqual(await resolveCinemaOsExtra('movie', id, { fetchImpl: sinRed }), [], id);
  }
});

test('CinemaOS y SvStream quedan registrados como extra sin perder su rol de primario', () => {
  assert.equal(typeof EXTRA_PROVIDERS.cinemaos, 'function');
  assert.equal(typeof EXTRA_PROVIDERS.svstream, 'function');
  assert.ok(PRIMARY_PROVIDER_IDS.includes('cinemaos'));
  assert.ok(PRIMARY_PROVIDER_IDS.includes('svstream'));
});

test('el diagnóstico explica qué proveedores exigen su propio ID', () => {
  const hints = providerIdHints();
  const byProvider = new Map(hints.map((hint) => [hint.provider, hint.note]));
  for (const name of ['uniquestream', 'gnulahd', 'bajeczki24']) {
    assert.ok(byProvider.has(name), `falta la pista de ${name}`);
    assert.match(byProvider.get(name), /solo/);
  }
  // Los que ya aceptan IMDb no necesitan excusa.
  assert.equal(byProvider.has('cinemaos'), false);
  assert.equal(byProvider.has('svstream'), false);
  for (const hint of hints) assert.ok(!hint.note.includes('undefined'));
});
