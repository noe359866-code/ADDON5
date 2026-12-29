// Pruebas de Kimera: claves (deobfuscateKey del dex), contenedor IGCF1/IGCF2,
// master sintético con pistas, reescritura de playlists sin #EXT-X-IGCF*, y la
// resolución de punta a punta con el proxy firmado /media/kimera. Todo con
// fixtures: certifican parseo, descifrado y cableado, no el sitio en vivo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import {
  buildKimeraMaster, decodeKimeraAudio, deobfuscateKimeraKey, encodeKimeraAudio,
  kimeraMasterSource, kimeraProxyUrl, rewriteKimeraPlaylist, serveKimeraHls, unwrapKimeraSegment,
} from '../src/kimera-hls.js';
import { emitKimeraOption, fetchKimeraSeasons, parseKimeraUrl, resolveKimera } from '../src/kimera.js';
import { resolveStreams } from '../src/resolve.js';
import { createApp } from '../src/index.js';
import { once } from 'node:events';

const SECRET = 'test-secret';
const BASE = 'https://addon.example';
const KEY = 'c9f656bc7dc69d2ece34f91b7f23ffbd';
const KEY_T = '77DI45UNJwz5uXSjikzGqQ==';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function obfuscateKey(keyHex, videoId) {
  const mask = createHash('sha256').update(`kmr_sec_stream_v2_${videoId}`, 'utf8').digest();
  const bytes = Buffer.from(keyHex, 'hex');
  const out = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ mask[i % mask.length];
  return out.toString('base64');
}

// Contenedor como unwrap del dex: prefijo PNG opcional, IGCF2, contador BE y
// longitud BE; el payload va cifrado con AES-128-CTR e IV FF×12+contador.
function igcf2(payload, keyHex, counter = 0, { prefix = PNG } = {}) {
  const iv = Buffer.alloc(16, 0);
  if (counter >= 0) iv.fill(0xff, 0, 12);
  iv.writeInt32BE(counter, 12);
  const cipher = createCipheriv('aes-128-ctr', Buffer.from(keyHex, 'hex'), iv);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  const header = Buffer.alloc(18, 0);
  header.write('IGCF2', 0, 'ascii');
  header.writeInt32BE(counter, 6);
  header.writeUInt32BE(encrypted.length, 10);
  return Buffer.concat([prefix, header, encrypted]);
}

function igcf1(payload) {
  const header = Buffer.alloc(18, 0);
  header.write('IGCF1', 0, 'ascii');
  header.writeUInt32BE(payload.length, 10);
  return Buffer.concat([header, payload]);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function text(body, type = 'application/vnd.apple.mpegurl') {
  return new Response(body, { status: 200, headers: { 'content-type': type } });
}

function html(body) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function router(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(url, init);
    if (route instanceof Response) return route;
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  return { calls, fetchImpl };
}

function requestFor(rawUrl, method = 'GET') {
  const url = new URL(rawUrl);
  const parts = url.pathname.split('/');
  return {
    params: { token: parts[3], 0: parts.slice(4).join('/') },
    query: Object.fromEntries(url.searchParams.entries()),
    originalUrl: url.pathname + url.search,
    url: url.pathname + url.search,
    method,
    get() { return ''; },
  };
}

function fakeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = Buffer.from(body); this.headersSent = true; return this; },
    end(body) { if (body) this.body = Buffer.from(body); this.headersSent = true; return this; },
    json(value) { this.body = Buffer.from(JSON.stringify(value)); this.headersSent = true; return this; },
  };
}

async function serve(rawUrl, fetchImpl, method = 'GET') {
  const req = requestFor(rawUrl, method);
  const res = fakeResponse();
  await serveKimeraHls(req, res, { fetchImpl, publicBase: BASE, hlsProxySecret: SECRET });
  return res;
}

/* ------------------------------ claves/pistas ----------------------------- */

test('deobfuscateKimeraKey desofusca la clave del vídeo (vectores del dex)', () => {
  assert.equal(deobfuscateKimeraKey(KEY_T, '12034'), KEY);
  assert.equal(deobfuscateKimeraKey(KEY_T, '15514'), '393d051aa3b0b43630050b034894ee55');
  assert.equal(deobfuscateKimeraKey(obfuscateKey(KEY, '9001'), '9001'), KEY);
  assert.equal(deobfuscateKimeraKey('', '1'), '');
  assert.equal(deobfuscateKimeraKey('!!!', '1'), '');
});

test('encodeKimeraAudio/decodeKimeraAudio: base64url de name⇥lang⇥default⇥url', () => {
  const tracks = [
    { name: 'Español Latino', lang: 'es', default: true, url: 'https://cdn.example/audio/es/index.m3u8' },
    { name: 'Original', lang: 'en', default: false, url: 'https://cdn.example/audio/en/index.m3u8' },
  ];
  const encoded = encodeKimeraAudio(tracks);
  assert.equal(/[+/=]/.test(encoded), false, 'base64 URL_SAFE | NO_PADDING');
  assert.deepEqual(decodeKimeraAudio(encoded), tracks);
  assert.deepEqual(decodeKimeraAudio(''), []);
  // Columna 3 (url) vacía → pista descartada, como el decodeAudio del dex.
  const empty = Buffer.from('A\tes\t1\t\n', 'utf8').toString('base64url');
  assert.deepEqual(decodeKimeraAudio(empty), []);
});

/* --------------------------- contenedor IGCF1/2 --------------------------- */

test('unwrapKimeraSegment: IGCF1 devuelve el payload y IGCF2 descifra con la IV del dex', () => {
  const clear = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.deepEqual(unwrapKimeraSegment(igcf1(clear), ''), clear);
  const wrapped = igcf2(clear, KEY, 3);
  assert.deepEqual(unwrapKimeraSegment(wrapped, KEY), clear);
  // Contador negativo: IV en ceros + contador BE, sin relleno FF.
  const negative = igcf2(clear, KEY, -1);
  assert.equal(unwrapKimeraSegment(negative, KEY).toString('hex'), clear.toString('hex'));
  // Sin prefijo PNG también vale; con JPEG (FF D8) salta sus 2 bytes.
  const bare = igcf2(clear, KEY, 0, { prefix: Buffer.alloc(0) });
  assert.deepEqual(unwrapKimeraSegment(bare, KEY), clear);
  const jpeg = igcf2(clear, KEY, 0, { prefix: Buffer.from([0xff, 0xd8]) });
  assert.deepEqual(unwrapKimeraSegment(jpeg, KEY), clear);
});

test('unwrapKimeraSegment: errores con el mismo mensaje que la app', () => {
  assert.throws(() => unwrapKimeraSegment(Buffer.from('short'), ''), /container truncated/);
  const bad = Buffer.alloc(24, 0);
  bad.write('NOPE1', 0, 'ascii');
  assert.throws(() => unwrapKimeraSegment(bad, ''), /bad magic/);
  const truncated = igcf1(Buffer.alloc(4));
  truncated.writeUInt32BE(99, 10);
  assert.throws(() => unwrapKimeraSegment(truncated, ''), /payload truncated/);
  assert.throws(() => unwrapKimeraSegment(igcf2(Buffer.alloc(8), KEY, 0), ''), /key required/);
  // Clave hex de 32 caracteres; una clave con otra longitud no se acepta.
  assert.throws(() => unwrapKimeraSegment(igcf2(Buffer.alloc(8), KEY, 0), 'zz'), /key required/);
});

/* ------------------------- master y playlists ---------------------------- */

test('buildKimeraMaster replica serveMaster: pistas, DEFAULT=YES en la primera default y AUDIO="aud"', () => {
  const tracks = [
    { name: 'Español', lang: 'es', default: false, url: 'https://cdn.example/audio/es/index.m3u8' },
    { name: 'Subtitulado', lang: '', default: true, url: 'https://cdn.example/audio/sub/index.m3u8' },
  ];
  const master = buildKimeraMaster({
    url: 'https://cdn.example/media/video/15514', audio: tracks, key: KEY,
    publicBase: BASE, opts: { hlsProxySecret: SECRET },
  });
  assert.ok(master);
  const lines = master.trim().split('\n');
  assert.deepEqual(lines.slice(0, 3), ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS']);
  const es = lines.find((line) => line.includes('NAME="Español"'));
  const sub = lines.find((line) => line.includes('NAME="Subtitulado"'));
  assert.match(es, /TYPE=AUDIO,GROUP-ID="aud"/);
  assert.match(es, /LANGUAGE="es"/);
  assert.match(es, /DEFAULT=NO/);
  assert.match(es, /AUTOSELECT=YES/);
  assert.match(es, /URI="https:\/\/addon\.example\/media\/kimera\/[^"]+\/index\.m3u8"/);
  assert.match(sub, /DEFAULT=YES/);
  assert.equal(/LANGUAGE=/.test(sub), false, 'sin lang no se escribe LANGUAGE');
  const variant = lines.find((line) => line.startsWith('#EXT-X-STREAM-INF:'));
  assert.match(variant, /BANDWIDTH=4000000,AUDIO="aud"/);
  assert.match(lines[lines.length - 1], /^https:\/\/addon\.example\/media\/kimera\/.+\/index\.m3u8$/);
  // Sin pistas no lleva AUDIO="aud".
  const solo = buildKimeraMaster({ url: 'https://cdn.example/media/video/1', publicBase: BASE, opts: { hlsProxySecret: SECRET } });
  assert.equal(/AUDIO=/.test(solo), false);
});

test('rewriteKimeraPlaylist descarta IGCF, proxifica MAP y segmentos y respeta el resto', async () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:4',
    '#EXT-X-IGCF-KEY:URI="/api/content/video/15514/key"',
    '#EXT-X-MAP:URI="https://cloudcdn.sbs/media/stream/abc.jpg"',
    '#EXT-X-IGCF-PTS:123',
    '#EXTINF:4.0,',
    '/media/stream/seg1.png',
    '#EXT-X-IGCF-SIZE:99',
    '#EXTINF:4.0,',
    'seg2.jpg',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const session = { key: KEY, headers: { Referer: 'https://kimeraweb.com/' } };
  const rewritten = rewriteKimeraPlaylist(playlist, 'https://cloudcdn.sbs/media/video/15514', session, BASE, { hlsProxySecret: SECRET });
  assert.ok(rewritten);
  assert.equal(/IGCF/.test(rewritten), false);
  const lines = rewritten.split('\n');
  assert.equal(lines[0], '#EXTM3U');
  assert.equal(lines[2], '#EXT-X-TARGETDURATION:4');
  const map = lines.find((line) => line.startsWith('#EXT-X-MAP:'));
  assert.match(map, /URI="https:\/\/addon\.example\/media\/kimera\/.+\/seg\.mp4"/);
  assert.equal(lines.includes('#EXT-X-IGCF-PTS:123'), false);
  assert.equal(lines.includes('#EXT-X-IGCF-SIZE:99'), false);
  const uris = lines.filter((line) => line && !line.startsWith('#'));
  assert.equal(uris.length, 2);
  for (const uri of uris) assert.match(uri, /^https:\/\/addon\.example\/media\/kimera\/[^/]+\/seg\.mp4$/);
  // Cualquier URI que no sea pública (p. ej. javascript:) invalida la playlist.
  assert.equal(rewriteKimeraPlaylist('#EXTM3U\n#EXTINF:4,\njavascript:alert(1)\n', 'https://cdn.example/list.m3u8', session, BASE, { hlsProxySecret: SECRET }), null);
});

/* ------------------------- resolución end-to-end -------------------------- */

const OPTION = {
  active: true, failed: false, ready: true, type: 'hls_storage', name: 'Servidor principal', order: 1,
  video_id: 15514, url: 'https://cloudcdn.sbs/media/video/15514',
  audio_tracks: [
    { display_name: 'Español Latino', id: 1, is_default: true, language_code: 'es', playlist_url: 'https://cloudcdn.sbs/media/stream/audio/es/index.m3u8', track_identifier: 'es' },
    { display_name: 'Original', id: 2, is_default: false, language_code: 'en', playlist_url: 'https://cloudcdn.sbs/media/stream/audio/en/index.m3u8', track_identifier: 'en' },
  ],
  subtitles: [{ display_name: 'Español', id: 1, is_default: true, language_code: 'es', url: 'https://cloudcdn.sbs/subs/es.vtt' }],
};

const WATCH_HTML = `<html><body><script id="content-data" type="application/json">${JSON.stringify({
  title: { id: 9001, name: 'Pelicula Prueba', slug: 'pelicula-prueba-9001', type: 'movie' },
  item: { kind: 'movie', name: 'Pelicula Prueba', playback_categories: [{ id: 1, name: 'Latino', order: 1, playback_options: [OPTION, { ...OPTION, active: false }] }] },
})}</script></body></html>`;

const MOVIE_HTML = `<html><head><script data-element="title-data" type="application/json">${JSON.stringify({
  id: 9001, name: 'Pelicula Prueba', type: 'movie', release_date: '2024-01-01',
})}</script></head><body></body></html>`;

const CATALOG_HTML = `<html><body><script id="catalog-initial-data" type="application/json">${JSON.stringify({
  items: [
    { id: 8000, type: 'serie', name: 'Otra Cosa', title_url: '/series/otra-cosa-8000' },
    { id: 9001, type: 'movie', name: 'Harry Potter', title_url: '/movies/harry-potter-9001' },
  ],
})}</script></body></html>`;

function kimeraRoutes(extra = {}) {
  const clear = Buffer.from('000000186674797069736f6d00000100', 'hex');
  const segment = igcf2(clear, KEY, 7);
  return router({
    'kimeraweb.com/catalog': () => html(CATALOG_HTML),
    'kimeraweb.com/movies/pelicula-prueba-9001': () => html(MOVIE_HTML),
    'kimeraweb.com/movies/pelicula-prueba-9001/watch': () => html(WATCH_HTML),
    'kimeraweb.com/movies/harry-potter-9001': () => html(MOVIE_HTML),
    'kimeraweb.com/movies/harry-potter-9001/watch': () => html(WATCH_HTML),
    'kimeraweb.com/api/content/video/15514/key': () => json({ s: true, t: obfuscateKey(KEY, '15514') }),
    'cloudcdn.sbs/media/video/15514': () => text([
      '#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:4',
      '#EXT-X-IGCF-KEY:URI="/api/content/video/15514/key"',
      '#EXT-X-MAP:URI="/media/stream/init.jpg"',
      '#EXTINF:4.0,', '/media/stream/seg1.png', '#EXT-X-ENDLIST',
    ].join('\n')),
    'cloudcdn.sbs/media/stream/audio/es/index.m3u8': () => text('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n/audio/es/seg1.png\n#EXT-X-ENDLIST\n'),
    'cloudcdn.sbs/media/stream/audio/en/index.m3u8': () => text('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n/audio/en/seg1.png\n#EXT-X-ENDLIST\n'),
    'cloudcdn.sbs/media/stream/init.jpg': () => new Response(segment, { headers: { 'content-type': 'image/jpeg' } }),
    'cloudcdn.sbs/media/stream/seg1.png': () => new Response(segment, { headers: { 'content-type': 'image/jpeg' } }),
    'cloudcdn.sbs/audio/es/seg1.png': () => new Response(segment, { headers: { 'content-type': 'image/png' } }),
    'cloudcdn.sbs/audio/en/seg1.png': () => new Response(segment, { headers: { 'content-type': 'image/png' } }),
    'cloudcdn.sbs/subs/es.vtt': () => text('WEBVTT\n\n00:00.000 --> 00:01.000\nHola\n', 'text/vtt'),
    ...extra,
  });
}

test('parseKimeraUrl entiende fichas, watch y series', () => {
  const movie = parseKimeraUrl('https://kimeraweb.com/movies/pelicula-prueba-9001');
  assert.equal(movie.id, '9001');
  assert.equal(movie.kind, 'movie');
  assert.equal(movie.slug, 'pelicula-prueba');
  const series = parseKimeraUrl('https://kimeraweb.com/series/harry-potter-1913/watch/12034/season-1/episode-2');
  assert.equal(series.id, '1913');
  assert.equal(series.kind, 'series');
  assert.equal(series.watchId, '12034');
  assert.equal(series.season, 1);
  assert.equal(series.episode, 2);
  const loose = parseKimeraUrl('kimeraweb.com/watch/999/season-2/episode-3');
  assert.equal(loose.watchId, '999');
  assert.equal(loose.kind, 'series');
  assert.equal(parseKimeraUrl('https://example.com/movies/x-1'), null);
  assert.equal(parseKimeraUrl('https://kimeraweb.com/movies/sin-id'), null);
});

test('el slug de Kimera se lee sin cortar sílabas (harry-potter-1913 → «harry potter»)', async () => {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname === '/catalog') {
      return html(`<html><body><script id="catalog-initial-data" type="application/json">${JSON.stringify({
        items: [{ id: 1913, type: 'serie', name: 'Harry Potter', title_url: '/series/harry-potter-1913' }],
      })}</script></body></html>`);
    }
    if (url.pathname === '/api/titles/1913/content') {
      return json({ has_next: false, next_page: null, seasons: [{
        id: 795, name: 'Temporada', number: 1, short_tag: 'T1', pagination: { has_next: false, next_page: null },
        items: [{ id: 12034, name: 'Ep 1', number: 1, season_tag: 'T1', url: '/series/harry-potter-1913/watch/12034/season-1/episode-1' }],
      }] });
    }
    if (url.pathname === '/series/harry-potter-1913/watch/12034/season-1/episode-1') {
      return html(WATCH_HTML);
    }
    return json({ ok: false }, 404);
  };
  // Slug sin id final: se busca por el título completo («harry potter»).
  const byName = await resolveKimera('series', 'kimera:harry-potter:1:1', {
    fetchImpl, publicBase: BASE, hlsProxySecret: SECRET, kimeraTimeoutMs: 3000,
  });
  assert.equal(byName.length, 1);
  assert.ok(calls.some((url) => url.pathname === '/catalog' && url.searchParams.get('q') === 'harry potter'));
  assert.ok(calls.some((url) => url.pathname === '/api/titles/1913/content'));
  // Slug con id final (`-1913`): va al catálogo por id.
  calls.length = 0;
  const byId = await resolveKimera('series', 'kimera:harry-potter-1913:1:1', {
    fetchImpl, publicBase: BASE, hlsProxySecret: SECRET, kimeraTimeoutMs: 3000,
  });
  assert.equal(byId.length, 1);
  assert.ok(calls.some((url) => url.pathname === '/catalog' && url.searchParams.get('q') === '1913'));
});

test('emitKimeraOption exige active, ready y failed!==true', () => {
  assert.equal(emitKimeraOption({ active: true, ready: true, failed: false }), true);
  assert.equal(emitKimeraOption({ active: true, ready: true }), true);
  assert.equal(emitKimeraOption({ active: true, ready: true, failed: true }), false);
  assert.equal(emitKimeraOption({ active: false, ready: true }), false);
  assert.equal(emitKimeraOption({ active: true, ready: false }), false);
  assert.equal(emitKimeraOption(null), false);
});

test('fetchKimeraSeasons pagina por temporada y numera con number o short_tag', async () => {
  const { fetchImpl } = router({
    'kimeraweb.com/api/titles/1913/content': (url) => {
      const page = url.searchParams.get('page');
      if (!url.searchParams.get('season_id')) {
        return json({
          has_next: false, next_page: null,
          seasons: [{
            id: 795, name: 'Temporada', number: 1, short_tag: 'T1',
            pagination: { has_next: true, next_page: 2, page: 1, per_page: 1, total: 2 },
            items: [{ id: 12034, name: 'Ep 1', number: 1, season_tag: 'T1', url: '/series/harry-potter-1913/watch/12034/season-1/episode-1' }],
          }],
        });
      }
      return json({
        has_next: false, next_page: null,
        seasons: [{
          id: 795, name: 'Temporada', number: 1, short_tag: 'T1', pagination: { has_next: false, next_page: null },
          items: [{ id: 12035, name: 'Ep 2', number: 2, season_tag: 'T1', url: '/series/harry-potter-1913/watch/12035/season-1/episode-2' }],
        }],
      });
    },
  });
  const seasons = await fetchKimeraSeasons('1913', { fetchImpl, kimeraTimeoutMs: 2000 });
  assert.equal(seasons.length, 1);
  assert.equal(seasons[0].season, 1);
  assert.deepEqual(seasons[0].items.map((item) => item.id), [12034, 12035]);
});

test('resolveKimera: hls_storage con dos pistas da un master por el proxy firmado', async () => {
  const { fetchImpl, calls } = kimeraRoutes();
  const streams = await resolveKimera('movie', 'https://kimeraweb.com/movies/pelicula-prueba-9001', {
    fetchImpl, publicBase: BASE, hlsProxySecret: SECRET, kimeraTimeoutMs: 3000,
  });
  assert.equal(streams.length, 1);
  const [stream] = streams;
  assert.match(stream.url, /^https:\/\/addon\.example\/media\/kimera\/.+\/master\.m3u8$/);
  assert.equal(stream.behaviorHints.format, 'HLS');
  assert.equal(stream.behaviorHints.notWebReady, false);
  assert.equal(stream.behaviorHints.proxyHeaders, undefined);
  assert.match(stream.title, /Servidor principal/);
  assert.equal(stream.name, 'Kimera · Servidor principal · HLS');
  // Dos idiomas distintos → no se declara audioLanguage.
  assert.equal(stream.audioLanguage, undefined);
  assert.equal(stream.subtitles[0].url, 'https://cloudcdn.sbs/subs/es.vtt');
  // Se pidió la clave del vídeo 15514 y no se tocó la playlist durante la resolución.
  assert.ok(calls.some((call) => call.url.pathname === '/api/content/video/15514/key'));
  assert.equal(calls.some((call) => call.url.pathname === '/media/video/15514'), false);
});

test('resolveKimera: una sola pista usa su nombre, su idioma y no hace falta clave si falla', async () => {
  const single = {
    ...OPTION,
    audio_tracks: [{ display_name: 'Español Latino', id: 1, is_default: true, language_code: 'es', playlist_url: 'https://cloudcdn.sbs/media/stream/audio/es/index.m3u8' }],
  };
  const watch = `<html><body><script id="content-data" type="application/json">${JSON.stringify({
    title: { id: 9001, name: 'Pelicula Prueba', slug: 'pelicula-prueba-9001', type: 'movie' },
    item: { kind: 'movie', playback_categories: [{ id: 1, name: 'Latino', playback_options: [single] }] },
  })}</script></body></html>`;
  const { fetchImpl } = kimeraRoutes({ 'kimeraweb.com/movies/pelicula-prueba-9001/watch': () => html(watch) });
  const streams = await resolveKimera('movie', 'https://kimeraweb.com/movies/pelicula-prueba-9001', {
    fetchImpl, publicBase: BASE, hlsProxySecret: SECRET, kimeraTimeoutMs: 3000,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, 'Kimera · Español Latino · HLS');
  assert.equal(streams[0].audioLanguage, 'es');
});

test('resolveKimera sin publicBase no entrega hls_storage (segmentos cifrados)', async () => {
  const { fetchImpl } = kimeraRoutes();
  const streams = await resolveKimera('movie', 'https://kimeraweb.com/movies/pelicula-prueba-9001', {
    fetchImpl, kimeraTimeoutMs: 3000,
  });
  assert.deepEqual(streams, []);
});

test('resolveStreams integra kimera: busca en el catálogo por slug y entrega el master proxy', async () => {
  const { fetchImpl, calls } = kimeraRoutes();
  const streams = await resolveStreams('movie', 'kimera:harry-potter', {
    providers: ['kimera'], fetchImpl, publicBase: BASE, hlsProxySecret: SECRET, validateMs: 0,
  });
  const kimera = streams.filter((stream) => String(stream.name).includes('Kimera'));
  assert.equal(kimera.length, 1);
  assert.match(kimera[0].url, /^https:\/\/addon\.example\/media\/kimera\/.+\/master\.m3u8$/);
  assert.ok(calls.some((call) => call.url.pathname === '/catalog' && call.url.searchParams.get('q') === 'harry potter'));
  // `kimera:<id>` va directo al catálogo por id y casa el tipo.
  calls.length = 0;
  const byId = await resolveKimera('movie', 'kimera:9001', { fetchImpl, publicBase: BASE, hlsProxySecret: SECRET, kimeraTimeoutMs: 3000 });
  assert.equal(byId.length, 1);
  assert.ok(calls.some((call) => call.url.pathname === '/catalog' && call.url.searchParams.get('q') === '9001'));
});

test('el proxy /media/kimera sirve master, playlist reescrita y segmento descifrado', async () => {
  const { fetchImpl } = kimeraRoutes();
  const tracks = OPTION.audio_tracks.map((track) => ({
    name: track.display_name, lang: track.language_code, default: track.is_default, url: track.playlist_url,
  }));
  const prepared = kimeraMasterSource({
    url: 'https://cloudcdn.sbs/media/video/15514', key: KEY, audio: tracks,
    headers: { Referer: 'https://kimeraweb.com/' }, publicBase: BASE, hlsProxySecret: SECRET,
  });
  assert.ok(prepared);
  assert.equal(prepared.proxied, true);
  assert.equal(prepared.tracks.length, 2);
  const masterRes = await serve(prepared.url, fetchImpl);
  assert.equal(masterRes.statusCode, 200);
  assert.match(masterRes.headers['content-type'], /mpegurl/);
  const master = masterRes.body.toString('utf8');
  assert.match(master, /NAME="Español Latino"[^\n]*LANGUAGE="es"[^\n]*DEFAULT=YES/);
  // La URI de cada EXT-X-MEDIA apunta a la playlist de SU pista de audio.
  const audioUri = master.split('\n').find((line) => line.includes('NAME="Español Latino"')).match(/URI="([^"]+)"/)[1];
  const audioRes = await serve(audioUri, fetchImpl);
  assert.equal(audioRes.statusCode, 200);
  assert.match(audioRes.body.toString('utf8'), /^https:\/\/addon\.example\/media\/kimera\/.+\/seg\.mp4$/m);
  const indexUrl = master.trim().split('\n').find((line) => line.startsWith('https://') && line.includes('/index.m3u8'));
  const indexRes = await serve(indexUrl, fetchImpl);
  assert.equal(indexRes.statusCode, 200);
  const index = indexRes.body.toString('utf8');
  assert.equal(/IGCF/.test(index), false);
  assert.match(index, /#EXT-X-MAP:URI="https:\/\/addon\.example\/media\/kimera\/.+\/seg\.mp4"/);
  const segUrl = index.split('\n').find((line) => line && !line.startsWith('#') && line.includes('/seg.mp4'));
  const segRes = await serve(segUrl, fetchImpl);
  assert.equal(segRes.statusCode, 200);
  assert.equal(segRes.headers['content-type'], 'video/mp4');
  assert.equal(segRes.body.subarray(4, 8).toString('ascii'), 'ftyp');
  // HEAD del master no pide red y responde con el tipo de playlist.
  const headRes = await serve(prepared.url, fetchImpl, 'HEAD');
  assert.equal(headRes.statusCode, 200);
  assert.match(headRes.headers['content-type'], /mpegurl/);
});

test('el proxy rechaza tokens manipulados y respuestas no audiovisuales', async () => {
  const { fetchImpl } = kimeraRoutes({
    'cloudcdn.sbs/media/stream/seg1.png': () => new Response('<html>error</html>', { headers: { 'content-type': 'text/html' } }),
  });
  const tampered = `${'x'.repeat(40)}.nope`;
  const bad = await serve(`${BASE}/media/kimera/${tampered}/seg.mp4`, fetchImpl);
  assert.equal(bad.statusCode, 400);
  // Segmento que no es IGCF pero sí un HTML: se descarta (415).
  const htmlUrl = kimeraProxyUrl('https://cloudcdn.sbs/media/stream/seg1.png', { kind: 'seg' }, BASE, { hlsProxySecret: SECRET });
  const res = await serve(htmlUrl, fetchImpl);
  assert.equal(res.statusCode, 415);
  // Un segmento IGCF corrupto con clave → 502 con el motivo de la app.
  const corrupt = Buffer.concat([PNG, Buffer.alloc(18, 0)]);
  corrupt.write('IGCF2', 4, 'ascii');
  corrupt.writeUInt32BE(50, 14);
  const { fetchImpl: broken } = router({
    'cdn.example/bad.png': () => new Response(corrupt, { headers: { 'content-type': 'image/png' } }),
  });
  const badUrl = kimeraProxyUrl('https://cdn.example/bad.png', { key: KEY, kind: 'seg' }, BASE, { hlsProxySecret: SECRET });
  const err = await serve(badUrl, broken);
  assert.equal(err.statusCode, 502);
  assert.match(err.body.toString('utf8'), /Kimera segment error: payload truncated/);
});

test('createApp sirve /media/kimera por HTTP: master, playlist y segmento en claro', async () => {
  const { fetchImpl } = kimeraRoutes();
  const app = createApp({
    providers: ['kimera'], fetchImpl, debugToken: 'test-secret', cache: false,
    resolve: (type, id, opts) => resolveStreams(type, id, { ...opts, validateMs: 0 }),
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const resolved = await (await fetch(`${base}/stream/movie/${encodeURIComponent('kimera:harry-potter')}.json`)).json();
    const stream = resolved.streams.find((entry) => String(entry.name).includes('Kimera'));
    assert.ok(stream, 'el stream de Kimera debe salir en /stream');
    assert.match(stream.url, new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/media/kimera/`));
    assert.equal(stream.behaviorHints.notWebReady, false);
    const masterResponse = await fetch(stream.url);
    assert.equal(masterResponse.status, 200);
    assert.match(masterResponse.headers.get('content-type'), /mpegurl/);
    const master = await masterResponse.text();
    assert.match(master, /#EXT-X-VERSION:7/);
    assert.match(master, /NAME="Español Latino"[^\n]*DEFAULT=YES/);
    const indexUrl = new URL(master.trim().split('\n').find((line) => line.startsWith('http')), stream.url).href;
    const indexResponse = await fetch(indexUrl);
    assert.equal(indexResponse.status, 200);
    const index = await indexResponse.text();
    assert.equal(/IGCF/.test(index), false);
    const segLine = index.split('\n').find((line) => line && !line.startsWith('#') && line.includes('/seg.mp4'));
    const segResponse = await fetch(new URL(segLine, indexUrl));
    assert.equal(segResponse.status, 200);
    assert.equal(segResponse.headers.get('content-type'), 'video/mp4');
    const bytes = Buffer.from(await segResponse.arrayBuffer());
    assert.equal(bytes.subarray(4, 8).toString('ascii'), 'ftyp');
    // Token manipulado → 400 en JSON.
    const bad = await fetch(`${base}/media/kimera/notatoken/seg.mp4`);
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /invalid Kimera HLS token/);
  } finally {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    await closed;
  }
});
