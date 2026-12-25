// Regresiones de la pasada de endurecimiento profundo: guarda SSRF en la
// capa HTTP (host inicial y cada salto de redirección), lectores truncados
// en streaming, agrupación IPv6 /64 del limitador, origen público solo vía
// proxy de confianza, validación HLS multi-variante, backoff del refresco
// SWR vacío, semáforo del fan-out extra y cierre de la deriva del
// manifiesto (esquema dramahq:). Todo con fetch simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fetchGuarded, fetchText, isBlockedHost, isPublicFetchUrl, readTextTruncated,
} from '../src/http.js';
import { clientIp } from '../src/rate-limit.js';
import { requestOrigin } from '../src/index.js';
import { probeStream } from '../src/validate.js';
import { createStreamCache } from '../src/cache.js';
import { EXTRA_PROVIDERS, resolveStreams } from '../src/resolve.js';
import { parseGenericId } from '../src/genericids.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeReq({ socketIp = '', headers = {}, protocol = 'https' } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    socket: { remoteAddress: socketIp },
    protocol,
    get(name) { return lower[String(name).toLowerCase()] || ''; },
  };
}

test('guarda SSRF: hosts internos y literales privados quedan bloqueados', () => {
  const blocked = [
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/admin',
    'http://192.168.1.1/router',
    'http://172.16.0.9/',
    'http://172.31.255.255/',
    'http://100.64.0.1/',
    'http://127.0.0.1:7000/manifest.json',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'https://localhost/x',
    'https://svc.local/x',
    'https://metadata.google.internal/x',
    'https://user:pass@cdn.example/x.m3u8',
    'ftp://cdn.example/x',
    'not-a-url',
  ];
  for (const url of blocked) assert.equal(isPublicFetchUrl(url), false, url);
  const allowed = [
    'https://cdn.example/movie.mp4',
    'http://8.8.8.8/x.m3u8',
    'https://172.32.0.1/x', // fuera del /12 privado
    'https://[2606:4700:4700::1111]/x',
  ];
  for (const url of allowed) assert.equal(isPublicFetchUrl(url), true, url);
  assert.equal(isBlockedHost('169.254.169.254'), true);
  assert.equal(isBlockedHost('cdn.example'), false);
});

test('fetchGuarded revalida cada salto: redirección a host privado = null sin fetchear', async () => {
  const calls = [];
  const fetchImpl = async (input) => {
    calls.push(String(input));
    return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/' } });
  };
  const res = await fetchGuarded('https://cdn.example/redir', {}, { fetchImpl });
  assert.equal(res, null, 'el salto privado aborta la petición entera');
  assert.deepEqual(calls, ['https://cdn.example/redir'], 'jamás se fetchea la URL interna');
});

test('fetchGuarded sigue redirecciones públicas y 301 pasa POST a GET sin cuerpo', async () => {
  const seen = [];
  const fetchImpl = async (input, init) => {
    seen.push({ url: String(input), method: init.method, body: init.body });
    if (seen.length === 1) return new Response(null, { status: 301, headers: { location: '/final' } });
    return new Response('hola', { status: 200 });
  };
  const res = await fetchGuarded('https://api.example/orig', { method: 'POST', body: 'x=1' }, { fetchImpl });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'hola');
  assert.equal(seen[1].url, 'https://api.example/final');
  assert.equal(seen[1].method, 'GET');
  assert.equal(seen[1].body, undefined);
});

test('fetchText con URL inicial bloqueada no llama a fetchImpl', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response('x'); };
  assert.equal(await fetchText('http://127.0.0.1:7000/secret', { fetchImpl }), null);
  assert.equal(await fetchText('http://169.254.169.254/', { fetchImpl }), null);
  assert.equal(calls, 0);
});

test('readTextTruncated corta en streaming sin cargar el cuerpo entero', async () => {
  const big = new Response('x'.repeat(100000));
  assert.equal((await readTextTruncated(big, 1000)).length, 1000);
  assert.equal(await readTextTruncated(new Response('hola'), 1000), 'hola');
  assert.equal(await readTextTruncated(null, 1000), '');
});

test('clientIp agrupa IPv6 por /64 (cuatro hextetos), también con «::»', () => {
  const a = clientIp(fakeReq({ socketIp: '2001:db8:aaaa:bbbb:1111:2222:3333:4444' }));
  const b = clientIp(fakeReq({ socketIp: '2001:db8:aaaa:bbbb:9999:8888:7777:6666' }));
  const c = clientIp(fakeReq({ socketIp: '2001:db8:aaaa:bbbc::1' }));
  assert.equal(a, '2001:db8:aaaa:bbbb::/64');
  assert.equal(a, b, 'misma /64 comparte cubo');
  assert.notEqual(a, c, 'otra /64 tiene su propio cubo');
  assert.equal(clientIp(fakeReq({ socketIp: '2001:db8::1' })), '2001:db8:0:0::/64');
});

test('requestOrigin ignora X-Forwarded-Host en conexión directa y lo honra tras proxy confiable', () => {
  const direct = fakeReq({
    socketIp: '203.0.113.9',
    headers: { host: 'real.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    protocol: 'http',
  });
  // El host lo dicta Host (X-Forwarded-Host ignorado); el esquema sí sube
  // a https si el proxy real lo avisó (ver caso Beamup abajo).
  assert.equal(requestOrigin(direct), 'https://real.example');
  const proxied = fakeReq({
    socketIp: '172.17.0.1',
    headers: { host: 'internal-label', 'x-forwarded-host': 'public.example', 'x-forwarded-proto': 'https' },
    protocol: 'http',
  });
  assert.equal(requestOrigin(proxied), 'https://public.example');
});

test('requestOrigin tras proxy externo publica https (logo de Beamup válido)', () => {
  // Socket de IP pública (el proxy de Beamup no siempre es red privada):
  // con X-Forwarded-Proto https el origen debe salir https aunque Host
  // sea el dominio público; si no, el manifiesto publica logos http://
  // y la verificación del despliegue en Beamup los rechaza.
  const beamup = fakeReq({
    socketIp: '203.0.113.9',
    headers: { host: '0123abcd5678-addon5.baby-beamup.club', 'x-forwarded-proto': 'https' },
    protocol: 'http',
  });
  assert.equal(requestOrigin(beamup), 'https://0123abcd5678-addon5.baby-beamup.club');
  // Sin aviso https se mantiene el protocolo real de la conexión.
  const plain = fakeReq({
    socketIp: '203.0.113.9',
    headers: { host: '0123abcd5678-addon5.baby-beamup.club' },
    protocol: 'http',
  });
  assert.equal(requestOrigin(plain), 'http://0123abcd5678-addon5.baby-beamup.club');
});

const MEDIA_PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

function bytesResponse(body, { status = 200, contentType = 'application/vnd.apple.mpegurl' } = {}) {
  return new Response(body, { status, headers: { 'content-type': contentType } });
}

test('HLS master: si la primera variante está caída pero otra vive, el stream verifica', async () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\ndead.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=400000\ngood.m3u8\n';
  const routes = {
    'hls.example/master.m3u8': () => bytesResponse(master),
    'hls.example/dead.m3u8': () => bytesResponse('gone', { status: 404 }),
    'hls.example/good.m3u8': () => bytesResponse(MEDIA_PLAYLIST),
    'hls.example/seg1.ts': () => bytesResponse(Buffer.from([0x47]), { status: 206 }),
  };
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    const route = routes[`${url.host}${url.pathname}`];
    return route ? route() : bytesResponse('not found', { status: 404 });
  };
  assert.equal(await probeStream({ url: 'https://hls.example/master.m3u8' }, { fetchImpl }), 'ok');
});

test('HLS servida como text/html no se descarta por la cabecera si el contenido es playlist', async () => {
  const routes = {
    'hls.example/list.m3u8': () => bytesResponse(MEDIA_PLAYLIST, { contentType: 'text/html; charset=utf-8' }),
    'hls.example/seg1.ts': () => bytesResponse(Buffer.from([0x47]), { status: 206 }),
  };
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    return routes[`${url.host}${url.pathname}`]?.() || bytesResponse('not found', { status: 404 });
  };
  assert.equal(await probeStream({ url: 'https://hls.example/list.m3u8' }, { fetchImpl }), 'ok');
});

test('la sonda de validación jamás fetchea hosts internos (URL del stream o del segmento)', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return bytesResponse(MEDIA_PLAYLIST); };
  assert.equal(await probeStream({ url: 'http://127.0.0.1:9/x.m3u8' }, { fetchImpl }), 'inconclusive');
  assert.equal(calls, 0);
});

test('caché SWR: un refresco vacío conserva el stale y no re-dispara en cada petición', async () => {
  const cache = createStreamCache({ ttlMs: 30, staleMs: 5000, negativeTtlMs: 60_000 });
  const v1 = [{ url: 'https://cdn.example/v1.m3u8' }];
  let loads = 0;
  const loader = async () => { loads += 1; return loads === 1 ? v1 : []; };
  assert.deepEqual(await cache.wrap('k', loader), v1);
  await sleep(50); // caduca el TTL
  assert.deepEqual(await cache.wrap('k', loader), v1, 'sirve el stale mientras refresca');
  await sleep(30); // el refresco (vacío) termina en segundo plano
  assert.deepEqual(await cache.wrap('k', loader), v1, 'el stale sobrevive al refresco vacío');
  assert.equal(loads, 2, 'backoff: no se re-dispara un refresco por petición durante la caída');
});

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  }
  const buf = Buffer.alloc(64, 0);
  buf.write('ftypisom', 4, 'ascii');
  return new Response(buf, { status: 206, headers: { 'content-type': 'video/mp4' } });
}

function dramahqMock({ delayMs = 0 } = {}) {
  const watchPath = '/watch/drama/tantara/season-1/episode-2';
  const routes = {
    [`dramahq.tv${watchPath}`]: () => new Response(
      '<video src="https://img.hscow.com/hls/tantara/1080/index.m3u8"></video>',
      { headers: { 'content-type': 'text/html' } },
    ),
    'v3-cinemeta.strem.io/meta/series/tt7777001.json': () => new Response(
      JSON.stringify({ meta: { name: 'Tantara' } }), { headers: { 'content-type': 'application/json' } },
    ),
    'dramahq.tv/search': () => new Response(
      '<html><body><a href="/drama/tantara">Tantara</a></body></html>', { headers: { 'content-type': 'text/html' } },
    ),
  };
  let inflight = 0;
  let maxInflight = 0;
  const fetchImpl = async (input) => {
    inflight += 1;
    maxInflight = Math.max(maxInflight, inflight);
    try {
      const url = new URL(String(input));
      if (delayMs) await sleep(delayMs);
      const route = routes[`${url.host}${url.pathname}`];
      if (route) return route();
      if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    } finally {
      inflight -= 1;
    }
  };
  return { fetchImpl, maxInflight: () => maxInflight };
}

test('esquema dramahq: se resuelve por slug propio y por IMDb con prefijo', async () => {
  const bySlug = await resolveStreams('series', 'dramahq:tantara:1:2', { providers: ['dramahq'], fetchImpl: dramahqMock().fetchImpl });
  assert.ok(bySlug.some((s) => s.name.startsWith('DramaHQ') && s.url.includes('tantara')), 'dramahq:<slug> llega a la página del episodio');

  const byImdb = await resolveStreams('series', 'dramahq:tt7777001:1:2', { providers: ['dramahq'], fetchImpl: dramahqMock().fetchImpl });
  assert.ok(byImdb.some((s) => s.name.startsWith('DramaHQ')), 'dramahq:tt… resuelve vía Cinemeta');

  assert.deepEqual(parseGenericId('dramahq:550', 'movie')?.tmdbId, '550', 'alias genérico dramahq = TMDb para el resto del fan-out');
});

test('semáforo del fan-out: con providerConcurrency=1 los extras no se solapan', async () => {
  const mock = dramahqMock({ delayMs: 40 });
  const streams = await resolveStreams('series', 'dramahq:tantara:1:2', {
    providers: ['dramahq', 'dramahq'],
    providerConcurrency: 1,
    fetchImpl: mock.fetchImpl,
  });
  assert.ok(streams.some((s) => s.name.startsWith('DramaHQ')));
  assert.equal(mock.maxInflight(), 1, 'un solo proveedor extra en vuelo a la vez');
});

test('deriva del manifiesto: todo proveedor extra tiene su prefijo <nombre>: anunciado', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const name of Object.keys(EXTRA_PROVIDERS)) {
    assert.ok(manifest.idPrefixes.includes(`${name}:`), `falta «${name}:» en idPrefixes`);
  }
});
