import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parsePrimeSrcTarget, primeSrcServerEligible, resolvePrimeSrc,
} from '../src/primesrc.js';
import {
  CONDITIONAL_PROVIDERS, EXTRA_PROVIDERS, parseTarget, resetProviderBreakers, resolveStreams,
} from '../src/resolve.js';

const BASE = 'https://primesrc.test';
const API = `${BASE}/api/v1`;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}
function html(value, status = 200) {
  return new Response(value, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function played(url) {
  const response = new Response('ok', { status: 200 });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}
function mock(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: url.href, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    return html('', 404);
  };
  return { calls, fetchImpl };
}

function server(name, key, extra = {}) {
  return { name, key, audio_language: 'en', audio_type: 'orig', ...extra };
}

function moviePayload(servers) {
  return {
    info: { type: 'movie', imdb_id: 'tt0133093', title: 'The Matrix' },
    servers,
  };
}

function episodePayload(season = 1, episode = 2, servers = [server('Direct', 'episode')]) {
  return {
    info: {
      type: 'tv', imdb_id: 'tt0944947', title: 'Game of Thrones',
      episode: { season, episode, title: 'The Kingsroad' },
    },
    servers,
  };
}

function apiRoutes(payload, links = {}) {
  return {
    [`primesrc.test/api/v1/s`]: (url) => {
      assert.equal(url.searchParams.get('imdb'), 'tt0133093');
      return json(payload);
    },
    [`primesrc.test/api/v1/l`]: (url) => {
      const key = url.searchParams.get('key');
      return links[key] ? json({ link: links[key] }) : json({ error: 'not found' }, 404);
    },
  };
}

test('PrimeSrc parsea IDs genéricos, alias y embeds sin confundir temporada/episodio', () => {
  assert.equal(parsePrimeSrcTarget('tmdb:603', 'movie').tmdbId, '603');
  assert.equal(parsePrimeSrcTarget('primesrc:550', 'movie').tmdbId, '550');
  assert.equal(parsePrimeSrcTarget('primesrc:tmdb:550', 'movie').tmdbId, '550');
  assert.equal(parsePrimeSrcTarget('primesrc:movie:tt0133093', 'movie').imdbId, 'tt0133093');
  const episode = parsePrimeSrcTarget('primesrc:tv:tt0944947:1:2', 'series');
  assert.equal(episode.imdbId, 'tt0944947');
  assert.equal(episode.season, 1);
  assert.equal(episode.episode, 2);
  assert.equal(parsePrimeSrcTarget('primesrc:movie:tt0133093', 'series'), null);
  assert.equal(parsePrimeSrcTarget('https://primesrc.me/embed/movie/tt0133093', 'movie').imdbId, 'tt0133093');
  assert.equal(parsePrimeSrcTarget('https://primesrc.me/embed/movie?imdb=tt0133093', 'movie').imdbId, 'tt0133093');
  assert.equal(parsePrimeSrcTarget('https://primesrc.me/embed/tv/tt0944947/1/2', 'series').episode, 2);
  assert.equal(parsePrimeSrcTarget('https://primesrc.me/embed/tv?imdb=tt0944947&season=1&episode=2', 'series').episode, 2);
  assert.equal(parsePrimeSrcTarget('https://primesrc.me/', 'movie'), null);
  assert.equal(parseTarget('movie', 'primesrc:tt0133093').site, 'primesrc');
  assert.equal(parseTarget('series', 'https://primesrc.me/embed/tv/tt0944947/1/2').site, 'primesrc');
});

test('PrimeSrc sólo admite audio original inglés y no intenta desbloqueos', () => {
  assert.equal(primeSrcServerEligible(server('Dood', 'ok')), true);
  assert.equal(primeSrcServerEligible(server('Dood', 'es', { audio_language: 'es' })), false);
  assert.equal(primeSrcServerEligible(server('Dood', 'dub', { audio_type: 'dub' })), false);
  assert.equal(primeSrcServerEligible(server('Dood', 'locked', { adUnlockRequired: true })), false);
  assert.equal(primeSrcServerEligible(server('Dood', 'vip', { vipLocked: true })), false);
  assert.equal(primeSrcServerEligible(server('Dood', 'promo', { file_name: 'bumper.mp4' })), false);
  assert.equal(primeSrcServerEligible(server('Dood', '')), false);
});

test('PrimeSrc película: extrae Streamtape y MP4 directo, sin PrimeVid ni embeds', async () => {
  const payload = moviePayload([
    server('PrimeVid B', 'prime', { quality: '1080p' }),
    server('Streamtape', 'tape', { quality: '720p', file_name: 'The.Matrix.1999.720p.mp4' }),
    server('Direct', 'direct'),
    server('Embed', 'embed'),
    server('Dood', 'spanish', { audio_language: 'es' }),
    server('Dood', 'dubbed', { audio_type: 'dub' }),
    server('Bumper', 'bumper', { file_name: 'bumper.mp4' }),
    server('Locked', 'locked', { adUnlockRequired: true }),
  ]);
  const routes = apiRoutes(payload, {
    prime: 'https://beta.primevid.click/DyokRGOGUd',
    tape: 'https://streamtape.com/e/tape1',
    direct: 'https://cdn.example/movie.mp4',
    embed: 'https://cdn.example/e/not-a-source.mp4',
  });
  Object.assign(routes, {
    'streamtape.com/e/tape1': `<script>document.getElementById('v').innerHTML = '//srv1.example/' + 'ZZget_video?id=9'.substring(2);</script>`,
    'srv1.example/get_video': played('https://srv1.example/v/file9.mp4'),
  });
  const { calls, fetchImpl } = mock(routes);
  const streams = await resolvePrimeSrc('movie', 'primesrc:tt0133093', { fetchImpl, primesrcBase: BASE, primesrcApiBase: API });
  assert.deepEqual(streams.map((stream) => stream.url), [
    'https://srv1.example/v/file9.mp4',
    'https://cdn.example/movie.mp4',
  ]);
  assert.equal(streams[0].audioLanguage, 'en');
  assert.match(streams[0].name, /PrimeSrc · Streamtape · 720p · MP4/);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://streamtape.com/e/tape1');
  assert.equal(streams[1].behaviorHints.proxyHeaders.request.Referer, `${BASE}/`);
  assert.ok(streams.every((stream) => !stream.externalUrl && !/primevid|streamtape\.com\/e\//.test(stream.url)));
  const linkKeys = calls.filter((call) => call.url.startsWith(`${API}/l`)).map((call) => new URL(call.url).searchParams.get('key'));
  assert.deepEqual(linkKeys.sort(), ['direct', 'embed', 'prime', 'tape']);
  assert.ok(!calls.some((call) => call.url.includes('beta.primevid.click')), 'PrimeVid no se abre ciegamente');
});

test('PrimeSrc serie pide el episodio exacto y conserva S/E en el título', async () => {
  const routes = {
    'primesrc.test/api/v1/s': (url) => {
      assert.equal(url.searchParams.get('type'), 'tv');
      assert.equal(url.searchParams.get('imdb'), 'tt0944947');
      assert.equal(url.searchParams.get('season'), '1');
      assert.equal(url.searchParams.get('episode'), '2');
      return json(episodePayload());
    },
    'primesrc.test/api/v1/l': () => json({ link: 'https://cdn.example/episode.mp4' }),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolvePrimeSrc('series', 'primesrc:tv:tt0944947:1:2', { fetchImpl, primesrcBase: BASE, primesrcApiBase: API });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/episode.mp4');
  assert.match(streams[0].title, /S01E02 · The Kingsroad/);
  assert.equal(streams[0].audioLanguage, 'en');

  const wrong = mock({
    'primesrc.test/api/v1/s': () => json(episodePayload(1, 1)),
    'primesrc.test/api/v1/l': () => json({ link: 'https://cdn.example/wrong.mp4' }),
  });
  assert.deepEqual(await resolvePrimeSrc('series', 'primesrc:tt0944947:1:2', { fetchImpl: wrong.fetchImpl, primesrcBase: BASE, primesrcApiBase: API }), []);
  assert.equal(wrong.calls.some((call) => call.url.includes('/api/v1/l')), false);
});

test('PrimeSrc TMDb y respuesta de otro IMDb no cruzan títulos', async () => {
  const routes = {
    'primesrc.test/api/v1/s': (url) => {
      assert.equal(url.searchParams.get('tmdb'), '603');
      return json(moviePayload([server('Direct', 'tmdb')]));
    },
    'primesrc.test/api/v1/l': () => json({ link: 'https://cdn.example/tmdb.mp4' }),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolvePrimeSrc('movie', 'primesrc:603', { fetchImpl, primesrcBase: BASE, primesrcApiBase: API });
  assert.equal(streams[0].url, 'https://cdn.example/tmdb.mp4');

  const wrong = mock({
    'primesrc.test/api/v1/s': () => json({ ...moviePayload([server('Direct', 'wrong')]), info: { type: 'movie', imdb_id: 'tt0000000', title: 'Other' } }),
    'primesrc.test/api/v1/l': () => json({ link: 'https://cdn.example/wrong.mp4' }),
  });
  assert.deepEqual(await resolvePrimeSrc('movie', 'tt0133093', { fetchImpl: wrong.fetchImpl, primesrcBase: BASE, primesrcApiBase: API }), []);
  assert.equal(wrong.calls.some((call) => call.url.includes('/api/v1/l')), false);
});

test('PrimeSrc respeta también el bloqueo global de la respuesta', async () => {
  const { calls, fetchImpl } = mock({
    'primesrc.test/api/v1/s': () => json({ ...moviePayload([server('Direct', 'locked')]), adUnlockRequired: true }),
    'primesrc.test/api/v1/l': () => json({ link: 'https://cdn.example/should-not-load.mp4' }),
  });
  assert.deepEqual(await resolvePrimeSrc('movie', 'tt0133093', { fetchImpl, primesrcBase: BASE, primesrcApiBase: API }), []);
  assert.equal(calls.some((call) => call.url.includes('/api/v1/l')), false);
});

test('PrimeSrc queda condicional, anunciado en el manifiesto y sin entrar por defecto', async () => {
  assert.equal(EXTRA_PROVIDERS.primesrc, resolvePrimeSrc);
  assert.ok(CONDITIONAL_PROVIDERS.includes('primesrc'));
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.idPrefixes.includes('primesrc:'));
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const defaults = index.match(/const DEFAULT_PROVIDERS =[\s\S]*?\.split\(','\)/)?.[0] || '';
  assert.equal(defaults.includes('primesrc'), false);
  const ui = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal(ui.includes("id: 'primesrc'"), false, 'no se anuncia como fuente activa sin medios en vivo');

  resetProviderBreakers();
  try {
    const routes = apiRoutes(moviePayload([server('Direct', 'integration')]), {
      integration: 'https://cdn.example/integration.mp4',
    });
    const { fetchImpl } = mock(routes);
    const streams = await resolveStreams('movie', 'primesrc:tt0133093', {
      providers: ['primesrc'], strictProviders: ['primesrc'], fetchImpl,
      primesrcBase: BASE, primesrcApiBase: API, validateMs: 0,
    });
    assert.equal(streams.length, 1);
    assert.equal(streams[0].url, 'https://cdn.example/integration.mp4');
    assert.equal(streams[0].audioLanguage, 'en');
    assert.match(streams[0].name, /English/);
  } finally {
    resetProviderBreakers();
  }
});
