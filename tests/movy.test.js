// Pruebas de Movy (movy.sc): descifrado MVM1, parámetros del sitio, servidores
// en cascada y cabeceras del CDN. Los payloads se CIFRAN aquí con el mismo
// keystream (XOR simétrico), así que el descifrado real se ejercita entero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import { keystream } from '../src/mvm1.js';

const SITE = 'movy.sc';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function plain(body) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
}

/** Cifra un objeto como lo hace la API: base64url("mvm1" || JSON) XOR keystream. */
function encryptSources(data, seed, mediaId) {
  const buffer = Buffer.from(`mvm1${JSON.stringify(data)}`, 'utf8');
  const stream = keystream(seed, mediaId, buffer.length);
  const out = Buffer.alloc(buffer.length);
  for (let i = 0; i < buffer.length; i += 1) out[i] = buffer[i] ^ stream[i];
  return out.toString('base64url');
}

// Rutas por host + pathname; las query se inspeccionan desde el objeto URL.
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

const SEED = { seed: 'seed-movy-1', ttlMs: 30000 };

test('movy descifra el payload MVM1 y devuelve playlist, calidades y subtítulos', async () => {
  const payload = {
    playlist: 'https://cdn-movy.example/master.m3u8',
    sources: [
      { url: 'https://cdn-movy.example/1080.m3u8', quality: '1080p' },
      { url: 'https://cdn-movy.example/720.m3u8', quality: '720p' },
    ],
    subtitles: [{ url: 'https://subs.example/en.vtt', language: 'en', display: 'English' }],
  };
  const { fetchImpl, calls } = mock({
    'api.wecollege.net/seed': SEED,
    'db.wecollege.net/3/movie/278': { title: 'The Shawshank Redemption', release_date: '1994-09-23', imdb_id: 'tt0111161', external_ids: { imdb_id: 'tt0111161' } },
    'api.wecollege.net/miami/sources': (url) => plain(encryptSources(payload, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
    'subtitles.vidy.st/search': json([{ url: 'https://subs.example/other.vtt', language: 'es', display: 'Español' }]),
  });
  const streams = await resolveStreams('movie', 'tmdb:278', { providers: ['movy'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Movy'));
  assert.equal(mine.length, 3);
  assert.equal(mine[0].name, 'Movy miami · Auto');
  assert.equal(mine[0].url, 'https://cdn-movy.example/master.m3u8');
  assert.equal(mine[1].name, 'Movy miami · 1080p');
  assert.equal(mine[2].name, 'Movy miami · 720p');
  // Cabeceras que el CDN exige: okhttp + Referer/Origin del sitio.
  const headers = mine[1].behaviorHints.proxyHeaders.request;
  assert.equal(headers['User-Agent'], 'okhttp/4.12.0');
  assert.equal(headers.Referer, 'https://www.movy.sc/');
  assert.equal(headers.Origin, 'https://www.movy.sc');
  // Los subtítulos vienen del payload (no se usa vidy.st).
  assert.equal(mine[0].subtitles[0].lang, 'en');
  assert.equal(mine[0].subtitles[0].label, 'English');
  // Parámetros del sitio en la wire: mediaType, tmdbId, enc y seed.
  const sources = calls.find(({ url }) => url.pathname === '/miami/sources');
  assert.equal(sources.url.searchParams.get('mediaType'), 'movie');
  assert.equal(sources.url.searchParams.get('tmdbId'), '278');
  assert.equal(sources.url.searchParams.get('seasonId'), '1');
  assert.equal(sources.url.searchParams.get('enc'), '2');
  assert.equal(sources.url.searchParams.get('seed'), 'seed-movy-1');
  assert.match(decodeURIComponent(sources.url.searchParams.get('title') || ''), /Shawshank/);
  assert.equal(sources.url.searchParams.get('imdbId'), 'tt0111161');
});

test('movy consulta series con temporada/episodio y baja a más servidores si hace falta', async () => {
  const empty = { sources: [] };
  const payload = { sources: [{ url: 'https://cdn-movy.example/s1e2.m3u8', quality: '1080p' }] };
  const { fetchImpl, calls } = mock({
    'api.wecollege.net/seed': SEED,
    'db.wecollege.net/3/tv/1396': { name: 'Breaking Bad', first_air_date: '2008-01-20', external_ids: { imdb_id: 'tt0903747' }, number_of_seasons: 5 },
    'api.wecollege.net/miami/sources': (url) => plain(encryptSources(empty, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
    'api.wecollege.net/boise/sources': (url) => plain(encryptSources(empty, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
    'api.wecollege.net/nashville/sources': (url) => plain(encryptSources(payload, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
    'api.wecollege.net/chicago/sources': (url) => plain(encryptSources(empty, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
    'api.wecollege.net/vegas/sources': (url) => plain(encryptSources(empty, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
  });
  const streams = await resolveStreams('series', 'movy:1396:1:2', { providers: ['movy'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Movy'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].url, 'https://cdn-movy.example/s1e2.m3u8');
  const sources = calls.find(({ url }) => url.pathname === '/nashville/sources');
  assert.equal(sources.url.searchParams.get('mediaType'), 'tv');
  assert.equal(sources.url.searchParams.get('seasonId'), '1');
  assert.equal(sources.url.searchParams.get('episodeId'), '2');
  assert.equal(sources.url.searchParams.get('totalSeasons'), '5');
  // Miami y Boise se preguntan antes; nashville entra en la primera ventana
  // junto con chicago y vegas (que quedan vacías).
  const order = calls.filter(({ url }) => url.pathname.endsWith('/sources')).map(({ url }) => url.pathname);
  assert.deepEqual(order, ['/miami/sources', '/boise/sources', '/nashville/sources', '/chicago/sources', '/vegas/sources']);
});

test('movy devuelve [] si el seed falla y no toca los servidores', async () => {
  const { fetchImpl, calls } = mock({
    'api.wecollege.net/seed': () => json({ error: 'boom' }, 500),
  });
  const streams = await resolveStreams('movie', 'tmdb:278', { providers: ['movy'], fetchImpl });
  assert.deepEqual(streams, []);
  assert.ok(!calls.some(({ url }) => url.pathname.includes('/sources')), 'sin llamadas a servidores');
});

test('movy resuelve tt vía Cinemeta y acepta la URL del sitio', async () => {
  const payload = { sources: [{ url: 'https://cdn-movy.example/x.m3u8', quality: '1080p' }] };
  const routes = {
    'api.wecollege.net/seed': SEED,
    'db.wecollege.net/3/movie/550': { title: 'Fight Club', release_date: '1999-10-15' },
    'api.wecollege.net/miami/sources': (url) => plain(encryptSources(payload, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
  };
  const viaImdb = mock({
    ...routes,
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': { meta: { name: 'Fight Club', moviedb_id: '550' } },
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['movy'], fetchImpl: viaImdb.fetchImpl });
  assert.ok(streams.some((s) => s.url === 'https://cdn-movy.example/x.m3u8'));
  assert.ok(viaImdb.calls.some(({ url }) => url.host === 'v3-cinemeta.strem.io'));

  const viaUrl = mock(routes);
  const urlStreams = await resolveStreams('movie', 'https://www.movy.sc/movie/550', { providers: ['movy'], fetchImpl: viaUrl.fetchImpl });
  assert.ok(urlStreams.some((s) => s.url === 'https://cdn-movy.example/x.m3u8'));
  assert.ok(!viaUrl.calls.some(({ url }) => url.host === 'v3-cinemeta.strem.io'), 'la URL del sitio ya lleva el TMDb');
});
