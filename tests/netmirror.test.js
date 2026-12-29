// NetMirror (netmirror.ltd / netmirror.film): puente TMDb del reproductor.
//
// Se comprueba el protocolo real de su reproductor —ficha con `data-et` y
// API `/api/embed-tmdb/{tmdb}`—, que los dos dominios se cubren como espejos,
// que sin evidencia de formato no se entrega nada (ni páginas ni embeds) y
// que el proveedor queda opt-in con sus prefijos en el manifiesto.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  netmirrorEmbedUrl, netmirrorHosts, netmirrorReferer, netmirrorStreams,
  netmirrorToken, netmirrorWatchUrl, parseNetmirrorTarget, parseNetmirrorUrl,
  resolveNetmirror,
} from '../src/netmirror.js';
import {
  CONDITIONAL_PROVIDERS, EXTRA_PROVIDERS, parseTarget, resolveStreams,
} from '../src/resolve.js';

const WATCH = '<!doctype html><html><body><div id="app" data-et="tok-abc123" data-ott="nf"></div></body></html>';

function json(data, status = 200) {
  return () => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body) {
  return () => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
}

function router(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (typeof route === 'function') return route(url, init);
    if (route) return route;
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  return { calls, fetchImpl };
}

const PAYLOAD = {
  ok: true,
  streams: [
    { url: 'https://cdnx.example/video/550-1080.mp4', resolution: 1080 },
    { url: '/api/proxy/video?url=https%3A%2F%2Fcdnx.example%2F550-720.mp4', resolution: 720 },
    { url: 'https://netmirror.ltd/watch-tmdb/550', resolution: 480 },
  ],
  captions: [{ url: '/subs/es.vtt', lang: 'es', name: 'Español' }],
};

test('parsea IDs propios, genéricos y URLs del sitio', () => {
  assert.deepEqual(parseNetmirrorTarget('netmirror:550', 'movie'), { tmdbId: '550', kind: 'movie', season: undefined, episode: undefined });
  assert.deepEqual(parseNetmirrorTarget('tmdb:550', 'movie'), { tmdbId: '550', kind: 'movie', season: undefined, episode: undefined });
  assert.equal(parseNetmirrorTarget('tt0133093', 'movie').imdbId, 'tt0133093');
  const episode = parseNetmirrorTarget('netmirror:tv:1399:2:3', 'series');
  assert.deepEqual(episode, { tmdbId: '1399', kind: 'series', season: 2, episode: 3 });
  // El sufijo de Stremio también vale sin el token de tipo.
  assert.deepEqual(parseNetmirrorTarget('netmirror:1399:2:3', 'series'), { tmdbId: '1399', kind: 'series', season: 2, episode: 3 });
  // Un tipo explícito que no coincide con el ID de Stremio, o un slug, no se resuelve.
  assert.equal(parseNetmirrorTarget('netmirror:movie:550', 'series'), null);
  assert.equal(parseNetmirrorTarget('netmirror:titanic', 'movie'), null);
  assert.equal(parseNetmirrorTarget('moviebox:550', 'movie'), null);
  assert.equal(parseNetmirrorTarget('netmirror:550', 'series'), null);
});

test('parsea las URLs de ficha del sitio con su temporada y episodio', () => {
  assert.deepEqual(
    parseNetmirrorUrl('https://netmirror.ltd/watch-tmdb/550?type=movie', 'movie'),
    { tmdbId: '550', kind: 'movie', season: undefined, episode: undefined },
  );
  assert.deepEqual(
    parseNetmirrorUrl('https://www.netmirror.film/api/embed-tmdb/1399?type=tv&se=2&ep=3', 'series'),
    { tmdbId: '1399', kind: 'series', season: 2, episode: 3 },
  );
  assert.equal(parseNetmirrorUrl('https://netmirror.ltd/watch-tmdb/550?type=tv', 'series'), null);
  assert.equal(parseNetmirrorUrl('https://movieboxonline.net/watch/550', 'movie'), null);
});

test('los espejos por defecto son los dos dominios y se pueden sustituir', () => {
  assert.deepEqual(netmirrorHosts({}), ['https://netmirror.ltd', 'https://netmirror.film', 'https://net79.cc', 'https://net27.cc']);
  assert.deepEqual(netmirrorHosts({ netmirrorHosts: ['net11.cc', 'https://net27.cc/'] }), ['https://net11.cc', 'https://net27.cc']);
  assert.ok(netmirrorReferer({}) === 'https://videodownloader.site/');
});

test('el token del reproductor sale de data-et o del JSON incrustado', () => {
  assert.equal(netmirrorToken(WATCH), 'tok-abc123');
  assert.equal(netmirrorToken('<script>window.__NEXT_DATA__={"et":"tok-json"}</script>'), 'tok-json');
  assert.equal(netmirrorToken('<html>sin token</html>'), '');
  assert.equal(netmirrorToken(''), '');
});

test('las URLs del reproductor llevan el tipo, la temporada y el token', () => {
  const movie = { tmdbId: '550', kind: 'movie' };
  assert.equal(netmirrorWatchUrl('https://netmirror.ltd', movie), 'https://netmirror.ltd/watch-tmdb/550?type=movie');
  assert.equal(netmirrorEmbedUrl('https://netmirror.ltd', movie), 'https://netmirror.ltd/api/embed-tmdb/550?type=movie');
  assert.equal(netmirrorEmbedUrl('https://netmirror.ltd', movie, 'tok'), 'https://netmirror.ltd/api/embed-tmdb/550?type=movie&et=tok');
  const episode = { tmdbId: '1399', kind: 'series', season: 2, episode: 3 };
  assert.equal(netmirrorWatchUrl('https://netmirror.film', episode), 'https://netmirror.film/watch-tmdb/1399?type=tv&se=2&ep=3');
  assert.equal(
    netmirrorEmbedUrl('https://netmirror.film', episode, 'tok'),
    'https://netmirror.film/api/embed-tmdb/1399?type=tv&se=2&ep=3&et=tok',
  );
});

test('solo se entregan medios directos con formato evidenciado, con su Referer', () => {
  const streams = netmirrorStreams(PAYLOAD, { base: 'https://netmirror.ltd', target: { kind: 'movie' } });
  assert.equal(streams.length, 2, 'la página /watch-tmdb no es un stream');
  assert.equal(streams[0].name, 'NetMirror · MP4 · 1080p');
  assert.equal(streams[0].url, 'https://cdnx.example/video/550-1080.mp4');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://videodownloader.site/');
  assert.equal(streams[0].behaviorHints.notWebReady, true, 'el CDN exige Referer: no es reproducible en web');
  assert.equal(streams[0].subtitles[0].url, 'https://netmirror.ltd/subs/es.vtt');
  assert.equal(streams[0].subtitles[0].lang, 'es');
  // El proxy del sitio lleva el formato dentro de ?url= y su propio Referer.
  assert.equal(streams[1].name, 'NetMirror · MP4 · 720p');
  assert.equal(streams[1].behaviorHints.proxyHeaders.request.Referer, 'https://netmirror.ltd/');
});

test('sin formato no se entrega nada (ni embeds ni páginas)', () => {
  const payload = { ok: true, streams: [{ url: 'https://netmirror.ltd/embed/550', resolution: 1080 }, { url: '/watch-tmdb/550' }] };
  assert.deepEqual(netmirrorStreams(payload, { base: 'https://netmirror.ltd', target: { kind: 'movie' } }), []);
});

test('resuelve una película: la API directa sin token no sirve y manda la ficha con token', async () => {
  const { calls, fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/550': html(WATCH),
    'netmirror.ltd/api/embed-tmdb/550': (url) => (url.searchParams.get('et') ? json(PAYLOAD) : json({ ok: false }))(url),
  });
  const streams = await resolveNetmirror('movie', 'netmirror:550', { fetchImpl, netmirrorHosts: ['netmirror.ltd'] });
  assert.equal(streams.length, 2);
  const watch = calls.find(({ url }) => url.pathname === '/watch-tmdb/550');
  assert.equal(watch.url.searchParams.get('type'), 'movie');
  assert.equal(watch.init.headers.Referer, 'https://netmirror.ltd/');
  const embeds = calls.filter(({ url }) => url.pathname === '/api/embed-tmdb/550');
  assert.equal(embeds.length, 2, 'primero la directa sin token, luego la de la ficha');
  assert.equal(embeds[embeds.length - 1].url.searchParams.get('et'), 'tok-abc123');
});

test('una serie pide temporada y episodio a la ficha y a la API', async () => {
  const { calls, fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/1399': html(WATCH),
    'netmirror.ltd/api/embed-tmdb/1399': (url) => (url.searchParams.get('et')
      ? json({ ok: true, streams: [{ url: 'https://cdnx.example/1399-s02e03.mp4', resolution: 720 }] })
      : json({ ok: false }))(url),
  });
  const streams = await resolveNetmirror('series', 'netmirror:tv:1399:2:3', { fetchImpl, netmirrorHosts: ['netmirror.ltd'] });
  assert.equal(streams.length, 1);
  const watch = calls.find(({ url }) => url.pathname === '/watch-tmdb/1399');
  assert.equal(watch.url.searchParams.get('se'), '2');
  assert.equal(watch.url.searchParams.get('ep'), '3');
  const embed = calls.find(({ url }) => url.pathname === '/api/embed-tmdb/1399');
  assert.equal(embed.url.searchParams.get('type'), 'tv');
  assert.equal(embed.url.searchParams.get('se'), '2');
  assert.equal(embed.url.searchParams.get('ep'), '3');
});

test('si el primer espejo falla, se prueba el segundo', async () => {
  const { calls, fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/550': () => new Response('boom', { status: 503 }),
    'netmirror.ltd/api/embed-tmdb/550': () => new Response('boom', { status: 503 }),
    'netmirror.film/watch-tmdb/550': html(WATCH),
    'netmirror.film/api/embed-tmdb/550': json({ ok: true, streams: [{ url: 'https://cdnx.example/desde-film.mp4', resolution: 1080 }] }),
  });
  const trace = [];
  const streams = await resolveNetmirror('movie', 'tmdb:550', { fetchImpl, trace });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdnx.example/desde-film.mp4');
  assert.ok(calls.some(({ url }) => url.host === 'netmirror.film'));
  assert.ok(trace.some((line) => /netmirror: 1 directos de netmirror\.film/.test(line)), trace.join(' | '));
});

test('sin token en la ficha y la API directa no sirve: no entrega nada y la traza lo dice', async () => {
  const { calls, fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/550': html('<html>sin token</html>'),
    'netmirror.ltd/api/embed-tmdb/550': json({ ok: false, streams: [] }),
  });
  const trace = [];
  const streams = await resolveNetmirror('movie', 'netmirror:550', { fetchImpl, netmirrorHosts: ['netmirror.ltd'], trace });
  assert.deepEqual(streams, []);
  assert.equal(calls.find(({ url }) => url.pathname === '/api/embed-tmdb/550').url.searchParams.get('et'), null);
  assert.ok(trace.some((line) => /sin token/.test(line)), trace.join(' | '));
});

test('un IMDb se traduce con Cinemeta; sin equivalencia TMDb no hay puente', async () => {
  const withMeta = router({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': json({ meta: { moviedb_id: 603, name: 'The Matrix' } }),
    'netmirror.ltd/watch-tmdb/603': html(WATCH),
    'netmirror.ltd/api/embed-tmdb/603': json({ ok: true, streams: [{ url: 'https://cdnx.example/603.mp4', resolution: 1080 }] }),
  });
  const streams = await resolveNetmirror('movie', 'tt0133093', {
    fetchImpl: withMeta.fetchImpl, netmirrorHosts: ['netmirror.ltd'],
  });
  assert.equal(streams.length, 1);

  const withoutMeta = router({
    'v3-cinemeta.strem.io/meta/movie/tt9999999.json': json({ meta: { name: 'Sin TMDb' } }),
  });
  const trace = [];
  const none = await resolveNetmirror('movie', 'tt9999999', {
    fetchImpl: withoutMeta.fetchImpl, netmirrorHosts: ['netmirror.ltd'], trace, nuvioFallback: false,
  });
  assert.deepEqual(none, []);
  assert.ok(trace.some((line) => /IMDb sin equivalencia TMDb/.test(line)));
});

test('los espejos netNN.cc responden directos, sin ficha ni token', async () => {
  const { calls, fetchImpl } = router({
    'net79.cc/api/embed-tmdb/550': json({ ok: true, streams: [{ url: 'https://cdnx.example/550-1080.mp4', resolution: 1080 }] }),
  });
  const streams = await resolveNetmirror('movie', 'tmdb:550', { fetchImpl, netmirrorHosts: ['net79.cc'] });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.ok(!calls.some(({ url }) => url.pathname === '/watch-tmdb/550'), 'sin pasar por la ficha');
  const embed = calls.find(({ url }) => url.pathname === '/api/embed-tmdb/550');
  assert.equal(embed.url.searchParams.get('type'), 'movie');
  assert.equal(embed.url.searchParams.get('et'), null);
});

test('la API que sirve otra temporada que la pedida no entrega nada', async () => {
  const { fetchImpl } = router({
    'net79.cc/api/embed-tmdb/1399': json({ ok: true, currentSeason: 1, currentEpisode: 2, streams: [{ url: 'https://cdnx.example/1399-s01e02.mp4', resolution: 720 }] }),
  });
  const streams = await resolveNetmirror('series', 'netmirror:tv:1399:2:3', { fetchImpl, netmirrorHosts: ['net79.cc'] });
  assert.deepEqual(streams, []);
});

test('la API con ok:false no entrega nada y queda en la traza', async () => {
  const { fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/550': html(WATCH),
    'netmirror.ltd/api/embed-tmdb/550': json({ ok: false, streams: [] }),
  });
  const trace = [];
  const streams = await resolveNetmirror('movie', 'netmirror:550', { fetchImpl, netmirrorHosts: ['netmirror.ltd'], trace });
  assert.deepEqual(streams, []);
  assert.ok(trace.some((line) => /netmirror: netmirror\.ltd respondió|sin directos/.test(line)));
});

test('es opt-in: registrado, condicional, con prefijos y apagable', async () => {
  assert.equal(typeof EXTRA_PROVIDERS.netmirror, 'function');
  assert.ok(CONDITIONAL_PROVIDERS.includes('netmirror'));
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const prefix of ['netmirror:', 'https://netmirror.ltd/', 'https://netmirror.film/']) {
    assert.ok(manifest.idPrefixes.includes(prefix), `falta ${prefix}`);
  }
  assert.deepEqual(parseTarget('movie', 'netmirror:550'), {
    site: 'netmirror', tmdbId: '550', kind: 'movie', season: undefined, episode: undefined,
  });
  assert.equal(parseTarget('movie', 'https://netmirror.film/watch-tmdb/550?type=movie').site, 'netmirror');
  const { fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/550': html(WATCH),
    'netmirror.ltd/api/embed-tmdb/550': json(PAYLOAD),
  });
  assert.deepEqual(await resolveNetmirror('movie', 'netmirror:550', { fetchImpl, netmirrorEnabled: false }), []);
});

test('el fan-out del resolver entrega los directos de NetMirror', async () => {
  const { fetchImpl } = router({
    'netmirror.ltd/watch-tmdb/550': html(WATCH),
    'netmirror.ltd/api/embed-tmdb/550': json({ ok: true, streams: [{ url: 'https://cdnx.example/550-1080.mp4', resolution: 1080 }] }),
  });
  const streams = await resolveStreams('movie', 'netmirror:550', {
    providers: ['netmirror'], fetchImpl, validateMs: 0, netmirrorHosts: ['netmirror.ltd'],
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, 'NetMirror · MP4 · 1080p');
  assert.equal(streams[0].url, 'https://cdnx.example/550-1080.mp4');
});
