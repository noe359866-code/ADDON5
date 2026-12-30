// Capa empresarial del servidor: configuración validada en el borde, logs
// sin secretos de instalación, /ready con drenaje, X-Request-Id respetado,
// métricas de latencia y cancelación real (AbortSignal) de los fetches de
// proveedores cuando vence su presupuesto.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createApp } from '../src/index.js';
import {
  bindHostOr, envInt, envIntOrUndefined, httpBaseOr, sanitizePathForLog,
} from '../src/config.js';
import { fetchGuarded, fetchText, providerRequestContext } from '../src/http.js';
import { createMetrics } from '../src/metrics.js';
import { EXTRA_PROVIDERS, resolveStreams } from '../src/resolve.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function withServer(options, callback) {
  const app = createApp(options);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await callback(base, app); } finally {
    const closed = new Promise((resolve) => { server.close(resolve); });
    server.closeAllConnections?.();
    await closed;
  }
}

test('config: enteros acotados, undefined si no sirve y 0 explícito conservado', () => {
  assert.equal(envInt('abc', 7000, { min: 1, max: 65535 }), 7000);
  assert.equal(envInt(undefined, 7000, { min: 1, max: 65535 }), 7000);
  assert.equal(envInt('999999', 7000, { min: 1, max: 65535 }), 65535);
  assert.equal(envInt('-4', 7000, { min: 1, max: 65535 }), 1);
  assert.equal(envInt('1234.9', 7000, {}), 1234);
  // Vacío/blancos = sin configurar (antes: Number('')=0 → puerto 1 clampado).
  assert.equal(envInt('', 7000, { min: 1, max: 65535 }), 7000);
  assert.equal(envInt('   ', 7000, { min: 1, max: 65535 }), 7000);
  assert.equal(envIntOrUndefined(undefined, { min: 0 }), undefined);
  assert.equal(envIntOrUndefined('abc', { min: 0 }), undefined);
  assert.equal(envIntOrUndefined('0', { min: 0, max: 120000 }), 0, 'el 0 desactiva STREAM_PROVIDER_MAX_MS');
  assert.equal(envIntOrUndefined('-1', { min: 0 }), undefined);
  assert.equal(envIntOrUndefined('999999', { min: 0, max: 120000 }), undefined);
});

test('config: bind solo en IP literal no-loopback (si no, 0.0.0.0)', () => {
  assert.equal(bindHostOr(undefined), '0.0.0.0');
  assert.equal(bindHostOr(''), '0.0.0.0');
  assert.equal(bindHostOr('0.0.0.0'), '0.0.0.0');
  assert.equal(bindHostOr('::'), '::');
  assert.equal(bindHostOr('192.168.1.5'), '192.168.1.5');
  assert.equal(bindHostOr('localhost'), '0.0.0.0', 'loopback por nombre inalcanzable tras el proxy');
  assert.equal(bindHostOr('127.0.0.1'), '0.0.0.0');
  assert.equal(bindHostOr('::1'), '0.0.0.0');
  assert.equal(bindHostOr('no-es-una-ip'), '0.0.0.0');
});

test('config: bases http(s) sin credenciales o el defecto', () => {
  assert.equal(httpBaseOr('https://cdn.example/', 'https://def.example'), 'https://cdn.example');
  assert.equal(httpBaseOr('no-es-url', 'https://def.example'), 'https://def.example');
  assert.equal(httpBaseOr('https://user:pass@cdn.example', 'https://def.example'), 'https://def.example');
  assert.equal(httpBaseOr('', 'https://def.example'), 'https://def.example');
  assert.equal(httpBaseOr(undefined, 'https://def.example'), 'https://def.example');
});

test('saneado de logs: sin query, sin segmento {config} ni secretos', () => {
  const cfg = encodeURIComponent(JSON.stringify({ tmdbToken: 'SECRETA', providers: ['x'] }));
  const out = sanitizePathForLog(`/${cfg}/stream/movie/tt0111161.json?token=SECRETA`);
  assert.equal(out, '/[config]/stream/movie/tt0111161.json');
  assert.equal(out.includes('SECRETA'), false);
  assert.equal(out.includes('tmdbToken'), false);
  assert.equal(sanitizePathForLog('/stream/movie/tt0111161'), '/stream/movie/tt0111161');
  // Token cifrado del enlace personal (base64url opaco): también se colapsa.
  assert.equal(sanitizePathForLog('/AbCdEfGhIjKlMnOpQrStUvWxYz012345/stream/movie/tt0111161.json'), '/[config]/stream/movie/tt0111161.json');
  assert.equal(sanitizePathForLog(`/media/${'a'.repeat(200)}`), '/media/[long]');
  assert.ok(sanitizePathForLog(`/${'b'.repeat(500)}/x`).length <= 300);
});

test('el log de acceso no vuelca la configuración del usuario', async () => {
  const lines = [];
  const original = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try {
    await withServer({ providers: [], resolve: async () => [] }, async (base) => {
      const cfg = encodeURIComponent(JSON.stringify({ tmdbToken: 'SECRETA-XYZ' }));
      const res = await fetch(`${base}/${cfg}/stream/movie/tt0111161`);
      assert.equal(res.status, 200);
      await res.json();
      await sleep(20);
    });
  } finally {
    console.log = original;
  }
  const logged = lines.join('\n');
  assert.equal(logged.includes('SECRETA-XYZ'), false);
  assert.equal(logged.includes('tmdbToken'), false);
  assert.match(logged, /\[config\]\/stream\/movie\/tt0111161/);
});

test('/ready responde 503 al drenar y /health sigue vivo', async () => {
  await withServer({ providers: [] }, async (base, app) => {
    const ready = await fetch(`${base}/ready`);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { ok: true });
    assert.match(ready.headers.get('cache-control') || '', /no-store/);
    app.locals.markDraining();
    const drained = await fetch(`${base}/ready`);
    assert.equal(drained.status, 503);
    assert.deepEqual(await drained.json(), { ok: false });
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
  });
});

test('X-Request-Id entrante válido se respeta; el inválido se sustituye', async () => {
  await withServer({ providers: [] }, async (base) => {
    const ok = await fetch(`${base}/health`, { headers: { 'x-request-id': 'trace-abc-123' } });
    assert.equal(ok.headers.get('x-request-id'), 'trace-abc-123');
    const bad = await fetch(`${base}/health`, { headers: { 'x-request-id': 'x'.repeat(300) } });
    assert.notEqual(bad.headers.get('x-request-id'), 'x'.repeat(300));
    assert.ok(bad.headers.get('x-request-id')?.length >= 8);
  });
});

function runHealthcheck(env) {
  // Asíncrono a propósito: el servidor de la prueba vive en este proceso y
  // un spawn síncrono bloquearía su event loop (nunca respondería).
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['scripts/healthcheck.js'], {
      env: { ...process.env, ...env },
    });
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code));
  });
}

test('scripts/healthcheck.js sale 0 con el servidor arriba y 1 sin él', async () => {
  await withServer({ providers: [] }, async (base) => {
    const port = new URL(base).port;
    assert.equal(await runHealthcheck({ PORT: port }), 0);
    assert.equal(await runHealthcheck({ PORT: '1', HEALTHCHECK_TIMEOUT_MS: '300' }), 1);
  });
});

test('fetchText hereda la señal del contexto y aborta al instante', async () => {
  const hanging = (_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const controller = new AbortController();
  const startedAt = Date.now();
  const promise = providerRequestContext.run({ signal: controller.signal }, () => fetchText(
    'https://api.example/lento',
    { fetchImpl: hanging, timeoutMs: 5000 },
  ));
  setTimeout(() => controller.abort(), 15);
  assert.equal(await promise, null);
  assert.ok(Date.now() - startedAt < 250, 'abortó por la señal, no por el timeout de 5 s');
});

test('fetchGuarded combina la señal del llamante con la del contexto', async () => {
  let seenSignal = null;
  const hanging = (_input, init) => new Promise((_resolve, reject) => {
    seenSignal = init.signal;
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const own = new AbortController();
  const ctx = new AbortController();
  const promise = providerRequestContext.run({ signal: ctx.signal }, () => fetchGuarded(
    'https://api.example/lento',
    { signal: own.signal },
    { fetchImpl: hanging },
  ));
  setTimeout(() => ctx.abort(), 15);
  await assert.rejects(promise);
  assert.equal(seenSignal.aborted, true, 'el fetch recibió la señal combinada ya abortada');
  assert.equal(own.signal.aborted, false, 'la señal propia del llamante no se tocó');
});

test('el resolver pasa a cada extra su AbortSignal y este aborta al vencer el presupuesto', async () => {
  let seenOpts = null;
  EXTRA_PROVIDERS.fakeprobe = async (_type, _id, opts) => {
    seenOpts = opts;
    await sleep(60); // ignora la señal a propósito: manda la carrera
    return [];
  };
  try {
    const startedAt = Date.now();
    const out = await resolveStreams('movie', 'tmdb:278', {
      providers: ['fakeprobe'],
      providerMaxMs: 20,
      deadlineMs: 500,
      fetchImpl: async () => { throw new Error('sin red'); },
    });
    assert.deepEqual(out, []);
    assert.ok(Date.now() - startedAt < 55, 'respondió al corte, no a los 60 ms del proveedor');
    assert.ok(seenOpts?.signal instanceof AbortSignal);
    assert.equal(seenOpts.signal.aborted, true, 'la señal quedó abortada tras el corte');
    assert.ok(Number.isFinite(seenOpts.deadlineAt));
  } finally {
    delete EXTRA_PROVIDERS.fakeprobe;
  }
});

test('métricas: cubos de latencia de resolución y runtime', () => {
  const metrics = createMetrics();
  metrics.countResolveDuration(120);
  metrics.countResolveDuration(2500);
  metrics.countResolveDuration(5000);
  metrics.countResolveDuration(12000);
  metrics.countResolveDuration(-1);
  const snap = metrics.snapshot({ version: 'test' });
  assert.deepEqual(snap.resolveLatency, { le1s: 1, le3s: 1, le9s: 1, gt9s: 1 });
  assert.match(snap.runtime.node, /^v\d+/);
});
