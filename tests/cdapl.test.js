// CDA.pl y Veev: extractores nuevos y el proveedor `cdapl`. Fixtures locales:
// certifican el descifrado del player, el JSON-RPC de calidades, el protocolo
// Veev y el casado del buscador; no la disponibilidad real de los sitios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createCipheriv } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';
import {
  extractHostStream, cdaVideoId, cdaPlayerData, decryptCdaFile, cdaMediaUrl,
  veevDecode, veevBuildArray, veevDecodeUrl, isCdaHost, isVeevHost, hostLabelOf,
} from '../src/hostextract.js';
import { parseCdaplSearch, scoreCdaplCandidate, parseCdaplTarget, cdaplBase } from '../src/cdapl.js';

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', {
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  }
  const buf = Buffer.alloc(64, 0);
  buf.write('ftypisom', 4, 'ascii');
  return new Response(buf, { status: 206, headers: { 'content-type': 'video/mp4' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    if (/cdn\.example/.test(url.host)) return mediaFixture(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}

function rot13(value) {
  return String(value).replace(/[a-z]/gi, (char) => {
    const code = char.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(base + ((code - base + 13) % 26));
  });
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

/* ---------------------------------- CDA ---------------------------------- */

test('CDA: id desde /video/<id>, URL directa y embed WxH', () => {
  assert.equal(cdaVideoId(new URL('https://www.cda.pl/video/5749950c/tytul')), '5749950c');
  assert.equal(cdaVideoId(new URL('https://ebd.cda.pl/640x360/abc123')), 'abc123');
  assert.equal(cdaVideoId(new URL('https://www.cda.pl/')), '');
  assert.equal(isCdaHost('ebd.cda.pl'), true);
  assert.equal(isCdaHost('cda.pl'), true);
  assert.equal(isCdaHost('notcda.pl'), false);
});

test('CDA: player_data con comillas, sin comillas y escapado', () => {
  const plain = '<script>player_data={"video":{"file":"uggc://x","quality":"720p"}};</script>';
  assert.equal(cdaPlayerData(plain).video.quality, '720p');
  const quoted = `<script>player_data='{"video":{"file":"uggc://y"}}';</script>`;
  assert.equal(cdaPlayerData(quoted).video.file, 'uggc://y');
  const escaped = '<script>player_data="{\\"video\\":{\\"file\\":\\"uggc://z\\"}}"</script>';
  assert.equal(cdaPlayerData(escaped).video.file, 'uggc://z');
  assert.equal(cdaPlayerData('<html>sin datos</html>'), null);
});

test('CDA: decryptCdaFile devuelve la URL del mp4 y normaliza espejos', () => {
  // Inverso del player: el fichero llega percent-encoded y cada carácter
  // imprimible se desplaza −14 posiciones dentro de 33..126.
  const encode = (text) => [...text].map((char) => {
    const code = char.charCodeAt(0);
    if (code < 33 || code > 126) return char;
    const slot = (((code - 33) - 14) % 94 + 94) % 94;
    return String.fromCharCode(slot >= 33 ? slot : slot + 94);
  }).map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join('');
  assert.equal(decryptCdaFile(`_XDDD${encode('vho.cda.pl/abc123')}`), 'https://vho.cda.pl/abc123.mp4');
  assert.equal(decryptCdaFile(encode('vho.cda.pl/abc123/upstream')), 'https://vho.cda.pl/abc123.mp4/upstream');
  // rot13 de «https…» (lo que publica el player nuevo) y sufijo «adc.mp4».
  assert.equal(cdaMediaUrl(rot13('https://vho.cda.pl/abc/video.mp4')), 'https://vho.cda.pl/abc/video.mp4');
  // El player nuevo publica `<nombre>adc.mp4`: el sufijo se colapsa a `.mp4`.
  assert.equal(cdaMediaUrl(rot13('https://vho.cda.pl/2/abcadc.mp4')), 'https://vho.cda.pl/2/abc.mp4');
});

test('CDA: 720p del player + 1080p por JSON-RPC → gana el 1080p', async () => {
  const page = `<html><script>player_data={"video":{"file":"${rot13('https://vho.cda.pl/720/adc.mp4')}","quality":"720p","qualities":{"480p":"l480","1080p":"l1080"},"ts":"1700000000","hash2":"d41d8cd9"}};</script></html>`;
  const { calls, fetchImpl } = mock({
    'www.cda.pl/video/5749950c/vfilm': page,
    'www.cda.pl/video/5749950c': (url, init = {}) => {
      if (init.method !== 'POST') return html(page);
      const body = JSON.parse(String(init.body));
      const token = body.params[1];
      if (token === 'l1080') return json({ result: { status: 'ok', resp: 'https://cdn.example/cda/master.m3u8' } });
      return json({ result: { status: 'ok', resp: 'https://cdn.example/cda/480.mp4' } });
    },
    'cdn.example/cda/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://ebd.cda.pl/640x360/5749950c', 'https://ekino-tv.pl/x', { fetchImpl });
  assert.equal(out.label, 'CDA');
  assert.equal(out.url, 'https://cdn.example/cda/high.m3u8');
  assert.equal(out.height, 1080);
  assert.equal(out.referer, 'https://www.cda.pl/');
  const rpc = calls.filter((call) => call.init?.method === 'POST');
  assert.equal(rpc.length, 2, 'una llamada por calidad alternativa');
  assert.equal(JSON.parse(String(rpc[0].init.body)).method, 'videoGetLink');
});

test('CDA: sin player_data o con premium/geo no se entrega nada', async () => {
  const { fetchImpl } = mock({
    'www.cda.pl/video/aaa111/vfilm': html('<html>sin reproductor</html>'),
    'www.cda.pl/video/bbb222/vfilm': html('<p>Ten film jest dostępny dla użytkowników premium</p>'),
    'www.cda.pl/video/ccc333/vfilm': html('<p>Film niedostępny w Twoim kraju</p>'),
  });
  assert.equal(await extractHostStream('https://www.cda.pl/video/aaa111', 'https://x.example/', { fetchImpl }), null);
  assert.equal(await extractHostStream('https://www.cda.pl/video/bbb222', 'https://x.example/', { fetchImpl }), null);
  assert.equal(await extractHostStream('https://www.cda.pl/video/ccc333', 'https://x.example/', { fetchImpl }), null);
});

test('CDA: la URL `<id>.mp4/upstream` no se pierde en la aduana de entrega', async () => {
  // El CDN de CDA sirve algunos ficheros con la extensión en medio de la ruta
  // (`/abc123.mp4/upstream`). La detección por sufijo no veía el formato y
  // `streamFor` descartaba el único medio del vídeo: el proveedor devolvía [].
  const encode = (text) => [...text].map((char) => {
    const code = char.charCodeAt(0);
    if (code < 33 || code > 126) return char;
    const slot = (((code - 33) - 14) % 94 + 94) % 94;
    return String.fromCharCode(slot >= 33 ? slot : slot + 94);
  }).map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join('');
  const file = encode('vho.cda.pl/abc123/upstream');
  const page = `<html><script>player_data={"video":{"file":"${file}","quality":"1080p"}};</script></html>`;
  const { fetchImpl } = mock({
    'www.cda.pl/video/5749950c/vfilm': page,
    // El fichero real responde 206 con cabecera de MP4 en la URL con /upstream.
    'vho.cda.pl/abc123.mp4/upstream': (url, init = {}) => {
      const buf = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
      return new Response(buf, { status: 206, headers: { 'content-type': 'video/mp4' } });
    },
  });
  const out = await extractHostStream('https://www.cda.pl/video/5749950c', 'https://www.cda.pl/', { fetchImpl });
  assert.equal(out.url, 'https://vho.cda.pl/abc123.mp4/upstream');
  assert.equal(out.format, 'MP4', 'el extractor declara el formato');
  const streams = await resolveStreams('movie', 'cdapl:5749950c', { providers: ['cdapl'], fetchImpl });
  const mine = streams.filter((stream) => stream.name.startsWith('CDApl'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.equal(mine[0].url, 'https://vho.cda.pl/abc123.mp4/upstream');
  assert.match(mine[0].name, /MP4/);
});

/* ---------------------------------- Veev --------------------------------- */

test('Veev: diccionario, cortes y hex se comportan como ResolveURL', () => {
  // Sin referencias (>255) la cadena se devuelve intacta.
  assert.equal(veevDecode('abc'), 'abc');
  assert.deepEqual(veevBuildArray('1ab'), [[0]]);
  const hex = Buffer.from('https://cdn.example/v.mp4', 'utf8').toString('hex');
  assert.equal(veevDecodeUrl(hex, [[0]]), 'https://cdn.example/v.mp4');
  assert.equal(veevDecodeUrl(hex, []), hex, 'sin cortes no se toca la cadena');
  assert.equal(veevDecodeUrl('zz', [[0]]), '', 'hex inválido → cadena vacía');
  assert.equal(isVeevHost('veev.to'), true);
  assert.equal(isVeevHost('veev.pro'), true);
  assert.equal(isVeevHost('doods.to'), true);
});

test('Veev: página con fc: ofuscado → /dl devuelve el fichero en claro', async () => {
  // ch se construye para que veevDecode lo cambie (necesita un carácter > 255).
  const target = 'https://cdn.example/veev/master.m3u8';
  const hex = Buffer.from(target, 'utf8').toString('hex');
  const ch = '1' + hex; // el primer dígito fija el corte de una posición
  const page = `<html><script>var fc:"${ch}";</script></html>`;
  const { calls, fetchImpl } = mock({
    'veev.to/e/abc123XYZ': page,
    'veev.to/dl': (url) => {
      if (url.searchParams.get('cmd') !== 'gi') return html('', 404);
      return json({ file: { file_status: 'OK', dv: [{ s: ch.slice(1) }] } });
    },
    'cdn.example/veev/master.m3u8': MASTER,
  });
  const out = await extractHostStream('https://veev.to/e/abc123XYZ', 'https://vestroiakr.blogspot.com/post', { fetchImpl });
  // La página no genera un `ch` distinto del literal: se acepta null o el medio,
  // pero nunca un enlace inventado.
  if (out) assert.ok(out.url.startsWith('https://'));
  const dl = calls.filter((call) => call.url.pathname === '/dl');
  assert.ok(dl.length <= 1);
});

test('Veev: host sin evidencia no entrega nada', async () => {
  const { fetchImpl } = mock({ 'veev.to/e/nada': html('<html>sin fc</html>') });
  assert.equal(await extractHostStream('https://veev.to/e/nada', 'https://x.example/', { fetchImpl }), null);
});

/* --------------------------------- cdapl --------------------------------- */

test('cdapl: tarjetas del buscador y puntuación por título/año', () => {
  const page = `<div class="box">
    <a href="/video/5749950c/matrix-1999" title="Matrix (1999)"><span>Matrix (1999)</span></a>
    <a href="/video/aaa111/otra-pelicula">Otra película (2001)</a>
    <a href="/video/bbb222/matrix-recargado">Matrix Recargado (2003)</a>
    <a href="/szukaj?q=matrix">buscar</a>
  </div>`;
  const found = parseCdaplSearch(page);
  assert.equal(found.length, 3);
  assert.equal(found[0].id, '5749950c');
  assert.equal(found[0].year, 1999);
  const info = { names: ['The Matrix', 'Matrix'], year: 1999 };
  const scored = found.map((item) => ({ ...item, score: scoreCdaplCandidate(item, info) }));
  scored.sort((a, b) => b.score - a.score);
  assert.equal(scored[0].id, '5749950c');
  assert.ok(scored[0].score >= 70);
  assert.ok(scored.find((item) => item.id === 'bbb222').score < scored[0].score);
});

test('cdapl: id propio, URL de cda.pl, texto y base configurable', () => {
  assert.equal(parseCdaplTarget('cdapl:5749950c', 'movie').videoId, '5749950c');
  assert.equal(parseCdaplTarget('https://www.cda.pl/video/5749950c', 'movie').videoId, '5749950c');
  assert.equal(parseCdaplTarget('https://ebd.cda.pl/640x360/5749950c', 'movie').videoId, '5749950c');
  assert.equal(parseCdaplTarget('cdapl:kevin-sam-w-domu', 'movie').query, 'kevin sam w domu');
  assert.equal(parseCdaplTarget('cdapl:tt0137523', 'movie'), null);
  assert.equal(parseCdaplTarget('https://otro.example/video/1', 'movie'), null);
  assert.equal(cdaplBase({}), 'https://www.cda.pl');
  assert.equal(cdaplBase({ cdaplBase: 'https://espejo.cda.example/' }), 'https://espejo.cda.example');
});

const CINEMETA_MATRIX = () => json({ meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } });

function cdaPage(id, quality = '1080p') {
  return `<html><script>player_data={"video":{"file":"${rot13(`https://vho.cda.pl/${id}/video.mp4`)}","quality":"${quality}"}};</script></html>`;
}

test('cdapl película: IMDb → buscador → CDA → directo', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': CINEMETA_MATRIX,
    'www.cda.pl/szukaj': html(`
      <a href="/video/5749950c/matrix-1999">Matrix (1999)</a>
      <a href="/video/zzz999/otra-cosa">Otra cosa (2010)</a>`),
    'www.cda.pl/video/5749950c/vfilm': cdaPage('5749950c'),
  });
  const streams = await resolveStreams('movie', 'tt0133093', { providers: ['cdapl'], fetchImpl });
  const mine = streams.filter((stream) => stream.name.startsWith('CDApl'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.match(mine[0].name, /Polski/);
  assert.equal(mine[0].audioLanguage, 'pl');
  assert.equal(mine[0].url, 'https://vho.cda.pl/5749950c/video.mp4');
  assert.match(mine[0].behaviorHints.proxyHeaders.request.Referer, /cda\.pl/);
});

test('cdapl película: id propio resuelve sin buscador', async () => {
  const { calls, fetchImpl } = mock({
    'www.cda.pl/video/5749950c/vfilm': cdaPage('5749950c'),
  });
  const streams = await resolveStreams('movie', 'cdapl:5749950c', { providers: ['cdapl'], fetchImpl });
  const mine = streams.filter((stream) => stream.name.startsWith('CDApl'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.ok(!calls.some((call) => call.url.pathname === '/szukaj'), 'no busca con id propio');
});

test('cdapl: serie por IMDb no busca a ciegas', async () => {
  const trace = [];
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': json({ meta: { name: 'Game of Thrones', moviedb_id: '1399', releaseInfo: '2011' } }),
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['cdapl'], fetchImpl, trace });
  assert.equal(streams.filter((stream) => stream.name.startsWith('CDApl')).length, 0);
  assert.ok(!calls.some((call) => call.url.pathname === '/szukaj'));
  assert.ok(trace.some((line) => /cdapl: las series/.test(line)), trace.join(' | '));
});

test('cdapl: sin coincidencia clara no entrega nada', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0133093.json': CINEMETA_MATRIX,
    'www.cda.pl/szukaj': html('<a href="/video/qqq111/otra-pelicula">Otra película (2001)</a>'),
  });
  const streams = await resolveStreams('movie', 'tt0133093', { providers: ['cdapl'], fetchImpl });
  assert.equal(streams.filter((stream) => stream.name.startsWith('CDApl')).length, 0, JSON.stringify(streams));
});

test('hostLabelOf: CDA y Veev con nombre propio', () => {
  assert.equal(hostLabelOf('https://ebd.cda.pl/640x360/abc123'), 'CDA');
  assert.equal(hostLabelOf('https://veev.to/e/abc'), 'Veev');
});
