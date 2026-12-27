// Presentación «bonita» de los streams: nombre, calidad, peso y halo.
//
// Se comprueba que (1) el peso solo se publica con evidencia —tamaño exacto
// del archivo o bitrate del master HLS—, (2) la calidad nunca sale de un año
// o de un número suelto, (3) el halo compone nombre y título sin perder el
// episodio, el idioma ni el proveedor, (4) es idempotente y (5) la sonda mide
// el tamaño real (Content-Range/Content-Length) y la altura del HLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyHalo, annotateHaloMeta, formatBytes, formatHourlyRate, haloLabels, HALO_META,
  normalizeHaloMode, parseSize, streamQuality, streamWeight,
} from '../src/presentation.js';
import { validateStreams } from '../src/validate.js';
import { finalizeStreamPipeline } from '../src/stream-pipeline.js';
import { isUnverifiedStream } from '../src/provider-common.js';

const MP4_HEAD = Buffer.alloc(64, 0);
MP4_HEAD.write('ftypisom', 4, 'ascii');

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5800000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
  '1080/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
  '720/index.m3u8',
].join('\n');

const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n';

function server(routes) {
  return async (input, init = {}) => {
    const url = new URL(String(input));
    const key = `${url.host}${url.pathname}`;
    const route = routes[key];
    if (typeof route === 'function') return route(url, init);
    if (route) return route;
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  };
}

test('formatBytes y parseSize: tamaños legibles y de vuelta a bytes', () => {
  assert.equal(formatBytes(1500000000), '1.4 GB');
  assert.equal(formatBytes(900000000), '858 MB');
  assert.equal(formatBytes(1200), '1.2 KB');
  assert.equal(formatBytes(0), '');
  assert.equal(formatBytes(-5), '');
  assert.equal(formatBytes('nada'), '');
  assert.equal(parseSize('1.4 GB'), 1503238554);
  assert.equal(parseSize('700mb'), 734003200);
  assert.equal(parseSize('1,4 GB'), 1503238554);
  assert.equal(parseSize('2024'), null);
  assert.equal(parseSize(''), null);
});

test('formatHourlyRate convierte bitrate en peso aproximado por hora', () => {
  assert.equal(formatHourlyRate(5800000), '≈2.4 GB/h');
  assert.equal(formatHourlyRate(0), '');
  assert.equal(formatHourlyRate('x'), '');
});

test('normalizeHaloMode acepta los alias razonables y rechaza el resto', () => {
  assert.equal(normalizeHaloMode('full'), 'full');
  assert.equal(normalizeHaloMode('bonito'), 'full');
  assert.equal(normalizeHaloMode('ON'), 'full');
  assert.equal(normalizeHaloMode('compact'), 'compact');
  assert.equal(normalizeHaloMode('off'), 'off');
  assert.equal(normalizeHaloMode('0'), 'off');
  assert.equal(normalizeHaloMode('auto'), '');
  assert.equal(normalizeHaloMode('inventado'), '');
});

test('el peso exacto sale solo de datos reales (videoSize o texto con unidad)', () => {
  assert.deepEqual(streamWeight({ name: 'X · HLS' }), { text: '', bytes: 0, exact: false });
  const sized = streamWeight({ name: 'X', behaviorHints: { videoSize: 1500000000 } });
  assert.equal(sized.text, '1.4 GB');
  assert.equal(sized.exact, true);
  const labelled = streamWeight({ name: 'X · 720p · 700 MB' });
  assert.equal(labelled.text, '700 MB');
  assert.equal(labelled.exact, true);
  // Un año suelto no es un tamaño.
  assert.equal(streamWeight({ name: 'X · 2024' }).text, '');
});

test('la calidad no se inventa con un año ni con números sueltos', () => {
  assert.equal(streamQuality({ name: 'X · 2024' }), '');
  assert.equal(streamQuality({ name: 'X · 1080p' }), '1080p');
  const probed = { name: 'X' };
  annotateHaloMeta(probed, { height: 1440 });
  assert.equal(streamQuality(probed), '1440p');
});

test('haloLabels compone nombre y título con proveedor, calidad, peso, idioma y episodio', () => {
  const stream = {
    name: '4movie · HLS · 720p · Latino',
    title: 'Interstellar\nS01E02',
    audioLanguage: 'es',
    url: 'https://cdn.example/a.m3u8',
    subtitles: [{ id: 'a', url: 'https://cdn.example/a.vtt', lang: 'es' }],
  };
  annotateHaloMeta(stream, { height: 1080, bitrate: 5800000 });
  const labels = haloLabels(stream, 'full');
  assert.equal(labels.name, '✦ 4movie · 1080p · ≈2.4 GB/h');
  assert.match(labels.title, /^🎬 Interstellar/);
  assert.match(labels.title, /📺 S01E02/);
  assert.match(labels.title, /🎞️ 1080p/);
  assert.match(labels.title, /💾 ≈2\.4 GB\/h/);
  assert.match(labels.title, /🌐 Latino/);
  assert.match(labels.title, /💬 1 subtítulos/);
  assert.match(labels.title, /📼 HLS/);
});

test('el modo compact quita adornos y el off no toca nada', () => {
  const stream = { name: 'Cine · MP4', title: 'Dune', url: 'https://cdn.example/b.mp4', behaviorHints: { videoSize: 2400000000 } };
  const byHand = { ...stream };
  applyHalo([stream], { halo: 'off' });
  assert.equal(stream.name, byHand.name);
  assert.equal(stream.title, byHand.title);
  applyHalo([stream], { halo: 'compact' });
  assert.equal(stream.name, 'Cine · 2.2 GB');
  assert.equal(stream.title, 'Dune · 2.2 GB · MP4');
});

test('aplicar el halo dos veces no duplica adornos y el cambio de modo reconstruye', () => {
  const stream = { name: 'Cine · MP4', title: 'Dune', url: 'https://cdn.example/b.mp4', behaviorHints: { videoSize: 2400000000 } };
  applyHalo([stream], { halo: 'full' });
  const once = { name: stream.name, title: stream.title };
  applyHalo([stream], { halo: 'full' });
  assert.deepEqual({ name: stream.name, title: stream.title }, once);
  applyHalo([stream], { halo: 'compact' });
  assert.equal(stream.name, 'Cine · 2.2 GB');
  assert.ok(!stream.name.includes('✦'));
});

test('conserva el nombre del servidor del proveedor y avisa de DASH en el nombre', () => {
  const list = [
    { name: '1Flow · Peak', title: 'Dune', url: 'https://cdn.example/a.m3u8' },
    { name: 'MoanaTV · Mikasa 4K · HLS', title: 'Dune', url: 'https://cdn.example/b.m3u8' },
    { name: '4movie · DASH', title: 'Dune', url: 'https://cdn.example/d.mpd' },
  ];
  applyHalo(list, { halo: 'full' });
  assert.equal(list[0].name, '✦ 1Flow · Peak', 'el servidor «Peak» no se pierde');
  assert.equal(list[1].name, '✦ MoanaTV · Mikasa 4K', 'la calidad no se repite si el servidor ya la dice');
  assert.equal(list[2].name, '✦ 4movie · DASH', 'DASH se anuncia en el nombre');
  applyHalo(list, { halo: 'full' });
  assert.equal(list[1].name, '✦ MoanaTV · Mikasa 4K', 'idempotente con extras');
});

test('el modo puede venir del entorno (STREAM_HALO) y la opción manda sobre él', () => {
  const previous = process.env.STREAM_HALO;
  try {
    process.env.STREAM_HALO = 'compact';
    const fromEnv = { name: 'Cine · MP4', title: 'Dune', url: 'https://cdn.example/x.mp4' };
    applyHalo([fromEnv], {});
    assert.equal(fromEnv.name, 'Cine');
    const explicit = { name: 'Cine · MP4', title: 'Dune', url: 'https://cdn.example/x.mp4' };
    applyHalo([explicit], { halo: 'off' });
    assert.equal(explicit.name, 'Cine · MP4', 'off gana sobre el entorno');
  } finally {
    if (previous === undefined) delete process.env.STREAM_HALO;
    else process.env.STREAM_HALO = previous;
  }
});

test('el halo no toca embeds ni streams sin url, y publica videoSize cuando lo mide', () => {
  const embed = { name: 'Discord', externalUrl: 'https://discord.gg/x' };
  const stream = { name: 'Cine', title: 'Cine', url: 'https://cdn.example/c.mp4', behaviorHints: {} };
  annotateHaloMeta(stream, { sizeBytes: 750000000 });
  applyHalo([embed, stream], { halo: 'full' });
  assert.equal(embed.name, 'Discord');
  assert.equal(stream.name, '✦ Cine · 715 MB');
  assert.equal(stream.behaviorHints.videoSize, 750000000);
  // Los metadatos de la sonda no se serializan al cliente.
  assert.equal(JSON.stringify(stream).includes('halo'), false);
  assert.equal(Object.keys(stream).includes('sizeBytes'), false);
  assert.ok(stream[HALO_META]);
});

test('la sonda mide el tamaño exacto del archivo (Content-Range y Content-Length)', async () => {
  const fetchImpl = server({
    'cdn.example/exact.mp4': (_url, init) => {
      const range = init.headers?.Range || init.headers?.range;
      if (range) {
        return new Response(MP4_HEAD, {
          status: 206,
          headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-65535/2147483648' },
        });
      }
      return new Response(MP4_HEAD, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': '2147483648' } });
    },
    'cdn.example/plain.mp4': () => new Response(MP4_HEAD, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '900000000' },
    }),
  });
  const streams = [
    { name: 'Cine · MP4', title: 'Dune', url: 'https://cdn.example/exact.mp4' },
    { name: 'Cine · MP4', title: 'Dune 2', url: 'https://cdn.example/plain.mp4' },
  ];
  const { streams: kept, stats } = await validateStreams(streams, { fetchImpl, timeoutMs: 500, strict: false });
  assert.equal(stats.ok, 2);
  assert.equal(kept[0].behaviorHints.videoSize, 2147483648);
  assert.equal(kept[1].behaviorHints.videoSize, 900000000);
  assert.equal(streamWeight(kept[0]).text, '2 GB');
  assert.equal(streamWeight(kept[1]).text, '858 MB');
});

test('la sonda saca la altura y el bitrate del master HLS', async () => {
  const fetchImpl = server({
    'cdn.example/master.m3u8': () => new Response(MASTER, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'cdn.example/1080/index.m3u8': () => new Response(MEDIA, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'cdn.example/720/index.m3u8': () => new Response(MEDIA, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'cdn.example/1080/seg1.ts': () => new Response(MP4_HEAD, { status: 200, headers: { 'content-type': 'video/mp2t' } }),
    'cdn.example/720/seg1.ts': () => new Response(MP4_HEAD, { status: 200, headers: { 'content-type': 'video/mp2t' } }),
  });
  const stream = { name: 'Cine · HLS', title: 'Dune', url: 'https://cdn.example/master.m3u8' };
  const { streams: kept } = await validateStreams([stream], { fetchImpl, timeoutMs: 600, strict: false });
  assert.equal(kept.length, 1);
  assert.equal(streamQuality(kept[0]), '1080p');
  assert.equal(streamWeight(kept[0]).text, '≈2.4 GB/h');
});

test('el pipeline aplica halo solo cuando la opción está activa', async () => {
  const direct = {
    name: 'Cine · MP4 · 720p',
    title: 'Dune',
    url: 'https://cdn.example/film.mp4',
    behaviorHints: { videoSize: 1610612736 },
  };
  const plain = await finalizeStreamPipeline([{ ...direct }], { validateMs: 0 });
  assert.equal(plain[0].name, 'Cine · MP4 · 720p', 'sin modo no se adorna nada');
  assert.equal(plain[0].title, 'Dune');

  const pretty = await finalizeStreamPipeline([{ ...direct }], { validateMs: 0, halo: 'full' });
  assert.equal(pretty[0].name, '✦ Cine · 720p · 1.5 GB');
  assert.match(pretty[0].title, /^🎬 Dune/);
  assert.match(pretty[0].title, /💾 1\.5 GB/);

  const compact = await finalizeStreamPipeline([{ ...direct }], { validateMs: 0, halo: 'compact' });
  assert.equal(compact[0].name, 'Cine · 720p · 1.5 GB');
  assert.equal(Object.keys(compact[0]).includes('truncated'), false);
});

test('un stream bloqueado al servidor se anuncia también con el halo apagado', async () => {
  const direct = { name: 'FanPelis · 1080p', title: 'FanPelis', url: 'https://cdn.example/wall.mp4' };
  // CDN que responde 403 a la sonda: el stream se rescata y se marca.
  const fetchImpl = async () => new Response('denied', { status: 403 });
  // Con halo: pastilla de advertencia en la descripción.
  const pretty = await finalizeStreamPipeline([{ ...direct }], { validateMs: 3000, fetchImpl, halo: 'full' });
  assert.equal(pretty.length, 1);
  assert.equal(isUnverifiedStream(pretty[0]), true);
  assert.match(pretty[0].title, /sin verificar/);
  // Sin halo: nadie compone el título, así que la nota se añade como línea.
  const plain = await finalizeStreamPipeline([{ ...direct }], { validateMs: 3000, fetchImpl, halo: 'off' });
  assert.match(plain[0].title, /el servidor no pudo comprobarlo/);
  // Y un stream verificado (o sin bloqueo) no se toca.
  const okFetch = async () => new Response(MP4_HEAD, { status: 206, headers: { 'content-type': 'video/mp4' } });
  const verified = await finalizeStreamPipeline([{ ...direct }], { validateMs: 3000, fetchImpl: okFetch, halo: 'off' });
  assert.equal(verified[0].unverified, undefined);
});
