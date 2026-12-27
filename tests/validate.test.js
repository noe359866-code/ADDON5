// Tests de la validación de streams (src/validate.js) y de su integración
// en resolveStreams: fuentes vivas verificadas, dudosos conservados detrás
// y muertos objetivos (404/410, errores HTML/JSON, vacíos, segmentos
// caídos) descartados. Todo con fetch simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { probeStream, validateStreams, containerOf } from '../src/validate.js';
import { resolveStreams } from '../src/resolve.js';
import { annotateSource, isUnverifiedStream, streamSourceOf } from '../src/provider-common.js';
import { haloLabels } from '../src/presentation.js';
import { createMetrics } from '../src/metrics.js';

function bytesResponse(body, { status = 200, contentType = 'video/mp4' } = {}) {
  return new Response(body, { status, headers: { 'content-type': contentType } });
}

function mp4Bytes() {
  const head = Buffer.alloc(64, 0);
  head.write('ftypisom', 4, 'ascii');
  return head;
}

function mkvBytes() {
  return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60, 0)]);
}

const MEDIA_PLAYLIST = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXTINF:6.0,
seg1.ts
#EXT-X-ENDLIST
`;

const MASTER_PLAYLIST = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
`;

function router(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(url, init);
    if (route instanceof Response) return route;
    return bytesResponse('not found', { status: 404, contentType: 'text/html' });
  };
  return { calls, fetchImpl };
}

test('containerOf reconoce las cabeceras de contenedor habituales', () => {
  assert.equal(containerOf(mkvBytes()), 'mkv');
  assert.equal(containerOf(mp4Bytes()), 'mp4');
  const avi = Buffer.alloc(32, 0);
  avi.write('RIFF', 0, 'ascii');
  avi.write('AVI ', 8, 'ascii');
  assert.equal(containerOf(avi), 'avi');
  const ts = Buffer.alloc(376, 0);
  ts[0] = 0x47;
  ts[188] = 0x47;
  assert.equal(containerOf(ts), 'ts');
  assert.equal(containerOf(Buffer.from([0xff, 0xf1, 0x50])), 'aac');
  assert.equal(containerOf(Buffer.from('<html>nope</html>')), null);
  assert.equal(containerOf(Buffer.alloc(0)), null);
});

test('archivo MP4/MKV vivo con magia válida → ok', async () => {
  const { fetchImpl } = mockOk();
  function mockOk() {
    return router({
      'cdn.example/v.mp4': () => bytesResponse(mp4Bytes(), { status: 206 }),
      'cdn.example/v.mkv': () => bytesResponse(mkvBytes(), { status: 200, contentType: 'video/x-matroska' }),
    });
  }
  assert.equal(await probeStream({ url: 'https://cdn.example/v.mp4' }, { fetchImpl }), 'ok');
  assert.equal(await probeStream({ url: 'https://cdn.example/v.mkv' }, { fetchImpl }), 'ok');
});

test('404/410 → dead; 403/red caída → inconclusive (no se tira por sospecha)', async () => {
  const { fetchImpl } = router({
    'cdn.example/gone.mp4': () => bytesResponse('gone', { status: 410 }),
    'cdn.example/missing.mp4': () => bytesResponse('nope', { status: 404 }),
    'cdn.example/blocked.mp4': () => bytesResponse('forbidden', { status: 403 }),
    'cdn.example/down.mp4': () => { throw new Error('ECONNRESET'); },
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/gone.mp4' }, { fetchImpl }), 'dead');
  assert.equal(await probeStream({ url: 'https://cdn.example/missing.mp4' }, { fetchImpl }), 'dead');
  assert.equal(await probeStream({ url: 'https://cdn.example/blocked.mp4' }, { fetchImpl }), 'inconclusive');
  assert.equal(await probeStream({ url: 'https://cdn.example/down.mp4' }, { fetchImpl }), 'inconclusive');
});

test('página HTML o JSON de error con 200, y cuerpo vacío → dead', async () => {
  const { fetchImpl } = router({
    'cdn.example/fake.mp4': () => bytesResponse('<!DOCTYPE html><html>error</html>', { status: 200, contentType: 'text/html' }),
    'cdn.example/json.mp4': () => bytesResponse('{"error":"not found"}', { status: 200, contentType: 'application/json' }),
    'cdn.example/empty.mp4': () => bytesResponse(Buffer.alloc(0), { status: 200 }),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/fake.mp4' }, { fetchImpl }), 'dead');
  assert.equal(await probeStream({ url: 'https://cdn.example/json.mp4' }, { fetchImpl }), 'dead');
  assert.equal(await probeStream({ url: 'https://cdn.example/empty.mp4' }, { fetchImpl }), 'dead');
});

test('HLS media playlist con segmento vivo → ok; segmento 410 → dead', async () => {
  const ok = router({
    'hls.example/v.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'hls.example/seg1.ts': () => bytesResponse(Buffer.from([0x47, 0x40]), { status: 206, contentType: 'video/mp2t' }),
  });
  assert.equal(await probeStream({ url: 'https://hls.example/v.m3u8' }, { fetchImpl: ok.fetchImpl }), 'ok');

  const deadSeg = router({
    'hls.example/v.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'hls.example/seg1.ts': () => bytesResponse('gone', { status: 410 }),
  });
  assert.equal(await probeStream({ url: 'https://hls.example/v.m3u8' }, { fetchImpl: deadSeg.fetchImpl }), 'dead');
});

test('HLS master: sigue la variante y confirma su segmento', async () => {
  const { fetchImpl } = router({
    'hls.example/master.m3u8': () => bytesResponse(MASTER_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'hls.example/low.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'hls.example/seg1.ts': () => bytesResponse(Buffer.from([0x47]), { status: 206 }),
  });
  assert.equal(await probeStream({ url: 'https://hls.example/master.m3u8' }, { fetchImpl }), 'ok');
});

test('las cabeceras de reproducción del stream se usan al sondear', async () => {
  const { fetchImpl } = router({
    'cdn.example/prot.mp4': (url, init) => (init?.headers?.Referer === 'https://site.example/watch'
      ? bytesResponse(mp4Bytes(), { status: 206 })
      : bytesResponse('denied', { status: 403 })),
  });
  const stream = {
    url: 'https://cdn.example/prot.mp4',
    behaviorHints: { proxyHeaders: { request: { Referer: 'https://site.example/watch' } } },
  };
  assert.equal(await probeStream(stream, { fetchImpl }), 'ok');
});

test('la sonda envía Accept-Language a CDNs que lo requieren', async () => {
  const { calls, fetchImpl } = router({
    'cdn.example/fastream.m3u8': (url, init) => (init?.headers?.['Accept-Language']
      ? bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' })
      : bytesResponse('denied', { status: 403, contentType: 'text/html' })),
    'cdn.example/seg1.ts': () => bytesResponse(Buffer.from([0x47]), { status: 206, contentType: 'video/mp2t' }),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/fastream.m3u8' }, { fetchImpl }), 'ok');
  assert.ok(calls.length > 0);
  assert.ok(calls.every((call) => call.init?.headers?.['Accept-Language']));
});

test('validateStreams descarta muertos y ordena verificados → bloqueados → externos', async () => {
  const { calls, fetchImpl } = router({
    'cdn.example/good.mp4': () => bytesResponse(mp4Bytes(), { status: 206 }),
    'cdn.example/dead.mp4': () => bytesResponse('gone', { status: 410 }),
    'cdn.example/maybe.mp4': () => bytesResponse('denied', { status: 403 }),
  });
  const input = [
    { name: 'dead', url: 'https://cdn.example/dead.mp4' },
    { name: 'maybe', url: 'https://cdn.example/maybe.mp4' },
    { name: 'embed', externalUrl: 'https://player.example/embed/1' },
    { name: 'good', url: 'https://cdn.example/good.mp4' },
  ];
  const { streams, stats } = await validateStreams(input, { fetchImpl, budgetMs: 5000, strict: false });
  assert.deepEqual(streams.map((s) => s.name), ['good', 'maybe', 'embed']);
  // El 403 es «nos bloquea a nosotros» (blocked), no «dudoso»: se entrega con
  // aviso incluso en modo estricto, y cuenta aparte en las estadísticas.
  assert.deepEqual(stats, { ok: 1, blocked: 1, rescued: 1, inconclusive: 0, external: 1, discarded: 1, redirects: 0 });
  // El embed externo jamás se sondea.
  assert.ok(!calls.some((c) => c.url.host === 'player.example'));
});

test('con presupuesto agotado lo no sondeado queda dudoso, no muerto', async () => {
  const hanging = async () => new Promise(() => {});
  const { streams, stats } = await validateStreams(
    [{ name: 'slow', url: 'https://cdn.example/slow.mp4' }],
    { fetchImpl: hanging, budgetMs: 60, timeoutMs: 5000, strict: false },
  );
  assert.equal(streams.length, 1);
  assert.equal(stats.inconclusive, 1);
  assert.equal(stats.discarded, 0);
});

// VixSrc hace de fuente con un directo (API → embed → máster): es la cadena
// más corta que sigue viva en el catálogo para probar el sondeo integrado.
function vixsrcRoutes(master) {
  return {
    'vixsrc.to/api/movie/550': () => bytesResponse(JSON.stringify({ src: '/embed/170060?token=tok&expires=99' }), { contentType: 'application/json' }),
    'vixsrc.to/embed/170060': () => bytesResponse(JSON.stringify({ token: 'tok', expires: '99', masterPlaylist: { url: master } }), { contentType: 'text/html' }),
  };
}

test('integración: resolveStreams descarta el directo muerto de VixSrc y conserva el vivo', async () => {
  const dead = router({
    ...vixsrcRoutes('https://cdn.example/dead.m3u8'),
    'cdn.example/dead.m3u8': () => bytesResponse('gone', { status: 410 }),
  });
  const outDead = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vixsrc'],
    fetchImpl: dead.fetchImpl,
    deadlineMs: 4000,
  });
  assert.equal(outDead.filter((s) => s.name.startsWith('VixSrc')).length, 0, JSON.stringify(outDead));

  const alive = router({
    ...vixsrcRoutes('https://cdn.example/ok.m3u8'),
    'cdn.example/ok.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'cdn.example/seg1.ts': () => bytesResponse(Buffer.from([0x47]), { status: 206 }),
  });
  const outAlive = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vixsrc'],
    fetchImpl: alive.fetchImpl,
    deadlineMs: 4000,
  });
  assert.equal(outAlive.filter((s) => s.name.startsWith('VixSrc')).length, 1, JSON.stringify(outAlive));
});

test('integración: validateMs 0 desactiva el sondeo (el muerto se entrega)', async () => {
  const dead = router({
    ...vixsrcRoutes('https://cdn.example/dead.m3u8'),
    'cdn.example/dead.m3u8': () => bytesResponse('gone', { status: 410 }),
  });
  const out = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vixsrc'],
    fetchImpl: dead.fetchImpl,
    deadlineMs: 4000,
    validateMs: 0,
  });
  assert.equal(out.filter((s) => s.name.startsWith('VixSrc')).length, 1);
});


test('una redirección 3xx descarta el stream aunque el destino final sea válido', async () => {
  const fetchImpl = async (url, init) => {
    if (init?.redirect === 'manual') {
      return new Response(null, { status: 302, headers: { location: 'https://cdn.example/final.mp4' } });
    }
    return bytesResponse(mp4Bytes());
  };
  assert.equal(await probeStream({ url: 'https://cdn.example/redir.mp4' }, { fetchImpl }), 'dead');
  assert.equal(await probeStream({ url: 'https://cdn.example/redir.mp4' }, { fetchImpl, allowRedirects: true }), 'ok');
});

test('un máster HLS que redirige se descarta; con allowRedirects se verifica', async () => {
  const { fetchImpl } = router({
    'cdn.example/redir-master.m3u8': (_url, init) => (init?.redirect === 'manual'
      ? new Response(null, { status: 301, headers: { location: 'https://cdn.example/master.m3u8' } })
      : bytesResponse(MASTER_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' })),
    'cdn.example/low.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'cdn.example/seg1.ts': () => bytesResponse(Buffer.from([0x47]), { status: 206 }),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/redir-master.m3u8' }, { fetchImpl }), 'dead');
  assert.equal(await probeStream({ url: 'https://cdn.example/redir-master.m3u8' }, { fetchImpl, allowRedirects: true }), 'ok');
});

test('un segmento HLS que redirige también descarta el stream', async () => {
  const { fetchImpl } = router({
    'cdn.example/list.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
    'cdn.example/seg1.ts': () => new Response(null, { status: 302, headers: { location: 'https://cdn.example/seg-final.ts' } }),
  });
  assert.equal(await probeStream({ url: 'https://cdn.example/list.m3u8' }, { fetchImpl }), 'dead');
});

test('validateStreams estricto (defecto): fuera dudosos reales y redirigidos; dentro verificados, externos y bloqueados', async () => {
  const { fetchImpl } = router({
    'cdn.example/good.mp4': () => bytesResponse(mp4Bytes(), { status: 206 }),
    'cdn.example/maybe.mp4': () => bytesResponse('denied', { status: 403 }),
    'cdn.example/redir.mp4': () => new Response(null, { status: 302, headers: { location: 'https://cdn.example/good.mp4' } }),
  });
  const input = [
    { name: 'maybe', url: 'https://cdn.example/maybe.mp4' },
    { name: 'redir', url: 'https://cdn.example/redir.mp4' },
    { name: 'embed', externalUrl: 'https://player.example/embed/1' },
    { name: 'good', url: 'https://cdn.example/good.mp4' },
  ];
  const { streams, stats } = await validateStreams(input, { fetchImpl, budgetMs: 5000 });
  assert.deepEqual(streams.map((s) => s.name), ['good', 'maybe', 'embed']);
  assert.deepEqual(stats, { ok: 1, blocked: 1, rescued: 1, inconclusive: 0, external: 1, discarded: 1, redirects: 1 });
  // El rescatado lleva su marca (el halo la pinta como «⚠️ sin verificar») y
  // sobrevive al JSON de la caché para que el aviso no se pierda al servirla.
  assert.equal(isUnverifiedStream(streams[1]), true);
  assert.equal(isUnverifiedStream(streams[0]), false);
  assert.equal(isUnverifiedStream(JSON.parse(JSON.stringify(streams[1]))), true);

  // Sin modo estricto el resultado es el mismo: un 403 no se «arregla» por
  // aflojar el filtro, se entrega en ambos modos con el cupo de rescate.
  const lax = await validateStreams(input, { fetchImpl, budgetMs: 5000, strict: false });
  assert.deepEqual(lax.streams.map((s) => s.name), ['good', 'maybe', 'embed']);
  assert.deepEqual(lax.stats, stats);
});

test('integración: un directo que redirige se descarta aunque el destino responda', async () => {
  const redir = router({
    '2embed.cc/embed/tt0137523': () => bytesResponse('<script>var s="https://cdn.example/redir.m3u8";</script>', { contentType: 'text/html' }),
    'cdn.example/redir.m3u8': () => new Response(null, { status: 302, headers: { location: 'https://cdn.example/ok.m3u8' } }),
    'cdn.example/ok.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'application/vnd.apple.mpegurl' }),
  });
  const out = await resolveStreams('movie', 'tt0137523', {
    providers: ['2embed'],
    fetchImpl: redir.fetchImpl,
    deadlineMs: 4000,
  });
  assert.equal(out.filter((s) => s.name.startsWith('2Embed')).length, 0, JSON.stringify(out));
});

test('un 403 ya no borra al proveedor: se entrega lo bloqueado, con cupo por proveedor', async () => {
  const { fetchImpl } = router({
    'cdn.example/wall.mp4': () => bytesResponse('denied', { status: 403 }),
    'cdn.example/good.mp4': () => bytesResponse(mp4Bytes(), { status: 206 }),
  });
  const input = [
    { name: 'latino', url: 'https://cdn.example/wall.mp4', provider: 'fanpelis' },
    { name: 'latino-2', url: 'https://cdn.example/wall.mp4', provider: 'fanpelis' },
    { name: 'latino-3', url: 'https://cdn.example/wall.mp4', provider: 'fanpelis' },
    { name: 'inglés', url: 'https://cdn.example/good.mp4', provider: 'netmirror' },
  ];
  const { streams, stats } = await validateStreams(input, { fetchImpl, budgetMs: 5000 });
  // El verificado manda; del proveedor bloqueado entran dos (cupo por defecto),
  // nunca tres: el rescate no inunda la lista.
  assert.deepEqual(streams.map((s) => s.name), ['inglés', 'latino', 'latino-2']);
  assert.equal(stats.rescued, 2);
  assert.equal(stats.blocked, 3);
  assert.equal(stats.discarded, 0);

  // Cupo 0 = comportamiento antiguo (estricto descarta todo lo bloqueado).
  const off = await validateStreams(input, { fetchImpl, budgetMs: 5000, blockedPerProvider: 0 });
  assert.deepEqual(off.streams.map((s) => s.name), ['inglés']);
  assert.equal(off.stats.rescued, undefined);

  // Cupo 1 por proveedor.
  const one = await validateStreams(input, { fetchImpl, budgetMs: 5000, blockedPerProvider: 1 });
  assert.deepEqual(one.streams.map((s) => s.name), ['inglés', 'latino']);
});

test('un 5xx no se rescata: es fallo del sitio, no un muro contra nuestra IP', async () => {
  const { fetchImpl } = router({ 'cdn.example/boom.mp4': () => bytesResponse('boom', { status: 503 }) });
  const { streams, stats } = await validateStreams(
    [{ name: 'boom', url: 'https://cdn.example/boom.mp4', provider: 'p' }],
    { fetchImpl, budgetMs: 3000, fallback: false },
  );
  assert.deepEqual(streams, []);
  assert.equal(stats.blocked, 0);
  assert.equal(stats.inconclusive, 1);
});

test('un timeout de la sonda sí se rescata: puede ser la IP del servidor', async () => {
  const { fetchImpl } = router({ 'cdn.example/slow.mp4': () => { throw new Error('ETIMEDOUT'); } });
  const { streams, stats } = await validateStreams(
    [{ name: 'slow', url: 'https://cdn.example/slow.mp4', provider: 'pelisjuanita' }],
    { fetchImpl, budgetMs: 3000 },
  );
  assert.deepEqual(streams.map((s) => s.name), ['slow']);
  assert.equal(stats.rescued, 1);
});

test('annotateSource no se serializa y agrupa el rescate por proveedor real', async () => {
  const stream = annotateSource({ name: 'algo', url: 'https://cdn.example/x.mp4' }, 'cuevanas3');
  assert.equal(streamSourceOf(stream), 'cuevanas3');
  assert.ok(!Object.keys(stream).some((key) => key.includes('Source')), 'la marca es invisible para la API');
  assert.equal(JSON.parse(JSON.stringify(stream)).name, 'algo');
  // Sin marca se cae al `provider` del stream (compatibilidad).
  assert.equal(streamSourceOf({ provider: 'flixlatam' }), 'flixlatam');
});

test('el halo pinta «sin verificar» en el rescatado, y con halo apagado va como nota', async () => {
  const { fetchImpl } = router({ 'cdn.example/wall.mp4': () => bytesResponse('denied', { status: 403 }) });
  const { streams } = await validateStreams(
    [{ name: 'FanPelis · 1080p', url: 'https://cdn.example/wall.mp4', provider: 'fanpelis' }],
    { fetchImpl, budgetMs: 3000 },
  );
  assert.equal(streams.length, 1);
  const { name, title } = haloLabels(streams[0], 'full');
  assert.match(title, /sin verificar/);
  assert.match(name, /FanPelis/);
  // El aviso va antes de calidad/peso para que el recorte no lo coma.
  assert.ok(title.indexOf('sin verificar') < title.indexOf('1080p'), title);
});

test('las métricas cuentan los bloqueados y los rescatados', async () => {
  const metrics = createMetrics();
  const { fetchImpl } = router({ 'cdn.example/wall.mp4': () => bytesResponse('denied', { status: 403 }) });
  const { streams } = await validateStreams([{ name: 'lat', url: 'https://cdn.example/wall.mp4', provider: 'fanpelis' }], { fetchImpl, budgetMs: 3000 });
  metrics.countValidated({ ok: 0, blocked: 1, rescued: 1, discarded: 0, redirects: 0 });
  const snapshot = metrics.snapshot();
  assert.equal(streams.length, 1);
  assert.equal(snapshot.counters.streamBlocked, 1);
  assert.equal(snapshot.counters.streamRescued, 1);
});
