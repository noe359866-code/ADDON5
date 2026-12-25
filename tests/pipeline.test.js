// Pipelines completos de las fuentes activas con respuestas HTTP simuladas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTRA_PROVIDERS, resetProviderBreakers, resolveStreams } from '../src/resolve.js';
import { parseGenericId } from '../src/genericids.js';
import { createMetrics } from '../src/metrics.js';

const XOR_KEY = Buffer.from('gN7d', 'utf8');
const VIDARA_HLS = 'https://cdn.vidara.test/hls/master.m3u8';

function xorEncode(json) {
  const raw = Buffer.from(json, 'utf8');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw[i] ^ XOR_KEY[i & 3];
  return out.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const gnulaPayload = {
  langs: [
    { label: 'Latino', flag: '🇲🇽', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/abc123' }] },
  ],
  dl: [],
};
const gnulaCipher = xorEncode(JSON.stringify(gnulaPayload));

const gnulaCalls = [];
const gnulaFetch = async (url, init) => {
  const method = (init && init.method) || 'GET';
  const body = init && init.body;
  gnulaCalls.push(method + ' ' + url + (body ? ' ' + body : ''));
  const u = String(url);
  if (method === 'GET' && u === 'https://ww3.gnulahd.nu/ver/pacifico/') {
    return {
      ok: true, status: 200, url: u,
      text: async () => '<html><script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script></html>',
    };
  }
  if (method === 'GET' && u.includes('/wp-json/gnrd/v1/player')) {
    return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ p: gnulaCipher }) };
  }
  if (method === 'POST' && u === 'https://vidara.to/api/stream') {
    return {
      ok: true, status: 200, url: u,
      text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }),
    };
  }
  throw new Error('404 ' + u);
};

test('pipeline gnulahd: ficha → credenciales → player → Vidara', async () => {
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', {
    gnulahdBase: 'https://ww3.gnulahd.nu',
    fetchImpl: gnulaFetch,
    validateMs: 0,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, VIDARA_HLS);
  assert.match(streams[0].name, /GnulaHD/);
  assert.match(streams[0].name, /Latino/);
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.ok(gnulaCalls.some((c) => c.startsWith('GET https://ww3.gnulahd.nu/wp-json/gnrd/v1/player')));
  assert.ok(gnulaCalls.some((c) => c.startsWith('POST https://vidara.to/api/stream')));
});

test('pipeline gnulahd: episodio por tarjeta gnrd-epc', async () => {
  const payload = {
    langs: [{ label: 'Subtitulado', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/zzz' }] }],
    dl: [],
  };
  const cipher = xorEncode(JSON.stringify(payload));
  const fetchImpl = async (url, init) => {
    const method = (init && init.method) || 'GET';
    const u = String(url);
    if (method === 'GET' && u === 'https://ww3.gnulahd.nu/the-crown-2x05/') {
      return {
        ok: true, status: 200, url: u,
        text: async () => '<a class="gnrd-epc" href="/the-crown-2x05/" data-id="777" data-t="tok2"></a>',
      };
    }
    if (method === 'GET' && u.includes('/wp-json/gnrd/v1/player')) {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ p: cipher }) };
    }
    if (method === 'POST' && u === 'https://vidara.to/api/stream') {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }) };
    }
    throw new Error('404 ' + u);
  };
  const streams = await resolveStreams('series', 'https://ww3.gnulahd.nu/the-crown-2x05/', {
    gnulahdBase: 'https://ww3.gnulahd.nu',
    fetchImpl,
    validateMs: 0,
  });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /Subtitulado/);
});

test('pipeline GnulaHD: omite hosters retirados y portales de descarga sin consultarlos', async () => {
  const direct = 'https://cdn.example/movie.mp4?token=live';
  const payload = {
    langs: [{ label: 'Latino', servers: [
      { title: 'Byse', src: 'https://bysevepoin.com/e/abc' },
      { title: 'VOE', src: 'https://voe.sx/e/abc' },
      { title: 'Savefiles', src: 'https://savefiles.com/e/abc' },
      { title: 'Vidsonic', src: 'https://vidsonic.com/e/abc' },
      { title: 'Vixeo', src: 'https://vixeo.com/e/abc' },
      { title: 'Filemoon', src: 'https://filemoon.sx/e/abc' },
      { title: 'VOE con extensión', src: 'https://voe.sx/e/movie.mp4' },
      { title: 'Desconocido', src: 'https://unknown.example/embed/abc' },
      { title: 'Vidara', src: 'https://vidara.evil.test/e/abc' },
      { title: 'Directo', src: direct },
    ] }],
    dl: [
      { name: 'Multiup', lang: 'Latino', url: 'https://multiup.io/download/abc/movie.mp4' },
      { name: '1fichier', lang: 'Latino', url: 'https://1fichier.com/?abc' },
    ],
  };
  const calls = [];
  const fetchImpl = async (url) => {
    const value = String(url);
    calls.push(value);
    if (value === 'https://ww3.gnulahd.nu/ver/pacifico/') return { ok: true, status: 200, url: value, text: async () => '<script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script>' };
    if (value.includes('/wp-json/gnrd/v1/player')) return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ p: xorEncode(JSON.stringify(payload)) }) };
    throw new Error('No se debe consultar ' + value);
  };
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', { fetchImpl, validateMs: 0 });
  assert.deepEqual(streams.map((stream) => stream.url), [direct]);
  assert.equal(calls.length, 2);
});

test('pipeline GnulaHD: Vidara se consulta en paralelo y no espera hosters retirados', async () => {
  const payload = { langs: [{ label: 'Latino', servers: [
    { title: 'Servidor 1', src: 'https://vidara.to/e/first' },
    { title: 'Servidor 2', src: 'https://vidara.so/e/second' },
    { title: 'Servidor 3', src: 'https://bysevepoin.com/e/abc' },
  ] }] };
  const calls = [];
  let secondStarted = false;
  const fetchImpl = async (url) => {
    const value = String(url);
    calls.push(value);
    if (value === 'https://ww3.gnulahd.nu/ver/pacifico/') return { ok: true, status: 200, url: value, text: async () => '<script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script>' };
    if (value.includes('/wp-json/gnrd/v1/player')) return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ p: xorEncode(JSON.stringify(payload)) }) };
    if (value === 'https://vidara.to/api/stream') {
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(secondStarted, true);
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ streaming_url: 'https://cdn.example/first.m3u8' }) };
    }
    if (value === 'https://vidara.so/api/stream') {
      secondStarted = true;
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ streaming_url: 'https://cdn.example/second.m3u8' }) };
    }
    throw new Error('No se debe consultar ' + value);
  };
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', { fetchImpl, validateMs: 0 });
  assert.deepEqual(streams.map((stream) => stream.url), ['https://cdn.example/first.m3u8', 'https://cdn.example/second.m3u8']);
  assert.equal(calls.length, 4);
});

test('pipeline GnulaHD: el presupuesto compartido cancela Vidara lento', async () => {
  const payload = { langs: [{ label: 'Latino', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/slow' }] }] };
  const calls = [];
  const fetchImpl = async (url, init) => {
    const value = String(url);
    calls.push({ value, signal: init.signal });
    if (value === 'https://ww3.gnulahd.nu/ver/pacifico/') return { ok: true, status: 200, url: value, text: async () => '<script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script>' };
    if (value.includes('/wp-json/gnrd/v1/player')) return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ p: xorEncode(JSON.stringify(payload)) }) };
    if (value === 'https://vidara.to/api/stream') return new Promise((resolve) => init.signal.addEventListener('abort', () => resolve({ ok: false, status: 499 }), { once: true }));
    throw new Error('No se debe consultar ' + value);
  };
  const started = Date.now();
  assert.deepEqual(await resolveStreams('movie', 'gnulahd:pacifico', { fetchImpl, gnulahdTimeoutMs: 120 }), []);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].signal.aborted, true);
  assert.ok(Date.now() - started < 1000);
});

test('deadline global: un primario colgado no retiene los streams rápidos', async () => {
  // El primario (4movie por tmdb:) cuelga hasta que su AbortSignal salta a
  // los ~8 s; un extra directo rápido (stub sin red) resuelve al instante.
  // Sin deadline global la respuesta esperaría al primario entero y Stremio
  // la daría por perdida.
  const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
  });
  EXTRA_PROVIDERS.stubrapido = async () => [{ name: 'Stub', title: 'Stub', url: 'https://cdn.example/fast.m3u8' }];
  try {
    const started = Date.now();
    const streams = await resolveStreams('movie', 'tmdb:278', {
      fetchImpl: hangingFetch,
      providers: ['stubrapido'],
      deadlineMs: 250,
      validateMs: 0,
    });
    assert.ok(Date.now() - started < 2000, 'la respuesta no espera al primario colgado');
    assert.equal(streams.length, 1);
    assert.equal(streams[0].url, 'https://cdn.example/fast.m3u8');
  } finally {
    delete EXTRA_PROVIDERS.stubrapido;
  }
});

test('un primario que lanza no rechaza la resolución completa', async () => {
  // UniqueStream con base inválida: construye la URL antes de fetchear y
  // lanza. Antes, ese rechazo del primario descartaba también los extras
  // (Promise.all); ahora el slot del primario queda vacío y se responde [].
  const streams = await resolveStreams('movie', 'uniquestream:movie:278', {
    uniqueStreamBase: '://roto',
    publicBase: 'https://addon.example',
    fetchImpl: async () => { throw new Error('No se debe llegar a la red'); },
    deadlineMs: 2000,
  });
  assert.deepEqual(streams, []);
});

test('deadline: sin streams y primario lento, se espera al primario dentro del cap', async () => {
  // Antes: vencido el deadline (60 ms) se devolvía [] aunque el primario
  // fuera a resolver a los 180 ms. Ahora, sin ningún stream todavía, se
  // espera al primario hasta primaryCapMs.
  const payload = { langs: [{ label: 'Latino', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/slow' }] }] };
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value === 'https://ww3.gnulahd.nu/ver/pacifico/') {
      return { ok: true, status: 200, url: value, text: async () => '<html><script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script></html>' };
    }
    if (value.includes('/wp-json/gnrd/v1/player')) {
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ p: xorEncode(JSON.stringify(payload)) }) };
    }
    if (value === 'https://vidara.to/api/stream') {
      await new Promise((resolve) => setTimeout(resolve, 180));
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }) };
    }
    throw new Error('No se debe consultar ' + value);
  };
  const started = Date.now();
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', {
    fetchImpl, gnulahdTimeoutMs: 2000, deadlineMs: 60, primaryCapMs: 2500, validateMs: 0,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, VIDARA_HLS);
  // Se esperó al primario dentro del cap: resultado completo, sin marca.
  assert.equal(streams.truncated, undefined);
  assert.ok(Date.now() - started < 2000, 'no espera al cap entero si el primario responde antes');
});

test('corte por proveedor: un extra que se pasa de providerMaxMs se descarta aunque el deadline global sea mayor', async () => {
  resetProviderBreakers();
  const metrics = createMetrics();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('enc-dec.app')) {
      // Lento de sobra (1000 ms): la respuesta debe salir al corte (~100 ms),
      // con margen para que un CI cargado no convierta el límite en flaky.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ result: 'H' }) };
    }
    if (u.includes('vidlink.pro/api/b/movie/H')) {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ stream: { qualities: { '1080': { url: 'https://slow.example/late.mp4' } } } }) };
    }
    return { ok: true, status: 200, url: u, text: async () => '{"ok":false,"streams":[]}' };
  };
  const trace = [];
  const started = Date.now();
  const streams = await resolveStreams('movie', 'tmdb:999', {
    providers: ['sevenmovies'], fetchImpl, trace, metrics,
    deadlineMs: 4000, providerMaxMs: 100, validateMs: 0,
  });
  assert.ok(Date.now() - started < 600, 'la respuesta sale al corte, no espera al proveedor lento');
  assert.ok(!streams.some((s) => s.url === 'https://slow.example/late.mp4'), 'el stream tardío no se entrega');
  assert.equal(streams.truncated, true, 'el resultado parcial lleva la marca de TTL corto');
  assert.ok(trace.some((line) => line.includes('proveedor lento descartado: sevenmovies (>100 ms)')), JSON.stringify(trace));
  const snap = metrics.snapshot();
  assert.equal(snap.counters.providerSlowDiscarded, 1);
  assert.equal(snap.slowProviders.sevenmovies, 1);
  resetProviderBreakers();
});

test('corte por proveedor: un primario lento se descarta aunque el cap le daría margen', async () => {
  const payload = { langs: [{ label: 'Latino', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/slow' }] }] };
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value === 'https://ww3.gnulahd.nu/ver/pacifico/') {
      return { ok: true, status: 200, url: value, text: async () => '<html><script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script></html>' };
    }
    if (value.includes('/wp-json/gnrd/v1/player')) {
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ p: xorEncode(JSON.stringify(payload)) }) };
    }
    if (value === 'https://vidara.to/api/stream') {
      // Lento de sobra (1000 ms vs corte de 120 ms): margen anti-flaky en CI.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }) };
    }
    throw new Error('No se debe consultar ' + value);
  };
  const trace = [];
  const started = Date.now();
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', {
    fetchImpl, gnulahdTimeoutMs: 2000, deadlineMs: 4000, primaryCapMs: 5000,
    providerMaxMs: 120, validateMs: 0, trace,
  });
  assert.ok(Date.now() - started < 600, 'no se espera ni al cap ni al proveedor entero');
  assert.deepEqual(streams.map((s) => s.url), [], 'el stream del primario lento no se entrega');
  assert.equal(streams.truncated, true);
  assert.ok(trace.some((line) => line.includes('proveedor lento descartado: gnulahd (>120 ms)')), JSON.stringify(trace));
});

test('corte por proveedor: providerMaxMs 0 lo desactiva y el primario lento sí entra', async () => {
  const payload = { langs: [{ label: 'Latino', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/slow' }] }] };
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value === 'https://ww3.gnulahd.nu/ver/pacifico/') {
      return { ok: true, status: 200, url: value, text: async () => '<html><script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script></html>' };
    }
    if (value.includes('/wp-json/gnrd/v1/player')) {
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ p: xorEncode(JSON.stringify(payload)) }) };
    }
    if (value === 'https://vidara.to/api/stream') {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { ok: true, status: 200, url: value, text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }) };
    }
    throw new Error('No se debe consultar ' + value);
  };
  const trace = [];
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', {
    fetchImpl, gnulahdTimeoutMs: 2000, deadlineMs: 4000,
    providerMaxMs: 0, validateMs: 0, trace,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, VIDARA_HLS);
  assert.ok(!trace.some((line) => line.includes('proveedor lento descartado')), JSON.stringify(trace));
});

test('circuit breaker: un extra que agota su presupuesto deja de llamarse hasta la sonda', async () => {
  resetProviderBreakers();
  let encCalls = 0;
  const hangingFetch = (url, init) => {
    if (String(url).includes('enc-dec.app')) encCalls += 1;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    });
  };
  const opts = {
    fetchImpl: hangingFetch,
    providers: ['sevenmovies'],
    // Presupuesto del proveedor (60 ms vía providerMaxMs) muy por debajo del
    // deadline global: cada llamada vuelve cuando el corte liquida al extra
    // (onFailure ya contabilizó el fallo y el breaker ya abrió), sin competir
    // con el timer del deadline — con ambos a 60 ms la prueba era una carrera
    // flaky que tumbaba el `npm test` de CI y con él el despliegue.
    providerMaxMs: 60,
    deadlineMs: 2000,
    breakerThreshold: 2,
    breakerCooldownMs: 300,
  };
  // Dos llamadas agotan el presupuesto del extra (60 ms) → el breaker abre.
  await resolveStreams('movie', 'tmdb:278', opts);
  assert.equal(encCalls, 1);
  await resolveStreams('movie', 'tmdb:278', opts);
  assert.equal(encCalls, 2);
  // Abierto: no se paga ni su timeout, ni siquiera se le llama.
  const started = Date.now();
  const skipped = await resolveStreams('movie', 'tmdb:278', opts);
  assert.deepEqual(skipped, []);
  assert.equal(encCalls, 2, 'con el breaker abierto el proveedor no recibe llamadas');
  assert.ok(Date.now() - started < 2000);
  // Vencido el enfriamiento, la siguiente petición hace de sonda.
  await new Promise((resolve) => setTimeout(resolve, 330));
  await resolveStreams('movie', 'tmdb:278', opts);
  assert.equal(encCalls, 3, 'tras el enfriamiento se prueba al proveedor una vez');
  resetProviderBreakers();
});

test('los alias sevenmovies:/oneflow: y los prefijos en mayúsculas se aceptan como TMDb genérico', async () => {
  const sinDatos = async () => ({ ok: false, status: 500, url: '', text: async () => '' });
  EXTRA_PROVIDERS.stubalias = async (type, rawId) => {
    const parsed = parseGenericId(rawId, type);
    if (!parsed?.tmdbId) return [];
    const suffix = parsed.kind === 'series' ? `-${parsed.season}-${parsed.episode}` : '';
    return [{ name: 'Stub', title: 'Stub', url: `https://cdn.example/${parsed.tmdbId}${suffix}.m3u8` }];
  };
  try {
    const seven = await resolveStreams('movie', 'sevenmovies:550', { providers: ['stubalias'], fetchImpl: sinDatos, validateMs: 0 });
    assert.equal(seven[0]?.url, 'https://cdn.example/550.m3u8');
    const flow = await resolveStreams('series', 'oneflow:1399:1:2', { providers: ['stubalias'], fetchImpl: sinDatos, validateMs: 0 });
    assert.equal(flow[0]?.url, 'https://cdn.example/1399-1-2.m3u8');
    const upper = await resolveStreams('movie', 'TMDB:278', { providers: ['stubalias'], fetchImpl: sinDatos, validateMs: 0 });
    assert.ok(upper.some((stream) => stream.url === 'https://cdn.example/278.m3u8'));
  } finally {
    delete EXTRA_PROVIDERS.stubalias;
  }
});
