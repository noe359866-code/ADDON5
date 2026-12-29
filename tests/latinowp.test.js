// Tests de la familia «WordPress latino + servidores» (src/latinowp.js:
// Cine24h, PelisForte, PelisPlus). Fixtures locales: certifican el parseo de
// las tres estructuras portadas y el cableado, no la disponibilidad real.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LATINOWP_SITES, cine24hEmbeds, embeddedJsonBlobs, latinowpBases, latinowpEmbeds,
  latinowpEpisodeLinks, latinowpLanguage, nextJsonEmbeds, optnsBxEmbeds, pelisforteEmbeds,
  playerEmbeds, resolveLatinoWp,
} from '../src/latinowp.js';
import { EXTRA_PROVIDERS, resolveStreams } from '../src/resolve.js';
import { CONDITIONAL_PROVIDERS, PROVIDER_REGISTRY } from '../src/provider-registry.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;
const MEDIA_PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n';
const MEDIA_PATH = /\.(?:m3u8|mp4|mkv)$/i;

function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) return html(MEDIA_PLAYLIST);
  const buf = Buffer.alloc(64, 0);
  buf.write('ftypisom', 4, 'ascii');
  return new Response(buf, { status: 206, headers: { 'content-type': 'video/mp4' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    if (MEDIA_PATH.test(url.pathname)) return mediaFixture(url.pathname);
    return html('', 404);
  };
  return { calls, fetchImpl };
}

function packEval(js, words) {
  let packed = js;
  words.forEach((word, i) => {
    packed = packed.split(word).join(i.toString(36));
  });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const CINEMETA_FIGHT = () => json({ meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' } });
const CINEMETA_GOT = () => json({ meta: { name: 'Game of Thrones', moviedb_id: '1399', releaseInfo: '2011' } });

/* ------------------------------- Parseo ---------------------------------- */

test('latinowpLanguage: LAT/ESP/SUB de las etiquetas del sitio', () => {
  assert.equal(latinowpLanguage('LAT'), 'Latino');
  assert.equal(latinowpLanguage('Latino'), 'Latino');
  assert.equal(latinowpLanguage('ESP'), 'Castellano');
  assert.equal(latinowpLanguage('Castellano HD'), 'Castellano');
  assert.equal(latinowpLanguage('SUB'), null);
  assert.equal(latinowpLanguage('Subtitulado'), null);
  assert.equal(latinowpLanguage('', 'Latino'), 'Latino');
  assert.equal(latinowpLanguage('VideoVault - LAT', ''), 'Latino');
});

test('cine24h: bloques drpdn por audio con data-src en base64', () => {
  const lat = b64('https://filemoon.sx/e/fmLat');
  const sub = b64('https://filemoon.sx/e/fmSub');
  const page = `
    <div class="drpdn"><span>LAT</span><ul>
      <li data-src="${lat}">FileMoon</li>
      <li data-src="${b64('https://dood.li/e/dood1&amp;x=1')}">Dood</li>
    </ul></div>
    <div class="drpdn"><span>SUB</span><ul><li data-src="${sub}">FileMoon</li></ul></div>`;
  const embeds = cine24hEmbeds(page);
  assert.deepEqual(embeds.map((embed) => embed.lang), ['Latino', 'Latino', null], 'SUB se marca null para descartarlo');
  assert.equal(embeds[0].url, 'https://filemoon.sx/e/fmLat');
  assert.equal(embeds[1].url, 'https://dood.li/e/dood1&x=1', 'se limpian amp; y entidades');
});

test('pelisforte: iframes data-src emparejados con span.server y r.php', () => {
  const page = `
    <section class="player">
      <iframe data-src="https://pelisforte.se/reproductor/?h=abc"></iframe>
      <iframe data-src="https://filemoon.sx/e/fmFor"></iframe>
      <span class="server">Reproductor - ESP</span>
      <span class="server">FileMoon - LAT</span>
    </section>`;
  const embeds = pelisforteEmbeds(page);
  assert.equal(embeds.length, 2);
  assert.equal(embeds[0].url, 'https://pelisforte.se/reproductor/r.php?h=abc');
  assert.equal(embeds[0].lang, 'Castellano');
  assert.equal(embeds[1].url, 'https://filemoon.sx/e/fmFor');
  assert.equal(embeds[1].lang, 'Latino');
});

test('playerEmbeds (DooPlay, respaldo común): data-url/data-name y pestaña previa', () => {
  const modern = `<div class="player"><ul>
    <li role="presentation" data-url="https://filemoon.sx/e/fmP1" data-name="Latino"></li>
    <li role="presentation" data-url="https://dood.li/e/d1" data-name="Castellano"></li>
  </ul></div>`;
  const embeds = playerEmbeds(modern);
  assert.deepEqual(embeds.map((embed) => [embed.lang, embed.url]), [
    ['Latino', 'https://filemoon.sx/e/fmP1'],
    ['Castellano', 'https://dood.li/e/d1'],
  ]);
  const legacy = `<a class="active">Castellano</a><li data-url="https://filemoon.sx/e/fmP2"></li>`;
  assert.deepEqual(playerEmbeds(legacy), [{ url: 'https://filemoon.sx/e/fmP2', lang: 'Castellano' }]);
});

test('latinowpEmbeds: DooPlay y, si tampoco, iframes de hosts conocidos', () => {
  const dooplay = '<div class="player"><li data-url="https://filemoon.sx/e/doo" data-name="LAT"></li></div>';
  assert.deepEqual(latinowpEmbeds('cine24h', dooplay), [{ url: 'https://filemoon.sx/e/doo', lang: 'Latino' }]);
  const page = '<iframe src="https://filemoon.sx/e/x"></iframe><iframe src="https://ads.example/x"></iframe>';
  assert.deepEqual(latinowpEmbeds('cine24h', page), [{ url: 'https://filemoon.sx/e/x', lang: '' }]);
});

test('latinowpEpisodeLinks: T1E2, 1x02, temporada/capítulo y S01E02', () => {
  const page = `
    <a href="https://cine24h.online/episodio/x-t1e1/">T1 E1</a>
    <a href="https://cine24h.online/episodio/x-t1e2/">T1 E2</a>
    <a href="https://cine24h.online/episodio/x-1x02/">1x02</a>
    <a href="https://cine24h.online/episodio/x-t2e2/">T2 E2</a>`;
  const links = latinowpEpisodeLinks(page, 1, 2);
  assert.deepEqual(links, [
    'https://cine24h.online/episodio/x-t1e2/',
    'https://cine24h.online/episodio/x-1x02/',
  ]);
});

test('latinowpBases: espejos del perfil y override por opción/entorno', () => {
  assert.deepEqual(latinowpBases('cine24h'), LATINOWP_SITES.cine24h.bases);
  assert.deepEqual(latinowpBases('cine24h', { cine24hBase: 'https://espejo.example/' }), ['https://espejo.example']);
  process.env.PELISFORTE_BASE = 'https://otro.example';
  try {
    assert.deepEqual(latinowpBases('pelisforte'), ['https://otro.example']);
  } finally {
    delete process.env.PELISFORTE_BASE;
  }
  assert.deepEqual(latinowpBases('desconocido'), []);
});

/* ------------------------------- Cableado -------------------------------- */

test('los cinco sitios entran como condicionales y con adaptador', () => {
  for (const name of ['cine24h', 'pelisforte', 'seriesflix', 'pelisflix', 'cuevana2']) {
    assert.equal(typeof PROVIDER_REGISTRY[name], 'function', name);
    assert.equal(typeof EXTRA_PROVIDERS[name], 'function', name);
    assert.ok(CONDITIONAL_PROVIDERS.includes(name), `${name} debe ser opt-in`);
  }
});

/* ------------------------------ Punta a punta ---------------------------- */

test('Cine24h (película por IMDb): buscador → ficha → FileMoon HLS Latino', async () => {
  const master = 'https://cdnfm.example/hls/m/master.m3u8';
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'cine24h.online/': `<a href="https://cine24h.online/pelicula/fight-club-1999/">Fight Club (1999)</a>
      <a href="https://cine24h.online/pelicula/otra-cosa-2021/">Otra cosa (2021)</a>`,
    'cine24h.online/pelicula/fight-club-1999/': `<div class="drpdn"><span>LAT</span>
        <ul><li data-src="${b64('https://filemoon.sx/e/fmLat')}">FileMoon</li></ul></div>`,
    'filemoon.sx/d/fmLat': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/m/master.m3u8': MASTER,
  });
  const streams = await resolveLatinoWp('cine24h', 'movie', 'cine24h:tt0137523', { fetchImpl, deadlineAt: Date.now() + 8000 });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].url, /cdnfm\.example\/hls\/m\/high\.m3u8$/);
  assert.match(streams[0].name, /Cine24h/);
  assert.equal(streams[0].audioLanguage, 'es');
  assert.ok(calls.some((call) => call.url.pathname === '/'), 'usó el buscador /?s=');
});

test('PelisForte: slug directo de ficha y audio castellano', async () => {
  const master = 'https://cdnfm.example/hls/f/master.m3u8';
  const { fetchImpl } = mock({
    'www2.pelisforte.se/pelicula/el-hoyo-2019': `<section class="player">
        <iframe data-src="https://filemoon.sx/e/fmEsp"></iframe>
        <span class="server">FileMoon - ESP</span>
      </section>`,
    'filemoon.sx/d/fmEsp': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/f/master.m3u8': MASTER,
  });
  const streams = await resolveLatinoWp('pelisforte', 'movie', 'pelisforte:pelicula/el-hoyo-2019', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.match(streams[0].title, /Castellano/);
});

test('solo subtitulado no se entrega (aunque el perfil tenga idioma por defecto)', async () => {
  const { fetchImpl } = mock({
    'cine24h.online/pelicula/algo-2024': `<div class="drpdn"><span>SUB</span>
        <ul><li data-src="${Buffer.from('https://filemoon.sx/e/fmSub').toString('base64')}">FileMoon</li></ul></div>`,
  });
  const streams = await resolveLatinoWp('cine24h', 'movie', 'cine24h:algo-2024', { fetchImpl });
  assert.deepEqual(streams, []);
});

test('un perfil sin etiqueta de audio usa el idioma del sitio (Latino)', async () => {
  const master = 'https://cdnfm.example/hls/n/master.m3u8';
  const { fetchImpl } = mock({
    'cine24h.online/pelicula/sin-etiqueta': `<div class="drpdn"><span>HD</span>
        <ul><li data-src="${Buffer.from('https://filemoon.sx/e/fmHd').toString('base64')}">FileMoon</li></ul></div>`,
    'filemoon.sx/d/fmHd': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/n/master.m3u8': MASTER,
  });
  const streams = await resolveLatinoWp('cine24h', 'movie', 'cine24h:sin-etiqueta', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /Latino/);
});

test('serie: la ficha agrupa temporadas y se baja al episodio pedido', async () => {
  const master = 'https://cdnfm.example/hls/s/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'cine24h.online/': '<a href="https://cine24h.online/serie/game-of-thrones/">Game of Thrones</a>',
    'cine24h.online/serie/game-of-thrones/': `
      <a href="https://cine24h.online/episodio/game-of-thrones-t1e1/">T1 E1</a>
      <a href="https://cine24h.online/episodio/game-of-thrones-t1e2/">T1 E2</a>`,
    'cine24h.online/episodio/game-of-thrones-t1e2/': `<div class="drpdn"><span>LAT</span>
        <ul><li data-src="${b64('https://filemoon.sx/e/fmEp2')}">FileMoon</li></ul></div>`,
    'filemoon.sx/d/fmEp2': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/s/master.m3u8': MASTER,
  });
  const streams = await resolveLatinoWp('cine24h', 'series', 'cine24h:tt0944947:1:2', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.match(streams[0].title, /S01E02/);
});

test('serie sin episodio o con sitio desconocido no devuelve nada', async () => {
  const { fetchImpl } = mock({});
  assert.deepEqual(await resolveLatinoWp('cine24h', 'series', 'cine24h:tt0944947', { fetchImpl }), []);
  assert.deepEqual(await resolveLatinoWp('nada', 'movie', 'nada:550', { fetchImpl }), []);
  assert.deepEqual(await resolveLatinoWp('cine24h', 'movie', 'otro-proveedor:550', { fetchImpl }), []);
});

test('integración: el pipeline resuelve «cine24h:tt…» por el registro', async () => {
  const master = 'https://cdnfm.example/hls/i/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'cine24h.online/': '<a href="https://cine24h.online/pelicula/fight-club-1999/">Fight Club</a>',
    'cine24h.online/pelicula/fight-club-1999/': `<div class="drpdn"><span>LAT</span>
        <ul><li data-src="${b64('https://filemoon.sx/e/fmInt')}">FileMoon</li></ul></div>`,
    'filemoon.sx/d/fmInt': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/i/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'cine24h:tt0137523', {
    providers: ['cine24h'],
    strictProviders: ['cine24h'],
    providerMaxMs: 2000,
    deadlineMs: 4000,
    validateMs: 0,
    halo: 'full',
    fetchImpl,
  });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].name, /Cine24h/);
  assert.match(streams[0].url, /high\.m3u8$/);
});

/* ------------------- Tema TPost/optns y sitios Next.js ------------------- */

test('optnsBxEmbeds (SeriesFlix/PelisFlix): data-url base64 con audio del <li>', () => {
  const lat = b64('https://filemoon.sx/e/sfLat');
  const sub = b64('https://dood.li/e/sfSub');
  const page = `<ul class="ListOptions">
    <li class="optn"><div class="btn" data-url="${lat}"></div> HD LATINO FileMoon</li>
    <li class="optn"><div class="btn" data-url="${sub}"></div> HD SUBTITULADO Dood</li>
  </ul>`;
  assert.deepEqual(optnsBxEmbeds(page), [
    { url: 'https://filemoon.sx/e/sfLat', lang: 'Latino' },
    { url: 'https://dood.li/e/sfSub', lang: null },
  ]);
});

test('embeddedJsonBlobs: __NEXT_DATA__ y window.__X__ = {…}', () => {
  const next = `<script id="__NEXT_DATA__" type="application/json">{"a":1}</script>`;
  const win = `<script>window.__PLAYER__ = {"b":2};</script>`;
  const bad = `<script id="__NEXT_DATA__" type="application/json">no-json</script>`;
  assert.deepEqual(embeddedJsonBlobs(next), [{ a: 1 }]);
  assert.deepEqual(embeddedJsonBlobs(win), [{ b: 2 }]);
  assert.deepEqual(embeddedJsonBlobs(bad), []);
});

test('nextJsonEmbeds (Cuevana2): audio heredado de la clave que envuelve cada servidor', () => {
  const payload = {
    props: {
      pageProps: {
        detail: {
          servers: {
            Latino: [{ cyberlocker: 'FileMoon', result: 'https://filemoon.sx/e/lat' }],
            Castellano: [{ cyberlocker: 'Dood', result: 'https://dood.li/e/cast' }],
            Subtitulado: [{ cyberlocker: 'Voe', result: 'https://voe.sx/e/sub' }],
          },
        },
      },
    },
  };
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script>`;
  assert.deepEqual(nextJsonEmbeds(html), [
    { url: 'https://filemoon.sx/e/lat', lang: 'Latino' },
    { url: 'https://dood.li/e/cast', lang: 'Castellano' },
    { url: 'https://voe.sx/e/sub', lang: null },
  ]);
});

test('latinowpEmbeds: optns y JSON entran como respaldo de cualquier perfil', () => {
  const optns = `<ul><li><div data-url="${b64('https://filemoon.sx/e/res')}"></div> HD CASTELLANO</li></ul>`;
  assert.deepEqual(latinowpEmbeds('cine24h', optns), [{ url: 'https://filemoon.sx/e/res', lang: 'Castellano' }]);
  const next = '<script type="application/json">{"Latino":[{"server":"x","result":"https://filemoon.sx/e/n"}]}</script>';
  assert.deepEqual(latinowpEmbeds('cine24h', next), [{ url: 'https://filemoon.sx/e/n', lang: 'Latino' }]);
});

test('SeriesFlix: episodio por IMDb → ficha de serie → enlace del episodio → HLS', async () => {
  const master = 'https://cdnfm.example/hls/sf/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'seriesflix.buzz/': '<a href="https://seriesflix.buzz/serie/game-of-thrones/">Game of Thrones</a>',
    'seriesflix.buzz/serie/game-of-thrones/': `
      <a href="https://seriesflix.buzz/episodio/game-of-thrones-1x01/">1x01</a>
      <a href="https://seriesflix.buzz/episodio/game-of-thrones-1x02/">1x02</a>`,
    'seriesflix.buzz/episodio/game-of-thrones-1x02/': `<ul class="ListOptions">
        <li class="optn"><div data-url="${b64('https://filemoon.sx/e/sfEp2')}"></div> HD LATINO FileMoon</li>
      </ul>`,
    'filemoon.sx/d/sfEp2': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/sf/master.m3u8': MASTER,
  });
  const streams = await resolveLatinoWp('seriesflix', 'series', 'seriesflix:tt0944947:1:2', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].name, /SeriesFlix/);
  assert.match(streams[0].title, /S01E02/);
});

test('Cuevana2: buscador propio (/search?q=) y servidor del JSON de Next.js', async () => {
  const master = 'https://cdnfm.example/hls/c2/master.m3u8';
  const payload = { props: { pageProps: { movie: { servers: {
    Latino: [{ cyberlocker: 'FileMoon', result: 'https://filemoon.sx/e/c2lat' }],
    Subtitulado: [{ cyberlocker: 'Voe', result: 'https://voe.sx/e/c2sub' }],
  } } } } };
  const { fetchImpl, calls } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    // cuevana2.run quedó aparcado (expirado): la base por defecto es .biz.
    'cuevana2.biz/search': '<a href="https://cuevana2.biz/pelicula/fight-club-1999">Fight Club (1999)</a>',
    'cuevana2.biz/pelicula/fight-club-1999': `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script>`,
    'filemoon.sx/d/c2lat': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/c2/master.m3u8': MASTER,
  });
  const streams = await resolveLatinoWp('cuevana2', 'movie', 'cuevana2:tt0137523', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].name, /Cuevana2/);
  assert.equal(streams[0].audioLanguage, 'es');
  assert.ok(calls.some((call) => call.url.pathname === '/search'), 'usó /search?q=');
});
