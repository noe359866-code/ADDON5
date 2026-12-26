import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { collectEnv, parseEnvBlob, KNOWN_ENV } from '../scripts/beamup-env.js';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'beamup-env.js');

function run(args, env) {
  const out = execFileSync(process.execPath, [script, ...args], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    encoding: 'utf8',
  });
  return out;
}

test('collectEnv reúne las variables conocidas y descarta las vacías', () => {
  const { entries } = collectEnv({ TMDB_TOKEN: 'abc', MOANATV_PASS: '  ', DEBUG_TOKEN: '' });
  const keys = entries.map((entry) => entry.key);
  assert.deepEqual(keys, ['TMDB_TOKEN']);
  assert.equal(entries[0].value, 'abc');
  assert.equal(entries[0].source, 'secreto');
});

test('ADDON_ENV manda sobre el secreto individual y tolera comentarios y basura', () => {
  const { entries, skipped } = collectEnv({
    TMDB_TOKEN: 'viejo',
    ADDON_ENV: [
      '# pegote de ejemplo',
      'TMDB_TOKEN=nuevo',
      'BINGEBOX_CF_CLEARANCE="con espacios"',
      'linea sin igual',
      '1MAL=x',
      'VACIA=',
    ].join('\n'),
  });
  const byKey = Object.fromEntries(entries.map((entry) => [entry.key, entry]));
  assert.equal(byKey.TMDB_TOKEN.value, 'nuevo');
  assert.equal(byKey.TMDB_TOKEN.source, 'ADDON_ENV');
  assert.equal(byKey.BINGEBOX_CF_CLEARANCE.value, 'con espacios');
  assert.deepEqual(skipped.map((item) => item.key), ['linea sin igual', '1MAL', 'VACIA']);
});

test('parseEnvBlob rechaza nombres inválidos y líneas sin «=»', () => {
  const { entries, skipped } = parseEnvBlob('BIEN=1\nmal nombre=2\nsin_igual\nminuscula=3');
  assert.deepEqual(entries.map((entry) => entry.key), ['BIEN']);
  assert.deepEqual(skipped.map((item) => item.key), ['mal nombre', 'sin_igual', 'minuscula']);
});

test('un secreto con salto de línea se descarta (no rompe dokku config:set)', () => {
  const { entries, skipped } = collectEnv({ MOANATV_PASS: 'linea1\nlinea2', TMDB_TOKEN: 'ok' });
  assert.deepEqual(entries.map((entry) => entry.key), ['TMDB_TOKEN']);
  assert.deepEqual(skipped, [{ key: 'MOANATV_PASS', reason: 'valor con salto de línea' }]);
});

test('las variables conocidas cubren las que el add-on pide sin panel', () => {
  for (const key of ['DEBUG_TOKEN', 'TMDB_TOKEN', 'BINGEBOX_CF_CLEARANCE', 'MOANATV_PASS', 'STREAM_LANGUAGES']) {
    assert.ok(KNOWN_ENV.includes(key), `${key} debería poder fijarse desde secretos`);
  }
});

test('--lines emite CLAVE=valor y el resumen nunca imprime los valores', () => {
  const env = { MOANATV_PASS: 'secreto-muy-largo', ADDON_ENV: 'STREAM_LANGUAGES=es,en' };
  const lines = run(['--lines'], env).trim().split('\n');
  assert.deepEqual(lines.sort(), ['MOANATV_PASS=secreto-muy-largo', 'STREAM_LANGUAGES=es,en']);

  const resumen = run([], env);
  assert.match(resumen, /MOANATV_PASS \(secreto\)/);
  assert.match(resumen, /dokku@a\.baby-beamup\.club config:set --no-restart <app>/);
  assert.ok(!resumen.includes('secreto-muy-largo'), 'el resumen no debe filtrar valores');
});

test('sin variables no hay nada que aplicar y --apply sin app falla con código 2', () => {
  assert.match(run([], {}), /Nada que fijar/);
  let code = 0;
  try {
    run(['--apply'], { MOANATV_PASS: 'x' });
  } catch (error) {
    code = error.status;
  }
  assert.equal(code, 2);
});
