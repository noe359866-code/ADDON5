// Extractores directos de CineSrc (server action de Next.js), Zoryva
// (/api/extract) y Unlimplay (/f.php?_hlsextract=1). Fixtures locales:
// certifican el protocolo y el mapeo a streams, no la disponibilidad real.
// Sin directo nunca se entrega el embed externo (prohibido).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';
import { resolveCineSrc } from '../src/cinesrc.js';
import { resolveUnlimplay, extractUlpToken, extractFinalizePlayerUrls } from '../src/unlimplay.js';
import { resolveZoryva, parseZoryvaExtract } from '../src/zoryva.js';
import { resolveMoanaTV, parseMoanaUrl } from '../src/moanatv.js';
import { resolveChillflix, parseChillflixUrl, isAdvertisePayload } from '../src/chillflix.js';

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
      return textResponse('<script>var src="https://cdn.moana.example/armin/pl.m3u8?tok=9"</script>');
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
  assert.ok(out.some((s) => s.name.includes('Armin') && s.url.includes('/armin/pl.m3u8')));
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
