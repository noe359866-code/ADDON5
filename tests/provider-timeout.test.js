import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTRA_PROVIDERS, resetProviderBreakers, resolveStreams } from '../src/resolve.js';

test('el corte por proveedor por defecto admite una respuesta de 7,1 s', async (t) => {
  // Con el antiguo corte de 7000 ms este proveedor se habría descartado.
  // Los temporizadores simulados mantienen la prueba rápida y determinista.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  resetProviderBreakers();
  const provider = 'stubDefaultCutoff';
  const url = 'https://cdn.example/late.m3u8';
  EXTRA_PROVIDERS[provider] = async () => {
    await new Promise((resolve) => setTimeout(resolve, 7100));
    return [{ name: 'Stub', title: 'Stub', url }];
  };

  try {
    const trace = [];
    const pending = resolveStreams('movie', 'gnulahd:pacifico', {
      providers: [provider],
      strictProviders: [],
      fetchImpl: async () => { throw new Error('No se debe consultar la red'); },
      validateMs: 0,
      trace,
    });
    // Deja que el resolvedor termine de preparar el provider y sus timers.
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(7100);
    const streams = await pending;

    assert.deepEqual(streams.map((stream) => stream.url), [url]);
    assert.equal(streams.truncated, undefined);
    assert.ok(!trace.some((line) => line.includes('proveedor lento descartado')), JSON.stringify(trace));
  } finally {
    delete EXTRA_PROVIDERS[provider];
    resetProviderBreakers();
    t.mock.timers.reset();
  }
});
