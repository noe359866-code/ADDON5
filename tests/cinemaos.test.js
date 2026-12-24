import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCinemaOsUrl, extractCinemaOsMedia } from '../src/cinemaos.js';
import { parseTarget, resolveStreams } from '../src/resolve.js';

const movie = 'https://bcdnt.hakunaymatata.com/resource/movie-fixture.mp4?sign=example&t=1234567890';
const episode = 'https://bcdnt.hakunaymatata.com/resource/episode-fixture.mp4?sign=example&t=1234567890';

function text(value = '', status = 200) {
  return new Response(value, { status, headers: { 'content-type': 'text/plain' } });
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
    const url = String(input);
    calls.push({ url, init });
    const key = url.startsWith('https://r.jina.ai/') ? (url.includes('autoPlay=true') ? 'retry' : 'reader') : 'direct';
    const route = routes[key];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined && route !== null) return route;
    try {
      const { pathname } = new URL(url);
      if (MEDIA_PATH.test(pathname)) return mediaFixture(pathname);
    } catch { /* URL no válida: comportamiento anterior */ }
    return text('');
  };
  return { calls, fetchImpl };
}

function snapshot(url, title = 'The Shawshank Redemption', episodeLine = '') {
  return `Title: Cinemaos\n\nMarkdown Content:\n[Video 2](${url})\n\n![Image 1](https://image.tmdb.org/t/p/original/poster.jpg)\n\nSources Searching\n\n* Prism 2 languages · MP4\n\n${episodeLine || 'CinemaOS Film'}\n\n# ${title}\n\nPreparing playback`;
}

test('CinemaOS interpreta IDs, enlaces, embeds y URLs codificadas sin confundirlos con GnulaHD', () => {
  assert.deepEqual(parseTarget('movie', 'cinemaos:278'), { site: 'cinemaos', kind: 'movie', tmdbId: '278' });
  assert.deepEqual(parseTarget('movie', 'cinemaos:movie:278'), { site: 'cinemaos', kind: 'movie', tmdbId: '278' });
  assert.deepEqual(parseTarget('movie', 'cinemaos:1399:1:2'), { site: 'cinemaos', kind: 'series', tmdbId: '1399', season: 1, episode: 2 });
  assert.deepEqual(parseTarget('series', 'cinemaos:tv:1399:0:3'), { site: 'cinemaos', kind: 'series', tmdbId: '1399', season: 0, episode: 3 });
  assert.deepEqual(parseTarget('series', 'cinemaos:tmdb:1399'), { site: 'cinemaos', kind: 'series', tmdbId: '1399', season: 1, episode: 1 });
  assert.deepEqual(parseTarget('movie', 'https%3A%2F%2Fcinemaos.live%2Fplayer%2F278'), {
    site: 'cinemaos', kind: 'movie', tmdbId: '278', url: 'https://cinemaos.live/player/278',
  });
  assert.deepEqual(parseTarget('movie', 'www.cinemaos.live/player/1399/1/2'), {
    site: 'cinemaos', kind: 'series', tmdbId: '1399', season: 1, episode: 2, url: 'https://www.cinemaos.live/player/1399/1/2',
  });
  assert.deepEqual(parseTarget('movie', 'https://cinemaos.live/watch/movie/278'), {
    site: 'cinemaos', kind: 'movie', tmdbId: '278', url: 'https://cinemaos.live/watch/movie/278',
  });
  assert.deepEqual(parseTarget('series', 'https://cinemaos.live/embed?type=tv&tmdb=1399&s=2&e=4'), {
    site: 'cinemaos', kind: 'series', tmdbId: '1399', season: 2, episode: 4,
    url: 'https://cinemaos.live/embed?type=tv&tmdb=1399&s=2&e=4',
  });
  assert.equal(buildCinemaOsUrl({ kind: 'movie', tmdbId: '278' }), 'https://cinemaos.live/player/278');
  assert.equal(buildCinemaOsUrl({ kind: 'series', tmdbId: '1399', season: 1, episode: 2 }), 'https://cinemaos.live/player/1399/1/2');
  for (const id of ['cinemaos:movie:278:1:2', 'cinemaos:tv:1399:1', 'cinemaos:tv:1399:1:0', 'cinemaos:bad', 'https://cinemaos.live/search', 'https://cinemaos.live.evil.test/player/278']) {
    assert.equal(parseTarget('movie', id).site, 'unsupported', id);
  }
});

test('CinemaOS extrae MP4 del Markdown renderizado, conserva la firma y no adivina calidad', () => {
  const result = extractCinemaOsMedia(snapshot(movie));
  assert.deepEqual(result.media, [{ url: movie, format: 'MP4', quality: '' }]);
  assert.equal(result.title, 'The Shawshank Redemption');
  assert.equal(result.provider, 'Prism');
  assert.deepEqual(result.subtitles, []);
  const duplicate = extractCinemaOsMedia(`${snapshot(movie)}\n[Video 3](${movie})`);
  assert.equal(duplicate.media.length, 1);
});

test('CinemaOS acepta video/source HTML y Markdown, pero no imágenes, trailers, blob o URLs privadas', () => {
  const source = `<h1>Ejemplo</h1><video src="https://cdn.example/movie-1080p.mp4?one=1&amp;two=2"></video>
    <source src='https://cdn.example/master.m3u8?sig=ok' label='720p'>
    <video src="blob:https://cinemaos.live/123"></video><video src="https://localhost/movie.mp4"></video>
    <video src="https://user:pass@cdn.example/movie.mp4"></video>
    <video src="https://cdn.example/movie-trailer.mp4"></video><img src="https://cdn.example/poster.mp4">
    [Video 4](https://cdn.example/manifest.mpd) [Trailer](https://cdn.example/clip.mp4)
    [Image 3](https://cdn.example/poster.jpg) [Video 5](https://cdn.example/movie.mkv)
    <track kind="subtitles" src="https://cdn.example/es.vtt" srclang="es" label="Español">`;
  const result = extractCinemaOsMedia(source);
  assert.deepEqual(result.media.map(({ format, quality }) => [format, quality]), [['MP4', '1080p'], ['HLS', '720p'], ['DASH', ''], ['MKV', '']]);
  assert.equal(result.media[0].url, 'https://cdn.example/movie-1080p.mp4?one=1&two=2');
  assert.deepEqual(result.subtitles, [{ id: 'cinemaos-es-1', url: 'https://cdn.example/es.vtt', lang: 'es' }]);
  assert.equal(extractCinemaOsMedia('[Video 2](blob:https://cinemaos.live/123)').media.length, 0);
  assert.equal(extractCinemaOsMedia('[Video 2](https://macdn.aoneroom.com/media/vone/trailer-sd.mp4)').media.length, 0);
});

test('CinemaOS resuelve la película por el reproductor renderizado y conserva cabeceras seguras', async () => {
  const { calls, fetchImpl } = mock({ direct: text('Finding sources'), reader: text(snapshot(movie)) });
  const streams = await resolveStreams('movie', 'cinemaos:278', { fetchImpl, jinaApiKey: 'example', validateMs: 0 });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, movie);
  assert.equal(streams[0].name, 'CinemaOS · MP4');
  assert.equal(streams[0].title, 'The Shawshank Redemption\nCinemaOS · Prism');
  assert.equal(streams[0].behaviorHints.notWebReady, false);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, undefined);
  assert.ok(streams[0].behaviorHints.proxyHeaders.request['User-Agent']);
  assert.equal(calls.find(({ url }) => url === 'https://cinemaos.live/player/278').init.headers.Authorization, undefined);
  assert.equal(calls.find(({ url }) => url.startsWith('https://r.jina.ai/')).init.headers.Authorization, 'Bearer example');
});

test('CinemaOS reintenta sin caché si el primer render está vacío y conserva temporada y episodio', async () => {
  const { calls, fetchImpl } = mock({
    direct: text('Finding sources'), reader: text('Finding sources'),
    retry: text(snapshot(episode, 'Game of Thrones', 'CinemaOS S01 · E01')),
  });
  const streams = await resolveStreams('series', 'https://cinemaos.live/player/1399/1/1', { fetchImpl, validateMs: 0 });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, episode);
  assert.equal(streams[0].title, 'Game of Thrones\nCinemaOS · Prism\nS01E01');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, 'https://r.jina.ai/https://cinemaos.live/player/1399/1/1?autoPlay=true');
  assert.equal(calls[2].init.headers['X-No-Cache'], 'true');
  assert.equal(calls[2].init.headers['X-Engine'], 'browser');
  assert.equal(calls[2].init.headers['X-Wait-For-Selector'], 'video[src]');
});

test('CinemaOS devuelve medios directos sin esperar al lector y no reintenta límites de cuota', async () => {
  const direct = mock({
    direct: text(`<video src="${movie}"></video>`),
    reader: (_url, init) => new Promise((resolve) => init.signal.addEventListener('abort', () => resolve(text('')), { once: true })),
  });
  assert.equal((await resolveStreams('movie', 'cinemaos:278', { fetchImpl: direct.fetchImpl, validateMs: 0 }))[0].url, movie);
  assert.equal(direct.calls.length, 2);
  assert.equal(direct.calls.find(({ url }) => url.startsWith('https://r.jina.ai/')).init.signal.aborted, true);
  const limited = mock({ direct: text('error', 403), reader: text('rate limit', 429) });
  assert.deepEqual(await resolveStreams('movie', 'cinemaos:278', { fetchImpl: limited.fetchImpl }), []);
  assert.equal(limited.calls.length, 2);
});

test('CinemaOS no inventa medios si el reproductor y el lector están vacíos', async () => {
  const { calls, fetchImpl } = mock({ direct: new Error('offline'), reader: text('Finding sources'), retry: text('No sources found') });
  assert.deepEqual(await resolveStreams('movie', 'cinemaos:278', { fetchImpl }), []);
  assert.equal(calls.length, 3);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.idPrefixes.includes('cinemaos:'));
  assert.ok(manifest.idPrefixes.includes('https://cinemaos.live/'));
  assert.ok(manifest.idPrefixes.includes('https://www.cinemaos.live/'));
});

test('CinemaOS no reintenta cuando se agota el presupuesto compartido', async () => {
  const hang = (_url, init) => new Promise((resolve) => init.signal.addEventListener('abort', () => resolve(text('')), { once: true }));
  const { calls, fetchImpl } = mock({ direct: hang, reader: hang });
  const started = Date.now();
  assert.deepEqual(await resolveStreams('movie', 'cinemaos:278', { fetchImpl, cinemaosTimeoutMs: 1000 }), []);
  assert.equal(calls.length, 2);
  assert.ok(Date.now() - started < 2000);
});
