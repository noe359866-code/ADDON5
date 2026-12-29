import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { resolveFanPelis, parseFanPelisTarget } from '../src/fanpelis.js';
import {
  resolveFlixLatam, parseFlixLatamTarget, embed69TasksFromHtml,
} from '../src/flixlatam.js';
import { extractAnubisChallenge, solveAnubisChallenge } from '../src/embed69-page.js';
import { CONDITIONAL_PROVIDERS, DEFAULT_PROVIDER_IDS, EXTRA_PROVIDERS, parseTarget } from '../src/resolve.js';

const MASTER = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhigh.m3u8\n`;
const HIGH = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}
function html(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
}
function media(pathname) {
  if (pathname.endsWith('.m3u8')) return html(pathname.endsWith('master.m3u8') ? MASTER : HIGH, 200, { 'content-type': 'application/vnd.apple.mpegurl' });
  const bytes = Buffer.alloc(64);
  bytes.write('ftypisom', 4, 'ascii');
  return new Response(bytes, { status: 206, headers: { 'content-type': 'video/mp4' } });
}
function mock(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init, calls.length);
    if (route !== undefined) return html(String(route));
    if (/\.(?:m3u8|mp4|ts)$/i.test(url.pathname)) return media(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}
function cinemeta(name, year, tmdb) {
  return json({ meta: { name, releaseInfo: String(year), moviedb_id: String(tmdb) } });
}
function embedPage(url, language = 'LAT') {
  const challenge = 'challenge';
  const salt = 'salt';
  const key = createHash('sha256').update(challenge + salt).digest();
  const iv = Buffer.alloc(16, 7);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([iv, cipher.update(url), cipher.final()]).toString('base64');
  return html(`<script>const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';let dataLink=${JSON.stringify([{ video_language: language, sortedEmbeds: [{ link: encrypted, servername: 'Morencius' }] }])};</script>`);
}
function player(url) {
  return html(`<script>var links={"hls4":"${url}"}</script>`);
}

test('FanPelis y FlixLatam activos por defecto; ambos IDs se enrutan', () => {
  assert.equal(EXTRA_PROVIDERS.fanpelis, resolveFanPelis);
  assert.equal(EXTRA_PROVIDERS.flixlatam, resolveFlixLatam);
  // FanPelis se promocionó tras entregar directos en el doctor (2026-12-28).
  assert.ok(!CONDITIONAL_PROVIDERS.includes('fanpelis'));
  assert.ok(DEFAULT_PROVIDER_IDS.includes('fanpelis'));
  // FlixLatam se activó por defecto: ya no es condicional.
  assert.ok(!CONDITIONAL_PROVIDERS.includes('flixlatam'));
  assert.ok(DEFAULT_PROVIDER_IDS.includes('flixlatam'));
  assert.equal(parseTarget('movie', 'fanpelis:tt0133093').site, 'fanpelis');
  assert.equal(parseTarget('series', 'fanpelis:tt0903747:1:1').episode, 1);
  assert.equal(parseTarget('movie', 'https://fanpelis.to/pelicula/matrix-1999/').site, 'fanpelis');
  assert.equal(parseTarget('series', 'flixlatam:tt0903747:1:1').site, 'flixlatam');
  assert.equal(parseTarget('movie', 'https://flixlatam.com/pelicula/el-club-de-la-lucha').site, 'flixlatam');
});

test('FanPelis: IDs propios y URLs de ficha', () => {
  assert.equal(parseFanPelisTarget('fanpelis:tt0133093', 'movie').imdbId, 'tt0133093');
  assert.equal(parseFanPelisTarget('fanpelis:matrix-1999', 'movie').slug, 'matrix-1999');
  assert.equal(parseFanPelisTarget('https://fanpelis.to/series/breaking-bad-2008/temporada-1/episodio-1/', 'series').episode, 1);
  assert.equal(parseFanPelisTarget('https://fanpelis.im/peliculas/matrix-1999/', 'movie'), null);
});

test('FanPelis película: API → embed Latino; Vimeos se consulta, VideoApp y SUB no', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': () => cinemeta('The Matrix', 1999, 603),
    'fanpelis.to/api/rest/search': () => json({ error: false, data: { posts: [
      { _id: 18507, title: 'Matrix (1999)', original_title: 'The Matrix', slug: 'matrix-1999', type: 'movies', release_date: '1999-03-31' },
    ] } }),
    'fanpelis.to/api/rest/player': () => json({ error: false, data: { embeds: [
      { url: 'https://hlswish.com/e/fpLat', lang: 'Latino', quality: '1080p' },
      { url: 'https://vimeos.net/embed-retired.html', lang: 'Latino' },
      { url: 'https://videoapp.zip/e/movie/603', lang: 'Latino' },
      { url: 'https://hlswish.com/e/fpSub', lang: 'Subtitulado' },
    ] } }),
    'hlswish.com/e/fpLat': () => player('https://cdnfp.example/hls/master.m3u8'),
    'cdnfp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnfp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolveFanPelis('movie', 'fanpelis:tt0133093', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnfp.example/hls/high.m3u8');
  assert.match(streams[0].name, /FanPelis · Latino · 1080p · HLS/);
  assert.equal(streams[0].audioLanguage, 'es');
  // Vimeos se consulta explícitamente (guard); VideoApp y SUB siguen bloqueados.
  assert.ok(!calls.some(({ url }) => /videoapp|fpSub/.test(url.href)));
  assert.ok(calls.some(({ url }) => /vimeos/.test(url.href)));
});

test('FanPelis serie: episodes elige S01E01 y no usa el ID de la serie como episodio', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0903747.json': () => cinemeta('Breaking Bad', 2008, 1396),
    'fanpelis.to/api/rest/search': () => json({ error: false, data: { posts: [
      { _id: 20103, title: 'Breaking Bad (2008)', original_title: 'Breaking Bad', slug: 'breaking-bad-2008', type: 'tvshows', release_date: '2008-01-20' },
    ] } }),
    'fanpelis.to/api/rest/episodes': () => json({ error: false, data: [
      { _id: 26785, season_number: 1, episode_number: 1, slug: 'breaking-bad-2008-temporada-1-episodio-1' },
      { _id: 26786, season_number: 1, episode_number: 1, slug: 'breaking-bad-2008-temporada-1-episodio-1-2' },
      { _id: 99999, season_number: 1, episode_number: 2, slug: 'otro' },
    ] }),
    'fanpelis.to/api/rest/player': (url) => json({ error: false, data: { embeds: url.searchParams.get('post_id') === '26785'
      ? [{ url: 'https://hlswish.com/e/fpEp', lang: 'Latino' }]
      : [{ url: 'https://hlswish.com/e/wrong', lang: 'Latino' }] } }),
    'hlswish.com/e/fpEp': () => player('https://cdnfp.example/ep/master.m3u8'),
    'cdnfp.example/ep/master.m3u8': () => media('/ep/master.m3u8'),
    'cdnfp.example/ep/high.m3u8': () => media('/ep/high.m3u8'),
  });
  const streams = await resolveFanPelis('series', 'fanpelis:tt0903747:1:1', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].title, /S01E01/);
  const players = calls.filter(({ url }) => url.pathname === '/api/rest/player');
  assert.deepEqual(players.map(({ url }) => url.searchParams.get('post_id')), ['26785', '26786']);
  assert.ok(!players.some(({ url }) => url.searchParams.get('post_id') === '20103'));
});

test('FlixLatam: IDs y URLs, sin usar el dominio oficial como proveedor', () => {
  assert.equal(parseFlixLatamTarget('flixlatam:tt0133093', 'movie').imdbId, 'tt0133093');
  assert.equal(parseFlixLatamTarget('flixlatam:el-club-de-la-lucha', 'movie').slug, 'el-club-de-la-lucha');
  assert.deepEqual(
    (({ season, episode }) => ({ season, episode }))(parseFlixLatamTarget('https://flixlatam.com/serie/dexter-resurreccion/temporada/2/capitulo/9', 'series')),
    { season: 2, episode: 9 },
  );
  assert.equal(parseFlixLatamTarget('https://flixlatam-official.cyou/pelicula/el-club-de-la-lucha', 'movie'), null);
});

test('FlixLatam película: Embed69 AES → Morencius → HLS', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': () => cinemeta('The Matrix', 1999, 603),
    'embed69.org/f/tt0133093/': () => embedPage('https://morencius.com/e/flLat'),
    'morencius.com/e/flLat': () => player('https://cdnfl.example/hls/master.m3u8'),
    'cdnfl.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnfl.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolveFlixLatam('movie', 'flixlatam:tt0133093', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnfl.example/hls/high.m3u8');
  assert.match(streams[0].name, /FlixLatam · Latino · 1080p · HLS/);
  assert.ok(calls.some(({ url }) => url.host === 'embed69.org'));
});

test('FlixLatam ficha y episodio: /vidurl → Embed69 → MP4, sin entregar el embed', async () => {
  const movie = mock({
    'flixlatam.com/pelicula/el-club-de-la-lucha/': () => html('<div class="pframe"><iframe data-src="/vidurl/tt0137523/"></iframe></div>'),
    'flixlatam.com/vidurl/tt0137523/': () => html('<iframe src="https://embed69.org/f/tt0137523/"></iframe>'),
    'embed69.org/f/tt0137523/': () => embedPage('https://morencius.com/e/flMovie'),
    'morencius.com/e/flMovie': () => player('https://cdnfl.example/movie.mp4'),
  });
  const movieStreams = await resolveFlixLatam('movie', 'flixlatam:el-club-de-la-lucha', { fetchImpl: movie.fetchImpl });
  assert.equal(movieStreams.length, 1, JSON.stringify(movieStreams));
  assert.equal(movieStreams[0].url, 'https://cdnfl.example/movie.mp4');
  assert.ok(!movieStreams.some((stream) => /embed69|vidurl/.test(stream.url || '')));

  const episode = mock({
    'flixlatam.com/serie/dexter-resurreccion/temporada/2/capitulo/9': () => html('<div class="pframe"><iframe src="/vidurl/tt0903747-2x09/"></iframe></div>'),
    'flixlatam.com/vidurl/tt0903747-2x09/': () => html('<iframe src="https://embed69.org/f/tt0903747-2x09/"></iframe>'),
    'embed69.org/f/tt0903747-2x09/': () => embedPage('https://morencius.com/e/flEpisode'),
    'morencius.com/e/flEpisode': () => player('https://cdnfl.example/episode.mp4'),
  });
  const episodeStreams = await resolveFlixLatam('series', 'https://flixlatam.com/serie/dexter-resurreccion/temporada/2/capitulo/9', { fetchImpl: episode.fetchImpl });
  assert.equal(episodeStreams.length, 1, JSON.stringify(episodeStreams));
  assert.equal(episodeStreams[0].url, 'https://cdnfl.example/episode.mp4');
  assert.match(episodeStreams[0].title, /S02E09/);
});

test('FlixLatam episodio: Embed69 usa el sufijo S01E01', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0903747.json': () => cinemeta('Breaking Bad', 2008, 1396),
    'embed69.org/f/tt0903747-1x01/': () => embedPage('https://morencius.com/e/flEp'),
    'morencius.com/e/flEp': () => player('https://cdnfl.example/ep/master.m3u8'),
    'cdnfl.example/ep/master.m3u8': () => media('/ep/master.m3u8'),
    'cdnfl.example/ep/high.m3u8': () => media('/ep/high.m3u8'),
  });
  const streams = await resolveFlixLatam('series', 'flixlatam:tt0903747:1:1', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].title, /S01E01/);
});

test('Embed69 legacy ODDIV conserva solo el idioma declarado', () => {
  const tasks = embed69TasksFromHtml(`<div data-lang="LAT" onclick="go_to_player('https://morencius.com/e/legacy')"><span>Morencius</span></div>`, 'https://embed69.org/f/tt0133093/', Date.now() + 1000);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].lang, 'LAT');
});

test('Anubis: challenge y PoW acotado', () => {
  const challenge = { id: 'id-1', randomData: 'random', difficulty: 0 };
  const parsed = extractAnubisChallenge(`<script id="anubis_challenge">${JSON.stringify({ challenge })}</script>`);
  assert.deepEqual(parsed, challenge);
  assert.deepEqual(solveAnubisChallenge('random', 0), { hash: createHash('sha256').update('random0').digest('hex'), nonce: 0 });
  assert.equal(solveAnubisChallenge('random', 5), null);
});
