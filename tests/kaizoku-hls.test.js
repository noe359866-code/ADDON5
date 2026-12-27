import test from 'node:test';
import assert from 'node:assert/strict';
import {
  kaizokuProxyUrl, prepareKaizokuHls, rewriteKaizokuPlaylist, selectEnglishAudio, serveKaizokuHls, unwrapKaizokuProxy,
} from '../src/kaizoku-hls.js';
import { probeStream } from '../src/validate.js';
import { resolveStreams } from '../src/resolve.js';
import { createApp } from '../src/index.js';
import { once } from 'node:events';

const MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Français",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="fr",URI="audio_fr/playlist.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=NO,AUTOSELECT=NO,LANGUAGE="en",URI="audio_en/playlist.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",DEFAULT=NO,LANGUAGE="en",URI="subs/en.vtt"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,AUDIO="audio",SUBTITLES="subs"
720p/playlist.m3u8
`;
const AUDIO = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
segment-000.aac
#EXT-X-ENDLIST
`;
const VIDEO = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
segment-000.ts
#EXT-X-ENDLIST
`;

function text(body, type = 'application/vnd.apple.mpegurl') {
  return new Response(body, { status: 200, headers: { 'content-type': type } });
}

function binary(body, type = 'application/octet-stream') {
  return {
    status: 200, ok: true, headers: new Headers({ 'content-type': type }),
    arrayBuffer: async () => body,
  };
}

function aacFrame(payload = Buffer.from([0x00, 0x11, 0x22, 0x33])) {
  const length = 7 + payload.length;
  const header = Buffer.from([
    0xff, 0xf1, 0x50, 0x80 | ((length >> 11) & 0x03), (length >> 3) & 0xff,
    ((length & 0x07) << 5) | 0x1f, 0xfc,
  ]);
  return Buffer.concat([header, payload]);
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
    return text('not found', 'text/html');
  };
  return { calls, fetchImpl };
}

function requestFor(rawUrl) {
  const url = new URL(rawUrl);
  const parts = url.pathname.split('/');
  const query = Object.fromEntries(url.searchParams.entries());
  return {
    params: { token: parts[3], 0: parts.slice(4).join('/') },
    query,
    originalUrl: url.pathname + url.search,
    url: url.pathname + url.search,
    method: 'GET',
    get(name) { return name.toLowerCase() === 'range' ? '' : ''; },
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

async function serve(rawUrl, fetchImpl) {
  const req = requestFor(rawUrl);
  const res = fakeResponse();
  await serveKaizokuHls(req, res, {
    fetchImpl, publicBase: 'https://addon.example', hlsProxySecret: 'test-secret',
  });
  return res;
}

test('Neptune selecciona English aunque Français tenga DEFAULT=YES', () => {
  const selected = selectEnglishAudio(MASTER);
  assert.ok(selected);
  const lines = selected.text.split('\n');
  const french = lines.find((line) => line.includes('NAME="Français"'));
  const english = lines.find((line) => line.includes('NAME="English"') && line.includes('TYPE=AUDIO'));
  assert.match(french, /DEFAULT=NO/);
  assert.match(french, /AUTOSELECT=NO/);
  assert.match(english, /DEFAULT=YES/);
  assert.match(english, /AUTOSELECT=YES/);
  assert.ok(lines.indexOf(english) < lines.indexOf(french), 'English debe ser la primera pista de audio');
  assert.match(lines.find((line) => line.includes('TYPE=SUBTITLES')), /DEFAULT=NO/);
});

test('selección añade DEFAULT/AUTOSELECT si el master no los declara', () => {
  const bare = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Français",LANGUAGE="fr",URI="fr.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",URI="en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nvideo.m3u8\n';
  const selected = selectEnglishAudio(bare);
  const english = selected.text.split('\n').find((line) => line.includes('NAME="English"'));
  const french = selected.text.split('\n').find((line) => line.includes('NAME="Français"'));
  assert.match(english, /DEFAULT=YES/);
  assert.match(english, /AUTOSELECT=YES/);
  assert.match(french, /DEFAULT=NO/);
});

test('prepareKaizokuHls entrega un master proxy con audioLanguage en', async () => {
  const { fetchImpl } = router({ 'cdn.example/master.m3u8': text(MASTER) });
  const prepared = await prepareKaizokuHls({
    url: 'https://cdn.example/master.m3u8', server: 'neptune', publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', fetchImpl,
  });
  assert.ok(prepared);
  assert.equal(prepared.proxied, true);
  assert.equal(prepared.audioLanguage, 'en');
  const url = new URL(prepared.url);
  assert.equal(url.origin, 'https://addon.example');
  assert.match(url.pathname, /^\/media\/kaizoku\/.+\/playlist\.m3u8$/);
  assert.equal(url.searchParams.get('root'), '1');
});

test('prepareKaizokuHls conserva HLS en URLs sin extensión', async () => {
  const { fetchImpl } = router({ 'cdn.example/master': text(MASTER) });
  const prepared = await prepareKaizokuHls({
    url: 'https://cdn.example/master', server: 'neptune', publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', fetchImpl,
  });
  assert.ok(prepared);
  assert.match(new URL(prepared.url).pathname, /\/playlist\.m3u8$/);
});

test('Neptune rechaza masters sin inglés y playlists de imágenes', async () => {
  const frenchOnly = MASTER.replace(/#EXT-X-MEDIA:TYPE=AUDIO[^\n]*English[^\n]*\n/, '');
  const noEnglish = router({ 'cdn.example/master.m3u8': text(frenchOnly) });
  assert.equal(await prepareKaizokuHls({
    url: 'https://cdn.example/master.m3u8', server: 'neptune', publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', fetchImpl: noEnglish.fetchImpl,
  }), null);

  const image = '#EXTM3U\n#EXTINF:4,\ncover.png\n#EXT-X-ENDLIST\n';
  const placeholder = router({ 'cdn.example/master.m3u8': text(image) });
  assert.equal(await prepareKaizokuHls({
    url: 'https://cdn.example/master.m3u8', server: 'neptune', publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', fetchImpl: placeholder.fetchImpl,
  }), null);
});

test('el proxy reescribe el master y conserva las rutas de audio y vídeo', async () => {
  const { fetchImpl, calls } = router({
    'cdn.example/master.m3u8': () => text(MASTER),
    'cdn.example/audio_en/playlist.m3u8': () => text(AUDIO),
    'cdn.example/720p/playlist.m3u8': () => text(VIDEO),
  });
  const prepared = await prepareKaizokuHls({
    url: 'https://cdn.example/master.m3u8', server: 'neptune', publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', fetchImpl,
  });
  const masterResponse = await serve(prepared.url, fetchImpl);
  assert.equal(masterResponse.statusCode, 200);
  const master = masterResponse.body.toString('utf8');
  assert.match(master, /NAME="English"[^\n]*DEFAULT=YES/);
  assert.match(master, /NAME="Français"[^\n]*DEFAULT=NO/);
  assert.match(master, /URI="audio_en\/playlist\.m3u8"/);
  assert.match(master, /\n720p\/playlist\.m3u8/);

  const audioUrl = new URL('audio_en/playlist.m3u8', prepared.url).href;
  const audioResponse = await serve(audioUrl, fetchImpl);
  assert.equal(audioResponse.statusCode, 200);
  assert.match(audioResponse.body.toString('utf8'), /segment-000\.aac/);
  const videoUrl = new URL('720p/playlist.m3u8', prepared.url).href;
  const videoResponse = await serve(videoUrl, fetchImpl);
  assert.equal(videoResponse.statusCode, 200);
  assert.match(videoResponse.body.toString('utf8'), /segment-000\.ts/);
  assert.ok(calls.some(({ url }) => url.host === 'cdn.example' && url.pathname === '/audio_en/playlist.m3u8'));
  assert.ok(calls.some(({ url }) => url.host === 'cdn.example' && url.pathname === '/720p/playlist.m3u8'));
});

test('desenvuelve el proxy Kaizoku y usa el origen y sus cabeceras', async () => {
  const inner = 'https://cdn.example/master.m3u8';
  const payload = Buffer.from(JSON.stringify({ url: inner, headers: { Referer: 'https://origin.example/', 'User-Agent': 'agent' } })).toString('base64url');
  const outer = `https://proxy.example/${payload}.m3u8`;
  const unwrapped = unwrapKaizokuProxy(outer);
  assert.equal(unwrapped.url.href, inner);
  assert.equal(unwrapped.headers.Referer, 'https://origin.example/');
  const { fetchImpl, calls } = router({ 'cdn.example/master.m3u8': (url, init) => {
    assert.equal(init.headers.Referer, 'https://origin.example/');
    return text(MASTER);
  } });
  const prepared = await prepareKaizokuHls({
    url: outer, server: 'neptune', publicBase: 'https://addon.example', hlsProxySecret: 'test-secret', fetchImpl,
  });
  assert.ok(prepared);
  const response = await serve(prepared.url, fetchImpl);
  assert.equal(response.statusCode, 200);
  assert.ok(calls.every(({ url }) => url.host !== 'proxy.example'));
});

test('el payload real de oppai se desenvuelve sin pedir al proxy externo', async () => {
  const inner = 'https://cdn.example/master.m3u8';
  const payload = Buffer.from(JSON.stringify({
    url: inner,
    headers: { 'User-Agent': 'agent-real', Referer: 'https://origin.example/' },
  })).toString('base64url');
  const outer = `https://oppai.raildock.dev/${payload}.m3u8?audio=en`;
  const unwrapped = unwrapKaizokuProxy(outer, { Origin: 'https://kaizoku.site' });
  assert.equal(unwrapped.url.href, inner);
  assert.equal(unwrapped.headers.Origin, 'https://kaizoku.site');
  assert.equal(unwrapped.headers['User-Agent'], 'agent-real');
  assert.equal(unwrapKaizokuProxy('https://oppai.raildock.dev/not-a-token.m3u8'), null);
  assert.equal(unwrapKaizokuProxy('https://addon.example/media/kaizoku/token/playlist.m3u8'), null);
  const { fetchImpl, calls } = router({ 'cdn.example/master.m3u8': (url, init) => {
    assert.equal(init.headers.Referer, 'https://origin.example/');
    assert.equal(init.headers.Origin, 'https://kaizoku.site');
    return text(MASTER);
  } });
  const prepared = await prepareKaizokuHls({
    url: outer, server: 'neptune', publicBase: 'https://addon.example', hlsProxySecret: 'test-secret', fetchImpl,
    headers: { Origin: 'https://kaizoku.site' },
  });
  assert.ok(prepared);
  assert.doesNotMatch(prepared.url, /oppai\.raildock\.dev/);
  const response = await serve(prepared.url, fetchImpl);
  assert.equal(response.statusCode, 200);
  assert.ok(calls.every(({ url }) => url.hostname !== 'oppai.raildock.dev'));
});

test('la sonda rechaza imágenes y páginas dentro de segmentos HLS', async () => {
  const playlist = '#EXTM3U\n#EXTINF:4,\nsegment-000.ts\n#EXT-X-ENDLIST\n';
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const image = router({
    'cdn.example/list.m3u8': text(playlist),
    'cdn.example/segment-000.ts': new Response(png, { headers: { 'content-type': 'image/png' } }),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/list.m3u8' }, { fetchImpl: image.fetchImpl }), 'dead');

  const html = router({
    'cdn.example/list.m3u8': text(playlist),
    'cdn.example/segment-000.ts': text('<html>placeholder</html>', 'text/html'),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/list.m3u8' }, { fetchImpl: html.fetchImpl }), 'dead');

  const json = router({
    'cdn.example/list.m3u8': text(playlist),
    'cdn.example/segment-000.ts': text('{"error":"not found"}', 'video/mp2t'),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/list.m3u8' }, { fetchImpl: json.fetchImpl }), 'dead');

  const namedImage = router({
    'cdn.example/list.m3u8': text('#EXTM3U\n#EXTINF:4,\ncover.jpg\n#EXT-X-ENDLIST\n'),
    'cdn.example/cover.jpg': new Response(png, { headers: { 'content-type': 'video/mp2t' } }),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/list.m3u8' }, { fetchImpl: namedImage.fetchImpl }), 'dead');
});

test('resolveStreams integra Neptune con inglés y sin emitir el .aac como stream', async () => {
  const { fetchImpl } = router({
    'api.kaizoku.site/api/streams/movies/sources/550': (url) => {
      const provider = url.searchParams.get('provider');
      if (provider === 'neptune') return new Response(JSON.stringify({ data: {
        sources: [{ url: 'https://cdn.example/master.m3u8', type: 'hls', quality: '720p' }], subtitles: [],
      } }), { headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ data: { sources: [], subtitles: [] } }), { headers: { 'content-type': 'application/json' } });
    },
    'cdn.example/master.m3u8': () => text(MASTER),
  });
  const streams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['kaizoku'], fetchImpl, publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', validateMs: 0,
  });
  const kaizoku = streams.filter((stream) => stream.name.startsWith('Kaizoku'));
  assert.equal(kaizoku.length, 1);
  assert.equal(kaizoku[0].audioLanguage, 'en');
  assert.match(kaizoku[0].name, /English/);
  assert.match(kaizoku[0].url, /^https:\/\/addon\.example\/media\/kaizoku\//);
  assert.doesNotMatch(kaizoku[0].url, /\.aac(?:$|[?#])/);
  assert.equal(kaizoku[0].behaviorHints.notWebReady, false);
  assert.equal(kaizoku[0].behaviorHints.format, 'HLS');
});

test('Kaizoku desenvuelve también una fuente MP4 de oppai', async () => {
  const inner = 'https://cdn.example/movie.mp4';
  const payload = Buffer.from(JSON.stringify({
    url: inner, headers: { Referer: 'https://origin.example/', 'User-Agent': 'agent' },
  })).toString('base64url');
  const outer = `https://oppai.raildock.dev/${payload}.mp4`;
  const { fetchImpl, calls } = router({
    'api.kaizoku.site/api/streams/movies/sources/550': (url) => new Response(JSON.stringify({
      data: url.searchParams.get('provider') === 'neptune' ? {
        sources: [{ url: outer, type: 'mp4', quality: '720p' }], subtitles: [],
      } : { sources: [], subtitles: [] },
    }), { headers: { 'content-type': 'application/json' } }),
  });
  const streams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['kaizoku'], fetchImpl, publicBase: 'https://addon.example',
    hlsProxySecret: 'test-secret', validateMs: 0,
  });
  const stream = streams.find((entry) => entry.name.startsWith('Kaizoku'));
  assert.ok(stream);
  assert.equal(stream.url, inner);
  assert.equal(stream.behaviorHints.proxyHeaders.request.Referer, 'https://origin.example/');
  assert.ok(calls.every(({ url }) => url.hostname !== 'oppai.raildock.dev'));
});

test('la ruta HTTP del add-on sirve el master y el audio inglés proxificados', async () => {
  const aac = aacFrame();
  const ts = Buffer.alloc(376);
  ts[0] = 0x47;
  ts[188] = 0x47;
  const { fetchImpl } = router({
    'api.kaizoku.site/api/streams/movies/sources/550': (url) => new Response(JSON.stringify({
      data: url.searchParams.get('provider') === 'neptune' ? {
        sources: [{ url: 'https://cdn.example/master.m3u8', type: 'hls', quality: '720p' }], subtitles: [],
      } : { sources: [], subtitles: [] },
    }), { headers: { 'content-type': 'application/json' } }),
    'cdn.example/master.m3u8': () => text(MASTER),
    'cdn.example/audio_en/playlist.m3u8': () => text(AUDIO),
    'cdn.example/720p/playlist.m3u8': () => text(VIDEO),
    'cdn.example/audio_en/segment-000.aac': () => new Response(aac, {
      headers: { 'content-type': 'image/jpeg' },
    }),
    'cdn.example/720p/segment-000.ts': () => new Response(ts, {
      headers: { 'content-type': 'image/jpeg' },
    }),
    'cdn.example/subs/en.vtt': () => text('WEBVTT\n\n00:00.000 --> 00:01.000\nEnglish\n', 'text/vtt'),
  });
  const app = createApp({
    providers: ['kaizoku'], fetchImpl, debugToken: 'test-secret', cache: false,
    resolve: (type, id, opts) => resolveStreams(type, id, {
      ...opts, validateMs: 500, publicBase: base,
    }),
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const resolved = await (await fetch(`${base}/stream/movie/tmdb%3A550.json`)).json();
    // Con el halo activo el nombre empieza por «✦ »: el proveedor va dentro.
    const stream = resolved.streams.find((entry) => String(entry.name).includes('Kaizoku'));
    assert.ok(stream);
    const masterResponse = await fetch(stream.url);
    assert.equal(masterResponse.status, 200);
    const master = await masterResponse.text();
    assert.match(master, /NAME="English"[^\n]*DEFAULT=YES/);
    assert.match(master, /NAME="Français"[^\n]*DEFAULT=NO/);
    const audioUrl = new URL('audio_en/playlist.m3u8', stream.url);
    const audioResponse = await fetch(audioUrl);
    assert.equal(audioResponse.status, 200);
    assert.match(await audioResponse.text(), /segment-000\.aac/);
    const segmentResponse = await fetch(new URL('segment-000.aac', audioUrl));
    assert.equal(segmentResponse.status, 200);
    assert.match(segmentResponse.headers.get('content-type'), /audio\/aac/);
    assert.equal(segmentResponse.headers.get('content-type').includes('image'), false);
    assert.deepEqual(Buffer.from(await segmentResponse.arrayBuffer()), aac);
    const videoUrl = new URL('720p/playlist.m3u8', stream.url);
    const videoResponse = await fetch(videoUrl);
    assert.equal(videoResponse.status, 200);
    assert.match(await videoResponse.text(), /segment-000\.ts/);
    const videoSegmentResponse = await fetch(new URL('segment-000.ts', videoUrl));
    assert.equal(videoSegmentResponse.status, 200);
    assert.match(videoSegmentResponse.headers.get('content-type'), /video\/mp2t/);
    assert.deepEqual(Buffer.from(await videoSegmentResponse.arrayBuffer()), ts);
    const subtitleResponse = await fetch(new URL('subs/en.vtt', stream.url));
    assert.equal(subtitleResponse.status, 200);
    assert.match(await subtitleResponse.text(), /WEBVTT/);
  } finally {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    await closed;
  }
});

test('rewriteKaizokuPlaylist proxifica URIs raíz y parent contra la playlist actual', async () => {
  const playlist = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/root/video.m3u8\n#EXTINF:4,\n../audio/segment-000.ts?x=1&amp;y=2\n';
  const rewritten = rewriteKaizokuPlaylist(playlist, 'https://cdn.example/master.m3u8', {}, 'https://addon.example', { hlsProxySecret: 'test-secret' });
  assert.ok(rewritten);
  const uris = rewritten.split('\n').filter((line) => line && !line.startsWith('#'));
  assert.equal(uris.length, 2);
  assert.match(uris[0], /^https:\/\/addon\.example\/media\/kaizoku\//);
  assert.match(uris[0], /playlist\.m3u8\?root=1$/);
  assert.match(uris[1], /media\.ts\?root=1$/);
  const ts = Buffer.alloc(376);
  ts[0] = 0x47;
  ts[188] = 0x47;
  const { fetchImpl, calls } = router({
    'cdn.example/audio/segment-000.ts': () => binary(ts, 'image/jpeg'),
  });
  const response = await serve(uris[1], fetchImpl);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, ts);
  assert.equal(response.headers['content-type'], 'video/mp2t');
  assert.equal(calls[0].url.pathname, '/audio/segment-000.ts');
  assert.equal(calls[0].url.search, '?x=1&y=2');
});

test('el proxy rechaza errores como segmentos y entrega AAC byte a byte', async () => {
  const cases = [
    ['json.ts', Buffer.from('{"error":"not found"}'), 'video/mp2t'],
    ['html.ts', Buffer.from('<html>error</html>'), 'video/mp2t'],
    ['image.ts', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 'video/mp2t'],
  ];
  for (const [filename, body, type] of cases) {
    const target = `https://cdn.example/${filename}`;
    const url = kaizokuProxyUrl(target, {}, 'https://addon.example', { hlsProxySecret: 'test-secret' });
    const { fetchImpl } = router({ [`cdn.example/${filename}`]: () => binary(body, type) });
    const response = await serve(url, fetchImpl);
    assert.equal(response.statusCode, 415, filename);
  }

  const aac = aacFrame();
  const target = 'https://cdn.example/audio_en/segment-000.aac';
  const url = kaizokuProxyUrl(target, { Referer: 'https://origin.example/', 'User-Agent': 'agent' }, 'https://addon.example', { hlsProxySecret: 'test-secret' });
  const { fetchImpl, calls } = router({ 'cdn.example/audio_en/segment-000.aac': (url, init) => {
    assert.equal(init.headers.Referer, 'https://origin.example/');
    assert.equal(init.headers['User-Agent'], 'agent');
    return binary(aac, 'image/jpeg');
  } });
  const response = await serve(url, fetchImpl);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, aac);
  assert.equal(response.headers['content-type'], 'audio/aac');
  assert.equal(calls.length, 1);
});

test('rewriteKaizokuPlaylist conserva la extensión de segmentos absolutos', () => {
  const playlist = '#EXTM3U\n#EXTINF:4,\nhttps://cdn.example/segment-000.ts\n#EXT-X-ENDLIST\n';
  const rewritten = rewriteKaizokuPlaylist(playlist, 'https://cdn.example/list.m3u8', {}, 'https://addon.example', { hlsProxySecret: 'x' });
  assert.match(rewritten, /\/media\.ts\?root=1/);
});

test('rewriteKaizokuPlaylist rechaza URIs no públicas y placeholders', () => {
  assert.equal(rewriteKaizokuPlaylist(MASTER, 'https://cdn.example/master.m3u8', {}, 'https://addon.example', { hlsProxySecret: 'x' }) !== null, true);
  assert.equal(rewriteKaizokuPlaylist('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,NAME="English",LANGUAGE="en",URI="cover.png"\n#EXTINF:4,\nvideo.ts\n', 'https://cdn.example/list.m3u8', {}, 'https://addon.example'), null);
  assert.equal(rewriteKaizokuPlaylist('#EXTM3U\n#EXTINF:4,\nhttps://127.0.0.1/private.ts\n', 'https://cdn.example/list.m3u8', {}, 'https://addon.example'), null);
  assert.equal(rewriteKaizokuPlaylist('#EXTM3U\n#EXTINF:4,\ncover.png\n', 'https://cdn.example/list.m3u8', {}, 'https://addon.example'), null);
});
