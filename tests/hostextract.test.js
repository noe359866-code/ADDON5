// Tests de los extractores de hosts (src/hostextract.js) con respuestas
// simuladas: certifican el desempaquetado P.A.C.K.E.R., la decodificación
// VOE y el cableado de cada host, no la disponibilidad real de los sitios.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  unpackEval,
  resolveHlsMaster,
  extractHostStream,
} from '../src/hostextract.js';
import { decodeHyperToken as decodeCuevana3KToken } from '../src/cuevana.js';

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    return html('', 404);
  };
  return { calls, fetchImpl };
}

// Empaquetado inverso mínimo: sustituye cada palabra por su token base36.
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
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
mid.m3u8
`;

test('unpackEval desempaqueta un bloque P.A.C.K.E.R. y devuelve null sin bloque', () => {
  const url = 'https://s40.fastream.to/hls9/abc/master.m3u8?tok=1';
  const proper = packEval(`file:"${url}";`, [url, 'file']);
  assert.equal(unpackEval(proper), `file:"${url}";`);
  assert.equal(unpackEval('<p>sin packed</p>'), null);
  assert.equal(unpackEval(''), null);
});

test('resolveHlsMaster elige la variante de mayor resolución', async () => {
  const { fetchImpl } = mock({
    'cdn.example.com/hls/master.m3u8': MASTER,
  });
  const resolved = await resolveHlsMaster('https://cdn.example.com/hls/master.m3u8', 'https://ref.example/', { fetchImpl });
  assert.equal(resolved.url, 'https://cdn.example.com/hls/high.m3u8');
  assert.equal(resolved.height, 1080);
});

test('resolveHlsMaster devuelve el master tal cual si no se puede leer', async () => {
  const { fetchImpl } = mock({});
  const resolved = await resolveHlsMaster('https://cdn.example.com/hls/master.m3u8', undefined, { fetchImpl });
  assert.equal(resolved.url, 'https://cdn.example.com/hls/master.m3u8');
  assert.equal(resolved.height, undefined);
});

test('Fastream: desempaqueta el embed y resuelve la mejor variante', async () => {
  const master = 'https://s40.fastream.to/hls9/abc/master.m3u8?tok=1';
  const { fetchImpl } = mock({
    's40.fastream.to/embed-abc123': packEval(`file:"${master}";`, [master, 'file']),
    's40.fastream.to/hls9/abc/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://s40.fastream.to/e/abc123', 'https://cuevana3m.pro/peli', { fetchImpl });
  assert.equal(out.label, 'Fastream');
  assert.equal(out.url, 'https://s40.fastream.to/hls9/abc/high.m3u8');
  assert.equal(out.height, 1080);
});

test('FileMoon clásico: /d/{id} con file: empaquetado', async () => {
  const master = 'https://cdnfm.example/hls/m/master.m3u8';
  const { fetchImpl } = mock({
    'filemoon.sx/d/fm1': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/m/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://filemoon.sx/e/fm1', 'https://cuevana3k.pro/x', { fetchImpl });
  assert.equal(out.label, 'FileMoon');
  assert.equal(out.url, 'https://cdnfm.example/hls/m/high.m3u8');
});

test('FileMoon clon .lol: embebe directo en /v/{id}', async () => {
  const master = 'https://cdnclone.example/h/master2.m3u8';
  const { fetchImpl } = mock({
    'abcd1234.lol/v/clone1': packEval(`file:"${master}";`, [master, 'file']),
    'cdnclone.example/h/master2.m3u8': MASTER,
  });
  const out = await extractHostStream('https://abcd1234.lol/v/clone1', 'https://cuevana3k.pro/x', { fetchImpl });
  assert.equal(out.label, 'FileMoon');
  assert.equal(out.url, 'https://cdnclone.example/h/high.m3u8');
});

test('DoodStream: sigue el iframe, la clave dsplayer y la pasada', async () => {
  const { fetchImpl } = mock({
    'playmogo.com/d/dabc': '<iframe src="https://playmogo.com/e/dabc"></iframe>',
    'playmogo.com/e/dabc': `<script>dsplayer.hotkeys = { k: 'https://playmogo.com/pass/xyz' };function makePlay(a){return "TOKEN42"+a}</script>`,
    'playmogo.com/pass/xyz': 'https://cloudflarestorage.example/d/xyz123.mp4',
  });
  const out = await extractHostStream('https://dood.li/e/dabc', 'https://ref.example/page', { fetchImpl });
  assert.equal(out.label, 'DoodStream');
  assert.equal(out.url, 'https://cloudflarestorage.example/d/xyz123.mp4');
});

test('Streamtape: decodifica el src troceado con substring()', async () => {
  const played = new Response('ok', { status: 200 });
  Object.defineProperty(played, 'url', { value: 'https://srv1.example/v/file9.mp4' });
  const { fetchImpl } = mock({
    'streamtape.com/e/tabc': `<script>document.getElementById('v').innerHTML = '//srv1.example/' + 'ZZget_video?id=9'.substring(2);</script>`,
    'srv1.example/get_video': played,
  });
  const out = await extractHostStream('https://streamtape.com/e/tabc', 'https://ref.example/', { fetchImpl });
  assert.equal(out.label, 'Streamtape');
  assert.equal(out.url, 'https://srv1.example/v/file9.mp4');
});

test('Uqload: sources[{file}] en la página embed-', async () => {
  const { fetchImpl } = mock({
    'uqload.vc/embed-uq1.html': '<script>var x = { sources: [{file:"https://cdn.uq.example/v1.mp4"}] };</script>',
  });
  const out = await extractHostStream('https://uqload.vc/e/uq1', undefined, { fetchImpl });
  assert.equal(out.label, 'Uqload');
  assert.equal(out.url, 'https://cdn.uq.example/v1.mp4');
});

test('VOE legacy: patrón hls con video_height', async () => {
  const { fetchImpl } = mock({
    'voeunited.com/e/voe1': '<b>720p</b><script>var o = {"hls":"https://cdn.voe.example/h/master.m3u8","video_height":720};</script>',
  });
  const out = await extractHostStream('https://voeunited.com/e/voe1', undefined, { fetchImpl });
  assert.equal(out.label, 'VOE');
  assert.equal(out.url, 'https://cdn.voe.example/h/master.m3u8');
  assert.equal(out.height, 720);
});

function rot13(s) {
  return s.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(base + ((c.charCodeAt(0) - base + 13) % 26));
  });
}

test('VOE moderno: decodifica el JSON ofuscado (ROT + LUT + doble base64)', async () => {
  const json = JSON.stringify({ file: 'https://cdn.voe.example/v/fhd90/file.mp4', source: 'https://cdn.voe.example/v/sd10/file.mp4' });
  // Inverso de voeDecode: JSON → b64 → reverse → caesar+3 → b64 → insertar LUT → rot13.
  let step = Buffer.from(json, 'utf8').toString('base64');
  step = [...step].reverse().join('');
  step = [...step].map((c) => String.fromCharCode(c.charCodeAt(0) + 3)).join('');
  step = Buffer.from(step, 'latin1').toString('base64');
  const withLut = `${step.slice(0, 8)}@#$${step.slice(8, 20)}%${step.slice(20)}`;
  const ct = rot13(withLut);
  const page = `<script type="application/json">["${ct}"]</script><script src="https://voeunited.com/junk.js"></script>`;
  const { fetchImpl } = mock({
    'voeunited.com/e/voe9': page,
    'voeunited.com/junk.js': "var a=['!@','#$','%^'];",
  });
  const out = await extractHostStream('https://voeunited.com/e/voe9', undefined, { fetchImpl });
  assert.equal(out.label, 'VOE');
  // Gana el candidato con el número mayor en la URL (fhd90 > sd10).
  assert.equal(out.url, 'https://cdn.voe.example/v/fhd90/file.mp4');
});

test('host desconocido devuelve null sin tocar la red', async () => {
  const { calls, fetchImpl } = mock({});
  const out = await extractHostStream('https://unknown-host.example/e/1', undefined, { fetchImpl });
  assert.equal(out, null);
  assert.equal(calls.length, 0);
});

test('decodeHyperToken (Cuevana3K) decodifica el servidor 2 a FileMoon', () => {
  const key = 'a45f04ce-2394-47c3-b718-0ecd97ce51d6';
  const plain = 'abc123XYZ';
  let xored = '';
  for (let i = 0; i < plain.length; i += 1) {
    xored += String.fromCharCode(plain.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  }
  const token = '2' + Buffer.from(xored, 'latin1').toString('base64');
  assert.equal(decodeCuevana3KToken(token), 'https://filemoon.sx/e/abc123XYZ');
  assert.equal(decodeCuevana3KToken('9abc'), null);
});

test('StreamWish: links hls4 empaquetado se desempaqueta y resuelve la mejor variante', async () => {
  const master = 'https://cdnsw.example/hls/master.m3u8';
  const { fetchImpl } = mock({
    'hlswish.com/e/sw1': packEval(`var links={"hls4":"${master}"};`, [master, 'hls4']),
    'cdnsw.example/hls/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://hlswish.com/e/sw1', 'https://www.pelisplushd.la/pelicula/x', { fetchImpl });
  assert.equal(out.label, 'Streamwish');
  assert.equal(out.url, 'https://cdnsw.example/hls/high.m3u8');
  assert.equal(out.height, 1080);
  assert.equal(out.referer, 'https://hlswish.com/');
});

test('StreamWish (hglink.to): se pide en vibuxer.com y file: plano MP4 vale', async () => {
  const { fetchImpl } = mock({
    'vibuxer.com/e/sw2': '<script>var player={file:"https://cdnsw.example/plain.mp4"};</script>',
  });
  const out = await extractHostStream('https://hglink.to/e/sw2', 'https://www.pelisplushd.la/pelicula/x', { fetchImpl });
  assert.equal(out.label, 'Streamwish');
  assert.equal(out.url, 'https://cdnsw.example/plain.mp4');
});

test('VidHide: file: empaquetado se etiqueta VidHide', async () => {
  const master = 'https://cdnsw.example/vh/master.m3u8';
  const { fetchImpl } = mock({
    'vidhide.com/e/vh1': packEval(`file:"${master}";`, [master, 'file']),
    'cdnsw.example/vh/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidhide.com/e/vh1', 'https://www.poseidonhd2.co/pelicula/x', { fetchImpl });
  assert.equal(out.label, 'VidHide');
  assert.equal(out.url, 'https://cdnsw.example/vh/high.m3u8');
});

test('Nupload: prefijo por dígitos ofuscados + sesión sesz', async () => {
  const target = 'https://cdnnu.example/v.mp4';
  const values = [...target].map((ch) => `"${Buffer.from(String(ch.charCodeAt(0) + 4495353), 'utf8').toString('base64')}"`);
  const { fetchImpl } = mock({
    'nupload.my/e/nu1': `<script>var q=""; q.forEach(function(){}); var q=[${values.join(',')}]; var sesz="tok1";</script>`,
    'cdnnu.example/v.mp4': 'ok',
  });
  const out = await extractHostStream('https://nupload.my/e/nu1', 'https://lamovie.org/pelicula/x', { fetchImpl });
  assert.equal(out.label, 'Nupload');
  assert.equal(out.url, 'https://cdnnu.example/v.mp4?s=tok1');
});

/* ------------- Embed69 dic-2026: espejos, Vidara, Dropload, Supervideo --- */

test('StreamWish: si el host dado sirve el shell sunny, un espejo con packer gana la carrera', async () => {
  const master = 'https://cdnsw.example/mirror/master.m3u8';
  const { fetchImpl } = mock({
    'streamwish.com/e/swmir': '<html><body><div id="app">player</div></body></html>',
    'vibuxer.com/e/swmir': packEval(`var links={"hls4":"${master}"};`, [master, 'hls4']),
    'cdnsw.example/mirror/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://streamwish.com/e/swmir', 'https://embed69.org/f/tt1', { fetchImpl });
  assert.equal(out.label, 'Streamwish');
  assert.equal(out.url, 'https://cdnsw.example/mirror/high.m3u8');
});

test('VidHide: si el host dado está caído, un espejo de la familia resuelve', async () => {
  const master = 'https://cdnsw.example/vhmir/master.m3u8';
  const { fetchImpl } = mock({
    'vidhidepro.com/e/vhmir': packEval(`file:"${master}";`, [master, 'file']),
    'cdnsw.example/vhmir/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidhide.com/e/vhmir', 'https://embed69.org/f/tt1', { fetchImpl });
  assert.equal(out.label, 'VidHide');
  assert.equal(out.url, 'https://cdnsw.example/vhmir/high.m3u8');
});

test('Vidara: POST /api/stream {filecode, device} → streaming_url', async () => {
  const master = 'https://cdnvd.example/vd/master.m3u8';
  const seen = [];
  const { fetchImpl } = mock({
    'vidara.to/api/stream': (url, init) => {
      seen.push({ method: init?.method, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ streaming_url: master }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    'cdnvd.example/vd/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://vidara.to/e/vd123', 'https://embed69.org/f/tt1', { fetchImpl });
  assert.equal(out.label, 'Vidara');
  assert.equal(out.url, 'https://cdnvd.example/vd/high.m3u8');
  assert.equal(seen[0].method, 'POST');
  assert.deepEqual(seen[0].body, { filecode: 'vd123', device: 'web' });
});

test('Dropload: el packer clásico se desempaqueta y Supervideo entrega MP4 plano', async () => {
  const master = 'https://cdndl.example/dl/master.m3u8';
  const { fetchImpl } = mock({
    'dropload.io/e/dl1': packEval(`file:"${master}";`, [master, 'file']),
    'cdndl.example/dl/master.m3u8': MASTER,
    'supervideo.to/e/sv1': packEval('file:"https://cdnsp.example/movie.mp4";', ['https://cdnsp.example/movie.mp4', 'file']),
  });
  const dl = await extractHostStream('https://dropload.io/e/dl1', 'https://embed69.org/f/tt1', { fetchImpl });
  assert.equal(dl.label, 'Dropload');
  assert.equal(dl.url, 'https://cdndl.example/dl/high.m3u8');
  const sv = await extractHostStream('https://supervideo.to/e/sv1', 'https://embed69.org/f/tt1', { fetchImpl });
  assert.equal(sv.label, 'Supervideo');
  assert.equal(sv.url, 'https://cdnsp.example/movie.mp4');
});
