import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createApp } from '../src/index.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

async function withServer(callback) {
  // Token de debug solo para el test: sin él /debug responde 404 a propósito.
  const server = createApp({ debugToken: 'debug-test' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await callback(base); }
  finally { const closed = new Promise((resolve) => server.close(resolve)); server.closeAllConnections?.(); await closed; }
}

test('la web tiene referencias locales, IDs únicos y recursos de interfaz', () => {
  const html = read('../public/index.html');
  const script = read('../public/app.js');
  const css = read('../public/styles.css');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const match of script.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.includes(match[1]), `ID faltante: ${match[1]}`);
  for (const path of ['/styles.css', '/app.js', '/assets/favicon.svg', '/assets/hero.jpg', '/assets/inter-400.woff2', '/assets/inter-700.woff2']) assert.ok(html.includes(path), path);
  assert.match(html, /lang="es"/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(css, /@media\(max-width:680px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(read('../public/assets/favicon.svg'), /<svg/);
  for (const image of ['fight-club', 'interstellar', 'dune', 'game-of-thrones', 'shawshank', 'batman']) assert.ok(readFileSync(new URL(`../public/assets/${image}.jpg`, import.meta.url)).length > 1000);
});

test('la raíz sirve la web y conserva JSON explícito, configuración y el manifiesto', async () => {
  await withServer(async (base) => {
    const root = await fetch(base);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type'), /text\/html/);
    assert.match(await root.text(), /Raptor · Tu centro de streams/);
    const api = await fetch(base, { headers: { Accept: 'application/json' } });
    assert.deepEqual((await api.json()).resources, ['stream']);
    const config = await fetch(`${base}/configure`, { headers: { Accept: 'text/html' } });
    assert.equal(config.status, 200);
    assert.match(await config.text(), /id="install-dialog"/);
    const legacy = await fetch(`${base}/configure`, { headers: { Accept: 'application/json' } });
    assert.deepEqual((await legacy.json()).data, { configured: true });
    const manifest = await fetch(`${base}/manifest.json`);
    assert.equal(manifest.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual((await manifest.json()).resources, ['stream']);
    const health = await (await fetch(`${base}/health`)).json();
    assert.deepEqual(health, { ok: true });
  });
});

test('los recursos estáticos y las rutas stream/debug (con token) siguen accesibles', async () => {
  await withServer(async (base) => {
    for (const [path, type] of [['/styles.css', /text\/css/], ['/app.js', /javascript/], ['/assets/hero.jpg', /image\/jpeg/], ['/assets/favicon.svg', /image\/svg/], ['/assets/inter-700.woff2', /font\/woff2/]]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('content-type'), type, path);
    }
    const stream = await fetch(`${base}/stream/movie/ghostflix%3A550.json`);
    assert.deepEqual(await stream.json(), { streams: [] });
    const debug = await fetch(`${base}/debug/movie/ghostflix%3A550`, { headers: { Authorization: 'Bearer debug-test' } });
    const data = await debug.json();
    assert.equal(data.id, 'ghostflix:550');
    assert.deepEqual(data.streams, []);
    assert.deepEqual(data.fetches, []);
  });
});

test('las políticas existen con URL limpia y enlazadas desde la portada', async () => {
  await withServer(async (base) => {
    const paginas = [
      ['/privacidad', 'Política de privacidad'],
      ['/terminos', 'Términos de uso'],
      ['/cookies', 'Política de cookies'],
      ['/dmca', 'Derechos de autor'],
      ['/politicas', 'Políticas de Raptor'],
    ];
    for (const [path, titulo] of paginas) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('content-type'), /text\/html/);
      const body = await response.text();
      assert.match(body, /<h1>/, path);
      assert.ok(body.includes(titulo), path);
      // La misma página vale con .html (estático directo).
      const conHtml = await fetch(`${base}${path}.html`);
      assert.equal(conHtml.status, 200, `${path}.html`);
    }
    const home = await (await fetch(base)).text();
    for (const path of ['/privacidad', '/terminos', '/cookies', '/dmca', '/politicas']) {
      assert.ok(home.includes(`href="${path}"`), `enlace en la portada a ${path}`);
    }
  });
});

test('robots.txt y sitemap.xml acotan el rastreo sin exponer /debug', async () => {
  await withServer(async (base) => {
    const robots = await fetch(`${base}/robots.txt`);
    assert.equal(robots.status, 200);
    const robotsBody = await robots.text();
    assert.match(robotsBody, /Disallow: \/debug/);
    assert.match(robotsBody, /Disallow: \/api\//);

    const sitemap = await fetch(`${base}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type'), /application\/xml/);
    const xml = await sitemap.text();
    assert.match(xml, /<loc>http:\/\/127\.0\.0\.1:\d+<\/loc>/);
    assert.match(xml, /<loc>http:\/\/127\.0\.0\.1:\d+\/privacidad<\/loc>/);
    assert.match(xml, /<loc>http:\/\/127\.0\.0\.1:\d+\/dmca<\/loc>/);
  });
});

test('el 404 es amable en HTML y JSON para clientes API', async () => {
  await withServer(async (base) => {
    const html = await fetch(`${base}/no-existe`, { headers: { Accept: 'text/html' } });
    assert.equal(html.status, 404);
    assert.match(html.headers.get('content-type'), /text\/html/);
    const body = await html.text();
    assert.ok(body.includes('404'));
    assert.ok(body.includes('href="/"'));

    const json = await fetch(`${base}/no-existe`, { headers: { Accept: 'application/json' } });
    assert.equal(json.status, 404);
    assert.deepEqual(await json.json(), { error: 'not found' });
  });
});
