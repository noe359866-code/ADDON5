// Pruebas de 1Flow (1flow.st): descifrado vidy con fixtures cifradas (XOR
// simétrico), parámetros del sitio, servidores peak/dcloud y subtítulos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import { vidyKey } from '../src/vidy-decrypt.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function plain(body) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
}

/** Cifra como la API vidy: base64url("mvm1" || JSON) XOR vidyKey. */
function encryptVidy(data, seed, mediaId) {
  const buffer = Buffer.from(`mvm1${JSON.stringify(data)}`, 'utf8');
  const key = vidyKey(seed, mediaId, buffer.length);
  const out = Buffer.alloc(buffer.length);
  for (let i = 0; i < buffer.length; i += 1) out[i] = buffer[i] ^ key[i];
  return out.toString('base64url');
}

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

const SEED = { seed: 'seed-1flex-1', ttlMs: 30000 };

test('1flow descifra el payload vidy de las ciudades con los parámetros del sitio', async () => {
  const payload = {
    sources: [{ url: 'https://cdn1f.example/miami/1080.m3u8', quality: '1080p' }],
    subtitles: [{ url: 'https://subs.example/en.vtt', lang: 'en', label: 'English' }],
  };
  const { fetchImpl, calls } = mock({
    'api.wecollege.net/seed': SEED,
    'db.1flow.st/movie/278': { title: 'The Shawshank Redemption', release_date: '1994-09-23', external_ids: { imdb_id: 'tt0111161' } },
    'api.wecollege.net/miami/sources': (url) => plain(encryptVidy(payload, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
    'core.vidzee.wtf/subs/movie/278': json([{ file: 'https://subs.example/core.vtt', label: 'Core' }]),
  });
  const streams = await resolveStreams('movie', '1flow:278', { providers: ['oneflow'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('1Flow'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].name, '1Flow · Miami · 1080p');
  assert.equal(mine[0].url, 'https://cdn1f.example/miami/1080.m3u8');
  // Cabeceras de reproducción: vidy.st (Firefox).
  const headers = mine[0].behaviorHints.proxyHeaders.request;
  assert.equal(headers.Referer, 'https://vidy.st/');
  assert.equal(headers.Origin, 'https://vidy.st');
  // Subtítulos del payload (no los de core).
  assert.equal(mine[0].subtitles[0].lang, 'en');
  assert.equal(mine[0].subtitles[0].label, 'English');
  // Parámetros vidy: sin enc=2 (eso es de Movy), título doblemente codificado.
  const sources = calls.find(({ url }) => url.pathname === '/miami/sources');
  assert.equal(sources.url.searchParams.get('mediaType'), 'movie');
  assert.equal(sources.url.searchParams.get('tmdbId'), '278');
  assert.equal(sources.url.searchParams.get('seasonId'), '1');
  assert.equal(sources.url.searchParams.get('episodeId'), '1');
  assert.equal(sources.url.searchParams.get('seed'), 'seed-1flex-1');
  assert.equal(sources.url.searchParams.get('enc'), null, 'sin parámetro enc');
  assert.equal(decodeURIComponent(sources.url.searchParams.get('title')), 'The Shawshank Redemption');
  assert.equal(sources.url.searchParams.get('imdbId'), 'tt0111161');
  // Referer de la API: vidy.st.
  assert.equal(sources.init.headers.Referer, 'https://www.vidy.st/');
});

test('1flow sirve los servidores peak/dcloud de core.vidzee.wtf aunque falle el seed', async () => {
  const { fetchImpl, calls } = mock({
    'api.wecollege.net/seed': () => json({ error: 'boom' }, 500),
    'core.vidzee.wtf/streams/movie/550': (url) => url.searchParams.get('s') === 'peak'
      ? json({ url: 'https://cdn1f.example/peak/master.m3u8' })
      : json({}),
    'core.vidzee.wtf/subs/movie/550': json([{ file: 'https://subs.example/es.vtt', label: 'Español' }]),
  });
  const streams = await resolveStreams('movie', 'tmdb:550', { providers: ['oneflow'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('1Flow'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].name, '1Flow · Peak · 1080p');
  assert.equal(mine[0].url, 'https://cdn1f.example/peak/master.m3u8');
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Origin, 'https://player.vidzee.wtf');
  assert.equal(mine[0].subtitles[0].lang, 'es');
  // Sin seed no se toca ninguna ciudad.
  assert.ok(!calls.some(({ url }) => url.pathname.includes('/sources')), 'sin ciudades sin seed');
});

test('1flow acepta la URL del sitio, aliases y IMDb vía Cinemeta', async () => {
  const routes = {
    'api.wecollege.net/seed': SEED,
    'db.1flow.st/movie/603': { title: 'The Matrix', release_date: '1999-03-30' },
    'api.wecollege.net/miami/sources': (url) => plain(encryptVidy({ sources: [{ url: 'https://cdn1f.example/matrix.m3u8', quality: '720p' }] }, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
  };

  const viaUrl = mock(routes);
  const urlStreams = await resolveStreams('movie', 'https://www.1flow.st/play?id=603&type=movie', {
    providers: ['oneflow'], fetchImpl: viaUrl.fetchImpl,
  });
  assert.ok(urlStreams.some((s) => s.url === 'https://cdn1f.example/matrix.m3u8'));
  assert.ok(!viaUrl.calls.some(({ url }) => url.host === 'v3-cinemeta.strem.io'), 'la URL ya lleva el TMDb');

  const viaImdb = mock({
    ...routes,
    'db.1flow.st/movie/603': undefined, // la meta del sitio se usa si existe; Cinemeta da el TMDb
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': { meta: { name: 'Fight Club', moviedb_id: '550' } },
    'db.1flow.st/movie/550': { title: 'Fight Club', release_date: '1999-10-15' },
    'api.wecollege.net/miami/sources': (url) => plain(encryptVidy({ sources: [{ url: 'https://cdn1f.example/fc.m3u8', quality: '1080p' }] }, url.searchParams.get('seed'), url.searchParams.get('tmdbId'))),
  });
  const imdbStreams = await resolveStreams('movie', 'tt0137523', { providers: ['oneflow'], fetchImpl: viaImdb.fetchImpl });
  assert.ok(imdbStreams.some((s) => s.url === 'https://cdn1f.example/fc.m3u8'));
  assert.ok(viaImdb.calls.some(({ url }) => url.host === 'v3-cinemeta.strem.io'));
});
