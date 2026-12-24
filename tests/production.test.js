import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import { createApp, webConcurrency } from '../src/index.js';
import { createRateLimiter, clientIp } from '../src/rate-limit.js';
import { createStreamCache } from '../src/cache.js';
import { fetchText, MAX_BODY_BYTES, readTextCapped } from '../src/http.js';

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
  assert.equal(limiter.limits.stream, 600, 'los clientes precargan y reintentan (Nuvio): abrir títulos no debe tropezar con el límite');
  assert.equal(limiter.limits.debug, 60);
  assert.equal(limiter.limits.web, 300);
  assert.equal(limiter.limits.media, 600);
  //600 peticiones seguidas sin esperar caben en el cubo inicial.
  const ip = '203.0.113.7';
  for (let i = 0; i < 600; i += 1) {
    assert.equal(limiter.take('stream', ip).ok, true, `petición ${i + 1}`);
  }
  limiter.dispose();
});

test('el límite de /stream responde vacío 200 con Retry-After (sin 429 visible)', async () => {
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
    // /stream limitado NO devuelve 429: clientes como Nuvio muestran el
    // código crudo («solo da 429») y el add-on parece roto. Vacío 200 +
    // Retry-After + no-store, como la saturación de caché.
    assert.equal(limited.status, 200);
    assert.deepEqual((await limited.json()).streams, []);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.match(limited.headers.get('cache-control') || '', /no-store/);
    assert.equal(limited.headers.get('x-ratelimit-limit'), null);
    assert.equal(limited.headers.get('x-ratelimit-remaining'), null);
    // El resto de rutas sigue funcionando con su propio presupuesto.
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test('clientIp tras proxy toma la primera IP pública de X-Forwarded-For', () => {
  const fakeReq = ({ socketIp, headers = {} }) => ({
    socket: { remoteAddress: socketIp },
    get: (name) => headers[String(name).toLowerCase()] || '',
  });
  // Cadena con IP interna del propio proxy primero: manda la pública.
  assert.equal(
    clientIp(fakeReq({ socketIp: '127.0.0.1', headers: { 'x-forwarded-for': '10.0.0.5, 203.0.113.9' } })),
    '203.0.113.9',
  );
  assert.equal(
    clientIp(fakeReq({ socketIp: '172.17.0.1', headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.5' } })),
    '203.0.113.9',
  );
  // Sin XFF, X-Real-IP rescata al cliente real.
  assert.equal(
    clientIp(fakeReq({ socketIp: '127.0.0.1', headers: { 'x-real-ip': '198.51.100.4' } })),
    '198.51.100.4',
  );
  // Sin proxy de confianza se ignora XFF (suplantable) y manda el socket.
  assert.equal(
    clientIp(fakeReq({ socketIp: '203.0.113.50', headers: { 'x-forwarded-for': '1.2.3.4' } })),
    '203.0.113.50',
  );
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
  await withServer({ resolve, rateLimits: { disabled: true }, discordPromo: false }, async (base) => {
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

test('los errores de decodificación y de cuerpo no filtran la pila de Express', async () => {
  await withServer({ providers: [] }, async (base) => {
    const malformed = await fetch(`${base}/stream/movie/%E0%A4%A.json`);
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers.get('content-type'), /application\/json/);
    const body = await malformed.text();
    assert.deepEqual(JSON.parse(body), { error: 'bad request' });
    assert.doesNotMatch(body, /URIError|node_modules|Error:/);

    const badJson = await fetch(`${base}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{roto',
    });
    assert.equal(badJson.status, 400);
    assert.deepEqual(await badJson.json(), { error: 'bad request' });
  });
});

test('la caché guarda poco tiempo los parciales por deadline y normal los 15 min', async () => {
  const cache = createStreamCache({ ttlMs: 60_000, negativeTtlMs: 60_000, partialTtlMs: 30 });
  let partialLoads = 0;
  let fullLoads = 0;
  const partialLoader = async () => {
    partialLoads += 1;
    const out = [{ url: 'https://cdn.example/parcial.m3u8' }];
    Object.defineProperty(out, 'truncated', { value: true, enumerable: false });
    return out;
  };
  const fullLoader = async () => {
    fullLoads += 1;
    return [{ url: 'https://cdn.example/completo.m3u8' }];
  };
  await cache.wrap('parcial', partialLoader);
  await cache.wrap('parcial', partialLoader);
  assert.equal(partialLoads, 1, 'recién guardado se sirve de caché');
  await cache.wrap('completo', fullLoader);
  await new Promise((resolve) => setTimeout(resolve, 45));
  await cache.wrap('parcial', partialLoader);
  assert.equal(partialLoads, 2, 'el parcial caduca pronto y se resuelve de nuevo');
  await cache.wrap('completo', fullLoader);
  assert.equal(fullLoads, 1, 'el resultado completo sigue en caché');
});

test('los cuerpos de proveedor tienen tope: un origen desbocado no agota la memoria', async () => {
  const big = 'x'.repeat(MAX_BODY_BYTES + 1);
  assert.equal(await readTextCapped(new Response(big)), null, 'stream real por encima del tope');
  assert.equal(await readTextCapped(new Response('hola')), 'hola', 'stream real pequeño');
  assert.equal(
    await readTextCapped({ text: async () => 'stub sin stream' }),
    'stub sin stream',
    'respaldo para stubs sin body',
  );
  assert.equal(await readTextCapped({ text: async () => big }), null, 'stub por encima del tope');
  const oversized = await fetchText('https://proveedor.example/enorme', {
    fetchImpl: async () => new Response(big),
  });
  assert.equal(oversized, null, 'fetchText trata el exceso como sin respuesta');
  const small = await fetchText('https://proveedor.example/ok', {
    fetchImpl: async () => new Response('{"ok":true}'),
  });
  assert.equal(small.text, '{"ok":true}');
});

test('stale-while-revalidate: lo caducado se sirve ya y se refresca en segundo plano', async () => {
  const cache = createStreamCache({ ttlMs: 40, staleMs: 5000 });
  const v1 = [{ url: 'https://cdn.example/v1.m3u8' }];
  const v2 = [{ url: 'https://cdn.example/v2.m3u8' }];
  let loads = 0;
  let releaseRefresh;
  const loader = async () => {
    loads += 1;
    if (loads === 2) await new Promise((resolve) => { releaseRefresh = resolve; });
    return loads === 1 ? v1 : v2;
  };
  assert.deepEqual(await cache.wrap('k', loader), v1);
  assert.equal(loads, 1);
  await new Promise((resolve) => setTimeout(resolve, 55)); // caduca (TTL 40 ms)
  // Vencida pero en ventana SWR: sale el stale sin esperar al refresco lento.
  assert.deepEqual(await cache.wrap('k', loader), v1);
  assert.equal(loads, 2, 'el refresco arrancó en segundo plano');
  // Mientras refresca, otra petición también recibe el stale (no espera).
  assert.deepEqual(await cache.wrap('k', loader), v1);
  assert.equal(loads, 2, 'sin refrescos duplicados');
  releaseRefresh();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await cache.wrap('k', loader), v2, 'tras refrescar se sirve lo nuevo');

  // Si el refresco falla, el stale se conserva en vez de servir vacío.
  const failing = createStreamCache({ ttlMs: 30, staleMs: 5000 });
  let failLoads = 0;
  await failing.wrap('k', async () => { failLoads += 1; return v1; });
  await new Promise((resolve) => setTimeout(resolve, 45));
  const boom = async () => { failLoads += 1; throw new Error('proveedor caído'); };
  assert.deepEqual(await failing.wrap('k', boom), v1, 'refresco fallido → stale');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await failing.wrap('k', boom), v1, 'el stale sobrevive al fallo');
  assert.ok(failLoads >= 3, 'cada intento reintenta el refresco');
});

test('anti-saturación: por encima del tope simultáneo se sirve stale o se corta sin cachear', async () => {
  const cache = createStreamCache({ ttlMs: 40, staleMs: 0, maxConcurrent: 1 });
  let releaseHang;
  const hang = () => new Promise((resolve) => { releaseHang = resolve; });
  const hanging = cache.wrap('ocupado', hang);
  await assert.rejects(
    cache.wrap('sin-entrada', async () => [{ url: 'https://cdn.example/x.m3u8' }]),
    (err) => err && err.code === 'CACHE_SHED',
    'sin stale y con el tope alcanzado se corta en seco',
  );
  releaseHang([{ url: 'https://cdn.example/ocupado.m3u8' }]);
  await hanging;

  // Con una entrada caducada disponible, la saturación sirve el stale.
  const cache2 = createStreamCache({ ttlMs: 40, staleMs: 0, maxConcurrent: 1 });
  const staleValue = [{ url: 'https://cdn.example/viejo.m3u8' }];
  await cache2.wrap('viejo', async () => staleValue);
  await new Promise((resolve) => setTimeout(resolve, 55));
  const hanging2 = cache2.wrap('otro', hang);
  assert.deepEqual(await cache2.wrap('viejo', async () => [{ url: 'nuevo' }]), staleValue);
  releaseHang([]);
  await hanging2;
  const snap = cache2.snapshot();
  assert.equal(snap.shed, 1);
  assert.ok(snap.stale >= 1);
});

test('/stream responde vacío sin cachear cuando la caché está saturada', async () => {
  let releaseResolve;
  const gate = new Promise((resolve) => { releaseResolve = resolve; });
  let calls = 0;
  const resolve = async (_type, id) => {
    calls += 1;
    if (id === 'agentelento') await gate;
    return [{ url: `https://cdn.example/${id}.mp4` }];
  };
  await withServer({ resolve, cache: { maxConcurrent: 1 }, rateLimits: { disabled: true }, discordPromo: false }, async (base) => {
    const slow = fetch(`${base}/stream/movie/agentelento.json`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    const shed = await fetch(`${base}/stream/movie/otrotema.json`);
    assert.equal(shed.status, 200);
    assert.deepEqual(await shed.json(), { streams: [] });
    assert.equal(shed.headers.get('cache-control'), 'no-store', 'lo cortado no se cachea en el borde');
    assert.equal(calls, 1, 'la petición cortada ni siquiera llama al resolver');
    releaseResolve();
    const slowResponse = await slow;
    assert.equal(slowResponse.status, 200);
    assert.deepEqual(await slowResponse.json(), { streams: [{ url: 'https://cdn.example/agentelento.mp4' }] });
  });
});

test('las respuestas llevan X-Request-Id y las métricas exponen shed y event loop', async () => {
  const app = createApp({ providers: [] });
  const metrics = app.locals.metrics;
  metrics.countShed();
  const snap = metrics.snapshot();
  assert.equal(snap.counters.streamShed, 1);
  assert.equal(typeof snap.eventLoop.lagMs, 'number');
  assert.equal(typeof snap.eventLoop.maxLagMs, 'number');
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('x-request-id') || '', /^[0-9a-f]{8}-[0-9a-f-]{27,}$/);
  });
});

test('webConcurrency solo activa el clúster con un valor sano', () => {
  assert.equal(webConcurrency({}), 1);
  assert.equal(webConcurrency({ WEB_CONCURRENCY: '0' }), 1);
  assert.equal(webConcurrency({ WEB_CONCURRENCY: '-2' }), 1);
  assert.equal(webConcurrency({ WEB_CONCURRENCY: 'abc' }), 1);
  assert.equal(webConcurrency({ WEB_CONCURRENCY: '2' }), 2);
  assert.equal(webConcurrency({ WEB_CONCURRENCY: '4.9' }), 4);
  assert.equal(webConcurrency({ WEB_CONCURRENCY: '99' }), 16);
});
