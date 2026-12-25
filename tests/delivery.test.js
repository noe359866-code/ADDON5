// Política de entrega (src/delivery.js): la aduana común por la que pasan
// TODOS los streams antes de salir. Lo que se prueba aquí es lo que el
// usuario ve en Stremio: que no haya anuncios ni embeds, que lo que aparece
// se pueda abrir y que las cabeceras nativas se declaren bien.
import test from 'node:test';
import assert from 'node:assert/strict';
import { enforceDeliveryPolicy, isAdLikeUrl, normalizeStream, rejectReason, sanitizeRequestHeaders } from '../src/delivery.js';
import { validateStreams } from '../src/validate.js';
import { createMetrics } from '../src/metrics.js';
import { extractTwoEmbedCandidates, resolveTwoEmbed } from '../src/twoembed.js';

const stream = (overrides = {}) => ({ name: 'Cine · HLS', title: 'Título', url: 'https://cdn.example/movie.m3u8', ...overrides });

test('un directo normal se entrega tal cual (HLS, sin cabeceras nativas)', () => {
  const [out] = enforceDeliveryPolicy([stream()]);
  assert.equal(out.url, 'https://cdn.example/movie.m3u8');
  assert.equal(out.name, 'Cine · HLS');
  assert.equal(out.behaviorHints.notWebReady, false);
});

test('los embeds (externalUrl) nunca se entregan', () => {
  const out = enforceDeliveryPolicy([
    { name: 'Embed', title: 'x', externalUrl: 'https://player.example/embed/1' },
    stream(),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://cdn.example/movie.m3u8');
  assert.equal(rejectReason({ name: 'Embed', externalUrl: 'https://player.example/embed/1' }), 'embed');
});

test('los anuncios se descartan: red de publicidad, ruta de anuncio y nombre de anuncio', () => {
  assert.equal(isAdLikeUrl('https://ads.doubleclick.net/video/ad.mp4'), true);
  assert.equal(isAdLikeUrl('https://cdn.example/ads/pre-roll.mp4'), true);
  assert.equal(isAdLikeUrl('https://cdn.example/movie.m3u8'), false);
  assert.equal(rejectReason(stream({ url: 'https://cdn.example/ads/intro.mp4' })), 'ad');
  assert.equal(rejectReason(stream({ url: 'https://cdn.example/promo/spot.mp4' })), 'ad');
  assert.equal(rejectReason(stream({ name: 'Cine · Advertisement', url: 'https://cdn.example/x.mp4' })), 'ad');
  assert.equal(rejectReason(stream({ title: 'Pre-roll', url: 'https://cdn.example/x.mp4' })), 'ad');
  // Un título legítimo con «ad» como palabra no se confunde con un anuncio.
  assert.equal(rejectReason(stream({ title: 'Ad Astra', url: 'https://cdn.example/x.mp4' })), '');
});

test('avances y muestras no se entregan; páginas sin medio tampoco', () => {
  assert.equal(rejectReason(stream({ url: 'https://cdn.example/Film.trailer.mp4' })), 'trailer');
  assert.equal(rejectReason(stream({ url: 'https://cdn.example/Film.sample.mkv' })), 'trailer');
  assert.equal(rejectReason(stream({ url: 'https://site.example/embed/abc' })), 'page');
  assert.equal(rejectReason(stream({ url: 'https://site.example/ver/pelicula' })), '');
  // «preview» en la ruta no descarta: algunos hosts lo usan para el archivo completo.
  assert.equal(rejectReason(stream({ url: 'https://cdn.example/preview/1012/master.m3u8' })), '');
  // Con evidencia de formato manda el formato, aunque la ruta parezca de página.
  assert.equal(rejectReason(stream({ url: 'https://site.example/watch/abc.m3u8' })), '');
});

test('URLs no entregables (privadas, con credenciales o esquemas raros) se caen', () => {
  assert.equal(rejectReason(stream({ url: 'http://127.0.0.1/master.m3u8' })), 'unsafe');
  assert.equal(rejectReason(stream({ url: 'http://169.254.169.254/latest/meta-data' })), 'unsafe');
  assert.equal(rejectReason(stream({ url: 'https://user:pass@cdn.example/movie.m3u8' })), 'unsafe');
  assert.equal(rejectReason(stream({ url: 'javascript:alert(1)' })), 'unsafe');
  assert.equal(rejectReason(stream({ url: '' })), 'invalid');
});

test('notWebReady se recalcula: Referer nativo sí, UA de navegador no, UA de player sí', () => {
  const withReferer = normalizeStream(stream({ behaviorHints: { notWebReady: false, proxyHeaders: { request: { Referer: 'https://site.example/' } } } }));
  assert.equal(withReferer.behaviorHints.notWebReady, true, 'un Referer solo lo puede poner el cliente nativo');
  assert.deepEqual(withReferer.behaviorHints.proxyHeaders.request, { Referer: 'https://site.example/' });

  const browserUa = normalizeStream(stream({ behaviorHints: { notWebReady: true, proxyHeaders: { request: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/137.0.0.0 Safari/537.36' } } } }));
  assert.equal(browserUa.behaviorHints.notWebReady, false, 'el navegador puede usar su propio UA');

  const playerUa = normalizeStream(stream({ behaviorHints: { proxyHeaders: { request: { 'User-Agent': 'okhttp/4.12.0' } } } }));
  assert.equal(playerUa.behaviorHints.notWebReady, true, 'un UA de reproductor solo lo manda Stremio nativo');

  const plain = normalizeStream(stream({ behaviorHints: { notWebReady: true } }));
  assert.equal(plain.behaviorHints.notWebReady, false, 'un true de más se corrige');
  assert.equal(plain.behaviorHints.proxyHeaders, undefined);
});

test('cabeceras de reproducción saneadas: fuera Host/Range y cualquier CRLF', () => {
  const headers = sanitizeRequestHeaders({
    Referer: 'https://site.example/',
    Host: 'evil.example',
    Range: 'bytes=0-1',
    'X-Bad': 'a\r\nInjected: 1',
    'X-Ok': 'valor',
    'X-Number': 7,
  });
  assert.deepEqual(headers, { Referer: 'https://site.example/', 'X-Ok': 'valor' });
});

test('DASH se entrega al final, marcado y con el formato en el nombre; dropDash lo elimina', () => {
  const mpd = { name: 'DramaHQ', title: 'x', url: 'https://cdn.example/dash/index.mpd' };
  const out = enforceDeliveryPolicy([mpd, stream()]);
  assert.equal(out.length, 2);
  assert.equal(out[0].url, 'https://cdn.example/movie.m3u8', 'el HLS va primero');
  assert.equal(out[1].name, 'DramaHQ · DASH');
  assert.equal(out[1].behaviorHints.notWebReady, true);

  const dropped = enforceDeliveryPolicy([mpd, stream()], { dropDash: true });
  assert.deepEqual(dropped.map((entry) => entry.url), ['https://cdn.example/movie.m3u8']);
});

test('subtítulos: solo urls públicas, idioma siempre presente y etiquetas propias conservadas', () => {
  const out = normalizeStream(stream({
    subtitles: [
      { url: 'https://subs.example/en.vtt', lang: 'en', label: 'English' },
      { url: 'https://subs.example/es.vtt', language: 'es' },
      { url: 'http://127.0.0.1/privado.vtt', lang: 'es' },
      'https://subs.example/plano.vtt',
    ],
  }));
  assert.equal(out.subtitles.length, 3);
  assert.deepEqual(out.subtitles[0], { url: 'https://subs.example/en.vtt', lang: 'en', label: 'English', id: 'en-0' });
  assert.equal(out.subtitles[1].lang, 'es');
  assert.equal(out.subtitles[2].lang, 'und');
});

test('la base propia del add-on (localhost en desarrollo) no se descarta como URL interna', () => {
  const local = 'http://localhost:7000/media/uniquestream/abc/master.m3u8';
  assert.equal(rejectReason({ name: 'UniqueStream', url: local }), 'unsafe');
  assert.equal(rejectReason({ name: 'UniqueStream', url: local }, { publicBase: 'http://localhost:7000' }), '');
  assert.equal(rejectReason({ name: 'Otro', url: 'http://localhost:9999/x.m3u8' }, { publicBase: 'http://localhost:7000' }), 'unsafe');
});

test('el resumen de la política queda en la traza', () => {
  const trace = [];
  enforceDeliveryPolicy([
    stream(),
    { name: 'Embed', externalUrl: 'https://player.example/embed/1' },
    stream({ url: 'https://cdn.example/ads/spot.mp4' }),
  ], {}, trace);
  assert.ok(trace.some((line) => /entrega: descartados 1 embeds, 1 anuncios/.test(line)), trace.join('\n'));
  assert.ok(trace.some((line) => /entrega: 1 directos listos/.test(line)), trace.join('\n'));
});

test('último recurso de la validación: sin verificados se entregan los dudosos, nunca los muertos', async () => {
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes('maybe')) return new Response('denied', { status: 403 });
    if (href.includes('dead')) return new Response('gone', { status: 410 });
    throw new Error('sin red');
  };
  const input = [
    { name: 'maybe', url: 'https://cdn.example/maybe.mp4' },
    { name: 'dead', url: 'https://cdn.example/dead.mp4' },
  ];
  const { streams, stats } = await validateStreams(input, { fetchImpl, budgetMs: 3000 });
  assert.deepEqual(streams.map((entry) => entry.name), ['maybe']);
  assert.equal(stats.fallback, 1);
  // Solo el muerto queda como descartado: el dudoso entregado se descuenta.
  assert.equal(stats.discarded, 1);

  // Con un verificado en la lista no hay último recurso: se mantiene estricto.
  const withGood = await validateStreams(
    [{ name: 'maybe', url: 'https://cdn.example/maybe.mp4' }, { name: 'good', url: 'https://cdn.example/good.mp4' }],
    { fetchImpl: async (url) => (String(url).includes('good')
      ? new Response(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), { status: 206 })
      : new Response('denied', { status: 403 })), budgetMs: 3000 },
  );
  assert.deepEqual(withGood.streams.map((entry) => entry.name), ['good']);
  assert.equal(withGood.stats.fallback, undefined);

  // Y se puede apagar el último recurso.
  const off = await validateStreams(input, { fetchImpl, budgetMs: 3000, fallback: false });
  assert.deepEqual(off.streams, []);
});

test('2Embed solo entrega candidatos con formato real y con las cabeceras del embed', async () => {
  const html = `<script>
    var a = "/assets/player.js";            // no es medio
    var b = "//cdn-2e.example/h/master.m3u8?token=1";  // HLS válido (protocol-relative)
    var c = "https://cdn-2e.example/movie.mp4";        // MP4 válido
    var d = "https://cdn-2e.example/embed/page";       // página
  </script>`;
  const fetchImpl = async (url) => (String(url).includes('2embed.cc')
    ? new Response(html, { headers: { 'content-type': 'text/html' } })
    : new Response('', { status: 404 }));

  const candidates = extractTwoEmbedCandidates(html, 'https://2embed.cc/embed/tt0137523');
  assert.deepEqual(candidates.map((media) => media.format), ['HLS', 'MP4']);

  const streams = await resolveTwoEmbed('movie', 'tt0137523', { fetchImpl });
  assert.equal(streams.length, 2);
  assert.ok(streams.every((entry) => entry.name.startsWith('2Embed')));
  assert.equal(streams[0].url, 'https://cdn-2e.example/h/master.m3u8?token=1');
  assert.deepEqual(streams[0].behaviorHints.proxyHeaders.request, { Referer: 'https://2embed.cc/embed/tt0137523' });
  assert.equal(streams[0].behaviorHints.notWebReady, true, 'el Referer exige cliente nativo');
});

test('2Embed no inventa nada sin medio en la página ni cruza el deadline', async () => {
  const sinMedio = await resolveTwoEmbed('movie', 'tt0137523', {
    fetchImpl: async () => new Response('<html><div id="player"></div></html>'),
  });
  assert.deepEqual(sinMedio, []);

  const caducado = await resolveTwoEmbed('movie', 'tt0137523', {
    deadlineAt: Date.now() - 1000,
    fetchImpl: async () => { throw new Error('no debería llamarse'); },
  });
  assert.deepEqual(caducado, []);
});

test('las métricas separan «responde vacío» de «falla» por proveedor', () => {
  const metrics = createMetrics();
  metrics.countProvider('movy', { streams: 3 });
  metrics.countProvider('movy', { streams: 0 });
  metrics.countProvider('bingebox', { error: true, streams: 0 });
  const snapshot = metrics.snapshot();
  assert.deepEqual(snapshot.providerYield.movy, { calls: 2, streams: 3, empty: 1, errors: 0 });
  assert.deepEqual(snapshot.providerYield.bingebox, { calls: 1, streams: 0, empty: 0, errors: 1 });
});
