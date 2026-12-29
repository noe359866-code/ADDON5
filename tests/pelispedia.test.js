import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import {
  parsePelisPediaTarget, parsePelisPediaEpisodes, parsePelisPediaSearch, pelispediaBases, pelispediaIdentityOkay, pelispediaTitleScore, resolvePelisPedia,
} from '../src/pelispedia.js';
import { CONDITIONAL_PROVIDERS, DEFAULT_PROVIDER_IDS, EXTRA_PROVIDERS, parseTarget } from '../src/resolve.js';

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhigh.m3u8\n';
const HIGH = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

function json(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}
function html(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
}
function media(pathname) {
  if (pathname.endsWith('.m3u8')) return html(pathname.endsWith('master.m3u8') ? MASTER : HIGH, 200, { 'content-type': 'application/vnd.apple.mpegurl' });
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
function embedPage(url, language = 'LAT') {
  const challenge = 'challenge';
  const salt = 'salt';
  const key = createHash('sha256').update(challenge + salt).digest();
  const iv = Buffer.alloc(16, 7);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([iv, cipher.update(url), cipher.final()]).toString('base64');
  return html(`<script>const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';let dataLink=${JSON.stringify([{ video_language: language, sortedEmbeds: [{ link: encrypted, servername: 'Morencius' }] }])};</script>`);
}

test('PelisPedia prueba .mov antes que .is (403 en datacenter) y enruta por defecto', () => {
  assert.equal(EXTRA_PROVIDERS.pelispedia, resolvePelisPedia);
  assert.ok(DEFAULT_PROVIDER_IDS.includes('pelispedia'));
  assert.ok(!CONDITIONAL_PROVIDERS.includes('pelispedia'));
  assert.deepEqual(pelispediaBases(), ['https://pelispedia.mov', 'https://pelispedia.is']);
  assert.deepEqual(pelispediaBases({ pelispediaBase: 'https://pelispedia.mov' }), ['https://pelispedia.mov']);
  assert.equal(parseTarget('movie', 'https://pelispedia.is/pelicula/matrix-1999/').site, 'pelispedia');
  assert.equal(parseTarget('series', 'https://pelispedia.mov/serie/dexter-resurreccion#s2-e9').episode, 9);
  assert.equal(parsePelisPediaTarget('https://pelispedia.mov/anime/foo#s1-e7', 'series').season, 1);
  assert.equal(parsePelisPediaTarget('https://pelispedia.tv/pelicula/matrix-1999/', 'movie'), null);
  const episodes = parsePelisPediaEpisodes('<a href="/serie/foo#s1-e2">T1E2</a>', 'https://pelispedia.mov');
  assert.equal(episodes[0].season, 1);
  assert.equal(episodes[0].episode, 2);
});

test('PelisPedia .mov: ficha → iframe Embed69 → Morencius → HLS', async () => {
  const detail = '<html><h1>Jumanji: En el mundo real</h1><span>Año: 2026</span>'
    + '<img src="https://embed69.org/static/lang/LAT.png"><iframe data-src="https://embed69.org/f/tt1234567/"></iframe></html>';
  const { calls, fetchImpl } = mock({
    'pelispedia.mov/pelicula/jumanji-mundo-abierto-hTShve': () => html(detail),
    'embed69.org/f/tt1234567/': () => embedPage('https://morencius.com/e/ppMovie'),
    'morencius.com/e/ppMovie': () => player('https://cdnpp.example/hls/master.m3u8'),
    'cdnpp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisPedia('movie', 'https://pelispedia.mov/pelicula/jumanji-mundo-abierto-hTShve', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify({ streams, calls: calls.map(({ url }) => url.href) }));
  assert.equal(streams[0].url, 'https://cdnpp.example/hls/high.m3u8');
  assert.match(streams[0].name, /PelisPedia/);
  assert.ok(calls.some(({ url }) => url.host === 'embed69.org'));
  assert.ok(!streams.some((stream) => /embed69|morencius/.test(stream.url)));
});

test('PelisPedia .is: Trembed → wrapper → HLS sin devolver el wrapper', async () => {
  const detail = '<h1>Matrix</h1><span class="year">1999</span>'
    + '<a href="#options-1">Latino</a><div id="options-1"><span class="server">Latino</span>'
    + '<iframe data-src="https://pelispedia.is/?trembed=123&trid=456&trtype=1"></iframe></div>';
  const wrapper = '<iframe src="https://hlswish.com/e/ppLat"></iframe>';
  const { calls, fetchImpl } = mock({
    'pelispedia.is/pelicula/matrix-1999/': () => html(detail),
    'pelispedia.is/': () => html(wrapper),
    'hlswish.com/e/ppLat': () => player('https://cdnpp.example/hls/master.m3u8'),
    'cdnpp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisPedia('movie', 'https://pelispedia.is/pelicula/matrix-1999/', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdnpp.example/hls/high.m3u8');
  assert.ok(calls.some(({ url }) => url.searchParams.get('trembed') === '123'));
  assert.ok(!streams.some((stream) => /trembed|hlswish|embed69/.test(stream.url)));
});

test('PelisPedia conserva el fallback de .is a .mov para un slug', async () => {
  const detail = '<h1>Matrix</h1><span class="year">1999</span>'
    + '<a href="#options-1">Latino</a><div id="options-1">'
    + '<iframe data-src="https://pelispedia.mov/?trembed=123&trid=456&trtype=1"></iframe></div>';
  const { calls, fetchImpl } = mock({
    'pelispedia.is/': (url) => html('', url.searchParams.has('s') ? 404 : 200),
    'pelispedia.mov/pelicula/matrix-1999/': () => html(detail),
    'pelispedia.mov/': () => html('<iframe src="https://hlswish.com/e/ppMov"></iframe>'),
    'hlswish.com/e/ppMov': () => player('https://cdnpp.example/hls/master.m3u8'),
    'cdnpp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisPedia('movie', 'pelispedia:matrix-1999', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.ok(calls.some(({ url }) => url.host === 'pelispedia.mov' && url.pathname === '/pelicula/matrix-1999/'));
});

test('PelisPedia .mov: URL de serie con hash resuelve S02E09', async () => {
  const detail = '<h1>Dexter: Resurrección</h1><span class="year">2021</span>'
    + '<img src="https://embed69.org/static/lang/LAT.png"><iframe data-src="https://embed69.org/f/tt1234567/"></iframe>';
  const { calls, fetchImpl } = mock({
    'pelispedia.mov/serie/dexter-resurreccion/': () => html(detail),
    'pelispedia.mov/serie/dexter-resurreccion': () => html(detail),
    'embed69.org/f/tt1234567/': () => embedPage('https://morencius.com/e/ppMovie'),
    'morencius.com/e/ppMovie': () => player('https://cdnpp.example/hls/master.m3u8'),
    'cdnpp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisPedia('series', 'https://pelispedia.mov/serie/dexter-resurreccion#s2-e9', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify({ streams, calls: calls.map(({ url }) => url.href) }));
  assert.match(streams[0].title, /S02E09/);
  assert.equal(streams[0].url, 'https://cdnpp.example/hls/high.m3u8');
});

test('PelisPedia no inventa idioma ni entrega un embed sin medio', async () => {
  const detail = '<h1>Matrix</h1><span>Año: 1999</span><iframe src="https://embed69.org/f/tt0133093/"></iframe>';
  const { calls, fetchImpl } = mock({
    'pelispedia.mov/pelicula/matrix-1999': () => html(detail),
    'embed69.org/f/tt0133093/': () => html('<html>sin payload</html>'),
  });
  const streams = await resolvePelisPedia('movie', 'https://pelispedia.mov/pelicula/matrix-1999', { fetchImpl });
  assert.deepEqual(streams, []);
  assert.ok(!calls.some(({ url }) => /morencius|hlswish/.test(url.href)));
});

test('parsePelisPediaSearch: tarjetas de la plantilla nueva (div.movie-card, título en alt)', () => {
  const source = '<div class="movie-card group"><a href="https://pelispedia.mov/pelicula/matrix-1999" class="block">'
    + '<div><img src="https://image.tmdb.org/t/p/w200/x.jpg" alt="Matrix"></div><span>1999</span></a></div>';
  const cards = parsePelisPediaSearch(source, 'https://pelispedia.mov', 'movie');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, 'Matrix');
  assert.equal(cards[0].year, '1999');
});

test('PelisPedia .mov plantilla nueva: /search?s= -> ficha -> /vidurl/ propio -> VidHigh sunny -> HLS', async () => {
  const searchHtml = '<html><body><div class="nova-grid">'
    + '<div class="movie-card group"><a href="https://pelispedia.mov/pelicula/el-club-de-la-lucha" class="block h-full">'
    + '<div class="relative overflow-hidden"><img src="https://image.tmdb.org/t/p/w200/x.jpg" alt="El club de la lucha"></div>'
    + '<h3>El club de la lucha</h3><span>1999</span></a></div></div></body></html>';
  const detail = '<html><h1>El club de la lucha</h1><span class="year">1999</span>'
    + '<iframe title="Reproductor de video" src="/vidurl/tt0137523/" referrerpolicy="no-referrer"></iframe></html>';
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': () => json({ meta: { name: 'El club de la lucha', moviedb_id: '550', releaseInfo: '1999' } }),
    'pelispedia.mov/search': () => html(searchHtml),
    'pelispedia.mov/pelicula/el-club-de-la-lucha': () => html(detail),
    'pelispedia.mov/vidurl/tt0137523/': () => embedPage('https://vidhigh-player.com/eAbC123xYz9'),
    'vidhigh-player.com/api/stream': () => json({ data: { stream: { prefer: 'hls', hls: 'https://cdnpp.example/hls/master.m3u8' } } }),
    'cdnpp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisPedia('movie', 'tt0137523', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify({ streams, calls: calls.map(({ url }) => url.href) }));
  assert.equal(streams[0].url, 'https://cdnpp.example/hls/high.m3u8');
  assert.match(streams[0].name, /PelisPedia/);
  assert.ok(calls.some(({ url }) => url.pathname === '/search' && url.searchParams.has('s')), 'busca en /search?s=');
  assert.ok(calls.some(({ url }) => url.pathname === '/vidurl/tt0137523/'), 'abre el /vidurl/ de la ficha');
});

test('pelispediaIdentityOkay: localización distinta con año exacto se acepta; con otro año, no', () => {
  const info = { names: ['Fight Club'], year: 1999 };
  assert.equal(pelispediaIdentityOkay({ title: 'El club de la lucha', year: 1999 }, info, 'movie'), true);
  assert.equal(pelispediaIdentityOkay({ title: 'El club de la lucha', year: 2001 }, info, 'movie'), false);
  assert.equal(pelispediaIdentityOkay({ title: 'El club de la lucha', year: '1999' }, { names: ['Fight Club'] }, 'movie'), false);
  assert.equal(pelispediaIdentityOkay({ title: 'Fight Club', year: 1999 }, info, 'movie'), true);
  // Slug de la ficha = slugify del título primario + año exacto, aunque el
  // titular visible no comparta ni una palabra («Juego de tronos»).
  const gotInfo = { names: ['Game of Thrones'], year: 2011 };
  assert.equal(pelispediaIdentityOkay({ title: 'Juego de tronos', year: 2011, url: 'https://pelispedia.mov/serie/game-of-thrones' }, gotInfo, 'series-page'), true);
  assert.equal(pelispediaIdentityOkay({ title: 'Juego de tronos', year: 2011, url: 'https://pelispedia.mov/serie/game-of-thrones-2011' }, gotInfo, 'series-page'), true);
  assert.equal(pelispediaIdentityOkay({ title: 'Juego de tronos', year: 2011 }, gotInfo, 'series-page'), false);
  assert.equal(pelispediaIdentityOkay({ title: 'Juego de tronos', year: 2012, url: 'https://pelispedia.mov/serie/game-of-thrones' }, gotInfo, 'series-page'), false);
  assert.equal(pelispediaIdentityOkay({ title: 'Juego de tronos', year: 2011, url: 'https://pelispedia.mov/serie/terra-nova' }, gotInfo, 'series-page'), false);
});

test('PelisPedia .mov real: año solo en <title>/enlace (sin span.year) y título «pelea» resuelve', async () => {
  const searchHtml = '<html><body><div class="nova-grid">'
    + '<div class="movie-card group"><a href="https://pelispedia.mov/pelicula/el-club-de-la-lucha" class="block h-full">'
    + '<div class="relative overflow-hidden"><img src="https://image.tmdb.org/t/p/w200/x.jpg" alt="El club de la lucha"></div>'
    + '<h3>El club de la lucha</h3><span>1999</span></a></div></div></body></html>';
  const detail = '<html><head><title>Ver El club de la pelea (1999) Online - PelisPedia</title></head><body>'
    + '<h1>El club de la pelea</h1><a href="https://pelispedia.mov/year/1999">Año: 1999</a>'
    + '<iframe title="Reproductor de video" src="/vidurl/tt0137523/" referrerpolicy="no-referrer"></iframe></body></html>';
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': () => json({ meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' } }),
    'pelispedia.mov/search': () => html(searchHtml),
    'pelispedia.mov/pelicula/el-club-de-la-lucha': () => html(detail),
    'pelispedia.mov/vidurl/tt0137523/': () => embedPage('https://vidhigh-player.com/eAbC123xYz9'),
    'vidhigh-player.com/api/stream': () => json({ data: { stream: { prefer: 'hls', hls: 'https://cdnpp.example/hls/master.m3u8' } } }),
    'cdnpp.example/hls/master.m3u8': () => media('/hls/master.m3u8'),
    'cdnpp.example/hls/high.m3u8': () => media('/hls/high.m3u8'),
  });
  const streams = await resolvePelisPedia('movie', 'tt0137523', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify({ streams, calls: calls.map(({ url }) => url.href) }));
  assert.equal(streams[0].url, 'https://cdnpp.example/hls/high.m3u8');
  assert.ok(calls.some(({ url }) => url.pathname === '/search' && url.searchParams.get('s') === 'Fight Club'), 'busca por el título primario');
  assert.ok(calls.some(({ url }) => url.pathname === '/vidurl/tt0137523/'), 'abre el /vidurl/ de la ficha');
});

test('parsePelisPediaSearch: plantilla .mov real (h1 de página, menús <li>, tarjetas div) sin sangrado', () => {
  const source = '<html><head><title>Estas Buscando: fight club - PelisPedia</title></head><body>'
    + '<header><ul><li><a href="https://pelispedia.mov/pelicula/el-club-de-la-lucha">Destacada</a></li>'
    + '<li><a href="https://pelispedia.mov/peliculas/populares">Populares</a></li></ul></header>'
    + '<h1>Resultados de Busqueda</h1><div class="nova-grid">'
    + '<div class="movie-card group"><a href="https://pelispedia.mov/pelicula/el-club-de-la-lucha" class="block h-full">'
    + '<div class="relative overflow-hidden rounded"><img src="https://image.tmdb.org/t/p/w200/x.jpg" alt="Ver El club de la pelea (1999) online en HD - Pelicula completa"></div>'
    + '<h3>El club de la lucha</h3><span class="year">1999</span></a></div>'
    + '<div class="movie-card group"><a href="https://pelispedia.mov/pelicula/el-duelo-final" class="block h-full">'
    + '<div class="relative overflow-hidden rounded"><img src="https://image.tmdb.org/t/p/w200/y.jpg" alt="El duelo final"></div>'
    + '<h3>El duelo final</h3><span class="year">2021</span></a></div>'
    + '</div><footer><ul><li><a href="https://pelispedia.mov/year/2026">2026</a> (c) PelisPedia</li></ul></footer></body></html>';
  const cards = parsePelisPediaSearch(source, 'https://pelispedia.mov', 'movie');
  const fight = cards.find((c) => c.url.includes('el-club-de-la-lucha'));
  assert.ok(fight, JSON.stringify(cards));
  assert.match(fight.title, /club de la lucha/i);
  assert.equal(fight.year, '1999');
  assert.ok(cards.every((c) => !/Resultados de Busqueda/.test(c.title)), 'ninguna tarjeta hereda el <h1> de la página');
  assert.equal(pelispediaTitleScore(fight.title, 'Fight Club'), 0.5);
});
