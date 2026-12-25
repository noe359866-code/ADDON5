// Extractores directos de CineSrc (server action de Next.js), Zoryva
// (/api/extract) y Unlimplay (/f.php?_hlsextract=1). Fixtures locales:
// certifican el protocolo y el mapeo a streams, no la disponibilidad real.
// Sin directo nunca se entrega el embed externo (prohibido).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';
import { resolveCineSrc } from '../src/cinesrc.js';
import { resolveUnlimplay, extractUlpToken, extractFinalizePlayerUrls } from '../src/unlimplay.js';
import { resolveZoryva, parseZoryvaExtract } from '../src/zoryva.js';
import { resolveMoanaTV, parseMoanaUrl } from '../src/moanatv.js';
import { resolveChillflix, parseChillflixUrl, isAdvertisePayload } from '../src/chillflix.js';
import { resolveKissbae, parseKissbaeUrl } from '../src/kissbae.js';
import { resolveBingeBox, parseBingeboxUrl } from '../src/bingebox.js';
import { resolveZxcStream, parseZxcUrl, extractPlayerMeta, resolutionLabel, ZXC_FIELDS, _resetZxcCache } from '../src/zxcstream.js';
import { resolveBikiniflix } from '../src/bikiniflix.js';
import { resolveMovieNerds } from '../src/movienerds.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function textResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi)$/i;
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
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return json(route);
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  return { calls, fetchImpl };
}

// ——— CineSrc: firma → blob de telemetría → acción → respuesta cifrada ———

const CS_KEY = Buffer.from('JWmlRlgGKC3MLQihZMqx/hW276z1FolQ8QRePYWhn/E=', 'base64');

function cinesrcEncrypted(payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', CS_KEY, iv);
  const ct = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `0:"1.${iv.toString('base64')}.${ct.toString('base64')}"`;
}

test('CineSrc directo: la acción responde con URLs directas descifradas', async () => {
  const actionId = 'f'.repeat(40);
  const { fetchImpl, calls } = mock({
    'cinesrc.st/api/signature': { token: 'tok_0123456789abcdef' },
    'cinesrc.st/embed/movie/278': (url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Next-Action'], actionId);
      const payload = JSON.parse(init.body);
      assert.equal(payload[0], '278');
      assert.equal(payload[1], 'movie');
      assert.equal(payload[5], 'nebula');
      assert.match(payload[4], /^v1\.1~/);
      return textResponse(cinesrcEncrypted({
        url: [
          { url: 'https://cdn.cs.example/nebulamovie/master.m3u8', type: 'hls', quality: '1080p' },
          { url: 'https://cdn.cs.example/nebulamovie/movie.mp4', type: 'mp4', quality: '720p' },
        ],
      }));
    },
  });

  const streams = await resolveCineSrc('movie', 'cinesrc:278', {
    fetchImpl, cineSrcActionIds: [actionId], cineSrcServers: ['nebula'],
  });
  assert.equal(streams.length, 2);
  assert.ok(streams.every((s) => !s.externalUrl));
  const byUrl = Object.fromEntries(streams.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.cs.example/nebulamovie/master.m3u8'].name, 'CineSrc · HLS · 1080p');
  assert.equal(byUrl['https://cdn.cs.example/nebulamovie/movie.mp4'].url.includes('movie.mp4'), true);
  assert.ok(calls.some(({ url }) => url.pathname === '/api/signature'));
});

test('CineSrc sin firma no entrega nada (nunca el embed)', async () => {
  const { fetchImpl } = mock({ 'cinesrc.st/api/signature': new Error('red') });
  assert.deepEqual(await resolveCineSrc('movie', 'tmdb:278', { fetchImpl }), []);
  assert.deepEqual(await resolveCineSrc('series', 'cinesrc:1399:1:2', { fetchImpl }), []);
});

test('CineSrc directo pasa por el resolver con corte de proveedor', async () => {
  const actionId = 'e'.repeat(40);
  const { fetchImpl } = mock({
    'cinesrc.st/api/signature': { token: 'tok_0123456789abcdef' },
    'cinesrc.st/embed/movie/278': () => textResponse(cinesrcEncrypted({
      url: [{ url: 'https://cdn.cs.example/a.mp4', type: 'mp4' }],
    })),
  });
  const streams = await resolveStreams('movie', 'tmdb:278', {
    providers: ['cinesrc'], fetchImpl, validateMs: 0,
    cineSrcActionIds: [actionId], cineSrcServers: ['nebula'],
  });
  assert.ok(streams.some((s) => s.url === 'https://cdn.cs.example/a.mp4' && !s.externalUrl));
});

// ——— Zoryva: GET /api/extract con videos/servers y headers ———

test('Zoryva directo: /api/extract entrega MKV y HLS; el servidor muerto se salta', async () => {
  const seen = [];
  const { fetchImpl } = mock({
    'zoryva.me/api/extract': (url) => {
      seen.push(Object.fromEntries(url.searchParams));
      return json({
        result: {
          headers: { Referer: 'https://zoryva.me/' },
          videos: [
            { url: 'https://cdn.zv.example/film/movie.mkv', type: 'mkv', quality: '1080p' },
          ],
          servers: [
            { name: 'Muerto', status: 'error', url: 'https://cdn.zv.example/dead.mp4' },
            {
              name: 'Vivo', provider: 'Vivo',
              video: { url: 'https://cdn.zv.example/film/master.m3u8', type: 'hls', quality: 'auto' },
            },
          ],
          subtitles: [{ file: 'https://subs.zv.example/es.vtt', label: 'Español' }],
        },
      });
    },
  });

  const streams = await resolveZoryva('movie', 'zoryva:278', { fetchImpl });
  assert.equal(seen[0].mediaType, 'movie');
  assert.equal(seen[0].externalId, '278');
  assert.equal(streams.length, 2);
  assert.ok(streams.every((s) => !s.externalUrl));
  const byUrl = Object.fromEntries(streams.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.zv.example/film/movie.mkv'].name, 'Zoryva · MKV · 1080p');
  assert.ok(byUrl['https://cdn.zv.example/film/master.m3u8']);
  assert.equal(byUrl['https://cdn.zv.example/dead.mp4'], undefined);
  assert.equal(streams[0].subtitles?.[0]?.url, 'https://subs.zv.example/es.vtt');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://zoryva.me/');
});

test('parseZoryvaExtract tolera la raíz sin result y extensiones ausentes', () => {
  const { entries } = parseZoryvaExtract({
    videos: [{ url: 'https://w.example/stream/abc', type: 'mp4', quality: '720p' }],
  }, 'https://zoryva.me');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url.href, 'https://w.example/stream/abc');
});

test('Zoryva sin respuesta del API no entrega nada', async () => {
  const { fetchImpl } = mock({ 'zoryva.me/api/extract': new Error('red') });
  assert.deepEqual(await resolveZoryva('series', 'zoryva:1399:1:2', { fetchImpl }), []);
});

// ——— Unlimplay: token del embed → proveedores → /f.php?_hlsextract=1 ———

const ULP_HTML = '<html><script>const ULP_SESSION_TOKEN = "tok_ulplaysession0123456789abcdef";'
  + 'finalizePlayer({ latino: { voe: "https://voe.example/e/abc123", filemoon: "https://filemoon.example/e/xyz789" } });'
  + '</script></html>';

test('Unlimplay: extrae el token y los proveedores del embed', () => {
  assert.equal(extractUlpToken(ULP_HTML), 'tok_ulplaysession0123456789abcdef');
  const urls = extractFinalizePlayerUrls(ULP_HTML);
  assert.deepEqual(urls, ['https://voe.example/e/abc123', 'https://filemoon.example/e/xyz789']);
});

test('Unlimplay directo: /f.php?_hlsextract=1 devuelve el HLS con el token', async () => {
  const extracts = [];
  const { fetchImpl } = mock({
    'unlimplay.com/f/embed/movie/tt0137523': () => textResponse(ULP_HTML),
    'unlimplay.com/f.php': (url, init) => {
      extracts.push({ token: init.headers['X-ULP-Token'], body: JSON.parse(init.body) });
      return json({ streams: ['https://cdn.ulp.example/movie/master.m3u8', 'https://cdn.ulp.example/movie/film.mp4'] });
    },
  });

  const streams = await resolveUnlimplay('movie', 'tt0137523', { fetchImpl });
  assert.equal(streams.length, 2);
  assert.ok(streams.every((s) => !s.externalUrl));
  assert.ok(extracts.length >= 1);
  assert.equal(extracts[0].token, 'tok_ulplaysession0123456789abcdef');
  assert.match(extracts[0].body.url, /voe\.example|filemoon\.example/);
  const byUrl = Object.fromEntries(streams.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.ulp.example/movie/master.m3u8'].name, 'Unlimplay · HLS');
  assert.equal(byUrl['https://cdn.ulp.example/movie/film.mp4'].name, 'Unlimplay · MP4');
});

test('Unlimplay: embed sin token no entrega nada (ni el embed externo)', async () => {
  const { fetchImpl } = mock({
    'unlimplay.com/f/embed/movie/tt0137523': () => textResponse('<html>sin reproductor</html>'),
  });
  assert.deepEqual(await resolveUnlimplay('movie', 'tt0137523', { fetchImpl }), []);
});


// ——— MoanaTV: lista de tokens → fuentes por servidor (+ Levi/Rivestream) ———

function moanaFetch() {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.pathname === '/api/v/l') {
      return json({ servers: { fDpLwL: 'tok-mikasa', tK4wQe: 'tok-armin' } });
    }
    if (url.pathname === '/api/v/tok-mikasa') {
      return json({
        sources: [
          { url: 'https://cdn.moana.example/mikasa/master.m3u8', quality: '1080p', type: 'hls' },
          { url: 'https://moanatv.live/watch-on-moanatv.mp4', quality: '720p', type: 'mp4' }, // señuelo: fuera
        ],
        subtitles: [{ url: 'https://subs.moana.example/en.vtt', language: 'English' }],
      });
    }
    if (url.pathname === '/api/v/tok-armin') {
      return json({ sources: [{ url: 'https://kaembed.net/embed-ab12cd.html', type: 'hls', quality: '720p' }], subtitles: [] });
    }
    if (url.pathname === '/embed-ab12cd.html') {
      return textResponse('<script>var cfg="https:\\/\\/cdn.moana.example\\/armin\\/pl.m3u8?tok=9\\u0026x=1";</script>');
    }
    if (url.pathname === '/api/provider') {
      return json({
        data: {
          sources: [
            { url: 'https://cdn.moana.example/levi/en.mp4', format: 'mp4', quality: '720p | English' },
            { url: 'https://cdn.moana.example/levi/hi.mp4', format: 'mp4', quality: '720p | Hindi' },
            { url: 'https://cdn.moana.example/levi/hi480.mp4', format: 'mp4', quality: '480p | Hindi' },
          ],
          captions: [],
        },
      });
    }
    if (/\.m3u8$/i.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  return { calls, fetchImpl };
}

test('MoanaTV directo: tokens por servidor, señuelo filtrado, Armin y Levi con idiomas', async () => {
  const { fetchImpl } = moanaFetch();
  const out = await resolveMoanaTV('movie', 'moanatv:278', { fetchImpl });
  assert.ok(out.length >= 3, `salidas: ${out.length}`);
  assert.ok(out.some((s) => s.name.includes('Mikasa') && s.url.endsWith('/mikasa/master.m3u8')));
  assert.ok(!out.some((s) => s.url.includes('watch-on-moanatv')), 'el señuelo nunca se entrega');
  assert.ok(out.some((s) => s.name.includes('Armin') && s.url.includes('/armin/pl.m3u8?tok=9&x=1')), 'Armin: firmada escapada en JSON se extrae y se limpia');
  const hindi = out.filter((s) => s.audioLanguage === 'hi');
  assert.equal(hindi.length, 1, 'un solo Hindi (el mejor)');
  assert.ok(hindi[0].url.endsWith('/levi/hi.mp4'));
  assert.ok(out.every((s) => !s.externalUrl));
});

test('MoanaTV manda temporada/episodio a la lista y a Rivestream', async () => {
  const { calls, fetchImpl } = moanaFetch();
  await resolveMoanaTV('series', 'moanatv:tv:1396:2:3', { fetchImpl });
  const list = calls.find((c) => c.url.pathname === '/api/v/l');
  assert.equal(list.url.searchParams.get('t'), 'tv');
  assert.equal(list.url.searchParams.get('se'), '2');
  assert.equal(list.url.searchParams.get('ep'), '3');
  const rive = calls.find((c) => c.url.pathname === '/api/provider');
  assert.equal(rive.url.searchParams.get('season'), '2');
  assert.equal(rive.url.searchParams.get('episode'), '3');
  assert.deepEqual(parseMoanaUrl('https://moanatv.live/movie/278-x'), { tmdbId: '278' });
});

test('MoanaTV sin fuentes reales devuelve [] (nunca el embed ni el señuelo)', async () => {
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/v/l') return json({ servers: { fDpLwL: 'tok-x' } });
    if (url.pathname === '/api/v/tok-x') {
      return json({ sources: [{ url: 'https://moanatv.live/watch-on-moanatv.mp4', type: 'mp4' }], subtitles: [] });
    }
    return json({ data: { sources: [] } });
  };
  assert.deepEqual(await resolveMoanaTV('movie', 'tmdb:278', { fetchImpl }), []);
});

// ——— Chillflix: sesión del embed → stream-cache / cinepro (sin «advertise») ———

function advertiseToken() {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'none' })}.${b64({ scope: 'advertise', content: 'movie:278' })}.sig`;
}

test('Chillflix descarta la respuesta «advertise» y usa cinepro', async () => {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.pathname.startsWith('/embed/')) {
      return new Response('<html>player</html>', {
        headers: { 'content-type': 'text/html', 'set-cookie': 'cf_session=abc; Path=/; HttpOnly' },
      });
    }
    if (url.pathname === '/api/stream-cache') {
      return json({
        sources: [
          { url: 'https://www.chillflix.pw/stream/v1/cf/720/source.mp4', type: 'mp4', quality: '720p' },
          { url: 'https://www.chillflix.pw/stream/v1/cf/720/playlist.m3u8', type: 'hls', quality: '1080p' },
        ],
        subtitles: [],
        playbackToken: advertiseToken(),
      });
    }
    if (url.pathname === '/api/cinepro/sources') {
      assert.equal(url.searchParams.get('provider'), 'novahd');
      assert.match(init.headers.Cookie || '', /cf_session=abc/);
      return json({
        sources: [{
          url: 'https://cdn.chill.example/novahd/movie/master.m3u8',
          type: 'hls', quality: '1080p', provider: { name: 'NovaHD' },
          clientPlaybackHeaders: { Origin: 'https://cdn.chill.example' },
        }],
        subtitles: [{ file: 'https://subs.chill.example/es.vtt', language: 'Español' }],
      });
    }
    return json({ ok: false });
  };
  const out = await resolveChillflix('movie', 'chillflix:278', { fetchImpl });
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://cdn.chill.example/novahd/movie/master.m3u8');
  assert.match(out[0].name, /HLS/);
  assert.equal(out[0].behaviorHints.proxyHeaders.request.Origin, 'https://cdn.chill.example');
  assert.equal(out[0].subtitles?.[0]?.url, 'https://subs.chill.example/es.vtt');
  assert.ok(out.every((s) => !s.externalUrl));
});

test('Chillflix: si todo es «advertise» no entrega nada', async () => {
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/embed/')) return textResponse('<html></html>');
    return json({
      sources: [{ url: 'https://www.chillflix.pw/stream/v1/cf/720/source.mp4', type: 'mp4' }],
      playbackToken: advertiseToken(),
    });
  };
  assert.deepEqual(await resolveChillflix('movie', 'tmdb:278', { fetchImpl }), []);
  assert.equal(isAdvertisePayload({ playbackToken: advertiseToken() }), true);
  const normal = `${Buffer.from('{"a":1}').toString('base64url')}.${Buffer.from('{"scope":"stream"}').toString('base64url')}.x`;
  assert.equal(isAdvertisePayload({ playbackToken: normal }), false);
  assert.deepEqual(parseChillflixUrl('https://www.chillflix.pw/embed/tv/1396/2/3'),
    { tmdbId: '1396', kind: 'series', season: 2, episode: 3 });
});

test('MoanaTV y Chillflix responden por la vía del resolver (registrados)', async () => {
  const { fetchImpl: moanaImpl } = moanaFetch();
  const viaMoana = await resolveStreams('movie', 'moanatv:278', { providers: ['moanatv'], fetchImpl: moanaImpl });
  assert.ok(viaMoana.length, 'MoanaTV registrado en el resolver');
  assert.ok(viaMoana.every((s) => s.url && !s.externalUrl));

  const chillImpl = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/embed/')) return textResponse('<html></html>');
    if (url.pathname === '/api/stream-cache') {
      return json({
        sources: [{ url: 'https://cdn.chill.example/m/master.m3u8', type: 'hls', quality: '720p', provider: { name: 'Cache' } }],
        subtitles: [],
      });
    }
    if (/\.m3u8$/i.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  const viaChill = await resolveStreams('movie', 'chillflix:278', { providers: ['chillflix'], fetchImpl: chillImpl });
  assert.ok(viaChill.length, 'Chillflix registrado en el resolver');
});


// ——— KissBae: VidBolt directo por TMDB y servidores de la página watch ———

const KB_MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=subs,NAME=English,LANGUAGE=en,URI="subs/en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=100\nv.mp4';

function vidlyEncrypt(text) {
  const data = Buffer.from(text, 'utf8');
  const nonce = randomBytes(12);
  const key = Buffer.from('vY7#qL2!mZ9@wK4$', 'utf8');
  const state = new Array(4);
  for (let n = 0; n < 4; n += 1) {
    let s = (0x811c9dc5 ^ Math.imul(0x9e3779b9, n)) >>> 0;
    for (const b of key) s = Math.imul((s ^ b) >>> 0, 0x1000193) >>> 0;
    for (const b of nonce) s = Math.imul((s ^ b) >>> 0, 0x1000193) >>> 0;
    state[n] = s;
  }
  let stream = 0;
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i += 1) {
    if (i % 4 === 0) {
      let e = (state[0] + state[1]) >>> 0;
      state[0] = (state[1] ^ (state[1] >>> 9)) >>> 0;
      state[1] = (state[2] + (state[2] << 3)) >>> 0;
      state[3] = (state[3] + 1) >>> 0;
      e = (e + state[3]) >>> 0;
      state[2] = (((state[2] << 21) | (state[2] >>> 11)) + e) >>> 0;
      stream = e;
    }
    out[i] ^= (stream >>> ((i & 3) * 8)) & 0xff;
  }
  return 'v1.' + Buffer.concat([nonce, out]).toString('base64url');
}

function vidluxEncrypt(payload) {
  const key = createHash('sha256').update('vidlux-stream-encryption-2026-secure-key').digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([iv, ct]).toString('base64');
}

function kissbaeVidboltFetch() {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.pathname.startsWith('/embed/')) {
      return new Response('<script>window.__vbTok="tok-kb-1"</script>', {
        headers: { 'set-cookie': 'vb_sess=abc; Path=/; HttpOnly' },
      });
    }
    if (url.pathname === '/api/resolve') {
      assert.equal(init.headers['x-vb-token'], 'tok-kb-1');
      assert.match(init.headers.Cookie || '', /vb_sess=abc/);
      return json({
        stream: {
          server: 'VidBolt Prime',
          sources: [{ url: 'https://cdn.kb.example/v/playlist.m3u8', kind: 'hls', quality: '1080p', master: KB_MASTER }],
        },
      });
    }
    if (url.pathname === '/v/subs/en.m3u8') {
      return new Response('#EXTM3U\n#EXTINF:10,\nen.vtt\n#EXT-X-ENDLIST', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    if (/\.m3u8$/i.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  return { calls, fetchImpl };
}

test('KissBae directo: VidBolt por TMDB con token, cookie y subtítulo resuelto', async () => {
  const { fetchImpl } = kissbaeVidboltFetch();
  const out = await resolveKissbae('series', 'kissbae:tv:289517:1:2', { fetchImpl });
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://cdn.kb.example/v/playlist.m3u8');
  assert.match(out[0].name, /KissBae.*VidBolt Prime.*HLS.*1080p/);
  assert.equal(out[0].subtitles?.[0]?.url, 'https://cdn.kb.example/v/subs/en.vtt');
  assert.equal(out[0].behaviorHints.proxyHeaders.request.Referer, 'https://vidbolt.pro/');
  assert.ok(out.every((s) => !s.externalUrl));
});

test('KissBae: temporada 2 no entrega nada (el sitio solo indexa la 1)', async () => {
  const fetchImpl = async () => { throw new Error('no debería llamar a la red'); };
  assert.deepEqual(await resolveKissbae('series', 'kissbae:tv:289517:2:1', { fetchImpl }), []);
});

function kissbaeWatchFetch(initialEpisode = 1) {
  const watchHtml = `<html><script>window.__data={"initialEpisodeNumber":${initialEpisode},"servers":[{"embedUrl":"https:\\/\\/vidozen.xyz\\/embed\\/vz99"},{"embedUrl":"https:\\/\\/vidly.pro\\/e\\/vl77"},{"embedUrl":"https:\\/\\/vidlux.xyz\\/e\\/lx55"}]}</script></html>`;
  return async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'vidbolt.pro' && url.pathname.startsWith('/embed/')) {
      return textResponse('<html>sin token</html>'); // fuerza el paso por la watch
    }
    if (url.pathname.startsWith('/watch/')) return textResponse(watchHtml);
    if (url.hostname === 'vidozen.xyz') {
      return textResponse('<script>window.VZ = {"src":"https://cdn.kb.example/vz/master.m3u8","type":"hls","subs":[{"label":"English","lang":"en","src":"https://subs.kb.example/en.vtt"}]};</script>');
    }
    if (url.hostname === 'vidly.pro' && url.pathname.startsWith('/e/')) {
      return textResponse('<script>var cfg={"token":"tokvidly1"}</script>');
    }
    if (url.hostname === 'vidly.pro' && url.pathname === '/api/sources') {
      const body = vidlyEncrypt(JSON.stringify({
        provider: { id: 'p1' },
        streams: [{ url: 'https://cdn.kb.example/vl/movie.m3u8', type: 'hls', quality: '720p', language: 'ko' }],
        subtitles: [{ url: 'https://subs.kb.example/ko.vtt', lang: 'ko' }],
      }));
      return new Response(body, { headers: { 'content-type': 'text/plain' } });
    }
    if (url.hostname === 'vidlux.xyz' && url.pathname.startsWith('/e/')) {
      return textResponse('<script>var requestToken="toklux1";</script>');
    }
    if (url.hostname === 'vidlux.xyz' && url.pathname === '/api/extract/nebula') {
      return json({
        encrypted: true,
        data: vidluxEncrypt({
          server: 'nebula',
          streams: [{ file: 'https://cdn.kb.example/lux/movie.mp4', type: 'mp4', quality: '1080p' }],
          captions: [{ file: 'https://subs.kb.example/es.vtt', language: 'es' }],
        }),
      });
    }
    return json({ ok: false });
  };
}

test('KissBae watch: Vidozen, VidLy (cifrado v1) y VidLux (AES-GCM) de la lista del sitio', async () => {
  const out = await resolveKissbae('series', 'https://kissbae.com/watch/show-x-289517?ep=1', { fetchImpl: kissbaeWatchFetch() });
  assert.ok(out.some((s) => s.name.includes('Vidozen') && s.url.endsWith('/vz/master.m3u8')), out.map((s) => s.name).join(' / '));
  assert.ok(out.some((s) => s.name.includes('VidLy') && s.url.endsWith('/vl/movie.m3u8')));
  const lux = out.find((s) => s.name.includes('VidLux'));
  assert.ok(lux && lux.url.endsWith('/lux/movie.mp4'));
  assert.equal(lux.subtitles?.[0]?.lang, 'es');
  assert.ok(lux.subtitles?.[0]?.id, 'subtítulo con forma Stremio (id/url/lang)');
  assert.ok(out.every((s) => !s.externalUrl));
  assert.deepEqual(parseKissbaeUrl('https://kissbae.com/watch/show-x-289517?ep=3'),
    { slug: 'show-x-289517', tmdbId: '289517', episode: 3 });
});

test('KissBae watch: episodio inicial distinto al pedido bloquea la entrega', async () => {
  const out = await resolveKissbae('series', 'https://kissbae.com/watch/show-x-289517?ep=1', { fetchImpl: kissbaeWatchFetch(2) });
  assert.deepEqual(out, []);
});

test('KissBae responde por la vía del resolver (registrado)', async () => {
  const { fetchImpl } = kissbaeVidboltFetch();
  const out = await resolveStreams('series', 'kissbae:tv:289517:1:1', { providers: ['kissbae'], fetchImpl });
  assert.ok(out.length, 'KissBae registrado en el resolver');
  assert.ok(out.every((s) => s.url && !s.externalUrl));
});


// ——— BingeBox/PopcornMovies: playToken del RSC → /api/sources (x-play-token) ———

const BB_TOKEN = '1799000000000.' + 'b'.repeat(40);

function bingeRsc({ tmdbId = 278, season = 1, episode = 1 } = {}) {
  return `<script>self.__next_f.push([1,"{\\"tmdbId\\":${tmdbId},\\"season\\":${season},\\"episode\\":${episode},\\"playToken\\":\\"${BB_TOKEN}\\"}"])</script>`;
}

function bingeboxFetch({ season = 1, episode = 1, watchStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.pathname.startsWith('/watch/')) {
      if (watchStatus !== 200) return new Response('challenge', { status: watchStatus });
      return textResponse(bingeRsc({ season, episode }));
    }
    if (url.pathname === '/api/sources') {
      return json({
        sources: [
          { label: 'Lyra', url: 'https://api.vidpop.st/s/lyra.m3u8', kind: 'hls', quality: 'fhd' },
          { label: 'Orion', url: 'https://cdn.vidpop.st/s/orion.mp4', kind: 'mp4', quality: '4k' },
          { label: 'Vega', url: 'https://api.vidpop.st/s/vega.m3u8', kind: 'hls', quality: '' },
          { label: 'Lyra', url: 'https://api.vidpop.st/s/lyra.m3u8', kind: 'hls', quality: 'fhd' },
        ],
        subtitles: [
          { url: 'https://subs.bb.example/en.vtt', language: 'en', label: 'English' },
          { url: 'https://subs.bb.example/es.vtt', language: 'es', label: 'Español' },
        ],
      });
    }
    if (url.pathname === '/s/vega.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1280x720\nv.m3u8', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    if (/\.m3u8$/i.test(url.pathname)) return mediaFixture(url.pathname);
    if (/\.mp4$/i.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  return { calls, fetchImpl };
}

test('BingeBox directo: playToken verificado, fuentes con calidades y subtítulos', async () => {
  const { calls, fetchImpl } = bingeboxFetch();
  const out = await resolveBingeBox('movie', 'bingebox:278', { fetchImpl, bingeboxCfClearance: 'clr-9' });
  assert.equal(out.length, 3, 'dedupe por URL');
  assert.ok(out.some((s) => s.name === 'BingeBox · Lyra · HLS · 1080p'));
  assert.ok(out.some((s) => s.name === 'BingeBox · Orion · MP4 · 2160p'));
  assert.ok(out.some((s) => s.name === 'BingeBox · Vega · HLS · 720p'), 'calidad desde la master');
  const sourcesCall = calls.find((c) => c.url.pathname === '/api/sources');
  assert.equal(sourcesCall.init.headers['x-play-token'], BB_TOKEN);
  assert.equal(sourcesCall.init.headers.Referer, undefined, 'con Referer el sitio da 403');
  const watchCall = calls.find((c) => c.url.pathname.startsWith('/watch/'));
  assert.match(watchCall.init.headers.Cookie || '', /cf_clearance=clr-9/);
  assert.equal(out[0].behaviorHints.proxyHeaders.request.Referer, 'https://popcornmovies.st/');
  assert.equal(out[0].subtitles?.length, 2);
  assert.ok(out.every((s) => !s.externalUrl));
});

test('BingeBox: episodio distinto en el RSC no entrega nada ni pide fuentes', async () => {
  const { calls, fetchImpl } = bingeboxFetch({ season: 1, episode: 2 });
  const out = await resolveBingeBox('series', 'bingebox:tv:278:1:1', { fetchImpl });
  assert.deepEqual(out, []);
  assert.ok(!calls.some((c) => c.url.pathname === '/api/sources'));
});

test('BingeBox: watch con 403 (sin cf_clearance válida) devuelve []', async () => {
  const { fetchImpl } = bingeboxFetch({ watchStatus: 403 });
  assert.deepEqual(await resolveBingeBox('movie', 'tmdb:278', { fetchImpl }), []);
  assert.deepEqual(parseBingeboxUrl('https://bingebox.st/watch/show/1396?s=2&e=3'),
    { tmdbId: '1396', kind: 'series', season: 2, episode: 3 });
  assert.deepEqual(parseBingeboxUrl('https://popcornmovies.st/movie/278'),
    { tmdbId: '278', kind: 'movie', season: undefined, episode: undefined });
});

test('BingeBox responde por la vía del resolver (registrado)', async () => {
  const { fetchImpl } = bingeboxFetch();
  const out = await resolveStreams('movie', 'bingebox:278', { providers: ['bingebox'], fetchImpl });
  assert.ok(out.length, 'BingeBox registrado en el resolver');
  assert.ok(out.every((s) => s.url && !s.externalUrl));
});


// ——— ZXCStream: base descubierta → token SHA-512 → servidores ———

function zxcFetch(host = 'r1.zxcstream.xyz') {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.hostname === host && url.pathname === '/backend/token') {
      const body = JSON.parse(init.body);
      const expected = createHash('sha512')
        .update(`${body[ZXC_FIELDS.ts]}:3435443433:${body[ZXC_FIELDS.id]}`)
        .digest('hex').slice(0, 64);
      if (body[ZXC_FIELDS.fToken] !== expected) return json({ ok: false }, 403);
      return json({ [ZXC_FIELDS.token]: 'srvtok-1', [ZXC_FIELDS.ts]: 1717171717 });
    }
    if (url.pathname.startsWith('/player/')) {
      return textResponse('<html><head><meta property="og:title" content="Watch The Shawshank Redemption (1994) | ZXC Stream"></head></html>');
    }
    if (url.pathname.startsWith('/backend_/servers/')) {
      const server = url.pathname.split('/').pop();
      if (server === 'icarus') {
        return json({
          success: true,
          links: [
            { link: 'https://cdn.zxc.example/m.mp4', type: 'mp4', resolution: 3 },
            { link: 'https://cdn.zxc.example/m.m3u8', type: 'hls', resolution: 1080 },
          ],
        });
      }
      if (server === 'athena') {
        return json({ success: true, links: [{ link: 'https://cdn.zxc.example/a.m3u8', type: 'hls', resolution: '720' }] });
      }
      return json({ success: false });
    }
    if (/\.m3u8$/i.test(url.pathname) || /\.mp4$/i.test(url.pathname)) return mediaFixture(url.pathname);
    return json({ ok: false });
  };
  return { calls, fetchImpl };
}

test('ZXCStream directo: firma SHA-512 verificada, meta del reproductor y MP4 primero', async () => {
  const { calls, fetchImpl } = zxcFetch();
  const out = await resolveZxcStream('movie', 'zxcstream:278', { fetchImpl, zxcBase: 'https://r1.zxcstream.xyz' });
  assert.equal(out.length, 3);
  assert.equal(out[0].name, 'ZXCStream · Icarus · MP4 · 1080p');
  assert.ok(out.some((s) => s.name === 'ZXCStream · Icarus · HLS · 1080p'));
  assert.ok(out.some((s) => s.name === 'ZXCStream · Athena · HLS · 720p'));
  const icarus = calls.find((c) => c.url.pathname === '/backend_/servers/icarus');
  assert.equal(icarus.url.searchParams.get(ZXC_FIELDS.title), 'The Shawshank Redemption');
  assert.equal(icarus.url.searchParams.get(ZXC_FIELDS.year), '1994');
  assert.equal(icarus.url.searchParams.get(ZXC_FIELDS.ts), '1717171717');
  assert.equal(icarus.url.searchParams.get(ZXC_FIELDS.token), 'srvtok-1');
  assert.equal(out[0].behaviorHints.proxyHeaders.request.Referer, 'https://r1.zxcstream.xyz/player/movie/278');
  assert.ok(out.every((s) => !s.externalUrl));
});

test('ZXCStream descubre la base por sonda de subdominios si los portales no redirigen', async () => {
  _resetZxcCache();
  const inner = zxcFetch('r2.zxcstream.xyz');
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    if (['zxcstream.com', 'zxcstream.xyz', 'zxcprime.xyz'].includes(url.hostname) && url.pathname === '/') {
      return textResponse('<html>portal</html>');
    }
    if (url.hostname === 'r2.zxcstream.xyz') return inner.fetchImpl(input, init);
    return json({ ok: false }, 404);
  };
  const out = await resolveZxcStream('movie', 'tmdb:278', { fetchImpl });
  assert.ok(out.length, 'descubrió r2 y trajo fuentes');
  assert.ok(inner.calls.some((c) => c.url.pathname.startsWith('/backend_/servers/')));
});

test('ZXCStream: token rechazado devuelve [] (esquema rotado o base muerta)', async () => {
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/player/')) return textResponse('<html></html>');
    return json({ ok: false }, 403);
  };
  assert.deepEqual(await resolveZxcStream('movie', 'tmdb:278', { fetchImpl, zxcBase: 'https://r1.zxcstream.xyz' }), []);
  assert.deepEqual(extractPlayerMeta('<title>Watch Dune: Part Two (2024) | ZXC</title>'),
    { title: 'Dune: Part Two', year: '2024', date: '2024-01-01' });
  assert.deepEqual(parseZxcUrl('https://zxcstream.com/player/tv/1396/2/3'),
    { tmdbId: '1396', kind: 'series', season: undefined, episode: undefined });
});

test('ZXCStream responde por la vía del resolver (registrado)', async () => {
  const { fetchImpl } = zxcFetch();
  const out = await resolveStreams('movie', 'zxcstream:278', {
    providers: ['zxcstream'], fetchImpl, zxcBase: 'https://r1.zxcstream.xyz',
  });
  assert.ok(out.length, 'ZXCStream registrado en el resolver');
  assert.ok(out.every((s) => s.url && !s.externalUrl));
});


// ——— Formato/calidad bien formados: sin evidencia no se afirma HLS ———

test('resolutionLabel: un año o texto arbitrario no se convierte en calidad', () => {
  assert.equal(resolutionLabel(2), '720p');
  assert.equal(resolutionLabel('2'), '720p');
  assert.equal(resolutionLabel(1080), '1080p');
  assert.equal(resolutionLabel('720'), '720p');
  assert.equal(resolutionLabel('720p'), '720p');
  assert.equal(resolutionLabel('2024'), '');
  assert.equal(resolutionLabel('movie 2024'), '');
  assert.equal(resolutionLabel('movie 2024 720p'), '720p');
  assert.equal(resolutionLabel('server-12345'), '');
  assert.equal(resolutionLabel(5), '');
  assert.equal(resolutionLabel('default'), '');
});

test('ZXCStream: enlace opaco sin tipo no se etiqueta HLS; con tipo hls sí', async () => {
  const inner = zxcFetch('r1.zxcstream.xyz');
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/backend_/servers/athena')) {
      return json({
        success: true,
        links: [
          { link: 'https://cdn.zxc.example/opaque-a', type: '', resolution: '2024' },
          { link: 'https://cdn.zxc.example/opaque-b', type: 'hls', resolution: 2 },
        ],
      });
    }
    return inner.fetchImpl(input, init);
  };
  const out = await resolveZxcStream('movie', 'zxcstream:278', { fetchImpl, zxcBase: 'https://r1.zxcstream.xyz' });
  const opaque = out.find((s) => s.url.endsWith('opaque-a'));
  assert.ok(opaque, 'el enlace opaco se entrega');
  assert.ok(!opaque.name.includes('HLS'), 'sin evidencia no se afirma HLS');
  assert.ok(!opaque.name.includes('2024'), 'el año no se convierte en calidad');
  const typed = out.find((s) => s.url.endsWith('opaque-b'));
  assert.ok(typed && typed.name.includes('HLS'), 'el tipo declarado hls sí etiqueta HLS');
  assert.ok(typed.name.includes('720p'));
});

test('bikiniflix: source1 con format=png devuelve HLS con calidad del máster y subtítulos', async () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000,RESOLUTION=1920x1080\nv.m3u8\n';
  const variant = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt15239678.json': { meta: { name: 'Dune: Part Two', moviedb_id: '693134', releaseInfo: '2024' } },
    'media.bikiniflix.xyz/source1/movie/693134': (url) => {
      assert.equal(url.searchParams.get('format'), 'png');
      assert.equal(url.searchParams.get('imdb'), 'tt15239678');
      assert.equal(url.searchParams.get('title'), 'Dune: Part Two');
      return json({ url: 'https://media.bikiniflix.xyz/hls/dune2/master.m3u8', encoded: 'none', captions: [{ url: 'https://media.bikiniflix.xyz/subs/en.vtt', language: 'en' }] });
    },
    'media.bikiniflix.xyz/hls/dune2/master.m3u8': () => new Response(master, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'media.bikiniflix.xyz/hls/dune2/v.m3u8': () => new Response(variant, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'media.bikiniflix.xyz/hls/dune2/seg1.ts': () => mediaFixture('seg.mp4'),
  });
  const streams = await resolveStreams('movie', 'tt15239678', { providers: ['bikiniflix'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Bikiniflix'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].name, 'Bikiniflix · HLS · 1080p');
  assert.equal(mine[0].url, 'https://media.bikiniflix.xyz/hls/dune2/master.m3u8');
  assert.equal(mine[0].subtitles[0].lang, 'en');
  assert.ok(calls.some(({ url }) => url.pathname === '/source1/movie/693134'));
});

test('bikiniflix: respuesta codificada reintenta en forma llana una sola vez', async () => {
  let asks = 0;
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': { meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } },
    'media.bikiniflix.xyz/source1/movie/603': (url) => {
      asks += 1;
      assert.equal(url.searchParams.get('imdb'), 'tt0133093');
      return asks === 1
        ? json({ url: 'https://media.bikiniflix.xyz/hls/matrix/enc.m3u8', encoded: 'png' })
        : json({ url: '/hls/matrix/plain.m3u8', encoded: 'none' });
    },
    'media.bikiniflix.xyz/hls/matrix/plain.m3u8': () => new Response(media, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'media.bikiniflix.xyz/hls/matrix/seg1.ts': () => mediaFixture('seg.mp4'),
  });
  const streams = await resolveStreams('movie', 'tt0133093', { providers: ['bikiniflix'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Bikiniflix'));
  assert.equal(asks, 2);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].url, 'https://media.bikiniflix.xyz/hls/matrix/plain.m3u8');
  assert.equal(mine[0].name, 'Bikiniflix · HLS');
});

test('movienerds: /api/stream devuelve fuentes del proxy con VidZee primero y subtítulos', async () => {
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
  const playlist = () => new Response(media, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  const payload = {
    success: true,
    language: 'en',
    primarySources: [
      { id: 'cinejoy-ultra-nebula-0', name: 'CineJoy Ultra • Nebula (1080p Ultra FHD (Master))', url: 'https://api.movienerds.online/api/proxy/master.m3u8?url=nebula', type: 'hls', quality: '1080p Full HD (4.7 Mbps)' },
      { id: 'vidzee-dcloud', name: 'VidZee • Studio Master (1080p DCloud)', url: 'https://api.movienerds.online/api/proxy/master.m3u8?url=vidzee', type: 'hls', quality: '1080p Ultra FHD (Master)' },
    ],
    allProviders: {
      vidrock: [{ id: 'vidrock-nova', name: 'VidRock • Nova (1080p)', url: 'https://api.movienerds.online/api/proxy/master.m3u8?url=vidrock', type: 'hls', quality: '1080p' }],
    },
    subtitles: [{ url: 'https://subs.example/mn/en.vtt', language: 'en', label: 'EN', format: 'vtt' }],
  };
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt15239678.json': { meta: { name: 'Dune: Part Two', moviedb_id: '693134', releaseInfo: '2024' } },
    'api.movienerds.online/api/stream': (url) => {
      assert.equal(url.searchParams.get('tmdbId'), '693134');
      assert.equal(url.searchParams.get('type'), 'movie');
      assert.equal(url.searchParams.get('title'), 'Dune: Part Two');
      assert.equal(url.searchParams.get('year'), '2024');
      return json(payload);
    },
    'api.movienerds.online/api/proxy/master.m3u8': playlist,
    'api.movienerds.online/api/proxy/seg1.ts': () => mediaFixture('seg.mp4'),
  });
  const streams = await resolveStreams('movie', 'tt15239678', { providers: ['movienerds'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('MovieNerds'));
  assert.deepEqual(mine.map((s) => s.name), [
    'MovieNerds · Vidzee Dcloud · HLS · 1080p · English',
    'MovieNerds · Cinejoy Ultra Nebula · HLS · 1080p · English',
    'MovieNerds · Vidrock Nova · HLS · 1080p · English',
  ]);
  assert.equal(mine[0].subtitles[0].lang, 'en');
  assert.ok(calls.some(({ url }) => url.pathname === '/api/stream'));
});

test('movienerds: respuesta success:false o sin filas devuelve []', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': { meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } },
    'api.movienerds.online/api/stream': () => json({ success: false, primarySources: [] }),
  });
  const streams = await resolveStreams('movie', 'tt0133093', { providers: ['movienerds'], fetchImpl });
  assert.equal(streams.filter((s) => s.name.startsWith('MovieNerds')).length, 0);
});

test('movienerds: en series manda type=tv con season/episode', async () => {
  let seen = null;
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0903747.json': { meta: { name: 'Breaking Bad', moviedb_id: '1396', releaseInfo: '2008' } },
    'api.movienerds.online/api/stream': (url) => {
      seen = url;
      return json({ success: true, primarySources: [] });
    },
  });
  const streams = await resolveStreams('series', 'tt0903747:1:2', { providers: ['movienerds'], fetchImpl });
  assert.equal(streams.filter((s) => s.name.startsWith('MovieNerds')).length, 0);
  assert.equal(seen.searchParams.get('type'), 'tv');
  assert.equal(seen.searchParams.get('season'), '1');
  assert.equal(seen.searchParams.get('episode'), '2');
  assert.equal(seen.searchParams.get('tmdbId'), '1396');
});
