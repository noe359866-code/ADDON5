// Extractores por reproductor de la familia Embed69 (MixDrop, VidHide,
// FileLions, LuluStream, Vidmoly, Vidoza, StreamHub, Wolfstream, GoodStream,
// OkRu y StreamLare). Fixtures locales: acreditan el desempaquetado y el
// cableado, no la disponibilidad real de los hosts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHostStream, mediaFromHtml, cleanMediaUrl, hostLabelOf } from '../src/hostextract.js';

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`] ?? routes[`${url.host}${url.pathname}${url.search}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    if (/\.m3u8$/i.test(url.pathname)) {
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', {
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    }
    return html('', 404);
  };
  return { calls, fetchImpl };
}

// Empaquetado inverso mínimo del P.A.C.K.E.R.: cada palabra por su token base36.
function packEval(js, words) {
  let packed = js;
  words.forEach((word, i) => {
    packed = packed.split(word).join(i.toString(36));
  });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

/* --------------------------------- MixDrop ------------------------------- */

test('MixDrop: MDCore empaquetado (nombre de variable variable) → MP4 directo', async () => {
  const page = packEval('MDCore.ref="abc";MDCore.wurl="//cdnmix.example/v.mp4";', ['MDCore.wurl', '//cdnmix.example/v.mp4', 'abc']);
  const { fetchImpl } = mock({ 'mixdrop.co/e/mx1': page });
  const out = await extractHostStream('https://mixdrop.co/e/mx1', 'https://pelispedia.tv/pelicula/x', { fetchImpl });
  assert.equal(out.label, 'MixDrop');
  assert.equal(out.url, 'https://cdnmix.example/v.mp4');
});

test('MixDrop: desde /f/ se pide /e/ y vale el MDCore plano', async () => {
  const { calls, fetchImpl } = mock({ 'mixdrop.to/e/mx2': '<script>MDCore.post="1";MDCore.wurl="//cdnmix.example/w.mp4";</script>' });
  const out = await extractHostStream('https://mixdrop.to/f/mx2', 'https://pelispedia.tv/pelicula/x', { fetchImpl });
  assert.equal(out.url, 'https://cdnmix.example/w.mp4');
  assert.ok(calls.some((c) => c.url.pathname === '/e/mx2'), 'se reescribe /f/ → /e/');
});

/* ---------------------- VidHide, FileLions, LuluStream ------------------- */

test('VidHide: ruta /v/ con sources empaquetados', async () => {
  const media = 'https://cdnvh.example/hls/master.m3u8';
  const { fetchImpl } = mock({
    'vidhide.com/v/vh9': packEval(`sources:[{file:"${media}"}];`, [media, 'sources', 'file']),
    'cdnvh.example/hls/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidhide.com/v/vh9', 'https://pelispedia.tv/pelicula/x', { fetchImpl });
  assert.equal(out.label, 'VidHide');
  assert.equal(out.url, 'https://cdnvh.example/hls/high.m3u8');
});

test('FileLions: /e/ con file: relativo se resuelve contra el host', async () => {
  const { fetchImpl } = mock({
    'filelions.to/v/fl1': '<script>jwplayer("p").setup({sources:[{file:"/hls/play.m3u8"}]});</script>',
    'filelions.to/hls/play.m3u8': MASTER,
  });
  const out = await extractHostStream('https://filelions.to/v/fl1', 'https://flixlatam.com/x', { fetchImpl });
  assert.equal(out.label, 'FileLions');
  assert.equal(out.url, 'https://filelions.to/hls/high.m3u8');
});

test('LuluStream: /d/ con bloque packed y src en comillas simples', async () => {
  const media = 'https://cdnlu.example/v/master.m3u8';
  const { fetchImpl } = mock({
    'lulustream.com/d/lu1': packEval(`sources: [{src:'${media}'}];`, [media, 'sources', 'src']),
    'cdnlu.example/v/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://lulustream.com/d/lu1', 'https://flixlatam.com/x', { fetchImpl });
  assert.equal(out.label, 'LuluStream');
  assert.equal(out.url, 'https://cdnlu.example/v/high.m3u8');
});

/* ------------------- Vidmoly, Vidoza, StreamHub, Wolfstream -------------- */

test('Vidmoly: /embed-<id>.html con file + label', async () => {
  const { fetchImpl } = mock({
    'vidmoly.to/embed-vm1.html': '<script>sources:[{file:"https://cdnvm2.example/hls/x.m3u8",label:"1080p"}]</script>',
    'cdnvm2.example/hls/x.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidmoly.to/embed-vm1.html', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'Vidmoly');
  assert.equal(out.url, 'https://cdnvm2.example/hls/high.m3u8');
});

test('Vidoza: <source src> plano → MP4', async () => {
  const { fetchImpl } = mock({
    'vidoza.net/embed-vd1.html': '<video><source src="https://cdnvd.example/v.mp4" type="video/mp4"></video>',
  });
  const out = await extractHostStream('https://vidoza.net/embed-vd1.html', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'Vidoza');
  assert.equal(out.url, 'https://cdnvd.example/v.mp4');
});

test('StreamHub: file: plano y Referer del host', async () => {
  const { fetchImpl } = mock({ 'streamhub.to/e/sh1': '<script>player.src({file:"https://cdnsh.example/v.mp4"});</script>' });
  const out = await extractHostStream('https://streamhub.to/e/sh1', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'StreamHub');
  assert.equal(out.url, 'https://cdnsh.example/v.mp4');
  assert.equal(out.referer, 'https://streamhub.to/');
});

test('Wolfstream: {file:"…"} empaquetado', async () => {
  const { fetchImpl } = mock({
    'wolfstream.tv/e/wf1': packEval('{file:"https://cdnwf.example/hls/master.m3u8"};', ['https://cdnwf.example/hls/master.m3u8', 'file']),
    'cdnwf.example/hls/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://wolfstream.tv/e/wf1', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'Wolfstream');
  assert.equal(out.url, 'https://cdnwf.example/hls/high.m3u8');
});

/* ---------------------------------- OkRu --------------------------------- */

test('OkRu: metadatos escapados; gana la mejor calidad no móvil', async () => {
  const page = `<script>flashvars = {"metadata":{"videos":[
    {"name":"mobile","url":"https:\\/\\/cdok.example\\/mobile.mp4"},
    {"name":"low","url":"https:\\/\\/cdok.example\\/low.mp4"},
    {"name":"hd","url":"https:\\/\\/cdok.example\\/hd.mp4?token=1\\u0026x=2"}
  ]}};</script>`;
  const { fetchImpl } = mock({ 'ok.ru/videoembed/1': page });
  const out = await extractHostStream('https://ok.ru/videoembed/1', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'OkRu');
  assert.equal(out.url, 'https://cdok.example/hd.mp4?token=1&x=2');
});

test('OkRu: copyright restringido no entrega nada', async () => {
  const { fetchImpl } = mock({ 'ok.ru/videoembed/2': html('{"copyrightsRestricted":true}') });
  const out = await extractHostStream('https://ok.ru/videoembed/2', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out, null);
});

/* -------------------------------- StreamLare ----------------------------- */

test('StreamLare: POST a /api/video/stream/get devuelve el HLS', async () => {
  const { calls, fetchImpl } = mock({
    'streamlare.com/api/video/stream/get': json({ result: { file: 'https://cdnsl.example/hls/master.m3u8' } }),
    'cdnsl.example/hls/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://streamlare.com/e/sl1', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'StreamLare');
  assert.equal(out.url, 'https://cdnsl.example/hls/high.m3u8');
  const postCall = calls.find((c) => c.init?.method === 'POST');
  assert.ok(postCall, 'usa POST');
  assert.match(String(postCall.init.body), /id=sl1/);
});

test('StreamLare: si la API falla se lee la página', async () => {
  const { fetchImpl } = mock({
    'streamlare.com/api/video/stream/get': html('', 500),
    'streamlare.com/e/sl2': '<script>sources:[{file:"https://cdnsl.example/v.mp4"}]</script>',
  });
  const out = await extractHostStream('https://streamlare.com/e/sl2', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.url, 'https://cdnsl.example/v.mp4');
});

/* ------------------------ respaldo y utilidades -------------------------- */

test('VidHide: bloque links hls4 (motor StreamWish) también se lee', async () => {
  const media = 'https://cdnsw2.example/hls/master.m3u8';
  const { fetchImpl } = mock({
    'vidhide.com/e/vh2': packEval(`var links={"hls4":"${media}"};`, [media, 'hls4']),
    'cdnsw2.example/hls/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidhide.com/e/vh2', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'VidHide');
  assert.equal(out.url, 'https://cdnsw2.example/hls/high.m3u8');
});

test('respaldo: si el dedicado no saca medio, el siguiente extractor del host resuelve', async () => {
  // La página no trae medio: sólo el hash de DooPlay que resuelve StreamWish.
  const media = 'https://cdnsw2.example/hls/second.m3u8';
  const { fetchImpl } = mock({
    'vidhide.com/e/vh3': '<script>var h="0123456789abcdef0123456789abcdef";</script>',
    'vidhide.com/v/vh3': '<script>var h="0123456789abcdef0123456789abcdef";</script>',
    'vidhide.com/d/vh3': '<script>var h="0123456789abcdef0123456789abcdef";</script>',
    'vidhide.com/f/vh3': html('', 404),
    'vidhide.com/dl': (url) => (url.searchParams.get('hls4') === '1'
      ? new Response(`{"url":"${media}"}`, { headers: { 'content-type': 'application/json' } })
      : html('', 404)),
    'cdnsw2.example/hls/second.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidhide.com/e/vh3', 'https://pelispedia.tv/x', { fetchImpl });
  assert.equal(out.label, 'VidHide');
  assert.equal(out.url, 'https://cdnsw2.example/hls/high.m3u8');
});

test('mediaFromHtml: og:video:secure_url y rutas relativas', () => {
  assert.deepEqual(mediaFromHtml('<meta property="og:video:secure_url" content="https://cdn.example/v.mp4">', 'https://host.example/x'), { url: 'https://cdn.example/v.mp4' });
  assert.deepEqual(mediaFromHtml('<source src="/v/peli.mkv">', 'https://host.example/embed/1'), { url: 'https://host.example/v/peli.mkv' });
  assert.equal(mediaFromHtml('<script>var ad="https://doubleclick.net/x.m3u8";</script>', 'https://host.example/'), null);
  assert.equal(mediaFromHtml('', 'https://host.example/'), null);
});

test('cleanMediaUrl: escapes y esquemas peligrosos', () => {
  assert.equal(cleanMediaUrl('https:\\/\\/cdn.example\\/v.mp4'), 'https://cdn.example/v.mp4');
  assert.equal(cleanMediaUrl('//cdn.example/v.mp4'), 'https://cdn.example/v.mp4');
  assert.equal(cleanMediaUrl('https://cdn.example/v.mp4?a=1\\u0026b=2'), 'https://cdn.example/v.mp4?a=1&b=2');
  assert.equal(cleanMediaUrl('javascript:alert(1)'), '');
  assert.equal(cleanMediaUrl(''), '');
});

test('hostLabelOf: etiquetas nuevas por host', () => {
  assert.equal(hostLabelOf('https://mixdrop.co/e/x'), 'MixDrop');
  assert.equal(hostLabelOf('https://filelions.to/v/x'), 'FileLions');
  assert.equal(hostLabelOf('https://lulustream.com/d/x'), 'LuluStream');
  assert.equal(hostLabelOf('https://vidmoly.to/embed-x.html'), 'Vidmoly');
  assert.equal(hostLabelOf('https://vidoza.net/embed-x.html'), 'Vidoza');
  assert.equal(hostLabelOf('https://streamhub.to/e/x'), 'StreamHub');
  assert.equal(hostLabelOf('https://wolfstream.tv/e/x'), 'Wolfstream');
  assert.equal(hostLabelOf('https://ok.ru/videoembed/1'), 'OkRu');
  assert.equal(hostLabelOf('https://streamlare.com/e/x'), 'StreamLare');
});
