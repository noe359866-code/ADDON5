// Construcción de proveedores: contrato directo (sin directo = [], nunca
// externalUrl), forma de subtítulos de Stremio, formato declarado en URLs
// opacas y presupuestos que cortan las rondas de servidores.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCinejoy } from '../src/cinejoy.js';
import { resolveFrameXTV } from '../src/framextv.js';
import { resolveKaizoku } from '../src/kaizoku.js';
import { resolveMapple } from '../src/mapple.js';
import { resolveTwoEmbed } from '../src/twoembed.js';
import { resolveVidSrc } from '../src/vidsrc.js';
import { resolveCuevana3K } from '../src/cuevana3k.js';
import { resolveHomeCine } from '../src/homecine.js';
import { resolveZoryva, parseZoryvaExtract } from '../src/zoryva.js';
import { extractCyneva } from '../src/cyneva.js';
import { resolveMp4Hydra } from '../src/mp4hydra.js';

const sinRed = async () => { throw new Error('sin red'); };

test('extractores directos devuelven [] sin red (nunca el embed externo)', async () => {
  assert.deepEqual(await resolveCinejoy('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveFrameXTV('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveKaizoku('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveMapple('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveTwoEmbed('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVidSrc('movie', 'tmdb:550', { fetchImpl: sinRed, vidsrcMirrors: ['vidsrcme.ru'] }), []);
});

test('Cuevana3K con solo servidor externo (?v=): no lo entrega', async () => {
  const vParam = Buffer.from('https://vidlink.pro/movie/550', 'utf8').toString('base64');
  const html = `<ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
    <li data-server="https://cuevana3k.pro/?v=${vParam}">VidLink</li></ul></li></ul>`;
  const fetchImpl = async () => new Response(html, { headers: { 'content-type': 'text/html' } });
  const out = await resolveCuevana3K('movie', 'https://cuevana3k.pro/pelicula/test-film', { fetchImpl });
  assert.deepEqual(out, []);
});

test('HomeCine con iframe no extraíble: no entrega el embed externo', async () => {
  const html = `<div class="player_nav"><a href="#tab1">HD 1080p - Latino</a></div>
    <div id="tab1"><div class="movieplay"><iframe src="https://unknown.example/e/abc123"></iframe></div></div>`;
  const fetchImpl = async () => new Response(html, { headers: { 'content-type': 'text/html' } });
  const out = await resolveHomeCine('movie', 'https://www3.homecine.to/pelicula/test-film', { fetchImpl });
  assert.deepEqual(out, []);
});

test('Zoryva: los subtítulos salen con forma Stremio (id/url/lang)', async () => {
  const parsed = parseZoryvaExtract({
    videos: [{ url: 'https://cdn.zv.example/film/movie.mp4', type: 'mp4', quality: '720p' }],
    subtitles: [{ file: 'https://subs.zv.example/es.vtt', label: 'Español' }],
  }, 'https://zoryva.me');
  assert.equal(parsed.subtitles.length, 1);
  assert.equal(parsed.subtitles[0].lang, 'es');
  assert.equal(parsed.subtitles[0].url, 'https://subs.zv.example/es.vtt');
  assert.ok(parsed.subtitles[0].id.startsWith('zoryva-es-'));

  const fetchImpl = async () => new Response(JSON.stringify({
    result: {
      videos: [{ url: 'https://cdn.zv.example/film/movie.mp4', type: 'mp4', quality: '720p' }],
      subtitles: [{ file: 'https://subs.zv.example/es.vtt', label: 'Español' }],
    },
  }), { headers: { 'content-type': 'application/json' } });
  const out = await resolveZoryva('movie', 'zoryva:278', { fetchImpl });
  assert.equal(out.length, 1);
  assert.equal(out[0].subtitles?.[0]?.lang, 'es');
  assert.ok(out[0].subtitles?.[0]?.id);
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

test('MP4Hydra: src relativo sin barra inicial se resuelve contra el servidor', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    playlist: [{ src: 'video/abc123.mp4', label: '720p' }],
    servers: { srv1: 'https://cdn2.example', auto: 'srv1' },
  }), { headers: { 'content-type': 'application/json' } });
  const out = await resolveMp4Hydra('movie', 'mp4hydra:test-film', {
    fetchImpl, mp4HydraBase: 'https://mp4hydra.org',
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://cdn2.example/video/abc123.mp4');
});
