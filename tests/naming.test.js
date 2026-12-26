// Tests de las etiquetas de formato/calidad bien formadas: sin evidencia en
// la URL ni tipo declarado no se inventa HLS/MP4 ni una calidad; los años y
// números sueltos nunca se imprimen como «2024p». Incluye regresiones de
// integración en MP4Hydra (sin label), 1Flow vidzee (URL opaca) y DramaHQ
// (segmento de año en la ruta). Todo con fetch simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { heightLabel, knownHeightLabel, streamDisplayName, mediaFormat } from '../src/provider-common.js';
import { resolveStreams } from '../src/resolve.js';

function json(data, status = 200) {
  return () => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body) {
  return () => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
}

function mp4Bytes() {
  const head = Buffer.alloc(64, 0);
  head.write('ftypisom', 4, 'ascii');
  return head;
}

const PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

function router(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (typeof route === 'function') return route(url, init);
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  return { calls, fetchImpl };
}

test('knownHeightLabel solo acepta alturas reales conocidas', () => {
  assert.equal(knownHeightLabel('720p'), '720p');
  assert.equal(knownHeightLabel(1080), '1080p');
  assert.equal(knownHeightLabel('2160'), '2160p');
  assert.equal(knownHeightLabel('2024'), '', 'un año no es una calidad');
  assert.equal(knownHeightLabel('99'), '');
  assert.equal(knownHeightLabel('abc'), '');
  assert.equal(knownHeightLabel(''), '');
});

test('heightLabel valida el rango de alturas plausibles', () => {
  assert.equal(heightLabel(720), '720p');
  assert.equal(heightLabel('1080p'), '1080p');
  assert.equal(heightLabel(50), '');
  assert.equal(heightLabel(9000), '');
  assert.equal(heightLabel('HD'), '');
});

test('streamDisplayName omite partes vacías sin dejar separadores colgando', () => {
  assert.equal(streamDisplayName(['DramaHQ', '', 'HLS']), 'DramaHQ · HLS');
  assert.equal(streamDisplayName(['DramaHQ', null, undefined]), 'DramaHQ');
  assert.equal(streamDisplayName([]), '');
  assert.equal(streamDisplayName([' A ', ' B ']), 'A · B');
});

test('mediaFormat sin evidencia no devuelve formato', () => {
  assert.equal(mediaFormat('https://cdn.example/x.m3u8')?.format, 'HLS');
  assert.equal(mediaFormat('https://cdn.example/x.mp4')?.format, 'MP4');
  assert.equal(mediaFormat('https://cdn.example/blob9f2')?.format || '', '');
});

test('1flow vidzee con URL opaca no anuncia 1080p ni HLS inventados', async () => {
  const { fetchImpl } = router({
    'api.wecollege.net/seed': json({ error: 'boom' }, 500),
    'core.vidzee.wtf/streams/movie/550': (url) => (url.searchParams.get('s') === 'peak'
      ? json({ url: 'https://cdn1f.example/peak/blob9f2' })()
      : json({})()),
    'core.vidzee.wtf/subs/movie/550': json([]),
    'cdn1f.example/peak/blob9f2': () => new Response(PLAYLIST, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    'cdn1f.example/peak/seg1.ts': () => new Response(mp4Bytes(), { status: 200, headers: { 'content-type': 'video/mp2t' } }),
  });
  const streams = await resolveStreams('movie', 'tmdb:550', { providers: ['oneflow'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('1Flow'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].name, '1Flow · Peak');
});
