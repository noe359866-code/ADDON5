// Presupuestos de proveedor: un proveedor que se pasa del corte del resolver
// (7 s por defecto) ve descartado su resultado aunque luego responda, así que
// sus streams no llegan nunca. Estos dos se pasaban de largo porque encadenan
// varias peticiones (VidNest 11 backends en paralelo, Chillflix sesión + 5
// intentos): ahora devuelven lo que tengan antes del corte.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveVidnest } from '../src/vidnest.js';
import { resolveChillflix } from '../src/chillflix.js';

// Los timers del transporte van con unref (para no retener el proceso): en
// una prueba sin servidor hay que mantener vivo el bucle o el test se cancela.
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));

// Fetch que nunca responde pero se cancela con la señal (como el real).
function hangingFetch(_url, init) {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
  });
}

test('vidnest devuelve antes del corte aunque sus backends no respondan', async () => {
  const started = Date.now();
  const streams = await resolveVidnest('movie', 'vidnest:550', {
    fetchImpl: hangingFetch,
    providerBudgetMs: 700,
    deadlineAt: Date.now() + 700,
  });
  const elapsed = Date.now() - started;
  assert.deepEqual(streams, []);
  assert.ok(elapsed < 1500, `tardó ${elapsed} ms: el resolver ya lo habría descartado`);
});

test('chillflix respeta el presupuesto en vez de encadenar sesión + intentos', async () => {
  const started = Date.now();
  const streams = await resolveChillflix('movie', 'chillflix:550', {
    fetchImpl: hangingFetch,
    providerBudgetMs: 900,
    deadlineAt: Date.now() + 900,
  });
  const elapsed = Date.now() - started;
  assert.deepEqual(streams, []);
  assert.ok(elapsed < 2000, `tardó ${elapsed} ms: el resolver ya lo habría descartado`);
});
