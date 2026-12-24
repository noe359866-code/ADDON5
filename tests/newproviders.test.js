// Pruebas de los proveedores nuevos (7movies, DramaHQ y CineSrc) y del
// fan-out de resolveStreams. Todas las respuestas son fixtures: certifican el
// parseo y el cableado, no la disponibilidad real. Movy se prueba en
// movy.test.js con payloads cifrados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveStreams } from '../src/resolve.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

// Rutas por host + pathname (las query se inspeccionan desde el objeto URL).
// La validación de streams sondea las URLs finales: las rutas de medio no
// declaradas sirven un medio válido mínimo (playlist o cabecera MP4) para
// que la sonda las verifique como vivas, igual que un CDN real.
const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  }
  if (/\.mpd$/i.test(pathname)) {
    return new Response('<?xml version="1.0"?><MPD></MPD>', { headers: { 'content-type': 'application/dash+xml' } });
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
    if (route !== undefined) return json(route);
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false, streams: [] });
  };
  return { calls, fetchImpl };
}

test('7movies resuelve calidades MP4, HLS y subtítulos desde VidLink', async () => {
  const { fetchImpl, calls } = mock({
    'enc-dec.app/api/enc-vidlink': { result: 'HASH123' },
    'vidlink.pro/api/b/movie/HASH123': {
      stream: {
        qualities: {
          '1080': { url: 'https://cdn7.example/fhd.mp4', file: 'FHD.mp4' },
          '720': { url: 'https://cdn7.example/sd.mp4', file: 'HD.mp4' },
        },
        playlist: 'https://cdn7.example/master.m3u8',
        captions: [{ url: 'https://subs.example/en.vtt', language: 'english' }],
      },
    },
  });
  const streams = await resolveStreams('movie', 'tmdb:693134', { providers: ['sevenmovies'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('7Movies'));
  assert.equal(mine.length, 3);
  // Las claves numéricas de JSON se enumeran en orden ascendente:720 antes
  // que1080; el orden dentro de `qualities` no es un contrato.
  const byUrl = Object.fromEntries(mine.map((s) => [s.url, s]));
  const fhd = byUrl['https://cdn7.example/fhd.mp4'];
  const sd = byUrl['https://cdn7.example/sd.mp4'];
  const playlist = byUrl['https://cdn7.example/master.m3u8'];
  assert.equal(fhd.name, '7Movies · 1080');
  assert.equal(sd.name, '7Movies · 720');
  assert.equal(playlist.name, '7Movies · HLS Auto');
  assert.equal(fhd.behaviorHints.notWebReady, true);
  assert.equal(fhd.behaviorHints.proxyHeaders.request['User-Agent'], 'okhttp/4.12.0');
  assert.equal(fhd.subtitles[0].lang, 'en');
  const chain = calls.filter(({ url }) => url.host === 'enc-dec.app' || url.host === 'vidlink.pro');
  assert.equal(chain.length, 2, 'enc-dec + vidlink, una vez cada uno');
  assert.equal(chain[0].url.searchParams.get('text'), '693134');
});

test('7movies cae en descargas directas cuando VidLink no responde', async () => {
  const { fetchImpl } = mock({
    'enc-dec.app/api/enc-vidlink': { result: 'HASH' },
    'vidlink.pro/api/b/movie/HASH': () => json({ error: 'not found' }, 404),
    '7movies.mn/api/downloads': {
      rows: [
        { token: 'tok-a', quality: '1080p', file: 'a.mp4', size: '2.1 GB', languages: ['en'] },
        { token: 'tok-b', quality: '720p', file: 'b.mp4', size: '1.2 GB', languages: ['es'] },
      ],
    },
    '7movies.mn/api/downloads/file': (url) => json({
      url: url.searchParams.get('t') === 'tok-a' ? 'https://dl7.example/a.mp4' : 'https://dl7.example/b.mp4',
    }),
  });
  const streams = await resolveStreams('movie', 'tmdb:550', { providers: ['sevenmovies'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('7Movies'));
  assert.equal(mine.length, 2);
  assert.deepEqual(mine.map((s) => s.url), ['https://dl7.example/a.mp4', 'https://dl7.example/b.mp4']);
  assert.match(mine[0].name, /Direct · 1080p/);
  assert.equal(mine[0].behaviorHints.notWebReady, false, 'el MP4 directo sí es web-ready');
});

test('7movies acepta su URL y ningún proveedor nuevo toca la red con IDs ajenos', async () => {
  const first = mock({
    'enc-dec.app/api/enc-vidlink': { result: 'H' },
    'vidlink.pro/api/b/movie/H': { stream: { qualities: { '1080': { url: 'https://cdn7.example/x.mp4' } } } },
  });
  const viaUrl = await resolveStreams('movie', 'https://7movies.mn/movie/1003596/watch', {
    providers: ['sevenmovies'], fetchImpl: first.fetchImpl,
  });
  assert.ok(viaUrl.some((s) => s.url === 'https://cdn7.example/x.mp4'));
  assert.equal(first.calls.find(({ url }) => url.host === 'enc-dec.app').url.searchParams.get('text'), '1003596');

  // ID que ningún proveedor entiende: cero peticiones de los extras.
  const second = mock({});
  const none = await resolveStreams('movie', 'ghostflix:550', {
    providers: ['sevenmovies', 'dramahq', 'movy', 'cinesrc', 'oneflow', 'mp4hydra'], fetchImpl: second.fetchImpl,
  });
  assert.deepEqual(none, []);
  assert.equal(second.calls.length, 0);
});

test('dramahq mapea IMDb a slug y extrae el m3u8 con Referer', async () => {
  const watchPath = '/watch/drama/tantara/season-1/episode-2';
  const watchHtml = '<video src="https://img.hscow.com/hls/tantara/1080/index.m3u8"></video>'
    + '<script>var u = "https:\\/\\/cdn.dhq.example\\/ep2.mp4";</script>';
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/series/tt7777001.json': { meta: { name: 'Tantara', moviedb_id: '99999' } },
    'dramahq.tv/search': html('<html><body><a href="/drama/tantara">Tantara</a></body></html>'),
    [`dramahq.tv${watchPath}`]: html(watchHtml),
  });
  const streams = await resolveStreams('series', 'tt7777001:1:2', { providers: ['dramahq'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('DramaHQ'));
  assert.equal(mine.length, 2);
  assert.equal(mine[0].url, 'https://img.hscow.com/hls/tantara/1080/index.m3u8');
  assert.match(mine[0].name, /1080p/);
  assert.equal(mine[1].url, 'https://cdn.dhq.example/ep2.mp4');
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, `https://dramahq.tv${watchPath}`);
  assert.ok(calls.some(({ url }) => url.pathname === watchPath), 'consulta la página de reproducción');
  const search = calls.find(({ url }) => url.pathname === '/search');
  assert.equal(search.url.searchParams.get('q'), 'Tantara');
});

test('dramahq usa el slug del título cuando el buscador no devuelve resultados', async () => {
  const detail = '<html><h1>Breaking Bad</h1>'
    + '<a href="/watch/drama/breaking-bad/season-1/episode-1">Ver</a>'
    + `<p>${'x'.repeat(600)}</p></html>`;
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt7777002.json': { meta: { name: 'Breaking Bad', moviedb_id: '1396' } },
    'dramahq.tv/search': html('<html>sin resultados aún</html>'),
    'dramahq.tv/drama/breaking-bad': html(detail),
    'dramahq.tv/watch/drama/breaking-bad/season-1/episode-1': html('<video src="https://cdn.dhq.example/bb/720.m3u8"></video>'),
  });
  const streams = await resolveStreams('series', 'tt7777002:1:1', { providers: ['dramahq'], fetchImpl });
  assert.ok(streams.some((s) => s.url === 'https://cdn.dhq.example/bb/720.m3u8'));
});

test('dramahq acepta la URL del episodio o de la película sin Cinemeta', async () => {
  const watchPath = '/watch/drama/tantara/season-2/episode-5';
  const first = mock({
    [`dramahq.tv${watchPath}`]: html('<video src="https://cdn.dhq.example/t2e5.m3u8"></video>'),
  });
  const seriesStreams = await resolveStreams('series', `https://dramahq.tv${watchPath}`, {
    providers: ['dramahq'], fetchImpl: first.fetchImpl,
  });
  assert.ok(seriesStreams.some((s) => s.url === 'https://cdn.dhq.example/t2e5.m3u8'));
  assert.ok(!first.calls.some(({ url }) => url.host === 'v3-cinemeta.strem.io'), 'sin Cinemeta con URL directa');

  const second = mock({
    'dramahq.tv/watch/movie/ramayana-rise-of-a-legend': html('<video src="https://cdn.dhq.example/rama.mp4"></video>'),
  });
  const movieStreams = await resolveStreams('movie', 'https://dramahq.tv/movie/ramayana-rise-of-a-legend', {
    providers: ['dramahq'], fetchImpl: second.fetchImpl,
  });
  assert.ok(movieStreams.some((s) => s.url === 'https://cdn.dhq.example/rama.mp4'));
});

test('el fan-out añade los extras tras el primario y deduplica', async () => {
  const vidlink = {
    'enc-dec.app/api/enc-vidlink': { result: 'H' },
    'vidlink.pro/api/b/movie/H': { stream: { qualities: { '1080': { url: 'https://cdn7.example/only.mp4' } } } },
  };
  const { fetchImpl } = mock({
    '4movie.in/api/castle': { ok: true, streams: [{ url: 'https://cdn4.example/primary.mp4', type: 'video', quality: '1080p' }] },
    '4movie.in/api/cb': { ok: true, streams: [] },
    '4movie.in/api/mars': { ok: true, streams: [] },
    ...vidlink,
  });
  const streams = await resolveStreams('movie', 'tmdb:278', {
    providers: ['sevenmovies', 'dramahq'], fetchImpl,
  });
  assert.equal(streams[0].url, 'https://cdn4.example/primary.mp4', 'el primario va primero');
  assert.equal(streams[1].url, 'https://cdn7.example/only.mp4');
  // DramaHQ necesita un título (Cinemeta): un ID TMDb puro no le aporta nada.
  assert.equal(streams.length, 2);

  // Dos veces el mismo proveedor → un solo stream (deduplicación por URL).
  const duplicated = await resolveStreams('movie', 'tmdb:786892', {
    providers: ['sevenmovies', 'sevenmovies'], fetchImpl: mock({ ...vidlink }).fetchImpl,
  });
  assert.equal(duplicated.filter((s) => s.name.startsWith('7Movies')).length, 1);
});

test('un proveedor lento se corta en su presupuesto sin bloquear la respuesta', async () => {
  const { fetchImpl } = mock({
    'enc-dec.app/api/enc-vidlink': () => new Promise((resolve) => setTimeout(() => resolve(json({ result: 'H' })), 250)),
    'vidlink.pro/api/b/movie/H': { stream: { qualities: { '1080': { url: 'https://slow.example/late.mp4' } } } },
  });
  const started = Date.now();
  const streams = await resolveStreams('movie', 'tmdb:999', {
    providers: ['sevenmovies'], fetchImpl, providerBudgetMs: 10,
  });
  assert.ok(Date.now() - started < 150, 'responde antes de que termine el proveedor lento');
  assert.ok(!streams.some((s) => s.url === 'https://slow.example/late.mp4'));
});

test('el manifiesto es Raptor v1.0.0 y anuncia los dominios nuevos', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'Raptor');
  assert.equal(manifest.version, '1.0.0');
  for (const prefix of [
    'https://7movies.mn/',
    'https://www.7movies.mn/',
    'https://dramahq.tv/',
    'https://www.dramahq.tv/',
    'https://movy.sc/',
    'https://www.movy.sc/',
    'https://cinesrc.st/',
    'https://www.cinesrc.st/',
    'https://1flow.st/',
    'https://www.1flow.st/',
    'https://mp4hydra.org/',
    'https://mp4hydra.top/',
    'movy:',
    'cinesrc:',
    '1flow:',
    'oneflow:',
    'sevenmovies:',
    '7movies:',
    'tungtube:',
    'moviebox:',
    'mp4hydra:',
    'https://movieboxonline.net/',
    'https://www.mp4hydra.org/',
    'https://www.mp4hydra.top/',
    'cinejoy:',
    'zoryva:',
    'https://cinejoy.pk/',
    'https://www.cinejoy.pk/',
    'https://zoryva.me/',
    'kaizoku:',
    'framextv:',
    'https://kaizoku.site/',
    'https://www.kaizoku.site/',
    'https://framextv.app/',
    'https://www.framextv.app/',
    'mapple:',
    'https://mapple.fun/',
    'https://www.mapple.fun/',
  ]) {
    assert.ok(manifest.idPrefixes.includes(prefix), prefix);
  }
});

// ——— CineSrc (cinesrc.st): la documentación solo expone embeds, así que el
// stream es un enlace externo por ID TMDb. ———

test('cinesrc devuelve el embed como enlace externo con ID TMDb o IMDb', async () => {
  const sinRed = async () => { throw new Error('no debe salir a la red'); };

  const movie = await resolveStreams('movie', 'cinesrc:278', { providers: ['cinesrc'], fetchImpl: sinRed });
  assert.equal(movie.length, 1);
  assert.equal(movie[0].name, 'CineSrc');
  assert.equal(movie[0].title, 'Película · TMDb 278');
  assert.equal(movie[0].externalUrl, 'https://cinesrc.st/embed/movie/278');
  assert.equal(movie[0].url, undefined, 'sin URL directa: es un enlace externo');

  const tv = await resolveStreams('series', 'cinesrc:1399:2:5', { providers: ['cinesrc'], fetchImpl: sinRed });
  assert.equal(tv[0].externalUrl, 'https://cinesrc.st/embed/tv/1399?s=2&e=5');
  assert.match(tv[0].title, /S02E05/);

  const viaUrl = await resolveStreams('movie', 'https://cinesrc.st/embed/movie/278', { providers: ['cinesrc'], fetchImpl: sinRed });
  assert.equal(viaUrl[0].externalUrl, 'https://cinesrc.st/embed/movie/278');

  // Una query con basura no debe colar «NaN» en el embed generado.
  const garbage = await resolveStreams('series', 'https://cinesrc.st/embed/tv/1399?s=abc&e=x', { providers: ['cinesrc'], fetchImpl: sinRed });
  assert.equal(garbage[0].externalUrl, 'https://cinesrc.st/embed/tv/1399?s=1&e=1');
});

test('cinesrc convierte IMDb con Cinemeta y usa CINESRC_BASE si cambia', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });
  const streams = await resolveStreams('movie', 'tt0111161', { providers: ['cinesrc'], fetchImpl });
  assert.equal(streams[0].externalUrl, 'https://cinesrc.st/embed/movie/278');

  const custom = await resolveStreams('movie', 'cinesrc:278', {
    providers: ['cinesrc'], cineSrcBase: 'https://mirror.example/', fetchImpl: async () => { throw new Error('sin red'); },
  });
  assert.equal(custom[0].externalUrl, 'https://mirror.example/embed/movie/278');
});

// ——— Cinejoy (cinejoy.pk): reproductor propio por TMDb; API protegida con
// WASM, así que se sirve como enlace externo a /watch/…. ———

test('Cinejoy entrega su reproductor como enlace externo (película, episodio, ficha y prefijo)', async () => {
  const sinRed = async () => { throw new Error('sin red'); };
  const movie = await resolveStreams('movie', 'tmdb:278', { providers: ['cinejoy'], fetchImpl: sinRed });
  assert.equal(movie.length, 1);
  assert.equal(movie[0].name, 'Cinejoy');
  assert.equal(movie[0].externalUrl, 'https://cinejoy.pk/watch/movie/278');
  assert.equal(movie[0].url, undefined, 'sin URL directa: es un enlace externo');

  const tv = await resolveStreams('series', 'cinejoy:1399:1:2', { providers: ['cinejoy'], fetchImpl: sinRed });
  assert.equal(tv[0].externalUrl, 'https://cinejoy.pk/watch/tv/1399/1/2');
  assert.match(tv[0].title, /S01E02/);

  // Ficha del catálogo y URL de watch enlazan al mismo reproductor.
  const ficha = await resolveStreams('movie', 'https://cinejoy.pk/movie/278-cadena-perpetua-1994', { providers: ['cinejoy'], fetchImpl: sinRed });
  assert.equal(ficha[0].externalUrl, 'https://cinejoy.pk/watch/movie/278');
  const watch = await resolveStreams('series', 'https://cinejoy.pk/watch/tv/1399/2/5', { providers: ['cinejoy'], fetchImpl: sinRed });
  assert.equal(watch[0].externalUrl, 'https://cinejoy.pk/watch/tv/1399/2/5');
});

test('Cinejoy convierte IMDb con Cinemeta y usa CINEJOY_BASE si cambia', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });
  const streams = await resolveStreams('movie', 'tt0111161', { providers: ['cinejoy'], fetchImpl });
  assert.equal(streams[0].externalUrl, 'https://cinejoy.pk/watch/movie/278');

  const custom = await resolveStreams('movie', 'cinejoy:278', {
    providers: ['cinejoy'], cinejoyBase: 'https://mirror.example/', fetchImpl: async () => { throw new Error('sin red'); },
  });
  assert.equal(custom[0].externalUrl, 'https://mirror.example/watch/movie/278');
});

// ——— Zoryva (zoryva.me/embed): embed público por TMDb, enlace externo. ———

test('Zoryva entrega su embed como enlace externo (película, episodio y URL propia)', async () => {
  const sinRed = async () => { throw new Error('sin red'); };
  const movie = await resolveStreams('movie', 'tmdb:278', { providers: ['zoryva'], fetchImpl: sinRed });
  assert.equal(movie.length, 1);
  assert.equal(movie[0].name, 'Zoryva');
  assert.equal(movie[0].externalUrl, 'https://zoryva.me/embed/movie/278');
  assert.equal(movie[0].url, undefined, 'sin URL directa: es un enlace externo');

  const tv = await resolveStreams('series', 'zoryva:1399:2:5', { providers: ['zoryva'], fetchImpl: sinRed });
  assert.equal(tv[0].externalUrl, 'https://zoryva.me/embed/tv/1399/2/5');
  assert.match(tv[0].title, /S02E05/);

  const viaUrl = await resolveStreams('movie', 'https://zoryva.me/embed/movie/278', { providers: ['zoryva'], fetchImpl: sinRed });
  assert.equal(viaUrl[0].externalUrl, 'https://zoryva.me/embed/movie/278');

  // La ruta de anime usa IDs AniList (otra familia): no se sirve.
  const anime = await resolveStreams('series', 'https://zoryva.me/embed/anime/21/1/1', { providers: ['zoryva'], fetchImpl: sinRed });
  assert.deepEqual(anime, []);
});

test('Zoryva convierte IMDb con Cinemeta y usa ZORYVA_BASE si cambia', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });
  const streams = await resolveStreams('movie', 'tt0111161', { providers: ['zoryva'], fetchImpl });
  assert.equal(streams[0].externalUrl, 'https://zoryva.me/embed/movie/278');

  const custom = await resolveStreams('movie', 'zoryva:278', {
    providers: ['zoryva'], zoryvaBase: 'https://mirror.example/', fetchImpl: async () => { throw new Error('sin red'); },
  });
  assert.equal(custom[0].externalUrl, 'https://mirror.example/embed/movie/278');
});

// ——— Cyneva en el fan-out: con IDs genéricos se consulta su misma API
// JSON; con prefijo cyneva: responde solo el primario. ———

test('Cyneva extra resuelve IDs genéricos (IMDb vía Cinemeta y TMDb) con su API', async () => {
  const { fetchImpl } = mock({
    'api.cyneva.space/api/v1/streams/movie/278': {
      data: { sources: [{ url: 'https://cdn.example/cyneva-movie.mp4', kind: 'mp4', quality: '720p', serverName: 'Direct' }] },
    },
    'api.cyneva.space/api/v1/streams/tv/1399': {
      data: { sources: [{ url: 'https://cdn.example/cyneva-ep.m3u8', kind: 'hls', quality: '720p', serverName: 'Direct' }] },
    },
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });

  const byImdb = await resolveStreams('movie', 'tt0111161', { providers: ['cyneva'], fetchImpl });
  assert.ok(
    byImdb.some((s) => s.url === 'https://cdn.example/cyneva-movie.mp4'),
    JSON.stringify(byImdb),
  );

  const ep = await resolveStreams('series', 'tmdb:1399:1:2', { providers: ['cyneva'], fetchImpl });
  assert.ok(ep.some((s) => s.url === 'https://cdn.example/cyneva-ep.m3u8'), JSON.stringify(ep));
});

test('Cyneva con prefijo propio no se duplica: una sola llamada a su API', async () => {
  const { fetchImpl, calls } = mock({
    'api.cyneva.space/api/v1/streams/movie/278': {
      data: { sources: [{ url: 'https://cdn.example/cyneva-movie.mp4', kind: 'mp4', quality: '720p', serverName: 'Direct' }] },
    },
  });
  const streams = await resolveStreams('movie', 'cyneva:278', { providers: ['cyneva'], fetchImpl });
  assert.ok(streams.some((s) => s.url === 'https://cdn.example/cyneva-movie.mp4'), JSON.stringify(streams));
  const apiCalls = calls.filter(({ url }) => url.host === 'api.cyneva.space');
  assert.equal(apiCalls.length, 1, 'el extra devuelve [] y solo trabaja el primario');
});

// ——— Kaizoku (kaizoku.site): reproductor /watch/movie/… y ficha /show/…;
// su anime (slugs AniList) no se sirve. ———

test('Kaizoku entrega su reproductor (película) y la ficha de la serie como enlaces externos', async () => {
  const sinRed = async () => { throw new Error('sin red'); };
  const movie = await resolveStreams('movie', 'tmdb:278', { providers: ['kaizoku'], fetchImpl: sinRed });
  assert.equal(movie.length, 1);
  assert.equal(movie[0].name, 'Kaizoku');
  assert.equal(movie[0].externalUrl, 'https://kaizoku.site/watch/movie/278');
  assert.equal(movie[0].url, undefined, 'sin URL directa: es un enlace externo');

  const tv = await resolveStreams('series', 'kaizoku:1399:1:2', { providers: ['kaizoku'], fetchImpl: sinRed });
  assert.equal(tv[0].externalUrl, 'https://kaizoku.site/show/1399');
  assert.match(tv[0].title, /S01E02/);

  const ficha = await resolveStreams('movie', 'https://kaizoku.site/movie/278', { providers: ['kaizoku'], fetchImpl: sinRed });
  assert.equal(ficha[0].externalUrl, 'https://kaizoku.site/watch/movie/278');
  const watch = await resolveStreams('movie', 'https://kaizoku.site/watch/movie/278', { providers: ['kaizoku'], fetchImpl: sinRed });
  assert.equal(watch[0].externalUrl, 'https://kaizoku.site/watch/movie/278');
  const show = await resolveStreams('series', 'https://www.kaizoku.site/show/1399', { providers: ['kaizoku'], fetchImpl: sinRed });
  assert.equal(show[0].externalUrl, 'https://kaizoku.site/show/1399');
});

test('Kaizoku convierte IMDb con Cinemeta y usa KAIZOKU_BASE si cambia', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });
  const streams = await resolveStreams('movie', 'tt0111161', { providers: ['kaizoku'], fetchImpl });
  assert.equal(streams[0].externalUrl, 'https://kaizoku.site/watch/movie/278');

  const custom = await resolveStreams('movie', 'kaizoku:278', {
    providers: ['kaizoku'], kaizokuBase: 'https://mirror.example/', fetchImpl: async () => { throw new Error('sin red'); },
  });
  assert.equal(custom[0].externalUrl, 'https://mirror.example/watch/movie/278');
});

// ——— FrameXTV (framextv.app): reproductor /watch/{tmdb}[/{s}/{e}]. ———

test('FrameXTV entrega su reproductor como enlace externo (película y episodio)', async () => {
  const sinRed = async () => { throw new Error('sin red'); };
  const movie = await resolveStreams('movie', 'tmdb:278', { providers: ['framextv'], fetchImpl: sinRed });
  assert.equal(movie.length, 1);
  assert.equal(movie[0].name, 'FrameXTV');
  assert.equal(movie[0].externalUrl, 'https://framextv.app/watch/278');
  assert.equal(movie[0].url, undefined, 'sin URL directa: es un enlace externo');

  const tv = await resolveStreams('series', 'framextv:1399:2:5', { providers: ['framextv'], fetchImpl: sinRed });
  assert.equal(tv[0].externalUrl, 'https://framextv.app/watch/1399/2/5');
  assert.match(tv[0].title, /S02E05/);

  const fichaMovie = await resolveStreams('movie', 'https://framextv.app/movie/278', { providers: ['framextv'], fetchImpl: sinRed });
  assert.equal(fichaMovie[0].externalUrl, 'https://framextv.app/watch/278');
  const fichaTv = await resolveStreams('series', 'https://framextv.app/tv/1399', { providers: ['framextv'], fetchImpl: sinRed });
  assert.equal(fichaTv[0].externalUrl, 'https://framextv.app/watch/1399/1/1');
  const watchEp = await resolveStreams('series', 'https://framextv.app/watch/1399/2/5', { providers: ['framextv'], fetchImpl: sinRed });
  assert.equal(watchEp[0].externalUrl, 'https://framextv.app/watch/1399/2/5');
});

test('FrameXTV convierte IMDb con Cinemeta y usa FRAME_XTV_BASE si cambia', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0111161.json': { meta: { name: 'The Shawshank Redemption', moviedb_id: '278' } },
  });
  const streams = await resolveStreams('movie', 'tt0111161', { providers: ['framextv'], fetchImpl });
  assert.equal(streams[0].externalUrl, 'https://framextv.app/watch/278');

  const custom = await resolveStreams('movie', 'framextv:278', {
    providers: ['framextv'], framextvBase: 'https://mirror.example/', fetchImpl: async () => { throw new Error('sin red'); },
  });
  assert.equal(custom[0].externalUrl, 'https://mirror.example/watch/278');
});
