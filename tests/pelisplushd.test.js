// PelisPlusHD: búsqueda → ficha (data-server en base64) → nupload → playlist.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pelisplushdBase,
  pelisplushdCandidates,
  pelisplushdEpisodeUrl,
  pelisplushdSearchUrl,
  pelisplushdSeasonUrl,
  pelisplushdServers,
  pickPelisplushdItem,
  resolvePelisplushd,
} from '../src/pelisplushd.js';

const SITE = 'pelisplushd1.ws';
const BASE = `https://${SITE}`;
const NUP = 'nupload.my';
const OCTETO = 8424524;

/** Página de nupload con el formato nuevo (destino ≠ array) y el offset dado. */
function nuploadPage(target, { sesz = 'tok-1', offset = OCTETO } = {}) {
  const values = [...target]
    .map((ch) => `"${Buffer.from(String(ch.charCodeAt(0) + offset), 'utf8').toString('base64')}"`)
    .join(',');
  const script = 'var HgqeLzfu = ""; kgnejsOGF.forEach(function (value) { HgqeLzfu += String.fromCharCode(' +
    'parseInt(atob(value).replace(/\\D/g,\'\')) - ' + offset + '); } );' +
    'var kgnejsOGF=[' + values + '];' +
    'var sesz="' + sesz + '",t="0";';
  return `<html><script>${script}</script></html>`;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function playlist(text = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720/index.m3u8\n') {
  return new Response(text, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    for (const key of [`${url.host}${url.pathname}${url.search}`, `${url.host}${url.pathname}`, url.toString()]) {
      const route = routes[key];
      if (route instanceof Response) return route.clone();
      if (typeof route === 'function') return route(url, init);
      if (route !== undefined) return String(route).trimStart().startsWith('<') ? html(String(route)) : json(route);
    }
    return html('', 404);
  };
  return { calls, fetchImpl };
}

const CINEMETA = {
  'v3-cinemeta.strem.io/meta/movie/tt0133093.json': json({ meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } }),
  'v3-cinemeta.strem.io/meta/series/tt0455275.json': json({ meta: { name: 'Prison Break', moviedb_id: '2288', releaseInfo: '2005' } }),
};

const SEARCH_HTML = `<div class="items">
  <a href="/pelicula/matrix-1999/">Matrix</a>
  <a href="/pelicula/matrix-recargado-2003/">Matrix Recargado</a>
  <a href="/serie/prison-break/">Prison Break</a>
</div>`;

function ficha(embedUrl) {
  const b64 = Buffer.from(embedUrl, 'utf8').toString('base64');
  return `<html><div class="player"><div class="server" data-server="${b64}"></div></div></html>`;
}

test('configuración, búsqueda y candidatas', () => {
  assert.equal(pelisplushdBase({}), 'https://pelisplushd1.ws');
  assert.equal(pelisplushdBase({ pelisplushdBase: 'https://otro.example/' }), 'https://otro.example');
  assert.equal(pelisplushdSearchUrl(BASE, 'Matrix 1999'), `${BASE}/?s=Matrix%201999`);
  const candidatas = pelisplushdCandidates(SEARCH_HTML, BASE);
  assert.deepEqual(candidatas.map((c) => c.kind), ['movie', 'movie', 'series']);
  assert.equal(candidatas[0].url, `${BASE}/pelicula/matrix-1999/`);
  assert.equal(candidatas[0].year, 1999);
  assert.equal(candidatas[2].title, 'prison break');
  // Sin coincidencia clara no se elige nada.
  assert.equal(pickPelisplushdItem(candidatas, 'movie', { names: ['Otra cosa'], year: 2024 }), null);
  const elegida = pickPelisplushdItem(candidatas, 'movie', { names: ['Matrix'], year: 1999 });
  assert.equal(elegida.url, `${BASE}/pelicula/matrix-1999/`);
  // El título exacto gana al que solo comparte palabras.
  assert.equal(pickPelisplushdItem(candidatas, 'series', { names: ['Prison Break'], year: 2005 }).url, `${BASE}/serie/prison-break/`);
  const plano = '<div data-server="https://nupload.my/watch/plano"></div>';
  assert.deepEqual(pelisplushdServers(plano), ['https://nupload.my/watch/plano']);
});

test('rutas de temporada y episodio', () => {
  const serie = '<a href="/temporada/prison-break-1/">T1</a><a href="/temporada/prison-break-2/">T2</a>';
  assert.equal(pelisplushdSeasonUrl(serie, BASE, 'prison-break', 2), `${BASE}/temporada/prison-break-2/`);
  assert.equal(pelisplushdSeasonUrl('<html></html>', BASE, 'prison-break', 3), `${BASE}/temporada/prison-break-3/`);
  const temporada = '<a href="/episodio/prison-break-1x1/">1x1</a><a href="/episodio/prison-break-1x2/">1x2</a>';
  assert.equal(pelisplushdEpisodeUrl(temporada, BASE, 'prison-break', 1, 2), `${BASE}/episodio/prison-break-1x2/`);
  assert.equal(pelisplushdEpisodeUrl('<html></html>', BASE, 'prison-break', 1, 5), `${BASE}/episodio/prison-break-1x5/`);
});

test('película: búsqueda → ficha → nupload → playlist con Referer', async () => {
  const embed = `https://${NUP}/watch/abc123`;
  const routes = {
    ...CINEMETA,
    [`${SITE}/`]: (url) => (url.search ? html(SEARCH_HTML) : html('home')),
    [`${SITE}/pelicula/matrix-1999/`]: ficha(embed),
    [`${NUP}/watch/abc123`]: nuploadPage('https://sj4.ibra.lat/', { sesz: 'tok-1' }),
    'sj4.ibra.lat/': playlist(),
  };
  const { fetchImpl, calls } = mock(routes);
  const trace = [];
  const streams = await resolvePelisplushd('movie', 'pelisplushd:tt0133093', { fetchImpl, trace });
  assert.equal(streams.length, 1, JSON.stringify(streams) + ' CALLS ' + JSON.stringify(calls.map((c) => c.url.href)) + ' TRACE ' + JSON.stringify(trace));
  assert.equal(streams[0].name, 'PelisPlusHD · Latino · 720p · HLS');
  assert.equal(streams[0].url, 'https://sj4.ibra.lat/?s=tok-1');
  assert.equal(streams[0].audioLanguage, 'es');
  assert.deepEqual(streams[0].behaviorHints.proxyHeaders, { request: { Referer: 'https://nupload.my/' } });
  assert.equal(calls.some((c) => c.url.host === NUP), true);
});

test('el CDN sin #EXTM3U (página DMCA) no se entrega', async () => {
  const embed = `https://${NUP}/watch/abc123`;
  const routes = {
    ...CINEMETA,
    [`${SITE}/`]: (url) => (url.search ? html(SEARCH_HTML) : html('home')),
    [`${SITE}/pelicula/matrix-1999/`]: ficha(embed),
    [`${NUP}/watch/abc123`]: nuploadPage('https://sj4.ibra.lat/', { sesz: 'tok-1' }),
    'sj4.ibra.lat/': html('<html><body><h1>File deleted by DMCA request</h1></body></html>'),
  };
  const { fetchImpl } = mock(routes);
  assert.deepEqual(await resolvePelisplushd('movie', 'pelisplushd:tt0133093', { fetchImpl }), []);
});

test('episodio: serie → temporada → episodio → nupload', async () => {
  const embed = `https://${NUP}/watch/ep12`;
  const routes = {
    ...CINEMETA,
    [`${SITE}/`]: (url) => (url.search ? html(SEARCH_HTML) : html('home')),
    [`${SITE}/serie/prison-break/`]: html('<a href="/temporada/prison-break-1/">T1</a>'),
    [`${SITE}/temporada/prison-break-1/`]: html('<a href="/episodio/prison-break-1x2/">1x2</a>'),
    [`${SITE}/episodio/prison-break-1x2/`]: ficha(embed),
    [`${NUP}/watch/ep12`]: nuploadPage('https://sj3.ibra.lat/', { sesz: 'tok-2' }),
    'sj3.ibra.lat/': playlist(),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolvePelisplushd('series', 'pelisplushd:tt0455275:1:2', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].title, /S01E02/);
  const pedidos = calls.map((c) => c.url.pathname);
  assert.equal(pedidos.includes('/temporada/prison-break-1/'), true);
  assert.equal(pedidos.includes('/episodio/prison-break-1x2/'), true);
});

test('series sin temporada, título desconocido y sin reproductor no resuelven', async () => {
  const sinTemporada = mock({ ...CINEMETA, [`${SITE}/`]: (url) => (url.search ? html(SEARCH_HTML) : html('home')), [`${SITE}/serie/prison-break/`]: html('') });
  assert.deepEqual(await resolvePelisplushd('series', 'pelisplushd:tt0455275:1:2', { fetchImpl: sinTemporada.fetchImpl }), []);
  const sinCinemeta = mock({});
  assert.deepEqual(await resolvePelisplushd('movie', 'pelisplushd:tt9999999', { fetchImpl: sinCinemeta.fetchImpl }), []);
  assert.deepEqual(await resolvePelisplushd('series', 'pelisplushd:tt0455275', { fetchImpl: sinCinemeta.fetchImpl }), []);
  const sinServidores = mock({
    ...CINEMETA,
    [`${SITE}/`]: (url) => (url.search ? html(SEARCH_HTML) : html('home')),
    [`${SITE}/pelicula/matrix-1999/`]: html('<html>sin reproductor</html>'),
  });
  assert.deepEqual(await resolvePelisplushd('movie', 'pelisplushd:tt0133093', { fetchImpl: sinServidores.fetchImpl }), []);
});
