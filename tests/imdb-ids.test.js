// El ID que manda Stremio es siempre IMDb (`tt…`). Estos proveedores se
// indexan por TMDb: si no convierten, devolvían [] SIN tocar la red y con la
// app real no aportaban nunca (lo destapó el doctor en CI: 0-1 ms y vacío).
// Aquí se comprueba que piden la meta a Cinemeta y que después hablan con su
// propio sitio en vez de rendirse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveChillflix } from '../src/chillflix.js';
import { resolveBingeBox } from '../src/bingebox.js';
import { resolveKissbae } from '../src/kissbae.js';
import { resolveMoanaTV } from '../src/moanatv.js';
import { resolveZxcStream } from '../src/zxcstream.js';

const CINEMETA_HOST = 'v3-cinemeta.strem.io';

function router(hosts) {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.host === CINEMETA_HOST) {
      return new Response(JSON.stringify({ meta: { moviedb_id: 550, name: 'Fight Club', releaseInfo: '1999' } }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    const handler = hosts.find((host) => url.host === host || url.host.endsWith(`.${host}`));
    if (!handler) return new Response('nope', { status: 404 });
    return new Response('', { status: 404 });
  };
  return { calls, fetchImpl };
}

const providers = [
  ['chillflix', resolveChillflix, true],
  ['bingebox', resolveBingeBox, true],
  ['kissbae', resolveKissbae, false],
  ['moanatv', resolveMoanaTV, false],
  ['zxcstream', resolveZxcStream, false],
];

for (const [name, resolve, tmdbInUrl] of providers) {
  test(`${name}: con un ID IMDb convierte a TMDb y sale a la red`, async () => {
    const { calls, fetchImpl } = router([]);
    const trace = [];
    await resolve('movie', 'tt0137523', { fetchImpl, trace });
    assert.ok(calls.some((url) => url.host === CINEMETA_HOST), `${name} no pidió la meta a Cinemeta: ${calls.map(String).join(', ')}`);
    // Lo importante: ya no devuelve [] sin tocar la red.
    assert.ok(calls.some((url) => url.host !== CINEMETA_HOST), `${name} no consultó su sitio tras resolver el TMDb`);
    if (tmdbInUrl) {
      // En estos dos el TMDb viaja en la primera petición al sitio.
      assert.ok(calls.some((url) => url.host !== CINEMETA_HOST && /(?:^|\D)550(?:\D|$)/.test(`${url.pathname}${url.search}`)),
        `no se propagó el TMDb: ${calls.map(String).join(', ')}`);
    }
  });
}
