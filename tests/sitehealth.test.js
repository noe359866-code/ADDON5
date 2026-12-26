// Clasificación de salud de los enlaces de proveedores: qué se retira por
// 403/410/DNS/aparcado y qué solo se marca para revisar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HARD_BLOCK_STATUSES, GONE_STATUSES, classifyProbe, isHardStatus, summarizeProbes } from '../src/sitehealth.js';

test('estados duros: 403, 410 y compañía', () => {
  assert.equal(isHardStatus(403), true);
  assert.equal(isHardStatus(410), true);
  assert.equal(isHardStatus(451), true);
  assert.equal(isHardStatus(522), true);
  assert.equal(isHardStatus(404), false);
  assert.equal(isHardStatus(200), false);
  assert.equal(HARD_BLOCK_STATUSES.has(403), true);
  assert.equal(GONE_STATUSES.has(410), true);
});

test('un 200 normal es ok y no se retira', () => {
  const veredicto = classifyProbe({ status: 200, type: 'text/html', body: '<!doctype html><html>hola</html>', host: 'sitio.example' });
  assert.equal(veredicto.state, 'ok');
  assert.equal(veredicto.retirable, false);
  assert.equal(veredicto.verdict, 'ok');
});

test('403 y otros muros: retirar', () => {
  const muro = classifyProbe({ status: 403, type: 'text/html', body: '', host: 'sitio.example' });
  assert.equal(muro.state, 'waf');
  assert.equal(muro.retirable, true);
  assert.match(muro.verdict, /retirar/);
  const bloqueo = classifyProbe({ status: 200, body: 'Sorry, you have been blocked', host: 'x.example' });
  assert.equal(bloqueo.state, 'waf');
  assert.equal(bloqueo.retirable, true);
  const cdn = classifyProbe({ status: 522, body: '' });
  assert.equal(cdn.retirable, true);
  // 429 y 5xx genéricos son pasajeros: se informan, no se retiran.
  assert.equal(classifyProbe({ status: 429 }).retirable, false);
  assert.equal(classifyProbe({ status: 503 }).retirable, false);
});

test('410 y 451 son definitivos', () => {
  const gone = classifyProbe({ status: 410, type: 'text/html' });
  assert.equal(gone.state, 'muerto');
  assert.equal(gone.retirable, true);
  assert.match(gone.verdict, /410/);
  assert.equal(classifyProbe({ status: 451 }).retirable, true);
});

test('404: roto en un sitio, vivo en una API', () => {
  assert.equal(classifyProbe({ status: 404, kind: 'site' }).retirable, false);
  assert.match(classifyProbe({ status: 404, kind: 'site' }).verdict, /roto 404/);
  assert.equal(classifyProbe({ status: 404, kind: 'api' }).state, 'ok');
  assert.equal(classifyProbe({ status: 401, kind: 'api' }).state, 'ok');
  assert.equal(classifyProbe({ status: 401, kind: 'site' }).retirable, false);
});

test('sin respuesta: DNS inexistente se retira, el timeout se revisa', () => {
  const sinDns = classifyProbe({ status: 0, error: 'ENOTFOUND' });
  assert.equal(sinDns.state, 'sin-dns');
  assert.equal(sinDns.retirable, true);
  assert.equal(classifyProbe({ status: 0, error: 'ECONNREFUSED' }).retirable, true);
  const timeout = classifyProbe({ status: 0, error: 'Timeout' });
  assert.equal(timeout.state, 'error');
  assert.equal(timeout.retirable, false);
});

test('dominio aparcado, incautado y reto anti-bot', () => {
  const aparcado = classifyProbe({ status: 200, body: 'This domain is for sale! Buy this domain', type: 'text/html' });
  assert.equal(aparcado.state, 'aparcado');
  assert.equal(aparcado.retirable, true);
  const incautado = classifyProbe({ status: 200, body: '<p>This website has been seized by ACE</p>' });
  assert.equal(incautado.state, 'incautado');
  assert.equal(incautado.retirable, true);
  const reto = classifyProbe({ status: 200, body: '<title>Just a moment...</title>', type: 'text/html' });
  assert.equal(reto.state, 'reto');
  assert.equal(reto.retirable, false);
});

test('redirecciones: la misma marca vale, fuera de la marca se revisa', () => {
  const misma = classifyProbe({ status: 200, host: 'repelis24.pm', finalHost: 'www.repelis24.pm', type: 'text/html', body: '<html></html>' });
  assert.equal(misma.state, 'redirige');
  assert.equal(misma.retirable, false);
  const fuera = classifyProbe({ status: 200, host: 'pelisplus.lat', finalHost: 'alliance4creativity.com', type: 'text/html', body: '<html></html>' });
  assert.match(fuera.verdict, /fuera de la marca/);
  assert.equal(fuera.retirable, false);
});

test('resumen: separa retiradas de revisiones y cuenta los sanos', () => {
  const filas = [
    { name: 'bueno', ...classifyProbe({ status: 200, type: 'text/html', body: '<html></html>' }) },
    { name: 'muro', ...classifyProbe({ status: 403 }) },
    { name: 'zombi', ...classifyProbe({ status: 410 }) },
    { name: 'caido', ...classifyProbe({ status: 0, error: 'ENOTFOUND' }) },
    { name: 'dudoso', ...classifyProbe({ status: 500 }) },
  ];
  const resumen = summarizeProbes(filas);
  assert.equal(resumen.total, 5);
  assert.deepEqual(resumen.retirar.map((fila) => fila.name), ['caido', 'muro', 'zombi']);
  assert.deepEqual(resumen.revisar.map((fila) => fila.name), ['dudoso']);
  assert.equal(resumen.sanos, 1);
});

test('resumen sin filas no explota', () => {
  const resumen = summarizeProbes([]);
  assert.deepEqual(resumen, { total: 0, sanos: 0, retirar: [], revisar: [] });
});
