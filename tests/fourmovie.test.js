import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, resolveStreams } from '../src/resolve.js';
import { normalizeFourMovieStream } from '../src/fourmovie.js';

const BASE = 'https://4movie.in';
const hls = 'https://img1.hscow.com/media/index_287.m3u8?Expires=100&KeyName=Signature&Signature=one';
const hlsNewToken = 'https://img1.hscow.com/media/index_287.m3u8?Expires=200&KeyName=Signature&Signature=two';
const mp4 = 'https://cdn.example/video/movie.mp4?token=abc';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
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
    const route = routes[url.pathname];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return json(route);
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false, streams: [] });
  };
  return { calls, fetchImpl };
}

function providerCalls(calls) {
  return calls.filter(({ url }) => /^\/api\/(castle|cb|hubcloud|mars|jupiter)$/.test(url.pathname));
}

test('4movie interpreta fichas, embeds, aliases, IMDb y TMDb de Stremio', () => {
  assert.deepEqual(parseTarget('movie', 'https%3A%2F%2F4movie.in%2Fmovie%2F278'), {
    site: '4movie', kind: 'movie', tmdbId: '278', url: 'https://4movie.in/movie/278',
  });
  assert.deepEqual(parseTarget('series', 'https://www.4movie.in/embed/tv/1399/1/2'), {
    site: '4movie', kind: 'series', tmdbId: '1399', season: 1, episode: 2,
    url: 'https://www.4movie.in/embed/tv/1399/1/2',
  });
  assert.deepEqual(parseTarget('series', 'https://4movie.in/tv/1399?s=0&e=3'), {
    site: '4movie', kind: 'series', tmdbId: '1399', season: 0, episode: 3,
    url: 'https://4movie.in/tv/1399?s=0&e=3',
  });
  assert.deepEqual(parseTarget('series', 'https://4movie.in/embed?tmdb=1399&type=tv&season=2&episode=4'), {
    site: '4movie', kind: 'series', tmdbId: '1399', season: 2, episode: 4,
    url: 'https://4movie.in/embed?tmdb=1399&type=tv&season=2&episode=4',
  });
  assert.deepEqual(parseTarget('series', '4movie:tv:1399'), { site: '4movie', kind: 'series', tmdbId: '1399', season: 1, episode: 1 });
  assert.deepEqual(parseTarget('movie', '4movie:278'), { site: '4movie', kind: 'movie', tmdbId: '278' });
  assert.deepEqual(parseTarget('movie', '4movie:1399:1:2'), { site: '4movie', kind: 'series', tmdbId: '1399', season: 1, episode: 2 });
  assert.deepEqual(parseTarget('movie', 'tt0111161'), { site: '4movie', kind: 'movie', imdbId: 'tt0111161' });
  assert.deepEqual(parseTarget('series', 'tt0944947:1:2'), { site: '4movie', kind: 'series', imdbId: 'tt0944947', season: 1, episode: 2 });
  assert.deepEqual(parseTarget('movie', 'tmdb:278'), { site: '4movie', kind: 'movie', tmdbId: '278' });
  assert.equal(parseTarget('movie', 'https://4movie.in.evil.test/movie/278').site, 'unsupported');
  assert.equal(parseTarget('movie', 'https://4movie.in/search').site, 'unsupported');
  assert.equal(parseTarget('series', '4movie:tv:1399:1').site, 'unsupported');
  assert.equal(parseTarget('movie', '4movie:movie:278:1:2').site, 'unsupported');
});

test('4movie reconoce HLS directo, proxy de audio y archivos de video', () => {
  const direct = normalizeFourMovieStream({ rawUrl: hls, url: `/api/hls-proxy?url=${encodeURIComponent(hls)}`, type: 'hls', quality: '720p', language: 'ost' });
  assert.equal(direct.stream.url, hls);
  assert.equal(direct.stream.name, '4movie · HLS · 720p');
  assert.equal(direct.stream.behaviorHints.notWebReady, false);
  const proxy = `/api/hls-proxy?url=${encodeURIComponent(hls)}&audio=hi&audioIndex=0`;
  const audio = normalizeFourMovieStream({ rawUrl: hls, url: proxy, type: 'hls', language: 'hi', audioIndex: 0 });
  assert.equal(audio.stream.url, `${BASE}${proxy}`);
  assert.match(audio.key, /#audio=hi:0$/);
  assert.equal(audio.stream.behaviorHints.notWebReady, false);
  const unknownHls = 'https://cdn.example/master.m3u8?token=abc';
  const unwrapped = normalizeFourMovieStream({ rawUrl: unknownHls, url: `/api/hls-proxy?url=${encodeURIComponent(unknownHls)}`, type: 'hls' });
  assert.equal(unwrapped.stream.url, unknownHls);
  assert.equal(unwrapped.stream.behaviorHints.notWebReady, true);
  const video = normalizeFourMovieStream({ url: mp4, type: 'video', quality: '1080p', languageName: 'English' });
  assert.equal(video.stream.name, '4movie · MP4 · 1080p');
  assert.equal(video.stream.behaviorHints.notWebReady, false);
  const mkv = normalizeFourMovieStream({ url: 'https://cdn.example/file.mkv', type: 'video' });
  assert.equal(mkv.stream.name, '4movie · MKV');
  assert.equal(mkv.stream.behaviorHints.notWebReady, false);
  const webm = normalizeFourMovieStream({ url: 'https://cdn.example/file.webm' });
  assert.equal(webm.stream.name, '4movie · WEBM');
  const mov = normalizeFourMovieStream({ url: 'https://cdn.example/file.mov' });
  assert.equal(mov.stream.name, '4movie · MOV');
  const dash = normalizeFourMovieStream({ url: 'https://cdn.example/manifest.mpd' });
  assert.equal(dash.stream.name, '4movie · DASH');
  assert.equal(dash.stream.behaviorHints.notWebReady, true);
});

test('4movie conserva archivos sin extensión, cabeceras, subtítulos y evita iframes', () => {
  const google = normalizeFourMovieStream({
    url: 'https://video-downloads.googleusercontent.com/ADGPM2-example', type: 'video',
    detail: '🎬 Película [720p] 📄 Movie.2026.720p.mkv 💎 AAC', language: 'hi',
  });
  assert.equal(google.stream.name, '4movie · MKV · 720p');
  assert.equal(google.stream.behaviorHints.filename, 'Movie.2026.720p.mkv');
  const referer = 'https://moviebox.ph/';
  const proxied = `/api/hls-proxy?url=${encodeURIComponent(mp4)}&referer=${encodeURIComponent(referer)}`;
  const item = normalizeFourMovieStream({
    url: proxied, rawUrl: mp4, type: 'video', headers: { 'User-Agent': 'custom-agent', Cookie: 'not-forwarded' },
    subtitles: [
      { lang: 'es', label: 'Español', url: '/api/hls-proxy?url=https%3A%2F%2Fcdn.example%2Fes.vtt' },
      { language: 'English', url: 'https://cdn.example/en.srt', headers: { Referer: referer } },
      { lang: 'en', url: 'https://cdn.example/thumbnails.vtt' },
    ],
  });
  assert.equal(item.stream.url, mp4);
  assert.equal(item.stream.behaviorHints.proxyHeaders.request.Referer, referer);
  assert.equal(item.stream.behaviorHints.proxyHeaders.request.Origin, 'https://moviebox.ph');
  assert.equal(item.stream.behaviorHints.proxyHeaders.request['User-Agent'], 'custom-agent');
  assert.equal(item.stream.behaviorHints.proxyHeaders.request.Cookie, undefined);
  assert.equal(item.stream.subtitles.length, 2);
  assert.equal(item.stream.subtitles[0].lang, 'es');
  assert.equal(item.stream.subtitles[1].lang, 'en');
  assert.match(item.stream.subtitles[1].url, /referer=https%3A%2F%2Fmoviebox.ph%2F/);
  for (const url of ['https://cdn.example/poster.jpg', 'https://cdn.example/player.html', 'javascript:alert(1)', 'https://localhost/file.mp4', 'https://user:pass@cdn.example/file.mp4']) {
    assert.equal(normalizeFourMovieStream({ url, type: 'video' }), null);
  }
  assert.equal(normalizeFourMovieStream({ url: 'https://cdn.example/embed/movie/278', type: 'iframe' }), null);
  assert.equal(normalizeFourMovieStream({ url: 'https://cdn.example/embed/movie.mp4', type: 'video' }), null);
  assert.equal(normalizeFourMovieStream({ url: 'https://cdn.example/movie_preview.mp4', type: 'video' }), null);
});

test('4movie consulta sus APIs en paralelo y deduplica firmas sin perder audios', async () => {
  const { calls, fetchImpl } = mock({
    '/api/tmdb/movie/278': { title: 'The Shawshank Redemption', release_date: '1994-09-23' },
    '/api/castle': { ok: true, streams: [
      { rawUrl: hls, url: `/api/hls-proxy?url=${encodeURIComponent(hls)}`, type: 'hls', quality: '720p', matchedTitle: 'The Shawshank Redemption' },
      { rawUrl: hls, url: `/api/hls-proxy?url=${encodeURIComponent(hls)}&audio=hi&audioIndex=0`, type: 'hls', quality: '720p', language: 'hi' },
      { rawUrl: hls, url: `/api/hls-proxy?url=${encodeURIComponent(hls)}&audio=en&audioIndex=4`, type: 'hls', quality: '720p', language: 'en' },
      { url: 'https://cdn.example/wrong.m3u8', type: 'hls', matchedTitle: 'A Different Movie' },
    ] },
    '/api/cb': { ok: true, streams: [{ url: mp4, type: 'video', quality: '1080p', provider: 'moviebox' }] },
    '/api/hubcloud': { ok: true, streams: [{ url: 'https://cdn.example/disabled-hubcloud.m3u8', type: 'hls' }] },
    '/api/mars': { ok: true, streams: [{ rawUrl: hlsNewToken, url: `/api/hls-proxy?url=${encodeURIComponent(hlsNewToken)}`, type: 'hls', quality: '720p' }] },
    '/api/jupiter': () => new Response('<html>no</html>', { status: 200 }),
    '/api/hls-proxy': () => mediaFixture('https://cdn.example/x.m3u8'),
  });
  const streams = await resolveStreams('movie', '4movie:278', { fetchImpl });
  assert.equal(streams.length, 4);
  assert.equal(streams[0].url, mp4);
  assert.equal(streams.filter((stream) => stream.url.includes('audio=')).length, 2);
  assert.equal(streams.filter((stream) => stream.url === hls).length, 1);
  assert.equal(streams.some((stream) => stream.url.includes('wrong')), false);
  assert.deepEqual(providerCalls(calls).map(({ url }) => url.pathname).sort(), ['/api/castle', '/api/cb', '/api/mars']);
  assert.equal(calls.find(({ url }) => url.pathname === '/api/castle').url.searchParams.get('tmdb'), '278');
  assert.equal(calls.find(({ url }) => url.pathname === '/api/cb').url.searchParams.get('id'), '278');
  assert.equal(calls.find(({ url }) => url.pathname === '/api/cb').url.searchParams.get('type'), 'movie');
  assert.equal(calls.find(({ url }) => url.pathname === '/api/cb').init.headers.Referer, `${BASE}/`);
});

test('4movie convierte IMDb con la API del sitio y conserva temporada y episodio', async () => {
  const { calls, fetchImpl } = mock({
    '/api/tmdb/find/tt0944947': { tv_results: [{ id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17' }], movie_results: [] },
    '/api/cb': { ok: true, streams: [{ url: mp4, type: 'video', quality: '1080p' }] },
  });
  const streams = await resolveStreams('series', 'tt0944947:1:2', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.match(streams[0].title, /Game of Thrones/);
  const find = calls.find(({ url }) => url.pathname === '/api/tmdb/find/tt0944947');
  assert.equal(find.url.searchParams.get('external_source'), 'imdb_id');
  assert.deepEqual(providerCalls(calls).map(({ url }) => url.pathname).sort(), ['/api/castle', '/api/cb']);
  for (const { url } of providerCalls(calls)) {
    assert.equal(url.searchParams.get('season'), '1');
    assert.equal(url.searchParams.get('episode'), '2');
    assert.equal(url.searchParams.get('title'), 'Game of Thrones');
    assert.equal(url.searchParams.get('year'), '2011');
  }
});

test('4movie no consulta proveedores si IMDb no existe o una serie no tiene episodio', async () => {
  const missing = mock({ '/api/tmdb/find/tt9999999': { movie_results: [], tv_results: [] } });
  assert.deepEqual(await resolveStreams('movie', 'tt9999999', { fetchImpl: missing.fetchImpl }), []);
  assert.equal(providerCalls(missing.calls).length, 0);
  const bare = mock();
  assert.deepEqual(await resolveStreams('series', 'tt0944947', { fetchImpl: bare.fetchImpl }), []);
  assert.equal(providerCalls(bare.calls).length, 0);
  const disabled = mock();
  for (const id of ['4movie:hubcloud:278', '4movie:jupiter:278', 'https://4movie.in/api/hubcloud?tmdb=278', 'https://4movie.in/api/jupiter?id=278']) {
    assert.deepEqual(await resolveStreams('movie', id, { fetchImpl: disabled.fetchImpl }), []);
  }
  assert.deepEqual(disabled.calls, []);
});

test('4movie no depende de un proveedor: falla uno y otro devuelve MP4', async () => {
  const { calls, fetchImpl } = mock({
    '/api/castle': () => json({ error: 'rate limit' }, 429),
    '/api/cb': { streams: [{ url: mp4, type: 'video', quality: '1080p' }] },
    '/api/mars': () => new Response('bad gateway', { status: 502 }),
    '/api/hubcloud': { streams: [{ url: 'https://cdn.example/disabled.m3u8', type: 'hls' }] },
  });
  const streams = await resolveStreams('movie', 'https://4movie.in/embed/movie/278', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, mp4);
  assert.deepEqual(providerCalls(calls).map(({ url }) => url.pathname).sort(), ['/api/castle', '/api/cb', '/api/mars']);
});

test('4movie usa IMDb directamente para Mars en películas y no consulta Mars en series', async () => {
  const movie = mock({
    '/api/tmdb/find/tt0111161': { movie_results: [{ id: 278, title: 'The Shawshank Redemption' }] },
    '/api/mars': { streams: [{ url: hls, type: 'hls' }] },
  });
  assert.equal((await resolveStreams('movie', 'tt0111161', { fetchImpl: movie.fetchImpl }))[0].url, hls);
  assert.equal(movie.calls.find(({ url }) => url.pathname === '/api/mars').url.searchParams.get('id'), 'tt0111161');
  const series = mock({ '/api/tmdb/tv/1399': { name: 'Game of Thrones' } });
  await resolveStreams('series', '4movie:tv:1399:1:2', { fetchImpl: series.fetchImpl });
  assert.deepEqual(providerCalls(series.calls).map(({ url }) => url.pathname).sort(), ['/api/castle', '/api/cb']);
});

test('4movie limita la espera total y conserva los streams de los proveedores rápidos', async () => {
  const { calls, fetchImpl } = mock({
    '/api/tmdb/movie/278': { title: 'The Shawshank Redemption' },
    '/api/castle': { streams: [{ url: hls, type: 'hls' }] },
    '/api/cb': (_url, init) => new Promise((resolve) => init.signal.addEventListener('abort', () => resolve(json({ streams: [] })), { once: true })),
    '/api/mars': (_url, init) => new Promise((resolve) => init.signal.addEventListener('abort', () => resolve(json({ streams: [] })), { once: true })),
  });
  const started = Date.now();
  const streams = await resolveStreams('movie', '4movie:278', { fetchImpl, fourmovieTimeoutMs: 120 });
  assert.deepEqual(streams.map((stream) => stream.url), [hls]);
  assert.ok(Date.now() - started < 1000);
  assert.equal(calls.find(({ url }) => url.pathname === '/api/cb').init.signal.aborted, true);
  assert.equal(calls.find(({ url }) => url.pathname === '/api/mars').init.signal.aborted, true);
});
