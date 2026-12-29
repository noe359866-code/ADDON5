// Regresión 2026-12-29: «casi ningún proveedor latino provee nada; solo
// MovieMaster y FanPelis». Causa: Cinemeta solo da el título original
// («Fight Club») y estos catálogos indexan el localizado («El club de la
// pelea»), así que la búsqueda en inglés no casaba nada y no había
// reintento. MovieMaster/FanPelis funcionaban porque buscan por ID o ya
// reintentaban con el alias de Nuvio. Aquí los mocks solo devuelven la
// ficha cuando la consulta es el título en español: sin el alias
// localizado el resultado debe ser [] y con él, streams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import {
  getTitleInfo, withLocalizedTitleInfo,
} from '../src/titleinfo.js';
import { localizedTitleAliases } from '../src/lamovie.js';
import { resolvePelisplushd } from '../src/pelisplushd.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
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
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}

function packEval(js, words) {
  let packed = js;
  words.forEach((word, i) => { packed = packed.split(word).join(i.toString(36)); });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

function withoutTmdbToken(t) {
  const token = process.env.TMDB_TOKEN;
  const key = process.env.TMDB_API_KEY;
  delete process.env.TMDB_TOKEN;
  delete process.env.TMDB_API_KEY;
  t.after(() => {
    if (token === undefined) delete process.env.TMDB_TOKEN; else process.env.TMDB_TOKEN = token;
    if (key === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = key;
  });
}

const CINEMETA_FIGHT = () => json({
  meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
});
const NUVIO_HOST = `catalog.nuvio.tv/${encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'US' }))}/meta/movie/tt0137523.json`;
const nuvioFight = (name = 'El club de la pelea') => () => json({
  meta: {
    type: 'movie', id: 'tt0137523', name, original_name: 'Fight Club', releaseInfo: '1999',
    links: [{ category: 'source', url: 'https://www.themoviedb.org/movie/550' }],
  },
});

test('withLocalizedTitleInfo: el alias de Nuvio va primero y conserva la ficha', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    [NUVIO_HOST]: nuvioFight(),
  });
  const info = await getTitleInfo('tt0137523', 'movie', { fetchImpl });
  assert.deepEqual(info.names, ['Fight Club']);
  const localized = await withLocalizedTitleInfo(info, 'movie', { fetchImpl });
  assert.equal(localized.names[0], 'El club de la pelea');
  assert.ok(localized.names.includes('Fight Club'));
  assert.equal(localized.year, 1999);
  assert.equal(String(localized.tmdbId), '550');
});

test('withLocalizedTitleInfo: una ficha de otra obra no contamina la búsqueda', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    [NUVIO_HOST]: () => json({
      meta: {
        type: 'movie', id: 'tt9999999', name: 'Otra película', releaseInfo: '1999',
        links: [{ category: 'source', url: 'https://www.themoviedb.org/movie/999' }],
      },
    }),
  });
  const info = await getTitleInfo('tt0137523', 'movie', { fetchImpl });
  assert.equal(await withLocalizedTitleInfo(info, 'movie', { fetchImpl }), info);
});

test('HomeCine: solo casa con el título en español (oldtitle localizado)', async (t) => {
  withoutTmdbToken(t);
  const mp4 = 'https://cdnfm.example/hc-es.mp4';
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    [NUVIO_HOST]: nuvioFight(),
    // La ficha existe con el oldtitle en español: «Fight Club» no casa ni
    // exacto ni por levenshtein<5, «El club de la pelea» sí.
    'www3.homecine.to/': '<a oldtitle="El club de la pelea" href="https://www3.homecine.to/pelicula/el-club-de-la-pelea-1999">El club de la pelea</a>',
    'www3.homecine.to/pelicula/el-club-de-la-pelea-1999': `
      <div class="player_nav"><div class="les-content">
        <a href="#tab1">HD 720p - Latino</a>
      </div></div>
      <div id="tab1"><div class="movieplay"><iframe src="https://filemoon.sx/e/fmEs"></iframe></div></div>`,
    'filemoon.sx/d/fmEs': packEval(`file:"${mp4}";`, [mp4, 'file']),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['homecine'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('HomeCine'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, mp4);
  assert.ok(calls.some(({ url }) => url.host === 'catalog.nuvio.tv'), 'pidió el alias localizado a Nuvio');
  const searches = calls.filter(({ url }) => url.host === 'www3.homecine.to' && url.searchParams.get('s'));
  assert.ok(searches.some(({ url }) => url.searchParams.get('s') === 'El club de la pelea'), JSON.stringify(searches.map(({ url }) => url.href)));
});

test('PelisPlusHD: el buscador solo devuelve la ficha con la consulta en español', async (t) => {
  withoutTmdbToken(t);
  const mp4 = 'https://cdnfm.example/pph-es.mp4';
  const embed = 'https://filemoon.sx/e/fmPph';
  const ficha = `<html><div class="player"><div class="server" data-server="${embed}"></div></div></html>`;
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    [NUVIO_HOST]: nuvioFight(),
    'pelisplushd1.ws/': (url) => {
      const q = String(url.searchParams.get('s') || '').toLowerCase();
      return q.includes('club de la pelea')
        ? html('<a href="/pelicula/el-club-de-la-pelea-1999/">El club de la pelea</a>')
        : html('<p>sin resultados</p>');
    },
    'pelisplushd1.ws/pelicula/el-club-de-la-pelea-1999/': ficha,
    'filemoon.sx/d/fmPph': packEval(`file:"${mp4}";`, [mp4, 'file']),
  });
  const streams = await resolvePelisplushd('movie', 'pelisplushd:tt0137523', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, mp4);
  assert.ok(calls.some(({ url }) => url.host === 'catalog.nuvio.tv'), 'pidió el alias localizado a Nuvio');
});

test('PoseidonHD: la búsqueda en inglés no trae la ficha; la localizada sí', async (t) => {
  withoutTmdbToken(t);
  const mp4 = 'https://cdnpos.example/es.mp4';
  const nextData = `<html><head><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { thisMovie: { videos: { latino: [{ cyberlocker: 'FileMoon', result: 'https://filemoon.sx/e/fmPos', quality: '720p' }] } } } },
  })}</script></head></html>`;
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    [NUVIO_HOST]: nuvioFight(),
    'www.poseidonhd2.co/search': (url) => {
      const q = String(url.searchParams.get('q') || '').toLowerCase();
      return q.includes('club de la pelea')
        ? html('<a href="/pelicula/550/el-club-de-la-pelea" title="El club de la pelea">El club de la pelea (1999)</a>')
        : html('<p>sin resultados</p>');
    },
    'www.poseidonhd2.co/pelicula/550/el-club-de-la-pelea': nextData,
    'filemoon.sx/d/fmPos': packEval(`file:"${mp4}";`, [mp4, 'file']),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['poseidonhd'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('PoseidonHD'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, mp4);
});

test('localizedTitleAliases: Nuvio se añade aunque la sugerencia dé un título parecido inútil', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'demo.moviemaster.lat/api/suggest': () => json({
      titles: [{ title: 'Club de lucha estelar', url: '/movie/club-de-lucha-estelar-1999', year: 1999, type: 'movie' }],
    }),
    'nuvio.test/meta/movie/tt0137523.json': () => json({
      meta: {
        type: 'movie', id: 'tt0137523', name: 'El club de la pelea', releaseInfo: '1999',
        links: [{ category: 'source', url: 'https://www.themoviedb.org/movie/550' }],
      },
    }),
  });
  const aliases = await localizedTitleAliases(
    { names: ['Fight Club'], year: 1999, imdbId: 'tt0137523', tmdbId: '550' },
    'movie',
    { fetchImpl, nuvioBase: 'https://nuvio.test' },
  );
  assert.ok(aliases.includes('El club de la pelea'), JSON.stringify(aliases));
  assert.ok(aliases.includes('Club de lucha estelar'), JSON.stringify(aliases));
});
