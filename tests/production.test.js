import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../src/index.js';
import { createRateLimiter } from '../src/rate-limit.js';

async function withServer(options, callback) {
  const server = createApp(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await callback(base); }
  finally { const closed = new Promise((resolve) => server.close(resolve)); server.closeAllConnections?.(); await closed; }
}

function rawGet(base, path, headers = {}) {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: 'GET',
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('/health solo confirma estado, sin versión ni uptime', async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await response.json(), { ok: true });
  });
});

test('las respuestas llevan cabeceras de seguridad y el manifiesto se cachea poco', async () => {
  // providers: [] — sin fan-out para que la consulta no salga a la red real.
  await withServer({ providers: [] }, async (base) => {
    const response = await fetch(`${base}/manifest.json`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(response.headers.get('cache-control'), /max-age=60, s-maxage=300/);
    // Logo y fondo propios, absolutos según el host (el manifiesto estático
    // no conoce su dominio; la ruta dinámica los resuelve).
    const body = await response.json();
    assert.equal(body.name, 'Raptor');
    assert.match(body.logo, /^http:\/\/127\.0\.0\.1:\d+\/assets\/logo\.png$/);
    assert.match(body.background, /^http:\/\/127\.0\.0\.1:\d+\/assets\/hero\.jpg$/);
    const stream = await fetch(`${base}/stream/movie/tt0000001`);
    assert.match(stream.headers.get('cache-control'), /max-age=30, s-maxage=120/);
  });
});

test('el manifiesto usa el dominio público aunque el proxy mande Host interno', async () => {
  await withServer({ providers: [] }, async (base) => {
    const target = new URL(base);
    const requestManifest = (headers) => new Promise((resolve, reject) => {
      const req = http.request({
        hostname: target.hostname,
        port: target.port,
        path: '/manifest.json',
        headers,
      }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
        });
      });
      req.on('error', reject);
      req.end();
    });

    // Router de Beamup: Host interno (sin dominio) + dominio público en
    // X-Forwarded-Host. Antes el manifiesto publicaba logo/fondo rotos.
    const proxied = await requestManifest({
      Host: '7e2a912be9c9-addon5',
      'X-Forwarded-Host': '7e2a912be9c9-addon5.baby-beamup.club',
      'X-Forwarded-Proto': 'https',
    });
    assert.equal(proxied.logo, 'https://7e2a912be9c9-addon5.baby-beamup.club/assets/logo.png');
    assert.equal(proxied.background, 'https://7e2a912be9c9-addon5.baby-beamup.club/assets/hero.jpg');

    // Si el Host ya trae un dominio, se prefiere aunque X-Forwarded-Host
    // venga con un nombre interno.
    const direct = await requestManifest({
      Host: 'addon5.example.test:7000',
      'X-Forwarded-Host': 'app-interna',
      'X-Forwarded-Proto': 'https',
    });
    assert.equal(direct.logo, 'https://addon5.example.test:7000/assets/logo.png');
  });
});

test('el presupuesto por defecto de /stream es holgado para Stremio', () => {
  const limiter = createRateLimiter();
  assert.equal(limiter.limits.stream, 120, 'Stremio necesita margen: abrir títulos y saltar episodio no debe tropezar');
  assert.equal(limiter.limits.debug, 60);
  assert.equal(limiter.limits.web, 300);
  assert.equal(limiter.limits.media, 600);
  //120 peticiones seguidas sin esperar caben en el cubo inicial.
  const ip = '203.0.113.7';
  for (let i = 0; i < 120; i += 1) {
    assert.equal(limiter.take('stream', ip).ok, true, `petición ${i + 1}`);
  }
  limiter.dispose();
});

test('el límite por IP responde429 con Retry-After en /stream', async () => {
  const resolve = async () => [{ url: 'https://cdn.example/video.mp4' }];
  await withServer({ resolve, rateLimits: { stream: 2, web: 1000, debug: 1000, media: 1000 } }, async (base) => {
    for (let i = 0; i < 2; i += 1) {
      const ok = await fetch(`${base}/stream/movie/tt1111111`);
      assert.equal(ok.status, 200, `petición ${i + 1}`);
      // El límite no se anuncia: sin cabeceras X-RateLimit en respuestas OK.
      assert.equal(ok.headers.get('x-ratelimit-limit'), null);
      assert.equal(ok.headers.get('x-ratelimit-remaining'), null);
    }
    const limited = await fetch(`${base}/stream/movie/tt1111111`);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.equal(limited.headers.get('x-ratelimit-limit'), null);
    assert.equal(limited.headers.get('x-ratelimit-remaining'), null);
    assert.equal((await limited.json()).error, 'rate limited');
    // El resto de rutas sigue funcionando con su propio presupuesto.
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test('/api/metrics está desactivado sin token y autenticado con él', async () => {
  await withServer({ metricsToken: '' }, async (base) => {
    assert.equal((await fetch(`${base}/api/metrics`)).status, 404);
  });
  await withServer({ metricsToken: 'sekret-test' }, async (base) => {
    assert.equal((await fetch(`${base}/api/metrics`)).status, 401);
    assert.equal((await fetch(`${base}/api/metrics?token=incorrecta`)).status, 401);
    const response = await fetch(`${base}/api/metrics?token=sekret-test`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.ok(body.counters.requests >= 1);
    assert.equal(typeof body.counters.streamRequests, 'number');
    assert.equal(typeof body.rssBytes, 'number');
    const bearer = await fetch(`${base}/api/metrics`, { headers: { Authorization: 'Bearer sekret-test' } });
    assert.equal(bearer.status, 200);
  });
});

test('/debug está oculto sin token y exige uno válido con token', async () => {
  const resolve = async () => [];
  await withServer({ resolve, providers: [], rateLimits: { disabled: true } }, async (base) => {
    assert.equal((await fetch(`${base}/debug/movie/tt1111111`)).status, 404);
  });
  await withServer({ resolve, providers: [], debugToken: 'sekret-debug', rateLimits: { disabled: true } }, async (base) => {
    assert.equal((await fetch(`${base}/debug/movie/tt1111111`)).status, 401);
    assert.equal((await fetch(`${base}/debug/movie/tt1111111`, { headers: { Authorization: 'Bearer incorrecta' } })).status, 401);
    const ok = await fetch(`${base}/debug/movie/tt1111111`, { headers: { Authorization: 'Bearer sekret-debug' } });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.deepEqual(body.streams, []);
    assert.deepEqual(body.fetches, []);
  });
});

test('/stream no filtra el mensaje de error interno al cliente', async () => {
  const resolve = async () => { throw new Error('fetch failed https://interno.example/api?key=secreta'); };
  await withServer({ resolve, providers: [], rateLimits: { disabled: true } }, async (base) => {
    const response = await fetch(`${base}/stream/movie/tt4444444`);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.deepEqual(JSON.parse(text), { streams: [] });
    assert.equal(text.includes('interno.example'), false);
    assert.equal(text.includes('secreta'), false);
  });
});

test('la caché resuelve una sola vez y coalesce peticiones simultáneas', async () => {
  let calls = 0;
  const resolve = async () => {
    calls += 1;
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    return [{ url: 'https://cdn.example/one.mp4' }];
  };
  await withServer({ resolve, rateLimits: { disabled: true } }, async (base) => {
    const first = await fetch(`${base}/stream/movie/tt2222222`);
    assert.deepEqual(await first.json(), { streams: [{ url: 'https://cdn.example/one.mp4' }] });
    const second = await fetch(`${base}/stream/movie/tt2222222`);
    assert.equal(second.status, 200);
    assert.equal(calls, 1, 'la segunda petición sirve de caché');

    const simultaneous = await Promise.all([
      fetch(`${base}/stream/movie/tt3333333`),
      fetch(`${base}/stream/movie/tt3333333`),
      fetch(`${base}/stream/movie/tt3333333`),
    ]);
    for (const response of simultaneous) assert.equal(response.status, 200);
    assert.equal(calls, 2, 'tres peticiones simultáneas comparten una resolución');
  });
});

test('los IDs interminables no llegan al pipeline', async () => {
  let calls = 0;
  const resolve = async () => { calls += 1; return []; };
  await withServer({ resolve, rateLimits: { disabled: true } }, async (base) => {
    const response = await fetch(`${base}/stream/movie/${'a'.repeat(5000)}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { streams: [] });
    assert.equal(calls, 0);
  });
});

test('gzip reduce el manifiesto pero no rompe el JSON', async () => {
  await withServer({}, async (base) => {
    const response = await rawGet(base, '/manifest.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-encoding'], 'gzip');
    const manifest = JSON.parse(gunzipSync(response.body).toString('utf8'));
    assert.deepEqual(manifest.resources, ['stream']);
    assert.ok(response.body.length < JSON.stringify(manifest).length, 'la respuesta comprimida es menor');
  });
});
