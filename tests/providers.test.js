import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseTarget, resolveStreams } from '../src/resolve.js';
import { extractSvStream } from '../src/svstream.js';
import { extractCyneva } from '../src/cyneva.js';
import { cleanUniquePlaylist, rewriteUniquePlaylist, uniqueProxyTarget, uniqueProxyUrl, unwrapUniqueKey } from '../src/uniquestream.js';

const json = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(value) });
const text = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => value });
const movie = { site: 'svstream', kind: 'movie', tmdbId: '550' };
const cyMovie = { site: 'cyneva', kind: 'movie', tmdbId: '550' };
const mediaId = '12b938bae920ab919225d2978fa9a610';
const master = `https://get4.mediacache.cc/episode/olTmHHez/dHTiu8rG/T5HGWmie/${mediaId}_ja-JP/master.m3u8?sign=test&expires=123`;
const hls = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nvideo/playlist.m3u8?sign=v\n#EXT-X-MEDIA:TYPE=AUDIO,NAME="Japanese",LANGUAGE="ja",URI="audio/playlist.m3u8?sign=a"\n';

function uniqueFetch(masterText = hls) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/api/v1/content/')) return json({ content_type: 'episode', content_id: 'T5HGWmie' });
    if (String(url).includes('/api/v1/episode/')) return json({ title: 'One Piece', media_id: mediaId, hls: { locale: 'ja-JP', playlist: master, subtitles: [{ language: 'es-419', url: 'https://media.uniquestream.net/anime/subs/cr/T5HGWmie/es-419.vtt' }] } });
    if (String(url) === master) return text(masterText);
    throw new Error(`Unexpected ${url}`);
  };
  return { calls, fetchImpl };
}

test('SvStream y Cyneva interpretan aliases, URLs, query y temporada 0', () => {
  assert.deepEqual(parseTarget('movie', 'svstream:550'), movie);
  assert.deepEqual(parseTarget('series', 'SVSTREAM:tv:1399:0:1'), { site: 'svstream', kind: 'series', tmdbId: '1399', season: 0, episode: 1 });
  assert.deepEqual(parseTarget('movie', 'https://svstream.cc/watch/movie/550'), { ...movie, url: 'https://svstream.cc/watch/movie/550' });
  assert.deepEqual(parseTarget('movie', 'svstream.cc/movie/550'), { ...movie, url: 'https://svstream.cc/movie/550' });
  assert.deepEqual(parseTarget('series', 'cyneva:1399:1:2'), { site: 'cyneva', kind: 'series', tmdbId: '1399', season: 1, episode: 2 });
  assert.deepEqual(parseTarget('series', 'https://cyneva.space/watch/tv/1399/1/2'), { site: 'cyneva', kind: 'series', tmdbId: '1399', season: 1, episode: 2, url: 'https://cyneva.space/watch/tv/1399/1/2' });
  assert.deepEqual(parseTarget('series', 'https://cyneva.space/watch?type=tv&id=1399&season=1&episode=2'), { site: 'cyneva', kind: 'series', tmdbId: '1399', season: 1, episode: 2, url: 'https://cyneva.space/watch?type=tv&id=1399&season=1&episode=2' });
  assert.deepEqual(parseTarget('movie', 'svstream:0'), { site: 'unsupported', kind: 'movie' });
  assert.equal(parseTarget('movie', 'tt0111161').site, '4movie');
});

test('Ghostflix y Youplex no se anuncian ni consultan red sin medios verificados', async () => {
  const ids = ['ghostflix:550', 'youplex:550', 'ghostflix.st/movie/550', 'youplex.site/embed/movie/550', 'https://ghostflix.st/movie/550', 'https://youplex.site/embed/movie/550'];
  const calls = [];
  for (const id of ids) {
    assert.deepEqual(parseTarget('movie', id), { site: 'unsupported', kind: 'movie' });
    assert.deepEqual(await resolveStreams('movie', id, { fetchImpl: async (url) => { calls.push(url); throw new Error('No se debe consultar'); } }), []);
  }
  assert.deepEqual(calls, []);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.idPrefixes.some((prefix) => /ghostflix|youplex/i.test(prefix)), false);
  assert.ok(manifest.idPrefixes.includes('svstream:'));
  assert.ok(manifest.idPrefixes.includes('cyneva:'));
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
});

test('SvStream acepta HLS opaco y variantes verificables, sin 4K publicitario, iframes ni anuncios', () => {
  const streams = extractSvStream({ providers: [{ provider: 'p0', maxHeight: 2160, has4k: true, sources: [
    { url: 'https://lapdog.cfd/x/auto', type: 'hls', quality: 'auto', language: 'English' },
    { url: 'https://lapdog.cfd/x/auto', type: 'hls', quality: 'auto' },
    { url: 'https://evil.test/embed/abc', type: 'hls' },
    { url: 'https://evil.test/ad.mp4', type: 'mp4' },
  ], qualities: [
    { url: 'https://lapdog.cfd/x/4k', type: 'hls', quality: '2160p', height: 2160 },
    { url: 'https://lapdog.cfd/x/1080', type: 'hls', quality: '1080p', height: 1080 },
    { url: 'https://lapdog.cfd/x/720', type: 'hls', quality: '720p', height: 720 },
  ] }], embeds: ['https://evil.test/embed/abc'] }, movie);
  assert.deepEqual(streams.map((stream) => stream.url), ['https://lapdog.cfd/x/auto', 'https://lapdog.cfd/x/1080', 'https://lapdog.cfd/x/720']);
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://svstream.cc/');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Origin, 'https://svstream.cc');
  assert.match(streams[0].title, /Zelos.*English/);
  assert.match(streams[1].name, /1080p/);
  assert.equal(streams.some((stream) => /4K|2160/.test(stream.name)), false);
  const verified = extractSvStream({ providers: [{ provider: 'p0', qualities: [{ url: 'https://lapdog.cfd/x/verified4k', type: 'hls', quality: '2160p', height: 2160, master: '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=3840x2160\nvideo.m3u8' }] }] }, movie);
  assert.match(verified[0].name, /4K/);
});

test('SvStream consulta una sola API y conserva episodio y cabeceras', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return json({ providers: [{ provider: 'p0', sources: [{ url: 'https://lapdog.cfd/x/episode', type: 'hls', quality: 'auto' }] }] });
  };
  const streams = await resolveStreams('series', 'svstream:tv:1399:1:2', { fetchImpl, validateMs: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://streamstart.cfd/Zelos/tv/1399/1/2?verify=false&b=svstream');
  assert.equal(calls[0].init.headers.Referer, 'https://svstream.cc/');
  assert.match(streams[0].title, /S01E02/);
});

test('Cyneva resuelve proxy relativo, archivos directos y subtítulos sin publicidad de calidad', () => {
  const streams = extractCyneva({ sources: [
    { url: '/api/v1/proxy/hls/token?token=a', kind: 'hls', quality: '1080p', resolution: 1080, providerLabel: 'CineJoy Ultra 4K', serverName: 'CineJoy Nebula (4K)', variants: [{ height: 1080 }, { height: 720 }] },
    { url: 'https://cdn.example/movie.mp4', kind: 'mp4', quality: '720p', serverName: 'Direct' },
    { url: 'https://cdn.example/movie.mp4', kind: 'mp4', serverName: 'Duplicate' },
    { url: 'https://evil.test/embed/abc', kind: 'hls' },
    { url: 'https://evil.test/api/resolve?id=1', kind: 'hls' },
    { url: 'https://evil.test/trailer.mp4', kind: 'mp4' },
  ], subtitles: [{ lang: 'en', label: 'Spanish', url: '/api/v1/proxy/subtitle?token=s' }, { lang: 'en', url: 'https://cdn.example/en.vtt' }] }, cyMovie);
  assert.equal(streams.length, 2);
  assert.equal(streams[0].url, 'https://api.cyneva.space/api/v1/proxy/hls/token?token=a');
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Origin, 'https://cyneva.space');
  assert.equal(streams[0].subtitles[0].lang, 'es');
  assert.equal(streams[0].subtitles[0].url, 'https://api.cyneva.space/api/v1/proxy/subtitle?token=s');
  assert.match(streams[1].name, /MP4/);
  assert.equal(streams[1].behaviorHints.notWebReady, false);
  assert.equal(streams.some((stream) => /4K/.test(stream.name + stream.title)), false);
});

test('Cyneva consulta JSON de episodios y acepta el sobre data.sources', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return json({ data: { sources: [{ url: 'https://cdn.example/episode.m3u8', kind: 'hls', quality: '720p', serverName: 'VidRock' }] } });
  };
  const streams = await resolveStreams('series', 'cyneva:tv:1399:1:2', { fetchImpl, validateMs: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0], 'https://api.cyneva.space/api/v1/streams/tv/1399?season=1&episode=2&lang=en&mode=balanced&hevc=0');
  assert.match(streams[0].title, /S01E02/);
});

test('SvStream y Cyneva limitan la espera incluso si el fetch ignora AbortSignal', async () => {
  const signals = [];
  const fetchImpl = async (_url, init) => { signals.push(init.signal); return new Promise(() => {}); };
  const start = Date.now();
  assert.deepEqual(await resolveStreams('movie', 'svstream:550', { fetchImpl, svstreamTimeoutMs: 60 }), []);
  assert.deepEqual(await resolveStreams('movie', 'cyneva:550', { fetchImpl, cynevaTimeoutMs: 60 }), []);
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
  assert.ok(Date.now() - start < 500);
});

test('UniqueStream interpreta enlaces y aliases internos sin confundirlos con TMDb', () => {
  assert.deepEqual(parseTarget('series', 'uniquestream:watch:T5HGWmie'), { site: 'uniquestream', item: 'watch', contentId: 'T5HGWmie', kind: 'series', audio: 'ja-JP' });
  assert.deepEqual(parseTarget('series', 'uniquestream:series:olTmHHez:1:2'), { site: 'uniquestream', item: 'series', contentId: 'olTmHHez', kind: 'series', audio: 'ja-JP', season: 1, episode: 2 });
  assert.deepEqual(parseTarget('series', 'https://anime.uniquestream.net/watch/T5HGWmie/details?audio=en-US'), { site: 'uniquestream', item: 'watch', contentId: 'T5HGWmie', kind: 'series', audio: 'en-US', url: 'https://anime.uniquestream.net/watch/T5HGWmie/details?audio=en-US' });
  assert.equal(parseTarget('movie', 'https://anime.uniquestream.net.evil.test/watch/T5HGWmie').site, 'unsupported');
});

test('UniqueStream solo devuelve HLS validado y usa el proxy para cabeceras y claves', async () => {
  const { calls, fetchImpl } = uniqueFetch();
  const streams = await resolveStreams('series', 'uniquestream:watch:T5HGWmie', { fetchImpl, publicBase: 'https://addon.example', validateMs: 0 });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].init.headers['x-am-media-id'], mediaId);
  assert.equal(calls[2].init.headers['Sec-Fetch-Mode'], 'cors');
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /UniqueStream.*HLS.*1080p/);
  assert.equal(/undefined/.test(streams[0].title), false);
  assert.equal(streams[0].subtitles[0].lang, 'es');
  // El proxy del addon pone las cabeceras y las claves: el cliente no
  // necesita nada nativo, así que el stream sí aparece en Stremio Web.
  assert.equal(streams[0].behaviorHints.notWebReady, false);
  assert.equal(streams[0].url, uniqueProxyUrl(master, mediaId, 'https://addon.example'));
  assert.equal(uniqueProxyTarget(new URL(streams[0].url).searchParams.get('u'), mediaId).href, master);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.idPrefixes.some((prefix) => /uniquestream/i.test(prefix)), false);
  assert.deepEqual(await resolveStreams('series', 'uniquestream:watch:T5HGWmie', { fetchImpl }), []);
});

test('UniqueStream rechaza HTML, anuncios, DRM y master inaccesible sin emitir enlaces', async () => {
  for (const body of ['<html>iframe</html>', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://evil.test/ad.mp4\n#EXT-X-CUE-OUT:30', '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://test"\n#EXTINF:4,\nseg.png']) {
    const { fetchImpl } = uniqueFetch(body);
    assert.deepEqual(await resolveStreams('series', 'uniquestream:watch:T5HGWmie', { fetchImpl, publicBase: 'https://addon.example' }), []);
  }
  const fetchImpl = async (url) => {
    if (String(url).includes('/content/')) return json({ content_type: 'episode', content_id: 'T5HGWmie' });
    if (String(url).includes('/media/')) return json({ media_id: mediaId, hls: { locale: 'ja-JP', playlist: master } });
    return text('forbidden', 403);
  };
  assert.deepEqual(await resolveStreams('series', 'uniquestream:watch:T5HGWmie', { fetchImpl, publicBase: 'https://addon.example' }), []);
});

test('UniqueStream reescribe playlists, claves y segmentos solo del CDN permitido', () => {
  const body = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../keys/key.bin?sign=k"\n#EXTINF:4,\nseg-1.png\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI="https://evil.test/sub.vtt"\n';
  const base = master.replace('master.m3u8', 'video/playlist.m3u8');
  const rewritten = rewriteUniquePlaylist(body, base, mediaId, 'https://addon.example');
  assert.ok(rewritten.includes('/media/uniquestream/' + mediaId));
  assert.ok(rewritten.includes('https://evil.test/sub.vtt'));
  assert.equal(uniqueProxyTarget(Buffer.from('https://evil.test/x').toString('base64url'), mediaId), null);
  assert.equal(uniqueProxyTarget(Buffer.from('http://127.0.0.1/x').toString('base64url'), mediaId), null);
  assert.equal(cleanUniquePlaylist('#EXTM3U\n#EXTINF:4,\nseg-1.png'), '#EXTM3U\n#EXTINF:4,\nseg-1.png');
});

test('UniqueStream desenvuelve claves AES-128 y conserva claves binarias de 16 bytes', () => {
  const raw = Buffer.from('1234567890abcdef');
  const digest = (prefix) => createHash('sha256').update(prefix + mediaId).digest().subarray(0, 16);
  const cipher = createCipheriv('aes-128-cbc', digest('key'), digest('iv'));
  const wrapped = Buffer.concat([cipher.update(raw), cipher.final()]).toString('base64') + '\n';
  assert.deepEqual(unwrapUniqueKey(Buffer.from(wrapped), mediaId), raw);
  assert.deepEqual(unwrapUniqueKey(raw, mediaId), raw);
  assert.throws(() => unwrapUniqueKey(Buffer.from('not-a-key'), mediaId));
});
