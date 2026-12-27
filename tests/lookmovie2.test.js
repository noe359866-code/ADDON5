import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLookMovie2Target,
  resolveLookMovie2,
  lookmovie2ApiBase,
} from '../src/lookmovie2.js';
import { validateStreams } from '../src/validate.js';
import { enforceDeliveryPolicy } from '../src/delivery.js';

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhigh.m3u8\n';
const HIGH = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function router(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return json(route);
    return new Response('not found', { status: 404 });
  };
  return { calls, fetchImpl };
}

function moviePayload() {
  return {
    id: 14105,
    slug: 'deadpool-2016',
    title: 'Deadpool',
    year: 2016,
    imdb_id: 'tt1431045',
    resource_type: 'movie',
    streams: {
      '480p': 'https://cdn.example/480.m3u8',
      '1080p': 'https://cdn.example/master.m3u8',
      '720p': 'https://cdn.example/720.m3u8',
    },
    subtitles: [
      { language: 'English', iso_code: 'en', url: 'https://lmscript.xyz/captions/en.vtt' },
      { language: 'Spanish', iso_code: 'es', url: 'https://lmscript.xyz/captions/es.vtt' },
    ],
  };
}

function showPayload() {
  return {
    id: 21,
    slug: '0903747-breaking-bad-2008',
    title: 'Breaking Bad',
    year: 2008,
    imdb_id: 'tt0903747',
    tmdb_id: 1396,
    resource_type: 'show',
    episodes: [
      { id: 35691, id_show: 21, season: 1, episode: 1, title: 'Pilot' },
      { id: 35701, id_show: 21, season: 1, episode: 2, title: "Cat's in the Bag..." },
    ],
  };
}

function episodePayload(id = 35701, episode = 2) {
  return {
    id,
    id_shows: 21,
    season: 1,
    episode,
    title: episode === 1 ? 'Pilot' : "Cat's in the Bag...",
    streams: { '720p': 'https://cdn.example/episode.m3u8' },
    subtitles: [{ language: 'Spanish', iso_code: 'es', url: '/storage7/show/subtitles/es.vtt' }],
  };
}

test('borrador LookMovie2: reconoce IDs, slugs y URLs sin confundir hosts', () => {
  assert.equal(parseLookMovie2Target('lookmovie2:tt1431045', 'movie').imdbId, 'tt1431045');
  assert.equal(parseLookMovie2Target('tmdb:293660', 'movie').tmdbId, '293660');
  assert.equal(parseLookMovie2Target('lookmovie2:deadpool-2016', 'movie').slug, 'deadpool-2016');
  assert.equal(parseLookMovie2Target('lookmovie2:movie:14105', 'movie').id, '14105');
  const episode = parseLookMovie2Target('https://www.lookmovie2.to/shows/play/0903747-breaking-bad-2008/1/2', 'series');
  assert.equal(episode.slug, '0903747-breaking-bad-2008');
  assert.equal(episode.season, 1);
  assert.equal(episode.episode, 2);
  assert.equal(parseLookMovie2Target('https://www.lookmovie2.to/movies/view/deadpool-2016', 'series'), null);
  assert.equal(parseLookMovie2Target('https://example.com/movies/view/deadpool-2016', 'movie'), null);
  assert.equal(lookmovie2ApiBase(), 'https://lmscript.xyz');
});

test('borrador película por slug: calidades, subtítulos y cabeceras del sitio', async () => {
  const { calls, fetchImpl } = router({
    'lmscript.xyz/v2/movies/view': (url) => {
      assert.equal(url.searchParams.get('slug'), 'deadpool-2016');
      assert.match(url.searchParams.get('expand'), /streams/);
      assert.match(url.searchParams.get('expand'), /subtitles/);
      return json(moviePayload());
    },
  });
  const streams = await resolveLookMovie2('movie', 'lookmovie2:deadpool-2016', { fetchImpl });
  assert.deepEqual(streams.map((stream) => stream.url), [
    'https://cdn.example/master.m3u8',
    'https://cdn.example/720.m3u8',
    'https://cdn.example/480.m3u8',
  ]);
  assert.equal(streams[0].name, 'LookMovie2 · HLS · 1080p');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://www.lookmovie2.to/');
  assert.equal(streams[0].subtitles.length, 2);
  assert.equal(streams[0].subtitles[0].lang, 'en');
  assert.ok(streams.every((stream) => !stream.externalUrl));
  assert.equal(calls.length, 1);
});

test('borrador IMDb busca por título pero exige coincidencia de TMDb/IMDb y año', async () => {
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/movie/tt1431045.json': () => json({ meta: {
      name: 'Deadpool', releaseInfo: '2016', moviedb_id: '293660',
    } }),
    'lmscript.xyz/v1/movies': (url) => {
      assert.equal(url.searchParams.get('filters[q]'), 'Deadpool');
      return json({ items: [
        { id_movie: 33921, slug: '5463162-deadpool-2-2018', title: 'Deadpool 2', year: 2018, tmdb_prefix: 383498, imdb_id: '5463162', streams: { '1080p': 'https://cdn.example/wrong.m3u8' } },
        { id_movie: 14105, slug: 'deadpool-2016', title: 'Deadpool', year: 2016, tmdb_prefix: 293660, imdb_id: '1431045', streams: { '1080p': 'https://cdn.example/right.m3u8' } },
      ] });
    },
  });
  const streams = await resolveLookMovie2('movie', 'lookmovie2:tt1431045', { fetchImpl, nuvioFallback: false });
  assert.deepEqual(streams.map((stream) => stream.url), ['https://cdn.example/right.m3u8']);
  assert.ok(calls.some(({ url }) => url.pathname === '/v1/movies'));
  assert.ok(!calls.some(({ url }) => url.href.includes('wrong.m3u8')));
});

test('borrador serie por slug selects el episodio exacto y resuelve subtítulos relativos', async () => {
  const { calls, fetchImpl } = router({
    'lmscript.xyz/v2/shows/view': (url) => {
      assert.equal(url.searchParams.get('slug'), '0903747-breaking-bad-2008');
      assert.equal(url.searchParams.get('expand'), 'episodes');
      return json(showPayload());
    },
    'lmscript.xyz/v2/episodes/view': (url) => {
      assert.equal(url.searchParams.get('id'), '35701');
      return json(episodePayload());
    },
  });
  const streams = await resolveLookMovie2('series', 'lookmovie2:0903747-breaking-bad-2008:1:2', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/episode.m3u8');
  assert.match(streams[0].title, /S01E02/);
  assert.equal(streams[0].subtitles[0].url, 'https://lmscript.xyz/storage7/show/subtitles/es.vtt');
  assert.ok(!calls.some(({ url }) => url.searchParams.get('id') === '35691'));
});

test('borrador serie por IMDb usa el catálogo v1 y no acepta el episodio de otra temporada', async () => {
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/series/tt0903747.json': () => json({ meta: {
      name: 'Breaking Bad', releaseInfo: '2008', moviedb_id: '1396',
    } }),
    'lmscript.xyz/v1/shows': (url) => {
      assert.equal(url.searchParams.get('filters[q]'), 'Breaking Bad');
      assert.equal(url.searchParams.get('expand'), 'episodes');
      return json({ items: [{
        id_show: 21, slug: '0903747-breaking-bad-2008', title: 'Breaking Bad', year: 2008,
        tmdb_id: 1396, imdb_id: 'tt0903747', episodes: [
          { id: 35596, season: 2, episode: 1 },
          { id: 35691, season: 1, episode: 1 },
        ],
      }] });
    },
    'lmscript.xyz/v2/episodes/view': (url) => json(episodePayload(35691, 1)),
  });
  const streams = await resolveLookMovie2('series', 'lookmovie2:tt0903747:1:1', { fetchImpl, nuvioFallback: false });
  assert.equal(streams.length, 1);
  assert.match(streams[0].title, /S01E01/);
  const episodeCall = calls.find(({ url }) => url.pathname === '/v2/episodes/view');
  assert.equal(episodeCall.url.searchParams.get('id'), '35691');
});

test('borrador serie exige temporada y episodio; no inventa S01E01', async () => {
  const { calls, fetchImpl } = router({
    'lmscript.xyz/v2/shows/view': () => json(showPayload()),
  });
  assert.deepEqual(await resolveLookMovie2('series', 'lookmovie2:0903747-breaking-bad-2008', { fetchImpl }), []);
  assert.deepEqual(await resolveLookMovie2('series', 'lookmovie2:0903747-breaking-bad-2008:1', { fetchImpl }), []);
  assert.equal(calls.length, 0);
});

test('borrador: el pipeline valida playlist/segmento y la aduana no entrega embeds', async () => {
  const { calls, fetchImpl } = router({
    'lmscript.xyz/v2/movies/view': () => json({
      ...moviePayload(), streams: { '1080p': 'https://cdn.example/master.m3u8' }, subtitles: [],
    }),
    'cdn.example/master.m3u8': () => new Response(MASTER, { status: 200, headers: { 'content-type': 'text/html' } }),
    'cdn.example/high.m3u8': () => new Response(HIGH, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'cdn.example/seg1.ts': () => new Response(Buffer.from([0x47, 0, 0, 0x47]), { status: 200, headers: { 'content-type': 'video/mp2t' } }),
  });
  const candidates = await resolveLookMovie2('movie', 'lookmovie2:deadpool-2016', { fetchImpl });
  const validated = await validateStreams(candidates, {
    fetchImpl, budgetMs: 1500, strict: true, fallback: false,
  });
  const delivered = enforceDeliveryPolicy(validated.streams, {});
  assert.deepEqual(delivered.map((stream) => stream.url), ['https://cdn.example/master.m3u8']);
  assert.ok(calls.some(({ url }) => url.pathname === '/seg1.ts'), 'la sonda siguió el segmento HLS');
  assert.ok(delivered.every((stream) => !stream.externalUrl));
});
