// Construcción de proveedores: contrato directo (sin directo = [], nunca
// externalUrl), forma de subtítulos de Stremio, formato declarado en URLs
// opacas y presupuestos que cortan las rondas de servidores.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCinejoy } from '../src/cinejoy.js';
import { resolveFrameXTV } from '../src/framextv.js';
import { resolveKaizoku } from '../src/kaizoku.js';
import { resolveMapple } from '../src/mapple.js';
import { resolveVidSrc } from '../src/vidsrc.js';
import { resolveCuevana } from '../src/cuevana.js';
import { extractCyneva } from '../src/cyneva.js';
import { resolveVixsrc, parseVixsrcEmbed, buildVixsrcMasterUrl } from '../src/vixsrc.js';
import { resolvePoseidonHD } from '../src/poseidonhd.js';
import { resolveLaMovie } from '../src/lamovie.js';
import { resolveEntrePeliculas, resolveMegaDede } from '../src/embed69.js';
import { resolveCineCalidad } from '../src/cinecalidad.js';
import { resolvePelis182 } from '../src/pelis182.js';
import { resolveHackstore } from '../src/hackstore.js';
import { resolveVimeus } from '../src/vimeus.js';

const sinRed = async () => { throw new Error('sin red'); };

test('extractores directos devuelven [] sin red (nunca el embed externo)', async () => {
  assert.deepEqual(await resolveCinejoy('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveFrameXTV('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveKaizoku('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveMapple('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVidSrc('movie', 'tmdb:550', { fetchImpl: sinRed, vidsrcMirrors: ['vidsrcme.ru'] }), []);
  assert.deepEqual(await resolvePoseidonHD('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveLaMovie('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveEntrePeliculas('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveMegaDede('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveCineCalidad('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolvePelis182('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveHackstore('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVimeus('movie', 'tt0137523', { fetchImpl: sinRed }), []);
});

test('Cuevana con solo servidor externo (?v=): no lo entrega', async () => {
  const vParam = Buffer.from('https://vidlink.pro/movie/550', 'utf8').toString('base64');
  const html = `<ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
    <li data-server="https://cuevana3k.pro/?v=${vParam}">VidLink</li></ul></li></ul>`;
  const fetchImpl = async () => new Response(html, { headers: { 'content-type': 'text/html' } });
  const out = await resolveCuevana('movie', 'https://cuevana3k.pro/pelicula/test-film', { fetchImpl });
  assert.deepEqual(out, []);
});

test('Kaizoku: URL opaca con type hls se etiqueta HLS (no queda sin formato)', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    data: {
      sources: [{ url: 'https://cdn.example/opaque-stream', type: 'hls', quality: '720p' }],
      subtitles: [],
    },
  }), { headers: { 'content-type': 'application/json' } });
  const out = await resolveKaizoku('movie', 'tmdb:278', { fetchImpl });
  assert.equal(out.length, 1);
  assert.match(out[0].name, /HLS/);
});

test('Kaizoku: el presupuesto corta las rondas (no recorre los 7 servidores)', async () => {
  const calls = [];
  const fetchImpl = async (input) => {
    calls.push(String(input));
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    return new Response(JSON.stringify({ data: { sources: [], subtitles: [] } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const out = await resolveKaizoku('movie', 'tmdb:278', {
    fetchImpl, kaizokuBudgetMs: 5, kaizokuTimeoutMs: 1000,
  });
  assert.deepEqual(out, []);
  assert.ok(calls.length <= 2, `llamadas=${calls.length} (sin presupuesto serían 7)`);
});

test('Cyneva: una base inválida no rompe la extracción (respaldo por defecto)', () => {
  const out = extractCyneva(
    { sources: [{ url: '/hls/x.m3u8', type: 'hls' }] },
    { kind: 'movie', tmdbId: '550' },
    'not a url',
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://api.cyneva.space/hls/x.m3u8');
});

test('VixSrc devuelve [] sin red', async () => {
  assert.deepEqual(await resolveVixsrc('movie', 'tmdb:550', { fetchImpl: sinRed }), []);
});

test('VixSrc: API firmada → embed → máster con token/expires (FHD añade h=1)', async () => {
  assert.equal(parseVixsrcEmbed('<p>sin datos</p>'), null);
  assert.equal(buildVixsrcMasterUrl(null), '');
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('/api/movie/550')) {
      return new Response(JSON.stringify({ src: '/embed/170060?token=tok123&expires=9999999999&lang=en&skin=vixsrc' }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/embed/170060')) {
      return new Response('window.canPlayFHD = true; const cfg = {"token":"tok123","expires":"9999999999","masterPlaylist":{"url":"https://cdn.vx.example/hls/170060/master.m3u8"}};', { headers: { 'content-type': 'text/html' } });
    }
    throw new Error(`inesperado: ${url}`);
  };
  const out = await resolveVixsrc('movie', 'vixsrc:550', { fetchImpl });
  assert.equal(out.length, 1);
  assert.match(out[0].url, /master\.m3u8\?token=tok123&expires=9999999999&h=1/);
  assert.match(out[0].name, /VixSrc/);
  assert.match(out[0].name, /1080p/);
  assert.equal(out[0].externalUrl, undefined);
});

test('PoseidonHD con solo inglés en __NEXT_DATA__: no entrega nada', async () => {
  const page = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { thisMovie: { videos: { english: [{ cyberlocker: 'StreamWish', result: 'https://hlswish.com/e/eng1', quality: 'HD' }] } } } },
  })}</script>`;
  const fetchImpl = async () => new Response(page, { headers: { 'content-type': 'text/html' } });
  const out = await resolvePoseidonHD('movie', 'https://www.poseidonhd2.co/pelicula/550/el-club-de-la-pelea', { fetchImpl });
  assert.deepEqual(out, []);
});
