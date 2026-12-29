// CandleStream (candlestream.xyz): vía HDHub /api/hdhub-streams. Fixtures
// locales con la forma real observada en vivo el 2026-12-29 (TMDB 550):
// la lista mezcla señuelos (donación/Discord) con ficheros directos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { candleLanguages, parseCandlestreamId, parseHdhubStreams, resolveCandlestream } from '../src/candlestream.js';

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
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return route;
    return new Response('', { status: 404 });
  };
  return { calls, fetchImpl };
}

const HDHUB_MOVIE = {
  ok: true,
  data: {
    streams: [
      { name: ' Donation needed.', description: 'Click here to donate to hdhub to keep the project alive.', url: 'https://hdhub.example.io/donation.html', quality: '', size: '', subtitles: [] },
      { name: ' Join the Discord server', description: 'Get latest updates on Discord.', url: 'https://discord.gg/wYdkgKuNGV', quality: '', size: '', subtitles: [] },
      {
        name: 'HdHub 1080p',
        description: '[FSLv2] Fight.Club.1999.1080p.BluRay.Hindi.2.0-English.5.1.ESub.x264-HDHub4u.Tv.mkv\nHindi\nFSLv2 | HdHub',
        url: 'https://abc123.r2.cloudflarestorage.com/hub/Fight.Club.1999.1080p.BluRay.Hindi.2.0-English.5.1.ESub.x264-HDHub4u.Tv.mkv?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef',
        quality: '',
        size: '2.93 GB',
        subtitles: [],
      },
    ],
    subtitles: [],
  },
};

test('parseHdhubStreams descarta señuelos y entrega el fichero dual sin audioLanguage', () => {
  const out = parseHdhubStreams(HDHUB_MOVIE);
  assert.equal(out.length, 1);
  assert.match(out[0].url, /\.mkv\?X-Amz-Algorithm=/);
  assert.equal(out[0].format, 'MKV');
  assert.equal(out[0].quality, '1080p');
  // Dual Hindi+English: sin idioma único declarado (und).
  assert.equal(out[0].language, '');
});

test('parseHdhubStreams etiqueta un único idioma y dedupe por URL', () => {
  const data = {
    ok: true,
    data: {
      streams: [
        { name: 'Movie 720p', description: 'English audio', url: 'https://cdn.example.com/movie.mp4', quality: '720p', subtitles: [] },
        { name: 'Movie 720p', description: 'English audio', url: 'https://cdn.example.com/movie.mp4', quality: '720p', subtitles: [] },
      ],
      subtitles: [],
    },
  };
  const out = parseHdhubStreams(data);
  assert.equal(out.length, 1);
  assert.equal(out[0].language, 'en');
  assert.equal(out[0].format, 'MP4');
});

test('candleLanguages detecta códigos en orden de aparición', () => {
  assert.deepEqual(candleLanguages('English.5.1 Hindi.2.0'), ['en', 'hi']);
  assert.deepEqual(candleLanguages('sin idiomas aquí'), []);
});

test('parseCandlestreamId acepta prefijo propio, tmdb: e IMDb', () => {
  assert.equal(parseCandlestreamId('candlestream:550', 'movie')?.tmdbId, '550');
  assert.equal(parseCandlestreamId('tmdb:550', 'movie')?.tmdbId, '550');
  assert.equal(parseCandlestreamId('tt0137523', 'movie')?.imdbId, 'tt0137523');
  assert.equal(parseCandlestreamId('candlestream:1399:1:2', 'series')?.episode, 2);
});

test('resolveCandlestream pide hdhub-streams por TMDB+IMDb y entrega el directo', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': json({ meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' } }),
    'candlestream.xyz/api/hdhub-streams': json(HDHUB_MOVIE),
  });
  const streams = await resolveCandlestream('movie', 'tt0137523', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /CandleStream · HDHub · MKV · 1080p/);
  assert.match(streams[0].url, /\.mkv\?X-Amz-/);
  const apiCall = calls.find((c) => c.url.host === 'candlestream.xyz');
  assert.ok(apiCall, 'debe llamar a la API del sitio');
  assert.equal(apiCall.url.searchParams.get('type'), 'movie');
  assert.equal(apiCall.url.searchParams.get('id'), '550');
  assert.equal(apiCall.url.searchParams.get('imdbId'), 'tt0137523');
  assert.equal(apiCall.init.headers['x-candlestream-client'], 'web');
});

test('resolveCandlestream en serie manda season/episode y sin imdbId si no se conoce', async () => {
  const { calls, fetchImpl } = mock({
    'candlestream.xyz/api/hdhub-streams': json({
      ok: true,
      data: {
        streams: [
          { name: ' No streams found', description: 'No streams found for this title on hdhub', url: 'https://discord.gg/wYdkgKuNGV', quality: '', subtitles: [] },
        ],
        subtitles: [],
      },
    }),
  });
  const streams = await resolveCandlestream('series', 'candlestream:1399:1:2', { fetchImpl });
  assert.deepEqual(streams, []);
  const apiCall = calls.find((c) => c.url.host === 'candlestream.xyz');
  assert.equal(apiCall.url.searchParams.get('type'), 'tv');
  assert.equal(apiCall.url.searchParams.get('season'), '1');
  assert.equal(apiCall.url.searchParams.get('episode'), '2');
  assert.equal(apiCall.url.searchParams.get('imdbId'), null);
});

test('resolveCandlestream devuelve [] si la API falla o viene vacía', async () => {
  const failing = mock({ 'candlestream.xyz/api/hdhub-streams': new Error('red caída') });
  assert.deepEqual(await resolveCandlestream('movie', 'tmdb:550', { fetchImpl: failing.fetchImpl }), []);
  const empty = mock({ 'candlestream.xyz/api/hdhub-streams': json({ ok: false }) });
  assert.deepEqual(await resolveCandlestream('movie', 'tmdb:550', { fetchImpl: empty.fetchImpl }), []);
});
