import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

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
  // Bind validado: un HOST loopback/hostname en el contenedor dejaría la app
  // inalcanzable tras el proxy (504); bindHostOr solo honra IPs literales.
  assert.match(server, /bindHostOr\(process\.env\.HOST, '0\.0\.0\.0'\)/);
});

test('el manifiesto de Beamup conserva solo el recurso stream', () => {
  const manifest = JSON.parse(read('../manifest.json'));
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
  assert.deepEqual(manifest.types, ['movie', 'series']);
  assert.ok(manifest.idPrefixes.includes('tt'));
});

test('el despliegue de Beamup publica main y previews arena sin dejar claves en el repo', () => {
  const workflow = read('../.github/workflows/beamup.yml');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /push:\s*\n\s+branches:\s*\n\s+- main\s*\n\s+- 'arena\/\*\*'/);
  assert.doesNotMatch(workflow, /\n\s+push:\s*\n\s+branches:\s*\n\s+- '\*'/);
  // Sin clave estática: un PAT gestiona claves SSH efímeras en cada despliegue.
  assert.match(workflow, /secrets\.BEAMUP_GH_TOKEN/);
  assert.doesNotMatch(workflow, /secrets\.SSH_PRIVATE_KEY/);
  assert.doesNotMatch(workflow, /BEGIN (?:OPENSSH |RSA )?PRIVATE KEY/);
  // Crea la clave, la autoriza en Beamup, la usa y la revoca siempre.
  assert.match(workflow, /beamup-deploy\.js register/);
  // Las variables de la app (DEBUG_TOKEN, TMDB_TOKEN, MOANATV_PASS…)
  // llegan como secretos de GitHub o como un único ADDON_ENV, y el workflow las
  // aplica con `dokku config:set --no-restart` antes del push: el panel de
  // Beamup no tiene variables, así que nada se configura a mano. beamup-env.js
  // es quien las reúne y nunca imprime valores.
  assert.match(workflow, /secrets\.DEBUG_TOKEN/);
  assert.match(workflow, /secrets\.ADDON_ENV/);
  assert.match(workflow, /node scripts\/beamup-env\.js --lines/);
  assert.match(workflow, /config:set --no-restart[^\n]*\$\{pairs\[@\]\}/);
  assert.match(workflow, /::add-mask::/);
  assert.doesNotMatch(workflow, /DEBUG_TOKEN=\$\{?\{? ?secrets/, 'los valores van por argv, no en línea de comando visible');
  const envScript = read('../scripts/beamup-env.js');
  assert.match(envScript, /dokku@/);
  assert.match(envScript, /'config:set'/);
  assert.match(envScript, /Nunca imprime valores/);
  assert.match(workflow, /beamup-sync-keys\.js/);
  assert.match(workflow, /if: always\(\)[\s\S]*beamup-deploy\.js revoke/);
  assert.match(workflow, /\/manifest\.json/);
  // Sin variables para publicar: ni la variable de Dokku PUBLIC_BASE_URL ni
  // las GitHub Variables del workflow. La app reconstruye el dominio público
  // de Beamup desde su Host interno (`<hash12>-<proyecto>`) en requestOrigin
  // (logo, fondo, sitemap), y el check posterior al push lo verifica tal
  // cual se sirve. Antes el logo salía con el Host interno sin dominio.
  assert.doesNotMatch(workflow, /PUBLIC_BASE_URL/);
  assert.doesNotMatch(workflow, /vars\./);
  assert.match(read('../src/index.js'), /BEAMUP_APP_LABEL/);
  assert.match(read('../src/index.js'), /\.baby-beamup\.club/);
  const pushAt = workflow.indexOf('Empujar a Beamup');
  const checkAt = workflow.indexOf('Comprobar manifiesto publicado');
  assert.ok(pushAt > 0 && checkAt > pushAt, 'orden push → comprobación del manifiesto');
  // El nombre de la app es solo la primera etiqueta DNS. Con [A-Za-z0-9.-]+
  // el sed era greedy y capturaba «abc123-addon5.baby-beamup» (parte del
  // dominio): el config:set apuntaba a una app inexistente y el paso
  // post-push moría en el despliegue real.
  assert.doesNotMatch(workflow, /\[A-Za-z0-9\.-\]\+/);
  assert.match(workflow, /\[A-Za-z0-9-\]\+\)\\\.\./);
});

test('no hay Dockerfile en la raíz: Beamup/Dokku lo prioriza sobre el buildpack', () => {
  // Un `Dockerfile` en la raíz hace que Dokku buildee por Docker en vez de usar
  // el buildpack de Node (herokuish): el contenedor no encuentra `/start` y
  // cae en bucle, y el borde de Beamup responde 504 sostenido. El de este
  // repositorio es solo un ejemplo para otros PaaS.
  assert.equal(existsSync(new URL('../Dockerfile', import.meta.url)), false);
  assert.equal(existsSync(new URL('../Dockerfile.example', import.meta.url)), true);
});

test('los scripts de Beamup registran y revocan la clave efímera vía la API de GitHub', () => {
  const deploy = read('../scripts/beamup-deploy.js');
  assert.match(deploy, /ssh-keygen/);
  assert.match(deploy, /'POST', '\/user\/keys'/);
  assert.match(deploy, /'DELETE', `\/user\/keys\/\$\{keyId\}`/);
  assert.match(deploy, /beamup-ci/);
  const sync = read('../scripts/beamup-sync-keys.js');
  assert.match(sync, /sync-github-keys/);
  assert.match(sync, /github\.com\/\$\{USER\}\.keys/);
});
