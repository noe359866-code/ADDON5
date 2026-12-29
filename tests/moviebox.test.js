import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import { resolveMovieBox, movieBoxApi, movieBoxSite, movieBoxEnabled, resetMovieBoxAuth, isMovieBoxNotice } from '../src/moviebox.js';

const API = 'https://h5-api.aoneroom.com';
const SITE = 'https://movieboxonline.net';

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function suggestResponse(token) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'x-user' ? JSON.stringify({ token }) : null) },
    json: async () => ({}),
    text: async () => '{}',
  };
}

const JWT = `x.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.y`;

const MATRIX_ITEM = {
  subjectId: '123',
  detailPath: 'the-matrix-Ah5Nrwl7o',
  subjectType: 1,
  title: 'The Matrix',
  releaseDate: '1999-03-30',
  hasResource: true,
};

const MOVIEBOX_NOTICE = 'https://macdn.aoneroom.com/other/2026/10/10/80da52722ee7de7a4303290af6783424.mp4';

function router(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });
    for (const [pattern, handler] of Object.entries(routes)) {
      if (target.includes(pattern)) {
        const result = typeof handler === 'function' ? handler(target, options) : handler;
        if (result && result.__raw) return result.__raw;
        const { status = 200, ...payload } = result || {};
        return jsonResponse(payload, status);
      }
    }
    throw new Error(`URL no mockeada: ${target}`);
  };
  return { calls, fetchImpl };
}

const baseRoutes = (overrides = {}) => ({
  'v3-cinemeta.strem.io/meta/movie/tt0133093': { meta: { moviedb_id: '603', name: 'The Matrix', releaseInfo: '1999' } },
  'search-suggest': { __raw: suggestResponse(JWT) },
  'subject/search': { data: { items: [
    { subjectId: '900', detailPath: 'the-matrix-reloaded-Bbb', subjectType: 1, title: 'The Matrix Reloaded', releaseDate: '2003-05-15', hasResource: true },
    MATRIX_ITEM,
  ] } },
  'subject/play': { data: { streams: [
    { resolutions: '360', size: 100000000, url: 'https://cdn.mb.example/matrix-360.mp4' },
    { resolutions: '1080', size: 900000000, url: 'https://cdn.mb.example/matrix-1080.mp4' },
    { resolutions: '720', size: 0, url: '', vipLocked: true },
  ] } },
  ...overrides,
});

test('flujo completo: Cinemeta → búsqueda firmada → play con Referer del CDN', async () => {
  resetMovieBoxAuth();
  const trace = [];
  const { calls, fetchImpl } = router(baseRoutes());

  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl, trace });

  const suggest = calls.find((c) => c.url.includes('search-suggest'));
  assert.ok(suggest, 'mint del JWT');
  assert.match(suggest.options.headers['X-Client-Token'], /^\d+,[0-9a-f]{32}$/);
  assert.equal(suggest.options.headers.Origin, SITE);

  const search = calls.find((c) => c.url.endsWith('/subject/search'));
  assert.ok(search, 'búsqueda');
  assert.equal(search.options.headers.Authorization, `Bearer ${JWT}`);
  assert.deepEqual(JSON.parse(search.options.body), { keyword: 'The Matrix', page: 1, perPage: 0, subjectType: 0 });

  const play = calls.find((c) => c.url.includes('/subject/play'));
  assert.ok(play, 'play');
  assert.ok(play.url.includes('subjectId=123'), play.url);
  assert.ok(play.url.includes('se=0'), play.url);
  assert.ok(play.url.includes('ep=0'), play.url);
  assert.ok(play.url.includes(`detailPath=${encodeURIComponent('the-matrix-Ah5Nrwl7o')}`), play.url);
  assert.equal(play.options.headers.Referer, `${API}/spa/videoPlayPage/movies/the-matrix-Ah5Nrwl7o?id=123&type=/movie/detail&detailSe=0&detailEp=0&lang=en`);

  assert.deepEqual(streams.map((s) => s.name), ['MovieBox · 1080p', 'MovieBox · 360p'], 'calidades descendentes, sin vipLocked');
  assert.equal(streams[0].title, 'The Matrix · 1080p');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, `${SITE}/`);
  assert.equal(streams[0].behaviorHints.bingeGroup, 'moviebox');
  assert.equal(streams[0].behaviorHints.videoSize, 900000000);
  assert.deepEqual(trace, ['moviebox: 2 streams']);
});

test('play: máster HLS sin extensión entra por el formato declarado', async () => {
  resetMovieBoxAuth();
  const { fetchImpl } = router(baseRoutes({
    'subject/play': { data: {
      hls: [{ id: 'cap1', format: 'HLS', url: 'https://cdn.mb.example/hls/master-sin-extension' }],
    } },
  }));
  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].name, /HLS/, 'el HLS declarado se entrega y se etiqueta');
});

test('play sin cuota → respaldo subject/download por el proxy del sitio', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router(baseRoutes({
    'subject/play': { data: { streams: [] } },
    'subject/download': { data: { downloads: [
      { resolution: 720, size: 500000000, url: 'https://cdn.mb.example/matrix-720.mp4' },
      { resolution: 1080, size: 0, url: '', vipLocked: true },
    ] } },
  }));

  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl });

  const download = calls.find((c) => c.url.includes(`${SITE}/wefeed-h5api-bff/subject/download`));
  assert.ok(download, 'fallback por el proxy del sitio');
  assert.ok(download.url.includes('subjectId=123'), download.url);
  assert.deepEqual(streams.map((s) => s.name), ['MovieBox · 720p'], 'el1080P vipLocked se descarta');
});

test('el clip de aviso de MovieBox se reconoce sin descartar MP4 legítimos por duración o tamaño', () => {
  assert.equal(isMovieBoxNotice({ url: MOVIEBOX_NOTICE, duration: 23, size: 824720 }), true);
  assert.equal(isMovieBoxNotice({ url: `${MOVIEBOX_NOTICE}?sign=abc`, duration: 23, size: 824720 }), true);
  assert.equal(isMovieBoxNotice({ url: 'https://macdn.aoneroom.com/other/2026/11/01/otro-aviso.mp4' }), true);
  assert.equal(isMovieBoxNotice({ url: 'https://cdn.mb.example/notice-neutral.mp4', duration: 23, size: 824720 }), true);
  assert.equal(isMovieBoxNotice({ url: 'https://cdn.mb.example/matrix-short.mp4', duration: 23, size: 900000 }), false);
  assert.equal(isMovieBoxNotice({ url: 'https://cdn.mb.example/matrix-short.mp4', duration: 60, size: 824720 }), false);
  assert.equal(isMovieBoxNotice({ url: 'https://cdn.mb.example/matrix.mp4', duration: 5400, size: 900000000 }), false);
});

test('play no entrega el anuncio como fuente y mantiene los MP4 reales', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router(baseRoutes({
    'subject/play': { data: { streams: [
      { format: 'MP4', url: MOVIEBOX_NOTICE, resolutions: '', size: '824720', duration: 23 },
      { format: 'MP4', url: 'https://cdn.mb.example/notice-neutral.mp4', size: '824720', duration: 23 },
      { resolutions: '720', size: 500000000, url: 'https://cdn.mb.example/matrix-720.mp4' },
      { resolutions: '360', size: 900000, duration: 23, url: 'https://cdn.mb.example/matrix-short.mp4' },
    ] } },
  }));

  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl });

  assert.deepEqual(streams.map((s) => s.url), [
    'https://cdn.mb.example/matrix-720.mp4',
    'https://cdn.mb.example/matrix-short.mp4',
  ]);
  assert.ok(!calls.some((c) => c.url.includes('/subject/download')), 'hay una fuente real: no hace falta fallback');
});

test('si play solo devuelve el aviso, download tampoco puede colar otro aviso', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router(baseRoutes({
    'subject/play': { data: { streams: [
      { format: 'MP4', url: MOVIEBOX_NOTICE, size: '824720', duration: 23 },
    ] } },
    'subject/download': { data: { downloads: [
      { format: 'MP4', url: MOVIEBOX_NOTICE, resolution: 0, size: '824720', duration: 23 },
    ] } },
  }));

  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl });

  assert.deepEqual(streams, []);
  assert.ok(calls.some((c) => c.url.includes(`${SITE}/wefeed-h5api-bff/subject/download`)), 'el aviso vacía play y activa el fallback');
});

test('el fallback puede recuperar un MP4 real después de descartar el aviso de play', async () => {
  resetMovieBoxAuth();
  const { fetchImpl } = router(baseRoutes({
    'subject/play': { data: { streams: [
      { format: 'MP4', url: MOVIEBOX_NOTICE, size: '824720', duration: 23 },
    ] } },
    'subject/download': { data: { downloads: [
      { format: 'MP4', url: MOVIEBOX_NOTICE, resolution: 0, size: '824720', duration: 23 },
      { format: 'MP4', url: 'https://cdn.mb.example/matrix-real.mp4', resolution: 720, size: 500000000, duration: 8100 },
    ] } },
  }));

  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl });

  assert.deepEqual(streams.map((s) => s.url), ['https://cdn.mb.example/matrix-real.mp4']);
});

test('series: se/ep en play y sujeto de tipo serie', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/series/tt0944947': { meta: { moviedb_id: '1399', name: 'Game of Thrones', releaseInfo: '2011' } },
    'search-suggest': { __raw: suggestResponse(JWT) },
    'subject/search': { data: { items: [
      { subjectId: '55', detailPath: 'game-of-thrones-Ccc', subjectType: 2, title: 'Game of Thrones', releaseDate: '2011-04-17', hasResource: true },
    ] } },
    'subject/play': { data: { streams: [{ resolutions: '1080', url: 'https://cdn.mb.example/got-s01e02.mp4' }] } },
  });

  const streams = await resolveMovieBox('series', 'tt0944947:1:2', { fetchImpl });
  const play = calls.find((c) => c.url.includes('/subject/play'));
  assert.ok(play.url.includes('se=1'), play.url);
  assert.ok(play.url.includes('ep=2'), play.url);
  assert.ok(play.url.includes('subjectId=55'), play.url);
  assert.equal(streams.length, 1);
});

test('URL del sitio: detailPath directo sin búsqueda (detalle para subjectId)', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router({
    'wefeed-h5api-bff/detail': { data: { subject: { subjectId: '777', subjectType: 1, title: 'The Body' } } },
    'subject/play': { data: { streams: [{ resolutions: '720', url: 'https://cdn.mb.example/body-720.mp4' }] } },
  });

  const streams = await resolveMovieBox('movie', 'https://movieboxonline.net/movies/the-body-swzRnJ8bb14', { fetchImpl });

  assert.ok(!calls.some((c) => c.url.endsWith('/subject/search')), 'sin búsqueda');
  assert.ok(!calls.some((c) => c.url.includes('cinemeta')), 'sin cinemeta');
  const detail = calls.find((c) => c.url.includes('wefeed-h5api-bff/detail'));
  assert.ok(detail.url.includes('detailPath=the-body-swzRnJ8bb14'), detail.url);
  const play = calls.find((c) => c.url.includes('/subject/play'));
  assert.ok(play.url.includes('subjectId=777'), play.url);
  assert.equal(streams.length, 1);
});

test('sin ítem que coincida no se arriesga: [] y sin play', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/movie/tt0133093': { meta: { moviedb_id: '603', name: 'The Matrix', releaseInfo: '1999' } },
    'search-suggest': { __raw: suggestResponse(JWT) },
    'subject/search': { data: { items: [
      { subjectId: '1', detailPath: 'otra-pelicula-Ddd', subjectType: 1, title: 'Película Ajena Total', releaseDate: '2015-01-01', hasResource: true },
      { subjectId: '2', detailPath: 'serie-matrix-Eee', subjectType: 2, title: 'The Matrix', releaseDate: '1999', hasResource: true },
    ] } },
  });

  const trace = [];
  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl, trace });
  assert.deepEqual(streams, []);
  assert.ok(!calls.some((c) => c.url.includes('/subject/play')), 'sin play');
  assert.ok(trace.some((line) => line.includes('sin ítem')), trace.join(' | '));
});

test('el JWT se cachea entre resoluciones', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router(baseRoutes());
  await resolveMovieBox('movie', 'tt0133093', { fetchImpl });
  await resolveMovieBox('movie', 'tt0133093', { fetchImpl });
  const mints = calls.filter((c) => c.url.includes('search-suggest'));
  assert.equal(mints.length, 1, 'un solo mint para dos resoluciones');
});

test('IDs TMDb/ajenos y proveedor desactivado no tocan la red', async () => {
  resetMovieBoxAuth();
  for (const id of ['tmdb:278', 'moviebox:278', 'gnulahd:x', 'basura', 'https://mp4hydra.org/watch/y']) {
    const { calls, fetchImpl } = router({});
    assert.deepEqual(await resolveMovieBox('movie', id, { fetchImpl }), [], id);
    assert.equal(calls.length, 0, `sin fetch para ${id}`);
  }
  const { calls, fetchImpl } = router({});
  assert.deepEqual(await resolveMovieBox('movie', 'tt0133093', { fetchImpl, movieBoxEnabled: false }), []);
  assert.equal(calls.length, 0, 'apagado: sin red');

  const previous = process.env.MOVIEBOX_DISABLED;
  process.env.MOVIEBOX_DISABLED = '1';
  try {
    assert.equal(movieBoxEnabled({}), false);
  } finally {
    if (previous === undefined) delete process.env.MOVIEBOX_DISABLED;
    else process.env.MOVIEBOX_DISABLED = previous;
  }
});

test('bases configurables y fan-out con MovieBox', async () => {
  assert.equal(movieBoxApi({ movieBoxApi: 'https://api.test/' }), 'https://api.test');
  assert.equal(movieBoxApi({}), 'https://h5-api.aoneroom.com');
  assert.equal(movieBoxSite({ movieBoxSite: 'https://sitio.test' }), 'https://sitio.test');
  assert.equal(movieBoxSite({}), SITE);
  assert.equal(movieBoxEnabled({}), true);

  resetMovieBoxAuth();
  const { calls, fetchImpl } = router(baseRoutes({
    'subject/play': { data: { streams: [{ resolutions: '1080', url: 'https://cdn.mb.example/fanout.mp4' }] } },
  }));
  const streams = await resolveStreams('movie', 'tt0133093', {
    providers: ['sevenmovies', 'dramahq', 'movy', 'cinesrc', 'oneflow', 'mp4hydra', 'tungtube', 'moviebox'],
    fetchImpl,
    validateMs: 0,
  });
  assert.ok(calls.some((c) => c.url.includes('h5-api.aoneroom.com')), 'MovieBox consultado');
  assert.equal(streams.filter((s) => s.url === 'https://cdn.mb.example/fanout.mp4').length, 1);
});

test('la búsqueda envuelve en subject; play trae hls y caption con id', async () => {
  resetMovieBoxAuth();
  const { calls, fetchImpl } = router(baseRoutes({
    'subject/search': { data: { items: [{ subject: MATRIX_ITEM }] } },
    'subject/play': { data: { streams: [], hls: [{ id: 'stream-9', format: 'HLS', url: 'https://cdn.mb.example/m.m3u8' }] } },
    'subject/caption': { data: { captions: [{ url: 'https://subs.example/en.vtt', language: 'en', name: 'English' }] } },
  }));
  const streams = await resolveMovieBox('movie', 'tt0133093', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://cdn.mb.example/m.m3u8');
  assert.equal(streams[0].subtitles?.[0]?.url, 'https://subs.example/en.vtt');
  assert.ok(calls.some((c) => c.url.includes('/subject/caption?') && c.url.includes('id=stream-9')), calls.map((c) => c.url).join(' | '));
});
