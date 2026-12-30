import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createApp } from '../src/index.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

async function withServer(callback, options = {}) {
  // Token de debug solo para el test: sin él /debug responde 404 a propósito.
  const server = createApp({ debugToken: 'debug-test', ...options }).listen(0, '127.0.0.1');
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
  for (const path of ['/styles.css', '/app.js', '/i18n.js', '/assets/favicon.svg', '/assets/hero.jpg', '/assets/inter-400.woff2', '/assets/inter-700.woff2']) assert.ok(html.includes(path), path);
  assert.ok(html.includes('/vendor/hls.min.js'), 'el reproductor HLS se carga desde /vendor');
  // Nada de controles decorativos: las flechas de carrusel no tenían efecto
  // (la rejilla no se desplaza) y «Ver todos» debe colapsar de verdad.
  assert.doesNotMatch(html, /titles-(prev|next)/);
  assert.match(script, /visible\.slice\(0, 4\)/);
  // El backdrop del menú móvil no debe sobrevivir a un viewport de escritorio.
  assert.match(css, /@media \(min-width: 981px\)/);
  assert.match(css, /\.sidebar-backdrop, \.sidebar-backdrop\.open \{ display: none;/);
  assert.match(script, /createElement\('track'\)/, 'el reproductor añade los subtítulos del stream como <track>');
  assert.doesNotMatch(script, /hls\.js no cargó/);
  // Un solo camino de servidor: la vía muerta del SDK nunca se instalaba y
  // divergía (sin límite de peticiones, caché ni cabeceras) si aparecía.
  assert.doesNotMatch(read('../src/index.js'), /runSdk|stremio-addon-sdk/);
  for (const provider of ['sevenmovies', 'moviebox', 'cuevana', 'pelisjuanita', 'pelispedia', 'vidsrc', 'cinesrc', 'poseidonhd', 'lamovie']) {
    assert.ok(html.includes(`<option value="${provider}">`), `opción de fuente en el resolver: ${provider}`);
  }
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
    for (const [path, type] of [['/styles.css', /text\/css/], ['/app.js', /javascript/], ['/i18n.js', /javascript/], ['/assets/hero.jpg', /image\/jpeg/], ['/assets/favicon.svg', /image\/svg/], ['/assets/inter-700.woff2', /font\/woff2/]]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('content-type'), type, path);
    }
    const stream = await fetch(`${base}/stream/movie/ghostflix%3A550.json`);
    // Proveedor retirado: sin streams (la invitación a Discord está apagada
    // por defecto, así que no rellena la lista con un enlace que no reproduce).
    const streamData = await stream.json();
    assert.deepEqual(streamData.streams, []);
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

test('la ruta .json de /stream no contamina el id (regresión: resolvía siempre vacío)', async () => {
  // La web y Stremio piden /stream/:type/:id.json. Si la ruta /:id se registra
  // primero, Express captura «tt0137523.json» como id y ningún proveedor lo
  // acepta: la respuesta era {"streams":[]} sin tocar la red, siempre.
  const seen = [];
  await withServer(async (base) => {
    for (const [path, expectedId] of [
      ['/stream/movie/tt0137523.json', 'tt0137523'],
      ['/stream/movie/tt0137523', 'tt0137523'],
      ['/stream/movie/4movie%3A550.json', '4movie:550'],
      ['/stream/series/tt0944947%3A1%3A2.json', 'tt0944947:1:2'],
    ]) {
      const response = await fetch(`${base}${path}?providers=stub`);
      assert.equal(response.status, 200, path);
      const data = await response.json();
      // Primero el enlace de soporte y luego el stream resuelto.
      assert.equal(data.streams.length, 2, path);
      assert.equal(data.streams[0].name, 'Soporte', path);
      assert.equal(data.streams[1].url, 'https://cdn.example/movie.m3u8', path);
      assert.equal(seen.at(-1), expectedId, path);
    }
    // /debug con el sufijo pegado: antes «tt0137523.json» se buscaba como
    // slug de GnulaHD; ahora se resuelve el mismo id que en /stream.
    const debug = await fetch(`${base}/debug/movie/tt0137523.json`, { headers: { Authorization: 'Bearer debug-test' } });
    const debugData = await debug.json();
    assert.equal(debugData.id, 'tt0137523');
    assert.equal(seen.at(-1), 'tt0137523');
    const vendor = await fetch(`${base}/vendor/hls.min.js`);
    assert.equal(vendor.status, 200);
    assert.match(vendor.headers.get('content-type'), /javascript/);
    assert.ok((await vendor.arrayBuffer()).byteLength > 100000, 'hls.js servido desde node_modules');
  }, {
    cache: false,
    resolve: async (_type, id) => {
      seen.push(id);
      return [{ name: 'Stub HLS', title: 'Stub', url: 'https://cdn.example/movie.m3u8' }];
    },
  });
});

test('el enlace de soporte (Discord) encabeza /stream cuando hay streams y se puede apagar', async () => {
  const stub = async () => [{ name: 'Stub HLS', title: 'Stub', url: 'https://cdn.example/movie.m3u8' }];

  // Por defecto: «Soporte» primero y después las fuentes reales.
  await withServer(async (base) => {
    const response = await fetch(`${base}/stream/movie/tt0111161.json`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.streams.length, 2);
    assert.equal(data.streams[0].name, 'Soporte');
    assert.match(data.streams[0].title, /Únete a nuestro grupo de Discord/);
    assert.equal(data.streams[0].externalUrl, 'https://discord.gg/4kaAgKnCku');
    assert.equal(data.streams[0].url, undefined, 'es un enlace externo, no un medio');
    assert.equal(data.streams[1].url, 'https://cdn.example/movie.m3u8');
  }, { cache: false, resolve: stub });

  // Sin streams no se rellena: la lista vacía sigue siendo «sin streams» y la
  // fila de soporte no aparece donde no hay nada que reproducir.
  await withServer(async (base) => {
    const data = await (await fetch(`${base}/stream/movie/tt0000000.json`)).json();
    assert.deepEqual(data.streams, []);
  }, { cache: false, resolve: async () => [] });

  // La invitación se puede personalizar y apagar (opción o DISCORD_PROMO=0).
  await withServer(async (base) => {
    const data = await (await fetch(`${base}/stream/movie/tt0111161.json`)).json();
    assert.equal(data.streams[0].externalUrl, 'https://discord.gg/AbC123');
  }, { cache: false, resolve: stub, discordInviteUrl: 'https://discord.gg/AbC123' });

  await withServer(async (base) => {
    const data = await (await fetch(`${base}/stream/movie/tt0111161.json`)).json();
    assert.deepEqual(data.streams.map((stream) => stream.url), ['https://cdn.example/movie.m3u8']);
  }, { cache: false, resolve: stub, discordPromo: false });
});

test('el manifiesto reconstruye el dominio de Beamup sin PUBLIC_BASE_URL', async () => {
  // En Beamup la petición llega con Host interno (`<hash12>-<proyecto>`, sin
  // dominio): el logo y el fondo deben publicarse con el dominio público
  // reconstruido, sin ninguna variable fijada. Un Host local no se toca.
  function rawManifest(base, host) {
    return new Promise((resolvePromise, rejectPromise) => {
      const { port } = new URL(base);
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/manifest.json', headers: { Host: host } },
        (res) => {
          let body = '';
          res.on('data', (chunk) => { body += chunk; });
          res.on('end', () => resolvePromise(JSON.parse(body)));
        },
      );
      req.on('error', rejectPromise);
      req.end();
    });
  }
  await withServer(async (base) => {
    const beamup = await rawManifest(base, '0123abcd5678-addon5');
    assert.equal(beamup.logo, 'https://0123abcd5678-addon5.baby-beamup.club/assets/logo.png');
    assert.equal(beamup.background, 'https://0123abcd5678-addon5.baby-beamup.club/assets/hero.jpg');
    const local = await rawManifest(base, 'localhost:7000');
    assert.equal(local.logo, 'http://localhost:7000/assets/logo.png');
    assert.equal(local.background, 'http://localhost:7000/assets/hero.jpg');
  });
});

test('configuración por usuario: manifiesto personalizado, /configure y streams', async () => {
  const segment = encodeURIComponent(JSON.stringify({ languages: 'es,en', onlyLanguages: 'es' }));
  await withServer(async (base) => {
    // Sin segmento: el manifiesto anuncia el botón de configurar y los campos.
    // El formulario de Stremio ofrece el idioma de proveedores, no la lista de
    // proveedores (esa vive en la web y en el servidor).
    const plain = await (await fetch(`${base}/manifest.json`)).json();
    assert.equal(plain.behaviorHints.configurable, true);
    assert.deepEqual(plain.config.map((field) => field.key), ['languages', 'onlyLanguages', 'providerLanguage', 'halo', 'blocked']);
    assert.ok(!JSON.stringify(plain).includes('"providers"'), 'el manifiesto público no enumera proveedores');
    const providerField = plain.config.find((field) => field.key === 'providerLanguage');
    assert.deepEqual(providerField.options, ['auto', 'es', 'en', 'pl', 'hi']);
    assert.equal(providerField.default, 'auto');

    // Con segmento válido: ya no anuncia configurar (como el SDK oficial)…
    const personal = await fetch(`${base}/${segment}/manifest.json`);
    assert.equal(personal.status, 200);
    const personalJson = await personal.json();
    assert.equal(personalJson.behaviorHints.configurable, undefined);
    assert.equal(personalJson.id, plain.id);

    // …y la página de configuración de esa URL sirve la web con los campos.
    const page = await fetch(`${base}/${segment}/configure`);
    assert.equal(page.status, 200);
    const pageText = await page.text();
    assert.match(pageText, /id="cfg-provider-language"/);
    assert.match(pageText, /id="cfg-languages"/);
    assert.match(pageText, /id="cfg-only-languages"/);
    assert.match(pageText, /id="cfg-halo"/);
    assert.doesNotMatch(pageText, /id="cfg-providers"/, 'sin selector de proveedores uno a uno');
    assert.match(pageText, /<option value="full" selected data-i18n="cfgHaloFull">/);
    for (const value of ['auto', 'es', 'en', 'pl', 'hi']) {
      assert.match(pageText, new RegExp(`<option value="${value}"[^>]*data-i18n="cfgProvLang`), `opción de idioma de proveedores: ${value}`);
    }

    // Segmento basura: se ignora y el manifiesto sale sin personalizar.
    const junk = await (await fetch(`${base}/no-json/manifest.json`)).json();
    assert.equal(junk.behaviorHints.configurable, true);

    // La ruta de streams personalizada responde sin romper la respuesta.
    const streams = await (await fetch(`${base}/${segment}/stream/movie/tt0111161.json`)).json();
    assert.ok(Array.isArray(streams.streams));
    assert.ok(!streams.streams.some((stream) => stream.externalUrl), 'sin embeds en la lista');
  });
});


test('el manifiesto anuncia los presets de español, inglés y polaco', () => {
  const manifest = JSON.parse(read('../manifest.json'));
  const fields = Object.fromEntries(manifest.config.map((field) => [field.key, field]));
  for (const value of ['es', 'en', 'pl', 'pl,en']) {
    assert.ok(fields.languages.options.includes(value), `presets de preferencia: ${value}`);
  }
  for (const value of ['es', 'en', 'pl']) {
    assert.ok(fields.onlyLanguages.options.includes(value), `filtro de idioma: ${value}`);
  }
});

test('la interfaz soporta 8 idiomas con paridad de claves y selector persistido', () => {
  const html = read('../public/index.html');
  const script = read('../public/app.js');
  const i18nSource = read('../public/i18n.js');
  assert.ok(html.includes('/i18n.js'), 'el diccionario se carga en la página');
  assert.ok(html.includes('id="lang-select"'), 'selector de idioma visible en la topbar');
  for (const code of ['es', 'en', 'pt', 'fr', 'de', 'it', 'hi', 'pl']) assert.ok(html.includes(`<option value="${code}">`), `opción de idioma ${code}`);
  const shim = {};
  new Function('window', i18nSource)(shim);
  const locales = Object.keys(shim.RAPTOR_I18N).sort();
  assert.deepEqual(locales, ['de', 'en', 'es', 'fr', 'hi', 'it', 'pl', 'pt']);
  const base = Object.keys(shim.RAPTOR_I18N.es).sort();
  assert.ok(base.length > 100, 'diccionario amplio');
  for (const code of locales) {
    assert.deepEqual(Object.keys(shim.RAPTOR_I18N[code]).sort(), base, `paridad de claves en ${code}`);
    for (const key of base) assert.equal(typeof shim.RAPTOR_I18N[code][key], 'string', `${code}.${key}`);
  }
  assert.equal(Object.keys(shim.RAPTOR_PROVIDER_TEXT.es).length, 50);
  assert.equal(Object.keys(shim.RAPTOR_PROVIDER_TEXT.en).length, 50);
  assert.equal(Object.keys(shim.RAPTOR_PROVIDER_TEXT.pl).length, 50);
  assert.match(shim.RAPTOR_I18N.pl.installTitle, /Stremio/, 'el polaco traduce la interfaz, no copia el inglés');
  assert.match(shim.RAPTOR_I18N.pl.foundMany, /\{n\}/, 'los marcadores sobreviven a la traducción');
  // El manifiesto se configura en polaco: el resolver y el instalador
  // ofrecen «pl» y el idioma del sitio es independiente de esa preferencia.
  for (const code of locales) assert.equal(typeof shim.RAPTOR_I18N[code].langPolish, 'string', `${code}.langPolish`);
  assert.equal(shim.RAPTOR_I18N.pl.langPolish, 'Polski');
  assert.match(html, /<select id="resolver-lang" name="lang">[^]*?<option value="pl" data-i18n="langPolish">/);
  assert.match(html, /<option value="pl,en" data-i18n="cfgPlEn">/);
  assert.match(html, /<option value="pl" data-i18n="cfgPlOnly">/);
  assert.match(html, /<option value="pl" data-i18n="onlyPl">/);
  assert.match(script, /ui-lang/, 'el idioma elegido se persiste en el navegador');
  assert.match(script, /providerLanguageChoice\(\)/, 'el idioma de proveedores entra en la URL de instalación');
  assert.match(script, /view-manifest/, 'Ver manifiesto usa la URL personalizada si la hay');
  // Toda clave que la página usa (data-i18n, data-i18n-attr y t('…'))
  // existe en cada idioma: una traducción nueva no puede dejar huecos.
  const used = new Set();
  for (const match of html.matchAll(/data-i18n="([^"]+)"/g)) used.add(match[1]);
  for (const match of html.matchAll(/data-i18n-attr="([^"]+)"/g)) {
    for (const pair of match[1].split(';')) {
      const key = pair.split(':').pop().trim();
      if (key) used.add(key);
    }
  }
  for (const match of script.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)) used.add(match[1]);
  for (const code of locales) {
    const missing = [...used].filter((key) => !(key in shim.RAPTOR_I18N[code]));
    assert.deepEqual(missing, [], `claves sin traducir en ${code}`);
  }
  assert.match(script, /data-i18n/, 'los textos estáticos se traducen desde el HTML');
});

test('selector de proveedores: config de usuario, ?providers= y prioridad', async () => {
  const seen = [];
  const fakeResolve = async (type, id, opts) => {
    seen.push([...(opts.providers || [])]);
    return [];
  };
  await withServer(async (base) => {
    // La config del usuario manda sobre el servidor (intersectada con la
    // lista efectiva: 'inexistente' se descarta).
    const segment = encodeURIComponent(JSON.stringify({ providers: 'bikiniflix,sevenmovies,inexistente' }));
    await fetch(`${base}/${segment}/stream/movie/tt0111161.json`);
    assert.deepEqual(seen.at(-1).filter((name) => ['bikiniflix', 'sevenmovies'].includes(name)).sort(), ['bikiniflix', 'sevenmovies']);
    assert.ok(!seen.at(-1).includes('inexistente'));

    // ?providers= (web) manda sobre la config del usuario.
    const seg2 = encodeURIComponent(JSON.stringify({ providers: 'sevenmovies' }));
    await fetch(`${base}/${seg2}/stream/movie/tt0111161.json?providers=movy`);
    assert.deepEqual(seen.at(-1), ['movy']);

    // Sin selección manda la lista del servidor, que incluye bikiniflix;
    // los condicionales polacos siguen apagados por defecto.
    await fetch(`${base}/stream/movie/tt0111161.json`);
    assert.ok(seen.at(-1).includes('bikiniflix'));
    assert.ok(!seen.at(-1).includes('vestroiakr'));
    assert.ok(!seen.at(-1).includes('bajeczki24'));

    // El selector web sí puede activar los proveedores condicionales:
    // son implementados y el usuario los elige explícitamente.
    const conditional = encodeURIComponent(JSON.stringify({ providers: 'vestroiakr,bajeczki24' }));
    await fetch(`${base}/${conditional}/stream/movie/tt0099785.json`);
    assert.deepEqual(seen.at(-1), ['vestroiakr', 'bajeczki24']);

    // Un proveedor apagado en el servidor no se habilita vía config.
    const seg3 = encodeURIComponent(JSON.stringify({ providers: 'ghostflix' }));
    await fetch(`${base}/${seg3}/stream/movie/tt0111161.json`);
    assert.ok(!seen.at(-1).includes('ghostflix'));
    assert.ok(seen.at(-1).includes('bikiniflix'), 'sin selección válida vuelve la lista del servidor');
  }, { resolve: fakeResolve });
});

test('selector estricto: la selección también descarta (o conserva) el primario', async () => {
  const seen = [];
  const fakeResolve = async (type, id, opts) => {
    seen.push({
      providers: [...(opts.providers || [])],
      strict: Array.isArray(opts.strictProviders) ? [...opts.strictProviders] : null,
    });
    return [];
  };
  await withServer(async (base) => {
    // Solo un primario: ningún extra corre y el primario queda permitido.
    const segOnlyPrimary = encodeURIComponent(JSON.stringify({ providers: 'gnulahd' }));
    await fetch(`${base}/${segOnlyPrimary}/stream/movie/tt0111161.json`);
    assert.deepEqual(seen.at(-1), { providers: [], strict: ['gnulahd'] });

    // Extra + primario: el extra se conserva en orden del servidor.
    const segMixed = encodeURIComponent(JSON.stringify({ providers: 'lamovie,gnulahd' }));
    await fetch(`${base}/${segMixed}/stream/movie/tt0111161.json`);
    assert.deepEqual(seen.at(-1).providers, ['lamovie']);
    assert.deepEqual(seen.at(-1).strict, ['lamovie', 'gnulahd']);

    // ?providers= de la web también es estricto.
    await fetch(`${base}/stream/movie/tt0111161.json?providers=lamovie`);
    assert.deepEqual(seen.at(-1), { providers: ['lamovie'], strict: ['lamovie'] });

    // Sin selección: nada estricto (manda la lista del servidor).
    await fetch(`${base}/stream/movie/tt0111161.json`);
    assert.equal(seen.at(-1).strict, null);
    assert.ok(seen.at(-1).providers.includes('lamovie'));
  }, { resolve: fakeResolve });
});

test('una configuración antigua con proveedores retirados restaura el primario compatible', async () => {
  const seen = [];
  const fakeResolve = async (type, id, opts) => {
    seen.push({
      providers: [...(opts.providers || [])],
      strict: [...(opts.strictProviders || [])],
      languages: opts.languages,
      onlyLanguages: opts.onlyLanguages,
    });
    return opts.strictProviders?.includes('4movie')
      ? [{ name: '4movie', url: 'https://cdn.example/movie.m3u8' }]
      : [];
  };
  // `seriesflix` y `homecine` se retiraron el 2026-12-29 (como los nombres
  // muertos de esta configuración antigua): no deben reactivarse.
  const config = {
    languages: 'es',
    onlyLanguages: 'es',
    providers: 'gnulahd,cuevana3k,homecine,poseidonhd,pelisplus,lamovie,centrepeliculas,megadede,sololatino,cinecalidad,pelis182,cuevana3',
  };
  const segment = encodeURIComponent(JSON.stringify(config));
  await withServer(async (base) => {
    const response = await fetch(`${base}/${segment}/stream/movie/tt0111161.json`);
    assert.equal(response.status, 200);
    assert.equal(seen.length, 1);
    const body = await response.json();
    // El enlace de soporte encabeza y el primario restaurado vuelve a entregar.
    assert.equal(body.streams.length, 2, 'el primario restaurado vuelve a entregar streams');
    assert.equal(body.streams[0].name, 'Soporte');
    assert.equal(body.streams[1].url, 'https://cdn.example/movie.m3u8');
    assert.deepEqual(seen[0].providers, ['cuevana', 'poseidonhd', 'lamovie', 'megadede', 'cinecalidad', 'pelis182']);
    assert.ok(seen[0].strict.includes('4movie'), 'el primario de IMDb no se pierde por nombres antiguos');
    for (const retired of ['pelisplus', 'centrepeliculas', 'sololatino', 'cuevana3', 'homecine', 'seriesflix']) {
      assert.ok(!seen[0].strict.includes(retired), `no se reactiva ${retired}`);
    }
    assert.deepEqual(seen[0].languages, ['es']);
    assert.deepEqual(seen[0].onlyLanguages, ['es']);

    // Un ID explícito de un extra no lo convierte en primario: la recuperación
    // solo debe restaurar el primario reconocido por el ID.
    const conditional = await fetch(`${base}/${segment}/stream/movie/vestroiakr%3Akevin-sam-w-domu.json`);
    assert.equal(conditional.status, 200);
    assert.equal(seen.length, 2);
    assert.ok(!seen[1].strict.includes('vestroiakr'));
    assert.ok(!seen[1].strict.includes('4movie'));
  }, { resolve: fakeResolve });
});

test('el selector del resolver ofrece todos los proveedores seleccionables', () => {
  // Una tarjeta de proveedor sin <option> deja al visitante sin forma de
  // elegirlo desde la web (solo con ?providers= o el ID prefijado). Pasó con
  // cdapl: la tarjeta y los alias existían, pero el <select> no lo listaba.
  const html = read('../public/index.html');
  const script = read('../public/app.js');
  const select = html.match(/<select id="resolver-provider"[\s\S]*?<\/select>/)?.[0] || '';
  const options = [...select.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(options.includes('auto'), 'conserva la opción automática');
  const cards = [...script.matchAll(/\{ id: '([^']+)', name: '[^']*'[^\n]*?status: '([^']+)'/g)]
    .map((match) => ({ id: match[1], status: match[2] }))
    .filter((card) => card.status !== 'disabled');
  assert.ok(cards.length > 40, 'lee las tarjetas de proveedores');
  const missing = cards.filter((card) => !options.includes(card.id)).map((card) => card.id);
  assert.deepEqual(missing, [], 'proveedores sin opción en el selector del resolver');
  // Los polacos que se activan a mano tienen que poder elegirse.
  for (const id of ['cdapl', 'vestroiakr', 'bajeczki24', 'archiveorg']) {
    assert.ok(options.includes(id), `falta la opción ${id}`);
  }
});

test('enlace personal cifrado: token opaco, manifiesto y /stream lo abren y la URL no enseña la configuración', async () => {
  await withServer(async (base) => {
    const seal = async (config) => {
      const response = await fetch(`${base}/api/config-token`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config }),
      });
      assert.equal(response.status, 200);
      return (await response.json()).token;
    };
    const token = await seal({ languages: 'es,en', onlyLanguages: 'none', providerLanguage: 'es' });
    assert.match(token, /^[A-Za-z0-9_-]{32,}$/, 'token base64url opaco');
    assert.ok(!token.includes('languages') && !token.includes('es,en'), 'la URL no enseña los idiomas elegidos');
    // Determinista: la misma configuración da el mismo enlace entre recargas.
    assert.equal(token, await seal({ languages: 'es,en', onlyLanguages: 'none', providerLanguage: 'es' }));
    assert.notEqual(token, await seal({ languages: 'es', onlyLanguages: 'none', providerLanguage: 'pl' }));

    // La web abre el token para rellenar el formulario.
    const opened = await (await fetch(`${base}/api/config-open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    })).json();
    assert.deepEqual(opened.config, { languages: ['es', 'en'], onlyLanguages: [], providerLanguage: 'es' });
    // Token manipulado o de otro secreto: no abre.
    const bad = await fetch(`${base}/api/config-open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.slice(0, -3) + 'abc' }),
    });
    assert.equal(bad.status, 404);
    assert.equal((await fetch(`${base}/api/config-token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: 'no-es-objeto' }),
    })).status, 400);

    // El manifiesto personalizado ya no anuncia el botón de configurar.
    const personal = await (await fetch(`${base}/${token}/manifest.json`)).json();
    assert.equal(personal.behaviorHints.configurable, undefined);
    assert.equal(personal.id, (await (await fetch(`${base}/manifest.json`)).json()).id);
    // La página de configuración de esa URL sirve la web.
    const page = await fetch(`${base}/${token}/configure`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /id="cfg-provider-language"/);

    // Basura (ni token ni JSON): el manifiesto sale sin personalizar.
    const junk = await (await fetch(`${base}/${'x'.repeat(40)}/manifest.json`)).json();
    assert.equal(junk.behaviorHints.configurable, true);
  });
});

test('idioma de proveedores: «Latino» activa los latinos (también condicionales), polaco los suyos y «auto» la lista del servidor', async () => {
  const seen = [];
  const fakeResolve = async (type, id, opts) => {
    seen.push({ providers: [...(opts.providers || [])], strict: Array.isArray(opts.strictProviders) ? [...opts.strictProviders] : null });
    return [];
  };
  await withServer(async (base) => {
    const seal = async (config) => (await (await fetch(`${base}/api/config-token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config }),
    })).json()).token;

    const latin = await seal({ languages: 'es,en', onlyLanguages: 'none', providerLanguage: 'es' });
    await fetch(`${base}/${latin}/stream/movie/tt0111161.json`);
    const es = seen.at(-1);
    for (const id of ['cuevana', 'poseidonhd', 'lamovie', 'gnulahd', 'cinecalidad', 'pelisjuanita', 'cine24h', 'kimera']) {
      assert.ok(es.providers.includes(id) || es.strict.includes(id), `Latino activa ${id}`);
    }
    assert.ok(es.strict.includes('4movie'), 'el primario multiaudio sigue para IDs IMDb');
    assert.ok(!es.providers.includes('vestroiakr'), 'Latino no activa los catálogos polacos');

    const polish = await seal({ languages: 'pl,en', providerLanguage: 'pl' });
    await fetch(`${base}/${polish}/stream/movie/tt0099785.json`);
    assert.deepEqual(seen.at(-1).strict.sort(), ['archiveorg', 'bajeczki24', 'cdapl', 'vestroiakr']);

    const auto = await seal({ languages: 'es,en', providerLanguage: 'auto' });
    await fetch(`${base}/${auto}/stream/movie/tt0111161.json`);
    assert.equal(seen.at(-1).strict, null, 'automático: manda la lista del servidor');
    assert.ok(seen.at(-1).providers.includes('bikiniflix'));

    // La web también puede pedir ?provider_language= (manda sobre la config).
    await fetch(`${base}/stream/movie/tt0099785.json?provider_language=pl`);
    assert.deepEqual(seen.at(-1).strict.sort(), ['archiveorg', 'bajeczki24', 'cdapl', 'vestroiakr']);

    // Resultado por ?providers= explícito sigue mandando sobre todo.
    await fetch(`${base}/${latin}/stream/movie/tt0111161.json?providers=movy`);
    assert.deepEqual(seen.at(-1), { providers: ['movy'], strict: ['movy'] });
  }, { resolve: fakeResolve });
});

test('la web pública no enlaza ni nombra el repositorio de GitHub', () => {
  const pages = ['index.html', 'privacidad.html', 'terminos.html', 'cookies.html', 'dmca.html', 'politicas.html', '404.html'];
  for (const page of pages) {
    const html = read(`../public/${page}`);
    assert.doesNotMatch(html, /github\.com\/noe359866|github\.com\/[A-Za-z0-9-]+\/ADDON5/i, `${page} sin enlaces al repositorio`);
  }
  const pkg = JSON.parse(read('../package.json'));
  assert.equal(pkg.repository, undefined, 'package.json sin URL del repositorio');
  const i18n = read('../public/i18n.js');
  assert.doesNotMatch(i18n, /footerGithub/, 'sin clave de idioma para el enlace retirado');
});

test('mapa idioma → proveedores: /api/provider-languages lo publica para la web', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/provider-languages`);
    assert.equal(response.status, 200);
    const { languages } = await response.json();
    assert.deepEqual(Object.keys(languages).sort(), ['en', 'es', 'hi', 'pl']);
    assert.ok(languages.es.includes('cuevana') && languages.es.includes('pelisjuanita'), 'Latino incluye los latinos opt-in');
    assert.ok(languages.pl.includes('cdapl') && !languages.pl.includes('cuevana'), 'polaco solo sus catálogos');
  });
});

