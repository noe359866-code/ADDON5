import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Beamup usa el proceso web, Node 22 y el puerto del entorno', () => {
  const pkg = JSON.parse(read('../package.json'));
  const lock = JSON.parse(read('../package-lock.json'));
  assert.equal(read('../Procfile').trim(), 'web: npm start');
  assert.equal(pkg.scripts.start, 'node src/index.js');
  assert.equal(pkg.engines.node, '22.x');
  assert.equal(lock.packages[''].engines.node, '22.x');
  const server = read('../src/index.js');
  assert.match(server, /process\.env\.PORT/);
  assert.match(server, /process\.env\.HOST \|\| '0\.0\.0\.0'/);
});

test('el manifiesto de Beamup conserva solo el recurso stream', () => {
  const manifest = JSON.parse(read('../manifest.json'));
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
  assert.deepEqual(manifest.types, ['movie', 'series']);
  assert.ok(manifest.idPrefixes.includes('tt'));
});

test('el despliegue de Beamup es manual y usa el action oficial sin credenciales en el repo', () => {
  const workflow = read('../.github/workflows/beamup.yml');
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s+push:/);
  assert.match(workflow, /Stremio\/beamup-deploy-action@76fe4d33120685ad4decc61ae8480fa7dbeb0a60/);
  assert.match(workflow, /secrets\.SSH_PRIVATE_KEY/);
  assert.doesNotMatch(workflow, /BEGIN (?:OPENSSH |RSA )?PRIVATE KEY/);
  assert.match(workflow, /\/manifest\.json/);
});
