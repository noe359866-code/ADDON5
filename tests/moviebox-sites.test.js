import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseNetnaijaTarget,
  resolveNetnaija,
  resetNetnaijaAuth,
  netnaijaBase,
  netnaijaApiBase,
} from '../src/netnaija.js';
import {
  parseM2BoxTarget,
  resolveM2Box,
  resetM2BoxAuth,
} from '../src/m2box.js';
import {
  parseOfficialMovieBoxTarget,
  resolveOfficialMovieBox,
  resetOfficialMovieBoxAuth,
} from '../src/officialmoviebox.js';
import {
  CONDITIONAL_PROVIDERS,
  DEFAULT_PROVIDER_IDS,
  EXTRA_PROVIDERS,
  parseTarget,
  resolveStreams,
} from '../src/resolve.js';

const NOTICE = 'https://macdn.aoneroom.com/other/2026/10/10/80da52722ee7de7a4303290af6783424.mp4';
const JWT = `x.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.y`;

function json(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  };
}

function rawSuggest(token) {
  return {
    __raw: {
      ok: true,
      status: 200,
      headers: { get: (name) => String(name).toLowerCase() === 'x-user' ? JSON.stringify({ token }) : null },
      text: async () => '{}',
    },
  };
}

function router(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });
    for (const [pattern, handler] of Object.entries(routes)) {
      if (!target.includes(pattern)) continue;
      const result = typeof handler === 'function' ? handler(target, options) : handler;
      if (result?.__raw) return result.__raw;
      const { status = 200, ...payload } = result || {};
      return json(payload, status);
    }
    throw new Error(`URL no mockeada: ${target}`);
  };
  return { calls, fetchImpl };
}

const sites = [
  {
    id: 'netnaija', label: 'Netnaija', resolve: resolveNetnaija, reset: resetNetnaijaAuth,
    parse: parseNetnaijaTarget, url: 'https://netnaija.film/movieDetail/titanic-m7a9yt0abq6',
    slug: 'titanic-m7a9yt0abq6', subjectId: '5390197429792821032', type: 1,
    referer: 'https://netnaija.film/movieDetail/titanic-m7a9yt0abq6', apiOption: 'netnaijaApiBase',
  },
  {
    id: 'm2box', label: 'M2Box', resolve: resolveM2Box, reset: resetM2BoxAuth,
    parse: parseM2BoxTarget, url: 'https://m2box.org/movies/matchbox-the-movie-S5hfykcX3Z4',
    slug: 'matchbox-the-movie-S5hfykcX3Z4', subjectId: '4183823238805478232', type: 1,
    referer: 'https://m2box.org/movies/matchbox-the-movie-S5hfykcX3Z4', apiOption: 'm2BoxApiBase',
  },
  {
    id: 'officialmoviebox', label: 'OfficialMovieBox', resolve: resolveOfficialMovieBox, reset: resetOfficialMovieBoxAuth,
    parse: parseOfficialMovieBoxTarget, url: 'https://officialmoviebox.com/moviesDetail/titanic-m7a9yt0abq6',
    slug: 'titanic-m7a9yt0abq6', subjectId: '5390197429792821032', type: 1,
    referer: 'https://officialmoviebox.com/movies/titanic-m7a9yt0abq6', apiOption: 'officialMovieBoxApiBase',
  },
];

test('los parsers aceptan las rutas publicadas y rechazan hosts ajenos', () => {
  for (const site of sites) {
    const target = site.parse(site.url, 'movie');
    assert.equal(target?.detailPath, site.slug, site.id);
    assert.equal(target?.kind, 'movie', site.id);
    assert.equal(site.parse(site.url.replace(site.id === 'netnaija' ? 'movieDetail' : site.id === 'm2box' ? 'movies' : 'moviesDetail', site.id === 'netnaija' ? 'detail' : site.id === 'm2box' ? 'detail' : 'movies'), 'movie')?.detailPath, site.slug, `${site.id} ruta alterna`);
    assert.equal(site.parse(site.url.replace(/^https?:\/\/[^/]+/, 'https://otro-ejemplo.com'), 'movie'), null, `${site.id} host ajeno`);
    assert.equal(site.parse(`${site.id}:slug-propio`, 'movie')?.detailPath, 'slug-propio', `${site.id} prefijo`);
    assert.equal(site.parse(`${site.id}:278`, 'movie'), null, `${site.id} no convierte TMDb numérico en slug`);
  }
  const episode = parseNetnaijaTarget('https://netnaija.film/detail/modern-family-kmWoW1dQ004?season=2&episode=3', 'series');
  assert.equal(episode?.season, 2);
  assert.equal(episode?.episode, 3);
});

test('cada adaptador usa su API, Referer, etiqueta y bingeGroup propios', async () => {
  for (const site of sites) {
    site.reset();
    const api = `https://api-${site.id}.example`;
    const { calls, fetchImpl } = router({
      'wefeed-h5api-bff/detail': { data: { subject: { subjectId: site.subjectId, subjectType: site.type, title: 'Título' } } },
      'subject/play': { data: { streams: [{ resolutions: '720', size: 1000, url: `https://cdn-${site.id}.example/pelicula.mp4` }] } },
    });
    const streams = await site.resolve('movie', site.url, { fetchImpl, [site.apiOption]: api });
    assert.equal(streams.length, 1, site.id);
    assert.equal(streams[0].name, `${site.label} · 720p`, site.id);
    assert.equal(streams[0].behaviorHints.bingeGroup, site.id, site.id);
    assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, `${new URL(site.url).origin}/`, site.id);
    const detail = calls.find((call) => call.url.includes('/detail?'));
    assert.ok(detail?.url.startsWith(`${api}/`), `${site.id} API independiente`);
    const play = calls.find((call) => call.url.includes('/subject/play'));
    assert.equal(play.options.headers.Origin, new URL(site.url).origin, site.id);
    assert.equal(play.options.headers.Referer, site.referer, site.id);
    assert.ok(play.url.includes(`subjectId=${site.subjectId}`), site.id);
  }
});

test('las series de Netnaija conservan temporada y episodio en play', async () => {
  resetNetnaijaAuth();
  const { calls, fetchImpl } = router({
    'wefeed-h5api-bff/detail': { data: { subject: { subjectId: '3357381327615050832', subjectType: 2, title: 'Modern Family' } } },
    'subject/play': { data: { streams: [{ resolutions: '1080', url: 'https://cdn-netnaija.example/modern-family.mp4' }] } },
  });
  const streams = await resolveNetnaija('series', 'https://netnaija.film/detail/modern-family-kmWoW1dQ004?season=2&episode=3', { fetchImpl });
  const play = calls.find((call) => call.url.includes('/subject/play'));
  assert.ok(play.url.includes('se=2&ep=3'), play.url);
  assert.equal(streams.length, 1);
});

test('OfficialMovieBox distingue la serie 12-12-12 y conserva temporada y episodio', async () => {
  resetOfficialMovieBoxAuth();
  const { calls, fetchImpl } = router({
    'wefeed-h5api-bff/detail': { data: { subject: { subjectId: '4661791271722305928', subjectType: 2, title: '12 12 12' } } },
    'subject/play': { data: { streams: [{ resolutions: '1080', url: 'https://cdn-officialmoviebox.example/12-12-12-s01e01.mp4' }] } },
  });
  const url = 'https://officialmoviebox.com/moviesDetail/12-12-12-gQ2HnAj3ny5?season=1&episode=1';
  const streams = await resolveOfficialMovieBox('series', url, { fetchImpl });
  const play = calls.find((call) => call.url.includes('/subject/play'));
  assert.ok(play.url.includes('subjectId=4661791271722305928'), play.url);
  assert.ok(play.url.includes('se=1&ep=1'), play.url);
  assert.equal(streams.length, 1);
});

test('el aviso de 23 s no se entrega y el fallback del sitio puede recuperar un MP4 real', async () => {
  for (const site of sites) {
    site.reset();
    const { calls, fetchImpl } = router({
      'wefeed-h5api-bff/detail': { data: { subject: { subjectId: site.subjectId, subjectType: 1, title: 'Título' } } },
      'subject/play': { data: { streams: [{ format: 'MP4', url: NOTICE, duration: 23, size: '824720' }] } },
      'subject/download': { data: { downloads: [{ format: 'MP4', resolution: 720, url: `https://cdn-${site.id}.example/real.mp4` }] } },
    });
    const streams = await site.resolve('movie', site.url, { fetchImpl });
    assert.deepEqual(streams.map((stream) => stream.url), [`https://cdn-${site.id}.example/real.mp4`], site.id);
    assert.ok(calls.some((call) => call.url.includes('/subject/download')), site.id);
    assert.ok(!streams.some((stream) => stream.url === NOTICE), site.id);
  }
});

test('IMDb busca con un JWT y Origin independientes por adaptador', async () => {
  for (const site of sites) site.reset();
  const tokenFor = (site) => `${JWT.slice(0, -1)}${sites.indexOf(site) + 1}`;
  const siteForOrigin = (options) => sites.find((site) => new URL(site.url).origin === options.headers.Origin);
  const api = 'https://search-h5.example';
  const { calls, fetchImpl } = router({
    'v3-cinemeta.strem.io/meta/movie/tt0133093': { meta: { moviedb_id: '603', name: 'The Matrix', releaseInfo: '1999' } },
    'search-suggest': (target, options) => rawSuggest(tokenFor(siteForOrigin(options))),
    'subject/search': (target, options) => {
      const site = sites.find((candidate) => options.headers.Authorization === `Bearer ${tokenFor(candidate)}`);
      if (!site) throw new Error(`JWT compartido o desconocido: ${options.headers.Authorization}`);
      return { data: { items: [{ subjectId: site.subjectId, detailPath: site.slug, subjectType: 1, title: 'The Matrix', releaseDate: '1999-03-31', hasResource: true }] } };
    },
    'subject/play': (target, options) => {
      const site = siteForOrigin(options);
      return { data: { streams: [{ resolutions: '720', url: `https://cdn-${site.id}.example/search.mp4` }] } };
    },
  });
  for (const site of sites) {
    const before = calls.length;
    const streams = await site.resolve('movie', 'tt0133093', { fetchImpl, [site.apiOption]: api });
    assert.equal(streams.length, 1, site.id);
    const ownCalls = calls.slice(before);
    const suggest = ownCalls.find((call) => call.url.includes('search-suggest'));
    assert.ok(suggest, `${site.id} mint su propio JWT`);
    assert.equal(suggest.options.headers.Origin, new URL(site.url).origin, site.id);
    const search = ownCalls.find((call) => call.url.endsWith('/subject/search'));
    assert.equal(search.options.headers.Authorization, `Bearer ${tokenFor(site)}`, site.id);
  }
});

test('los nuevos proveedores son extras condicionales y sus IDs no caen en GnulaHD', () => {
  for (const site of sites) {
    assert.equal(typeof EXTRA_PROVIDERS[site.id], 'function', site.id);
    assert.ok(CONDITIONAL_PROVIDERS.includes(site.id), site.id);
    assert.equal(parseTarget('movie', site.url).site, site.id, site.id);
    assert.equal(parseTarget('movie', `${site.id}:slug`).site, site.id, site.id);
    assert.ok(!DEFAULT_PROVIDER_IDS.includes(site.id), `${site.id} fuera de DEFAULT_PROVIDERS`);
  }
});

test('el selector de proveedores invoca cada adaptador independiente', async () => {
  for (const site of sites) {
    site.reset();
    const { calls, fetchImpl } = router({
      'wefeed-h5api-bff/detail': { data: { subject: { subjectId: site.subjectId, subjectType: site.type, title: 'Título' } } },
      'subject/play': { data: { streams: [{ resolutions: '720', url: `https://cdn-${site.id}.example/selected.mp4` }] } },
    });
    const streams = await resolveStreams('movie', site.url, {
      providers: [site.id], strictProviders: [site.id], fetchImpl, validateMs: 0,
      providerMaxMs: 5000, providerBudgetMs: 5000, deadlineMs: 5000,
    });
    assert.deepEqual(streams.map((stream) => stream.url), [`https://cdn-${site.id}.example/selected.mp4`], site.id);
    assert.ok(calls.some((call) => call.url.includes('/subject/play')), site.id);
  }
});

test('las bases por defecto y los overrides son independientes', () => {
  assert.equal(netnaijaBase(), 'https://netnaija.film');
  assert.equal(netnaijaApiBase(), 'https://h5-api.aoneroom.com');
  assert.equal(netnaijaBase({ netnaijaBase: 'https://mirror.example/' }), 'https://mirror.example');
  assert.equal(netnaijaApiBase({ netnaijaApiBase: 'https://api.example/' }), 'https://api.example');
});
