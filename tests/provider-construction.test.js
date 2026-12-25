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
import { resolveVixsrc, parseVixsrcEmbed, buildVixsrcMasterUrl } from '../src/vixsrc.js';
import { resolveVidprime, vidoraSources } from '../src/vidprime.js';
import { resolveVidspark, resetVidsparkKeyState } from '../src/vidspark.js';
import { resolveVidnest, decryptVidnestPayload, vidnestCandidates, vidnestSecretCandidates, resetVidnestSecretState } from '../src/vidnest.js';
import { resolvePoseidonHD } from '../src/poseidonhd.js';
import { resolvePelisPlus } from '../src/pelisplus.js';
import { resolveLaMovie } from '../src/lamovie.js';
import { resolveEntrePeliculas, resolveMegaDede, resolveSoloLatino } from '../src/embed69.js';
import { resolveCineCalidad } from '../src/cinecalidad.js';
import { resolvePelis182 } from '../src/pelis182.js';
import { resolveSeriesFlix } from '../src/seriesflix.js';
import { resolveHackstore } from '../src/hackstore.js';
import { resolveVimeus } from '../src/vimeus.js';

const sinRed = async () => { throw new Error('sin red'); };

test('extractores directos devuelven [] sin red (nunca el embed externo)', async () => {
  assert.deepEqual(await resolveCinejoy('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveFrameXTV('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveKaizoku('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveMapple('movie', 'tmdb:278', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveTwoEmbed('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVidSrc('movie', 'tmdb:550', { fetchImpl: sinRed, vidsrcMirrors: ['vidsrcme.ru'] }), []);
  assert.deepEqual(await resolvePoseidonHD('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolvePelisPlus('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveLaMovie('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveEntrePeliculas('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveMegaDede('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveSoloLatino('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveCineCalidad('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolvePelis182('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveSeriesFlix('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveHackstore('movie', 'tt0137523', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVimeus('movie', 'tt0137523', { fetchImpl: sinRed }), []);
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

test('nuevos proveedores (VixSrc, VidPrime, VidSpark, VidNest) devuelven [] sin red', async () => {
  assert.deepEqual(await resolveVixsrc('movie', 'tmdb:550', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVidprime('movie', 'tmdb:550', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVidspark('movie', 'tmdb:550', { fetchImpl: sinRed }), []);
  assert.deepEqual(await resolveVidnest('movie', 'tmdb:550', { fetchImpl: sinRed }), []);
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

test('VidPrime: servidor DASH y respuesta sin result se descartan; subtítulos Stremio', async () => {
  assert.deepEqual(vidoraSources({ result: false, sources: [{ url: 'https://x.example/a.m3u8' }] }, 'https://vidprime.top'), []);
  assert.deepEqual(vidoraSources({ result: true, sources: [{ url: 'https://x.example/a.mpd' }] }, 'https://vidprime.top'), []);
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('source=x9pv')) {
      return new Response(JSON.stringify({
        result: true,
        sources: [{ url: 'https://cdn.vp.example/movie.m3u8', quality: '1080p' }],
        subtitles: [{ file: 'https://subs.vp.example/es.vtt', label: 'Español' }],
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('source=w7dn')) {
      return new Response(JSON.stringify({ result: true, sources: [{ url: 'https://cdn.vp.example/movie.mpd' }] }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('source=vjej')) {
      return new Response(JSON.stringify({ result: false, sources: [] }), { headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`inesperado: ${url}`);
  };
  const out = await resolveVidprime('movie', 'vidprime:550', { fetchImpl });
  assert.equal(out.length, 1);
  assert.match(out[0].name, /VidPrime · Helix · HLS · 1080p/);
  assert.equal(out[0].subtitles?.[0]?.lang, 'es');
  assert.ok(out[0].subtitles?.[0]?.id.startsWith('vidprime-es-'));
});

test('VidSpark: ante 401 rota la clave redescubriéndola en los scripts del sitio', async () => {
  resetVidsparkKeyState();
  const goodKey = 'a'.repeat(64);
  const decoyKey = 'b'.repeat(64);
  const fetchImpl = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/vidora/v1/movie/550')) {
      const headers = init?.headers || {};
      const key = typeof headers.get === 'function' ? headers.get('x-player-key') : headers['x-player-key'];
      if (key === goodKey) {
        return new Response(JSON.stringify({
          result: true,
          sources: [{ url: 'https://cdn.vs.example/film.m3u8', quality: '720p' }],
          subtitles: [{ file: 'https://subs.vs.example/es.vtt', label: 'Español' }],
        }), { headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://vidspark.to/movie/550') {
      return new Response(`<html><script>const d="${decoyKey}";</script><script src="/assets/main.js"></script></html>`, { headers: { 'content-type': 'text/html' } });
    }
    if (url.includes('/assets/main.js')) {
      return new Response(`const k="${goodKey}";`, { headers: { 'content-type': 'text/javascript' } });
    }
    throw new Error(`inesperado: ${url}`);
  };
  const out = await resolveVidspark('movie', 'vidspark:550', { fetchImpl });
  assert.equal(out.length, 1);
  assert.match(out[0].name, /VidSpark · HLS · 720p/);
  assert.equal(out[0].subtitles?.[0]?.lang, 'es');
  resetVidsparkKeyState();
});

test('VidNest: descifra AES-GCM con su nonce+secreto y lo plano pasa tal cual', async () => {
  const secret = 'test-secret-0123456789';
  const subtle = globalThis.crypto.subtle;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`nonce-1|${secret}`));
  const key = await subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = new Uint8Array(12);
  iv[0] = 7;
  const cipher = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ url: 'https://cdn.vn.example/m.m3u8' })));
  const payload = { v: 2, n: 'nonce-1', d: Buffer.concat([Buffer.from(iv), Buffer.from(cipher)]).toString('base64url') };
  assert.deepEqual(await decryptVidnestPayload(payload, secret), { url: 'https://cdn.vn.example/m.m3u8' });
  await assert.rejects(() => decryptVidnestPayload(payload, 'secreto-equivocado'));
  assert.deepEqual(await decryptVidnestPayload({ status: 'success', url: 'x' }, secret), { status: 'success', url: 'x' });
  const found = vidnestSecretCandidates('a="s3cr3t-value-1234567890",b="https://new.vidnest.fun"');
  assert.equal(found[0], 's3cr3t-value-1234567890');
});

test('VidNest: candidatos por servidor (alfa prefija hosts, beta exige success, sigma filtra)', () => {
  const alfa = vidnestCandidates('alfa', {
    status: 'success',
    streams: [
      { url: '/hls/a.m3u8', language: 'original', type: 'hls' },
      { url: 'https://cdn.vn.example/b.m3u8', language: 'English', type: 'hls' },
    ],
  });
  assert.equal(alfa.length, 1);
  assert.match(alfa[0].url, /^https:\/\/[a-z0-9-]+\.streamed-\d+\.workers\.dev\/hls\/a\.m3u8$/);
  assert.deepEqual(vidnestCandidates('beta', { status: 'error', url: 'https://cdn.vn.example/x.m3u8' }), []);
  assert.equal(vidnestCandidates('beta', { status: 'success', url: 'https://cdn.vn.example/x.m3u8' }).length, 1);
  assert.deepEqual(vidnestCandidates('sigma', { streams: [{ url: 'https://x.example/a.m3u8', type: 'hls', language: 'EN' }] }), []);
});

test('VidNest: resuelve backends en plano y descarta embeds y servidores caídos', async () => {
  resetVidnestSecretState();
  const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('new.vidnest.fun/flixhq/movie/550')) {
      return json({
        status: 'success', url: 'https://cdn.vn.example/beta.m3u8', type: 'hls', quality: '720p',
        subtitles: [{ file: 'https://subs.vn.example/en.vtt', label: 'English' }],
      });
    }
    if (url.includes('new.vidnest.fun/vidzee/movie/550')) {
      return json({ streams: [{ url: 'https://cdn.vn.example/gama.mp4', type: 'mp4', quality: '1080p', language: 'en' }] });
    }
    if (url.includes('new.vidnest.fun/')) return new Response('no', { status: 404 });
    if (url === 'https://vidnest.fun/movie/550') {
      return new Response('<html><script src="/assets/app.js"></script></html>', { headers: { 'content-type': 'text/html' } });
    }
    if (url.includes('/assets/app.js')) return new Response('const x = 1;', { headers: { 'content-type': 'text/javascript' } });
    throw new Error(`inesperado: ${url}`);
  };
  const out = await resolveVidnest('movie', 'vidnest:550', { fetchImpl });
  assert.ok(out.length >= 2, `streams=${out.length}`);
  const beta = out.find((s) => /Beta/.test(s.name));
  const gama = out.find((s) => /Gama/.test(s.name));
  assert.ok(beta, 'falta el stream del backend flixhq (beta)');
  assert.ok(gama, 'falta el stream del backend vidzee (gama)');
  assert.match(gama.name, /MP4 · 1080p/);
  assert.equal(beta.subtitles?.[0]?.lang, 'en');
  assert.ok(out.every((s) => s.url && !s.externalUrl));
  resetVidnestSecretState();
});

test('PoseidonHD con solo inglés en __NEXT_DATA__: no entrega nada', async () => {
  const page = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { thisMovie: { videos: { english: [{ cyberlocker: 'StreamWish', result: 'https://hlswish.com/e/eng1', quality: 'HD' }] } } } },
  })}</script>`;
  const fetchImpl = async () => new Response(page, { headers: { 'content-type': 'text/html' } });
  const out = await resolvePoseidonHD('movie', 'https://www.poseidonhd2.co/pelicula/550/el-club-de-la-pelea', { fetchImpl });
  assert.deepEqual(out, []);
});
