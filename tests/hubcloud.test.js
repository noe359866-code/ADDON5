// HDHub4u / 4KHDHub (2026-12-28): el resolutor compartido de la cadena
// HubCloud puente → hubcloud → gamerxyt → directo (R2/FastDL/Pixel/Google)
// y el cableado de los dos sitios condicionales. Fixtures locales con la
// estructura verificada en vivo en las fichas reales; el doctor de CI mide
// la disponibilidad real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decodeGreenmotorsToken, parseHubBridges, resolveHubBridge,
} from '../src/hubcloud.js';
import {
  parseFourKhdHubTarget, parseHdhub4uTarget, resolveFourKhdHub, resolveHdhub4u, scoreHubPost,
} from '../src/hdhub4u.js';
import {
  CONDITIONAL_PROVIDERS, EXTRA_PROVIDERS, parseTarget,
} from '../src/resolve.js';

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}
function html(value, status = 200) {
  return new Response(value, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function mock(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: String(url), init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    return html('', 404);
  };
  return { calls, fetchImpl };
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const rot13 = (s) => s.replace(/[a-zA-Z]/g, (c) => {
  const k = c.charCodeAt(0) + 13;
  const b = c <= 'Z' ? 90 : 122;
  return String.fromCharCode(k <= b ? k : k - 26);
});
function greenmotorsToken(nextUrl) {
  const jsonText = JSON.stringify({ o: b64(nextUrl) });
  return b64(b64(rot13(b64(jsonText))));
}

const R2 = 'https://pub-abc.r2.cloudflarestorage.com/movies/Fight.Club.1999.1080p.WEB-DL.x264.mkv';
const GOOGLE = 'https://video-downloads.googleusercontent.com/file/movie1080.mkv';

function chainRoutes() {
  return {
    // El puente greenmotors sirve el token s('o', …).
    'greenmotors.test/': `<script>s('o', '${greenmotorsToken('https://hubcloud.test/drive/abc')}')</script>`,
    'hubcloud.test/drive/abc': '<a href="https://gamerxyt.test/hubcloud.php?file=abc">Download</a>',
    'gamerxyt.test/hubcloud.php': [
      `<a href="${R2}">FSL Server</a>`,
      '<a href="https://pixeldrain.com/u/abc123XYZ9">PixelServer</a>',
      '<a href="https://gpdl.test/dl.php?link=x">Server : 10Gbps</a>',
    ].join('\n'),
    'gpdl.test/dl.php': `<a href="https://cdn-g.test/dl.php?link=${encodeURIComponent(GOOGLE)}">Download</a>`,
  };
}

test('token greenmotors: base64 ×2 → rot13 → base64 → JSON → base64', () => {
  assert.equal(decodeGreenmotorsToken(greenmotorsToken('https://hubcloud.mov/drive/abc')), 'https://hubcloud.mov/drive/abc');
  assert.equal(decodeGreenmotorsToken('no-es-un-token'), '');
  assert.equal(decodeGreenmotorsToken(''), '');
});

test('parseHubBridges lee la ficha HDHub4u/4KHDHub y descarta WATCH ONLINE', () => {
  const post = `
    <h3>480p [530MB]</h3><a href="https://hubdrive.blog/file/1">480p [530MB]</a>
    <h4>720p HEVC [850MB]</h4><a href="https://hubdrive.blog/file/2">720p HEVC [850MB]</a>
    <h3>1080p x264 [2.8GB]</h3><a href="https://greenmotors.club/?id=tok1080">Watch Video</a>
    <a href="https://hdplay4u.net/watch/tt0137523">WATCH ONLiNE</a>
    <div>2160p 66.39GB HDR HEVC</div><a href="https://greenmotors.club/?id=tok4k">Download HubCloud</a>`;
  const { movie, episodes } = parseHubBridges(post, 'Brother (2024) Hindi Full Movie');
  assert.equal(episodes.size, 0);
  // Orden: 4K > 1080p > 720p > 480p; calidad desde el texto o el contexto previo.
  assert.deepEqual(movie.map((b) => b.quality), ['4K', '1080p', '720p', '480p']);
  assert.equal(movie[1].sizeLabel, '2.8 GB');
  assert.match(movie[0].url, /greenmotors\.club/);
  assert.ok(movie.every((b) => !/hdplay4u/.test(b.url)), 'el enlace de streaming no es un puente');
});

test('parseHubBridges separa episodios S/E y lee la temporada del encabezado', () => {
  const post = `
    <h4>Season 1</h4>
    <a href="https://greenmotors.club/?id=e1">720p Episode 1 [700MB]</a>
    <a href="https://greenmotors.club/?id=e2">720p Episode 2 [710MB]</a>`;
  const { movie, episodes } = parseHubBridges(post, 'Some Series Season 1 All Episodes');
  assert.equal(movie.length, 0);
  assert.deepEqual(episodes.get('1-1').map((b) => b.url), ['https://greenmotors.club/?id=e1']);
  assert.deepEqual(episodes.get('1-2').map((b) => b.url), ['https://greenmotors.club/?id=e2']);
});

test('la cadena completa greenmotors → hubcloud → gamerxyt entrega R2, PixelDrain y Google desenvuelto', async () => {
  const { fetchImpl } = mock(chainRoutes());
  const mirrors = await resolveHubBridge('https://greenmotors.test/?id=tok', { quality: '1080p', opts: { fetchImpl } });
  const urls = mirrors.map((m) => m.url);
  assert.ok(urls.includes(R2), JSON.stringify(urls));
  assert.ok(urls.includes('https://pixeldrain.dev/api/file/abc123XYZ9'));
  assert.ok(urls.includes(GOOGLE), 'el 10Gbps llega desenvuelto vía gpdl, no como página');
  assert.equal(mirrors[0].url, R2, 'FSL (R2) va primero');
  assert.ok(urls.every((u) => !/greenmotors|hubcloud|gamerxyt/.test(u)), 'nunca se entrega un puente');
});

test('scoreHubPost casa el título/año exactos y rechaza otros años y temporadas', () => {
  const info = { names: ['Fight Club'], year: '1999', imdbId: 'tt0137523' };
  assert.ok(scoreHubPost({ path: '/fight-club-1999-hindi-dubbed/', title: 'Fight Club (1999)' }, info, 'movie', undefined) > 0);
  assert.equal(scoreHubPost({ path: '/fight-club-2005-hindi-dubbed/', title: 'Fight Club (2005)' }, info, 'movie', undefined), -Infinity);
  assert.equal(scoreHubPost({ path: '/the-fight-club-season-2/', title: 'Fight Club Season 2' }, info, 'movie', undefined), -Infinity);
  const series = { names: ['Game of Thrones'], year: '2011', imdbId: 'tt0944947' };
  assert.ok(scoreHubPost({ path: '/game-of-thrones-season-1/', title: 'Game of Thrones Season 1' }, series, 'series', 1) > 0);
  assert.equal(scoreHubPost({ path: '/game-of-thrones-season-2/', title: 'Game of Thrones Season 2' }, series, 'series', 1), -Infinity);
});

const filler = `<!--${'x'.repeat(600)}-->`;

test('HDHub4u película: Cinemeta → Pingora → ficha → cadena HubCloud hasta el directo', async () => {
  const post = `
    <title>Fight Club (1999) Hindi Dubbed Movie</title>
    <h3>1080p x264 [2.8GB]</h3><a href="https://greenmotors.test/?id=tok">Download HubCloud</a>
    <h4>720p HEVC [850MB]</h4><a href="https://hubdrive.blog/file/2">720p HEVC [850MB]</a>
    <a href="https://hdplay4u.net/watch/tt0137523">WATCH ONLiNE</a>${filler}`;
  const routes = {
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': json({
      meta: { name: 'Fight Club', releaseYear: 1999, imdb_id: 'tt0137523' },
    }),
    'search.pingora.fyi/collections/post/documents/search': (url) => {
      assert.equal(url.searchParams.get('q'), 'tt0137523');
      return json({
        hits: [{
          document: {
            permalink: 'https://new19.hdhub4u.cl/fight-club-1999-hindi-dubbed/',
            post_title: 'Fight Club (1999) Hindi Dubbed Movie',
          },
        }],
      });
    },
    'hdhub4u.test/fight-club-1999-hindi-dubbed/': post,
    'hubdrive.blog/file/2': '<a href="https://hubcloud.test/drive/abc">HubCloud</a>',
    ...chainRoutes(),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveHdhub4u('movie', 'tt0137523', {
    fetchImpl, hdhub4uBase: 'https://hdhub4u.test',
  });
  assert.ok(streams.length >= 1, 'sin directos');
  assert.ok(streams.some((s) => s.url === R2), JSON.stringify(streams.map((s) => s.url)));
  assert.ok(streams.every((s) => !/greenmotors|hubdrive|hubcloud|gamerxyt/.test(s.url)));
  assert.match(streams[0].name, /HDHub4u · FSL · 1080p · MKV/);
  assert.match(streams[0].title, /FSL/);
});

test('4KHDHub episodio: el slug va directo y solo se resuelve el episodio pedido', async () => {
  const post = `
    <title>Game of Thrones Season 1</title>
    <a href="https://greenmotors.test/?id=malo">720p S01E01</a>
    <a href="https://greenmotors.test/?id=tok">720p S01E02</a>${filler}`;
  const routes = {
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': json({
      meta: { name: 'Game of Thrones', releaseYear: 2011, imdb_id: 'tt0944947' },
    }),
    'fourk.test/': '<a href="https://fourk.test/game-of-thrones-season-1/"><h3 class="movie-card-title">Game of Thrones Season 1</h3></a>',
    'greenmotors.test/': chainRoutes()['greenmotors.test/'],
    'hubcloud.test/drive/abc': '<a href="https://gamerxyt.test/hubcloud.php?file=abc">Download</a>',
    'gamerxyt.test/hubcloud.php': `<a href="${R2}">FSL Server</a>`,
    'fourk.test/game-of-thrones-season-1/': post,
  };
  // El mock enruta por host+ruta: el puente malo (sin token) no debe entregar.
  const { fetchImpl } = mock(routes);
  const streams = await resolveFourKhdHub('series', 'tt0944947:1:2', {
    fetchImpl, fourkhdhubBase: 'https://fourk.test',
  });
  assert.ok(streams.some((s) => s.url === R2), JSON.stringify(streams.map((s) => s.url)));
  assert.match(streams[0].title, /S01E02/, 'solo el episodio pedido');
});

test('4KHDHub: si el buscador WP devuelve la portada, Pingora rescata la ficha', async () => {
  const post = `
    <title>Fight Club (1999) Hindi Dubbed Movie</title>
    <h3>1080p x264 [2.8GB]</h3><a href="https://greenmotors.test/?id=tok">Download HubCloud</a>${filler}`;
  const junkHome = '<a href="https://fourk.test/how-to-download/">How to Download</a>'
    + '<a href="https://fourk.test/fight-club-2005/">Fight Club 2005</a>'
    + `<a href="https://fourk.test/dangal-2016/">Dangal (2016)</a>${filler}`;
  let pingoraHit = false;
  const routes = {
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': json({
      meta: { name: 'Fight Club', releaseYear: 1999, imdb_id: 'tt0137523' },
    }),
    // El ?s= de la casa devuelve la portada (con un candidato que no puntúa
    // por año y otro que no casa): ruido que no debe agotar la búsqueda.
    'fourk.test/': junkHome,
    'search.pingora.fyi/collections/post/documents/search': () => {
      pingoraHit = true;
      return json({
        hits: [{
          document: {
            permalink: 'https://fourk.test/fight-club-1999-hindi-dubbed/',
            post_title: 'Fight Club (1999) Hindi Dubbed Movie',
          },
        }],
      });
    },
    'fourk.test/fight-club-1999-hindi-dubbed/': post,
    ...chainRoutes(),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveFourKhdHub('movie', 'tt0137523', {
    fetchImpl, fourkhdhubBase: 'https://fourk.test',
  });
  assert.ok(pingoraHit, 'Pingora tuvo que rescatar la búsqueda');
  assert.ok(streams.some((s) => s.url === R2), JSON.stringify(streams.map((s) => s.url)));
});

test('parseo de destinos hdhub4u/4khdhub: prefijo, tt, tmdb y URL de ficha', () => {
  assert.equal(parseTarget('movie', 'hdhub4u:tt0137523').site, 'hdhub4u');
  assert.equal(parseTarget('series', '4khdhub:tt0944947:1:2').site, '4khdhub');
  assert.equal(parseTarget('movie', 'https://new19.hdhub4u.cl/fight-club-1999/').site, 'hdhub4u');
  assert.equal(parseTarget('movie', 'https://4khdhub.lol/fight-club-movie-540/').site, '4khdhub');
  assert.equal(parseHdhub4uTarget('tt0137523', 'movie').imdbId, 'tt0137523');
  assert.equal(parseFourKhdHubTarget('4khdhub:fight-club-movie-540', 'movie').slug, 'fight-club-movie-540');
  assert.equal(parseHdhub4uTarget('https://hdhub4u.pro/some-movie-2024/', 'movie').slug, 'some-movie-2024');
});

test('HDHub4u y 4KHDHub quedan condicionales, anunciados y fuera de la lista base', () => {
  for (const name of ['hdhub4u', '4khdhub']) {
    assert.equal(typeof EXTRA_PROVIDERS[name], 'function', name);
    assert.ok(CONDITIONAL_PROVIDERS.includes(name), name);
  }
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.idPrefixes.includes('hdhub4u:'));
  assert.ok(manifest.idPrefixes.includes('4khdhub:'));
  assert.ok(manifest.idPrefixes.some((p) => p.includes('hdhub4u.cl')));
  assert.ok(manifest.idPrefixes.some((p) => p.includes('4khdhub.lol')));
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const defaults = index.match(/const DEFAULT_PROVIDERS =[\s\S]*?\.split\(','\)/)?.[0] || '';
  assert.equal(defaults.includes('hdhub4u'), false);
  assert.equal(defaults.includes('4khdhub'), false);
});
