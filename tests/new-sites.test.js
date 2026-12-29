import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePelisJuanita, parsePelisJuanitaTarget } from '../src/pelisjuanita.js';
import { CONDITIONAL_PROVIDERS, EXTRA_PROVIDERS, parseTarget } from '../src/resolve.js';

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhigh.m3u8\n';
const HIGH = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}
function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function media(pathname) {
  if (pathname.endsWith('.m3u8')) return html(pathname.endsWith('master.m3u8') ? MASTER : HIGH);
  return new Response(Buffer.from('ftypisom'), { status: 206, headers: { 'content-type': 'video/mp4' } });
}
function mock(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    if (/\.(?:m3u8|mp4|ts)$/i.test(url.pathname)) return media(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}
function player(url) {
  return html(`<script>var links={"hls4":"${url}"}</script>`);
}
function cinemeta(name, year, tmdb) {
  return json({ meta: { name, releaseInfo: String(year), moviedb_id: String(tmdb) } });
}

test('PelisJuanita es condicional y sus IDs/URLs se enrutan', () => {
  assert.equal(EXTRA_PROVIDERS.pelisjuanita, resolvePelisJuanita);
  assert.ok(CONDITIONAL_PROVIDERS.includes('pelisjuanita'));
  assert.equal(parseTarget('series', 'pelisjuanita:tt0903747:1:1').episode, 1);
  assert.equal(parseTarget('series', 'https://pelisjuanita.org/serie/breaking-bad-2008/1x2').episode, 2);
  assert.equal(parsePelisJuanitaTarget('https://pelisjuanita.im/pelicula/clayface-2026', 'movie'), null);
});


test('PelisJuanita: search → content → player_url extrae HLS', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt34890576.json': () => cinemeta('Clayface', 2026, 1400940),
    'pelisjuanita.org/api/rest/v1/search': () => json({ items: [
      { catalog_item_id: 29475658, tmdb_id: 1400940, kind: 'movie', slug: 'clayface-2026', title: 'Clayface', year: 2026 },
    ] }),
    'pelisjuanita.org/api/rest/v1/content/movie/clayface-2026': () => json({ item: {
      catalog_item_id: 29475658, tmdb_id: 1400940, slug: 'clayface-2026', title: 'Clayface',
      player_url: 'https://hlswish.com/e/pjMovie', playback_metadata: { language: 'Latino - Inglés', quality: 'Dual 1080p' },
    } }),
    'hlswish.com/e/pjMovie': () => player('https://cdnpj.example/hls/master.m3u8'),
    'cdnpj.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpj.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisJuanita('movie', 'pelisjuanita:tt34890576', { fetchImpl, nuvioFallback: false });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnpj.example/hls/high.m3u8');
  assert.ok(calls.some(({ url }) => url.pathname === '/api/rest/v1/search'));
  assert.ok(calls.some(({ url }) => url.pathname === '/api/rest/v1/content/movie/clayface-2026'));
});


test('PelisJuanita: un player_url directo se entrega sin convertirlo en embed', async () => {
  const { calls, fetchImpl } = mock({
    'pelisjuanita.org/api/rest/v1/content/movie/clayface-2026': () => json({ item: {
      catalog_item_id: 29475658, slug: 'clayface-2026', title: 'Clayface',
      player_url: 'https://cdnpj.example/movie.mp4', playback_metadata: { language: 'Latino', quality: '1080p' },
    } }),
  });
  const streams = await resolvePelisJuanita('movie', 'pelisjuanita:clayface-2026', { fetchImpl });
  assert.deepEqual(streams.map((stream) => stream.url), ['https://cdnpj.example/movie.mp4']);
  assert.equal(calls.length, 1);
});

test('PelisJuanita: episodio exacto y VideoApp queda fuera sin petición', async () => {
  const series = mock({
    'pelisjuanita.org/api/rest/v1/content/series/breaking-bad-2008': () => json({ item: {
      catalog_item_id: 123, slug: 'breaking-bad-2008', title: 'Breaking Bad', player_url: 'https://hlswish.com/e/wrong',
      playback_metadata: { language: 'Latino' },
    } }),
    'pelisjuanita.org/api/rest/v1/episodes': () => json({ episodes: [
      { season: 1, episode: 1, player_url: 'https://hlswish.com/e/pjEp', playback_metadata: { language: 'Latino', quality: '1080p' } },
      { season: 1, episode: 2, player_url: 'https://hlswish.com/e/other' },
    ] }),
    'hlswish.com/e/pjEp': () => player('https://cdnpj.example/episode.mp4'),
  });
  const streams = await resolvePelisJuanita('series', 'pelisjuanita:breaking-bad-2008:1:1', { fetchImpl: series.fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnpj.example/episode.mp4');
  assert.match(streams[0].title, /S01E01/);
  assert.ok(!series.calls.some(({ url }) => /wrong|other/.test(url.href)));

  const retired = mock({
    'pelisjuanita.org/api/rest/v1/content/movie/clayface-2026': () => json({ item: {
      catalog_item_id: 29475658, slug: 'clayface-2026', player_url: 'https://videoapp.mov/e/movie/1400940',
      playback_metadata: { language: 'Latino - Inglés' },
    } }),
  });
  assert.deepEqual(await resolvePelisJuanita('movie', 'pelisjuanita:clayface-2026', { fetchImpl: retired.fetchImpl }), []);
  assert.ok(!retired.calls.some(({ url }) => /videoapp/.test(url.href)));
});
