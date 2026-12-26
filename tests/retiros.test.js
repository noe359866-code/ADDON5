// Retiro en caliente: un proveedor cuyo propio host responde 403/410 se aparta
// durante un enfriamiento largo y deja de costar peticiones por título.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTRA_PROVIDERS, providerRetirements, resetProviderBreakers, resolveStreams } from '../src/resolve.js';
import { createMetrics } from '../src/metrics.js';

const opts = () => ({
  providers: ['fakehealth'],
  strictProviders: ['fakehealth'],
  providerMaxMs: 500,
  deadlineMs: 1200,
  retiredCooldownMs: 60000,
  validateMs: 0,
});

/** Proveedor que solo pide su portada y no encuentra nada. */
function providerThatFetchesHome(registro) {
  EXTRA_PROVIDERS.fakehealth = async (_type, _id, options) => {
    registro.push('llamado');
    await options.fetchImpl('https://caido.example/');
    return [];
  };
}

test('403 dos veces retira al proveedor y la tercera resolución ya no lo llama', async () => {
  resetProviderBreakers();
  const registro = [];
  providerThatFetchesHome(registro);
  const metrics = createMetrics();
  const responder = () => new Response('', { status: 403 });
  try {
    const trace = [];
    await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: responder, trace, metrics });
    assert.equal(registro.length, 1);
    assert.equal(providerRetirements().length, 0, 'un solo 403 todavía no retira');

    await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: responder, metrics });
    assert.equal(registro.length, 2);
    const retirados = providerRetirements();
    assert.equal(retirados.length, 1);
    assert.equal(retirados[0].proveedor, 'fakehealth');
    assert.match(retirados[0].motivo, /HTTP 403 en caido\.example/);

    // Tercera: ni siquiera se llama al proveedor (y no habría red).
    const trace3 = [];
    const streams = await resolveStreams('movie', 'tmdb:278', {
      ...opts(),
      fetchImpl: async () => { throw new Error('no debería haber red'); },
      trace: trace3,
      metrics,
    });
    assert.deepEqual(streams, []);
    assert.equal(registro.length, 2, 'el proveedor retirado no se vuelve a invocar');
    assert.equal(trace3.some((linea) => linea.startsWith('retirado: fakehealth en enfriamiento')), true);
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});

test('410 retira a la primera', async () => {
  resetProviderBreakers();
  const registro = [];
  providerThatFetchesHome(registro);
  try {
    await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: async () => new Response('', { status: 410 }) });
    const retirados = providerRetirements();
    assert.equal(retirados.length, 1);
    assert.match(retirados[0].motivo, /HTTP 410/);
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});

test('un 404 o un 500 no retiran al proveedor', async () => {
  resetProviderBreakers();
  const registro = [];
  providerThatFetchesHome(registro);
  try {
    for (let i = 0; i < 3; i += 1) {
      await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: async () => new Response('', { status: i === 2 ? 500 : 404 }) });
    }
    assert.equal(registro.length, 3, 'sigue llamándose: no es un muro del sitio');
    assert.equal(providerRetirements().length, 0);
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});

test('solo cuentan los estados del propio sitio, no los de los hosters', async () => {
  resetProviderBreakers();
  // El sitio responde 200 y solo falla un hoster externo con 403.
  EXTRA_PROVIDERS.fakehealth = async (_type, _id, options) => {
    await options.fetchImpl('https://caido.example/');
    await options.fetchImpl('https://hoster.example/e/x');
    return [];
  };
  try {
    const responder = (url) => new Response('', { status: String(url).includes('hoster') ? 403 : 200 });
    for (let i = 0; i < 4; i += 1) await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: responder });
    assert.equal(providerRetirements().length, 0, 'el muro del hoster no condena al proveedor');
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});

test('un portal con 403 no retira al proveedor que sí entrega', async () => {
  resetProviderBreakers();
  const registro = [];
  EXTRA_PROVIDERS.fakehealth = async (_type, _id, options) => {
    registro.push('llamado');
    await options.fetchImpl('https://caido.example/');
    return [{ url: 'https://cdn.example/pelicula/master.m3u8', title: 'Fake', provider: 'fakehealth' }];
  };
  try {
    const responder = async () => new Response('', { status: 403 });
    for (let i = 0; i < 3; i += 1) {
      const streams = await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: responder });
      assert.equal(streams.length, 1, 'sigue entregando aunque el portal dé 403');
    }
    assert.equal(registro.length, 3);
    assert.equal(providerRetirements().length, 0, 'entregar borra los toques de salud');
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});

test('un 403 de Cinemeta/Nuvio no retira al proveedor antes de conocer su sitio', async () => {
  resetProviderBreakers();
  EXTRA_PROVIDERS.fakehealth = async (_type, _id, options) => {
    await options.fetchImpl('https://v3-cinemeta.strem.io/meta/movie/tt0137523.json');
    await options.fetchImpl('https://catalog.nuvio.tv/meta/movie/tt0137523.json');
    await options.fetchImpl('https://fuente.example/');
    return [];
  };
  try {
    const responder = (url) => new Response('', {
      status: String(url).includes('cinemeta') || String(url).includes('nuvio') ? 403 : 200,
    });
    for (let i = 0; i < 3; i += 1) {
      await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: responder });
    }
    assert.equal(providerRetirements().length, 0, 'los metadatos ajenos no son motivo de retiro');
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});

test('el retiro caduca: al vencer el enfriamiento se vuelve a probar', async () => {
  resetProviderBreakers();
  const registro = [];
  providerThatFetchesHome(registro);
  try {
    // Enfriamiento corto pero con holgura: con 1 ms el propio `await` podía
    // consumirlo antes de la aserción en un runner cargado (fallo solo en CI).
    await resolveStreams('movie', 'tmdb:278', { ...opts(), retiredCooldownMs: 400, fetchImpl: async () => new Response('', { status: 410 }) });
    assert.equal(providerRetirements().length, 1);
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(providerRetirements().length, 0);
    await resolveStreams('movie', 'tmdb:278', { ...opts(), fetchImpl: async () => new Response('', { status: 200 }) });
    assert.equal(registro.length, 2, 'vuelve a sondearse tras el enfriamiento');
  } finally {
    delete EXTRA_PROVIDERS.fakehealth;
    resetProviderBreakers();
  }
});
