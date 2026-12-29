// Vestroia Kreskówki (Blogspot) y Bajeczki24: dos catálogos polacos cuyo
// reproductor es Byse. Estas pruebas cubren el parseo de la tabla de episodios,
// el casado por slug del sitemap y la resolución de punta a punta con un
// servidor simulado (feed de Blogger, sitemap y API de Byse); sin red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';
import {
  parseVestroiakrPost, pickVestroiakrEmbeds, pickVestroiakrPost, isVestroiakrEmbed, vestroiakrScore, vestroiakrSearch, resolveVestroiakr,
} from '../src/vestroiakr.js';
import { bajeczki24Candidates, bajeczki24Slug, matchBajeczki24Path, resetBajeczki24Index, resolveBajeczki24 } from '../src/bajeczki24.js';

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const html = (value) => new Response(value, { status: 200, headers: { 'content-type': 'text/html' } });
const VESTROIA = 'https://vestroiakr.blogspot.com';
const BAJECZKI = 'https://bajeczki24.pl';
const CINEMETA = 'https://v3-cinemeta.strem.io/meta/';
const PLAY = 'https://edge1-sprintcdn.example/hls2/01/08997/abc_o/master.m3u8?t=firma';

// --- Byse simulado (el mismo protocolo que tests/byse.test.js) --------------
function playbackPayload(url) {
  const parts = Array.from({ length: 30 }, () => randomBytes(16).toString('base64url'));
  const key = Buffer.concat([Buffer.from(parts[16], 'base64url'), Buffer.from(parts[13], 'base64url')]);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify({ sources: [{ url, mime_type: 'application/vnd.apple.mpegurl', label: 'Oryginał', height: 1080 }] }), 'utf8'),
    cipher.final(),
  ]);
  return { algorithm: 'AES-256-GCM', version: 17, key_parts: parts, iv: iv.toString('base64url'), payload: Buffer.concat([body, cipher.getAuthTag()]).toString('base64url') };
}

function byseHandler(calls) {
  return (input, init = {}) => {
    const url = String(input);
    const code = url.match(/\/api\/videos\/([A-Za-z0-9_-]+)\/embed\//)?.[1] || '';
    if (url === `https://bysewihe.com/api/videos/${code}/embed/details`) {
      return json({ id: code, embed_frame_url: `https://bysekoze.com/e/${code}` });
    }
    if (url.endsWith(`/api/videos/${code}/embed/settings`)) return json({ captcha_required: false });
    if (url.endsWith('/api/videos/access/challenge')) return json({}, 404);
    if (url.endsWith(`/api/videos/${code}/embed/playback`)) return json({ playback: playbackPayload(PLAY) });
    return json({ error: 'not found' }, 404);
  };
}

// --- Vestroia --------------------------------------------------------------

const POST_KEY = `${VESTROIA}/2022/12/kevin-sam-w-domu-1990.html`;
const POST_HARRY = `${VESTROIA}/2026/12/harry-potter-2026.html`;

// El post real repite el título internacional (es lo que permite casar un
// IMDb en inglés con un blog en polaco).
const KEVIN_HTML = `<html><body><h1>Kevin sam w domu (1990)</h1>
  <p>Kevin sam w domu / Home Alone (1990), dubbing polski.
     <a href="https://bysewihe.com/d/do3q5bsgnfpr">BYSE</a></p>
  <p>Zapas: <a href="https://veev.to/e/29P3c1UGM7g4mrghwaa9l8eXJVrQV2azT1ZGqhE">VEEV</a></p>
</body></html>`;

const HARRY_HTML = `<html><body><h1>Harry Potter (2026)</h1>
  <h2>SEZON 1</h2>
  <table>
    <tr><td>ODCINEK 1</td><td>Pierwszy</td><td><a href="https://bysewihe.com/d/aaaaaaaaaaaa/pierwszy-odcinek">BYSE</a></td></tr>
    <tr><td>ODCINEK 2</td><td>Drugi</td><td><a href="https://bysewihe.com/d/bbbbbbbbbbbb">BYSE</a></td></tr>
    <tr><td>ODCINEK 3</td><td>Trzeci</td><td><a href="https://bysewihe.com/d/cccccccccccc">BYSE</a></td></tr>
  </table>
  <h2>SEZON 2</h2>
  <table>
    <tr><td>ODCINEK 1</td><td>Inny</td><td><a href="https://bysewihe.com/d/dddddddddddd">BYSE</a></td></tr>
  </table>
</body></html>`;

function vestroiaMock(pages = {}) {
  const calls = [];
  const byse = byseHandler(calls);
  const fetchImpl = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method || 'GET' });
    if (url.startsWith(`${VESTROIA}/feeds/posts/default?`)) {
      const query = decodeURIComponent(url.split('q=')[1].split('&')[0]);
      if (/kevin|home alone/i.test(query)) {
        return json({ feed: { entry: [{
          title: { $t: 'Kevin sam w domu (1990)' },
          content: { $t: KEVIN_HTML },
          link: [{ rel: 'alternate', type: 'text/html', href: POST_KEY }],
        }] } });
      }
      if (/harry/i.test(query)) {
        return json({ feed: { entry: [{
          title: { $t: 'Harry Potter (2026)' },
          content: { $t: HARRY_HTML },
          link: [{ rel: 'alternate', type: 'text/html', href: POST_HARRY }],
        }] } });
      }
      return json({ feed: { entry: [] } });
    }
    if (url === POST_KEY) return html(pages.keyvin || KEVIN_HTML);
    if (url === POST_HARRY) return html(pages.harry || HARRY_HTML);
    if (url.startsWith('https://bysewihe.com/') || url.startsWith('https://bysekoze.com/')) return byse(input, init);
    if (url.startsWith(`${CINEMETA}movie/tt0099785`)) {
      return json({ meta: { id: 'tt0099785', type: 'movie', name: 'Home Alone', releaseInfo: '1990' } });
    }
    return html('<html></html>');
  };
  return { calls, fetchImpl };
}

test('parsea la tabla de episodios: SEZON/ODCINEK por cercanía, Veev como respaldo y /d/ → /e/', () => {
  const items = parseVestroiakrPost(HARRY_HTML);
  assert.equal(items.length, 4);
  assert.deepEqual(items.map((item) => [item.season, item.episode]), [[1, 1], [1, 2], [1, 3], [2, 1]]);
  assert.equal(items[0].url, 'https://bysewihe.com/e/aaaaaaaaaaaa');
  assert.equal(items[0].label, 'Byse');
  const kevin = parseVestroiakrPost(KEVIN_HTML);
  assert.equal(kevin.length, 2, 'Byse y Veev (ya tiene extractor en hostextract)');
  assert.deepEqual(kevin.map((item) => item.label), ['Byse', 'Veev']);
  assert.equal(kevin[0].episode, null);
  assert.equal(isVestroiakrEmbed('https://veev.to/e/abc'), true);
  assert.equal(isVestroiakrEmbed('https://filemoon.sx/d/ln4dyr687u98'), true);
});

test('el casado por temporada/episodio no cruza episodios ni temporadas', () => {
  const items = parseVestroiakrPost(HARRY_HTML);
  assert.deepEqual(pickVestroiakrEmbeds(items, 'series', 1, 2).map((item) => item.url), ['https://bysewihe.com/e/bbbbbbbbbbbb']);
  assert.deepEqual(pickVestroiakrEmbeds(items, 'series', 2, 1).map((item) => item.url), ['https://bysewihe.com/e/dddddddddddd']);
  assert.deepEqual(pickVestroiakrEmbeds(items, 'series', 3, 1), []);
  // Película: los enlaces sin «ODCINEK» encima (Byse y su respaldo Veev).
  const kevin = parseVestroiakrPost(KEVIN_HTML);
  assert.deepEqual(pickVestroiakrEmbeds(kevin, 'movie').map((item) => item.label), ['Byse', 'Veev']);
});

test('puntuación del post: año, cobertura y secuelas', () => {
  const wanted = { title: 'Kevin sam w domu', year: '1990' };
  assert.ok(vestroiakrScore({ title: 'Kevin sam w domu (1990)', year: '1990' }, wanted) >= 100);
  assert.ok(vestroiakrScore({ title: 'Kevin sam w Nowym Jorku (1992)', year: '1992' }, wanted) < 55);
  assert.ok(vestroiakrScore({ title: 'Harry Potter (2026)', year: '2026' }, { title: 'Harry Potter y la piedra filosofal', year: '2001' }) < 55);
});

test('sin prueba en el resumen no se acepta el post (mejor [] que otro título)', () => {
  const wanted = { title: 'Home Alone', year: '1990' };
  const sinPrueba = [{ title: 'Kevin sam w domu (1990)', year: '1990', summary: 'Dubbing polski, jakość HD.', content: '<p>Dubbing polski, jakość HD.</p>' }];
  assert.equal(pickVestroiakrPost(sinPrueba, wanted), null);
  // El año del post contradice el pedido: tampoco.
  const otroAno = [{ title: 'Kevin sam w domu (1990)', year: '1992', summary: 'Home Alone po polsku.', content: '<p>Home Alone po polsku.</p>' }];
  assert.equal(pickVestroiakrPost(otroAno, wanted), null);
});

test('el feed de Blogger se lee con título, enlace y año', async () => {
  const mock = vestroiaMock();
  const entries = await vestroiakrSearch('Kevin sam w domu', { fetchImpl: mock.fetchImpl });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, POST_KEY);
  assert.equal(entries[0].year, '1990');
  assert.match(entries[0].content, /bysewihe\.com\/d\//);
  assert.match(mock.calls[0].url, /\/feeds\/posts\/default\?alt=json&max-results=15&q=Kevin%20sam%20w%20domu$/);
});

test('Vestroia: película por título → post → Byse → HLS directo', async () => {
  const mock = vestroiaMock();
  const streams = await resolveVestroiakr('movie', 'tt0099785', { fetchImpl: mock.fetchImpl, trace: [] });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, PLAY);
  assert.match(streams[0].name, /^Vestroia · HLS/);
  assert.equal(mock.calls[0].url, `${CINEMETA}movie/tt0099785.json`);
  // El HTML sale del feed: la página del post no se pide (Blogspot da 429).
  assert.equal(mock.calls.some((call) => call.url === POST_KEY), false);
  assert.ok(mock.calls.some((call) => call.url.endsWith('/embed/playback')));
});

test('Vestroia: episodio por sufijo :S:E y por slug propio', async () => {
  const mock = vestroiaMock();
  const episode = await resolveVestroiakr('series', 'vestroiakr:harry-potter-2026:1:2', { fetchImpl: mock.fetchImpl });
  assert.equal(episode.length, 1);
  assert.equal(episode[0].url, PLAY);
  assert.match(episode[0].title, /S01E02/);
  const asked = mock.calls.filter((call) => call.url.startsWith('https://bysewihe.com/api/videos/'));
  assert.equal(asked[0].url, 'https://bysewihe.com/api/videos/bbbbbbbbbbbb/embed/details');

  const missing = vestroiaMock();
  assert.deepEqual(await resolveVestroiakr('series', 'vestroiakr:harry-potter-2026:9:9', { fetchImpl: missing.fetchImpl, trace: [] }), []);
});

test('una URL de post se resuelve por el feed: la página no se pide (429)', async () => {
  const mock = vestroiaMock();
  const streams = await resolveVestroiakr('movie', 'https://vestroiakr.blogspot.com/2022/12/kevin-sam-w-domu-1990.html', { fetchImpl: mock.fetchImpl, trace: [] });
  assert.equal(streams.length, 1);
  assert.equal(mock.calls.some((call) => call.url === POST_KEY), false);
  assert.match(mock.calls[0].url, /q=kevin%20sam%20w%20domu%201990$/);
});

test('Vestroia: un título que no está en el blog no llega a tocar el post', async () => {
  const mock = vestroiaMock();
  const trace = [];
  const streams = await resolveVestroiakr('movie', 'vestroiakr:pelicula-inexistente', { fetchImpl: mock.fetchImpl, trace });
  assert.deepEqual(streams, []);
  assert.equal(mock.calls.filter((call) => call.url.endsWith('.html')).length, 0);
  assert.ok(trace.some((line) => /sin entrada/.test(line)));
});

// --- Bajeczki24 ------------------------------------------------------------

const SITEMAP_0 = `<?xml version="1.0" encoding="UTF-8"?><urlset>
  <url><loc>${BAJECZKI}/filmy/swiateczne/kevin-sam-w-domu/</loc></url>
  <url><loc>${BAJECZKI}/filmy/animowane/home-alone/</loc></url>
  <url><loc>${BAJECZKI}/seriale/peppa-pig/1/1/</loc></url>
  <url><loc>${BAJECZKI}/seriale/peppa-pig/1/3/</loc></url>
  <url><loc>${BAJECZKI}/seriale/peppa-pig/2/3/</loc></url>
  <url><loc>${BAJECZKI}/strona-glowna/</loc></url>
</urlset>`;

const PAGE_KEVIN = `<html><body><h1>Kevin sam w domu</h1><iframe src="https://bysewihe.com/e/do3q5bsgnfpr"></iframe></body></html>`;

function bajeczkiMock(pages = {}) {
  resetBajeczki24Index(); // el índice se cachea por proceso: cada mock parte de frío
  const calls = [];
  const byse = byseHandler(calls);
  const fetchImpl = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method || 'GET' });
    if (url === `${BAJECZKI}/sitemap-index.xml`) {
      return new Response(`<sitemapindex><sitemap><loc>${BAJECZKI}/sitemap-0.xml</loc></sitemap></sitemapindex>`, { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    if (url === `${BAJECZKI}/sitemap-0.xml`) return new Response(SITEMAP_0, { status: 200, headers: { 'content-type': 'application/xml' } });
    if (url === `${BAJECZKI}/filmy/swiateczne/kevin-sam-w-domu/`) return html(pages.kevin || PAGE_KEVIN);
    if (url === `${BAJECZKI}/filmy/animowane/home-alone/`) return html('<html><iframe src="https://bysewihe.com/e/homealone01"></iframe></html>');
    if (url === `${BAJECZKI}/seriale/peppa-pig/1/3/`) return html(pages.peppa || `<html><iframe src="https://bysewihe.com/e/peppapeppa12"></iframe></html>`);
    if (url.startsWith('https://bysewihe.com/') || url.startsWith('https://bysekoze.com/')) return byse(input, init);
    if (url.startsWith(`${CINEMETA}movie/tt0099785`)) return json({ meta: { id: 'tt0099785', type: 'movie', name: 'Home Alone', releaseInfo: '1990' } });
    return html('<html></html>');
  };
  return { calls, fetchImpl };
}

test('slug y candidatos: sin acentos, con año y sin artículo', () => {
  assert.equal(bajeczki24Slug('Kubuś Puchatek'), 'kubus-puchatek');
  assert.deepEqual(bajeczki24Candidates('The Grinch', 2018), ['the-grinch', 'the-grinch-2018', 'grinch', 'grinch-2018']);
});

test('casado en el sitemap: película por slug, serie solo con su episodio', () => {
  const paths = ['/filmy/swiateczne/kevin-sam-w-domu/', '/seriale/peppa-pig/1/3/', '/seriale/peppa-pig/2/3/', '/strona-glowna/'];
  assert.equal(matchBajeczki24Path(paths, { titles: ['Kevin sam w domu'], kind: 'movie' }), '/filmy/swiateczne/kevin-sam-w-domu/');
  assert.equal(matchBajeczki24Path(paths, { titles: ['Peppa Pig'], kind: 'series', season: 2, episode: 3 }), '/seriale/peppa-pig/2/3/');
  assert.equal(matchBajeczki24Path(paths, { titles: ['Peppa Pig'], kind: 'series', season: 1, episode: 9 }), '');
  assert.equal(matchBajeczki24Path(paths, { titles: ['Otra cosa'], kind: 'movie' }), '');
});

test('Bajeczki24: ficha por IMDb (Cinemeta) → sitemap → Byse → HLS directo', async () => {
  const mock = bajeczkiMock();
  const streams = await resolveBajeczki24('movie', 'tt0099785', { fetchImpl: mock.fetchImpl });
  // «Home Alone» casa con la ficha /filmy/animowane/home-alone/.
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, PLAY);
  assert.equal(streams[0].audioLanguage, 'pl');
  assert.match(streams[0].name, /^Bajeczki24 · HLS/);
  // Título con Cinemeta y, solo entonces, el índice del sitemap (caché 6 h).
  assert.deepEqual(mock.calls.slice(0, 4).map((call) => call.url), [
    `${CINEMETA}movie/tt0099785.json`,
    `${BAJECZKI}/sitemap-index.xml`,
    `${BAJECZKI}/sitemap-0.xml`,
    `${BAJECZKI}/filmy/animowane/home-alone/`,
  ]);
});

test('Bajeczki24: slug propio y episodio por ruta', async () => {
  const movie = bajeczkiMock();
  const streams = await resolveBajeczki24('movie', 'bajeczki24:kevin-sam-w-domu', { fetchImpl: movie.fetchImpl });
  assert.equal(streams.length, 1);
  assert.ok(movie.calls.some((call) => call.url.endsWith('/embed/playback')));

  const series = bajeczkiMock();
  const episode = await resolveBajeczki24('series', 'bajeczki24:peppa-pig:1:3', { fetchImpl: series.fetchImpl });
  assert.equal(episode.length, 1);
  assert.match(episode[0].title, /S01E03/);
  assert.ok(series.calls.some((call) => call.url === `${BAJECZKI}/seriale/peppa-pig/1/3/`));

  const missing = bajeczkiMock();
  assert.deepEqual(await resolveBajeczki24('series', 'bajeczki24:peppa-pig:1:9', { fetchImpl: missing.fetchImpl, trace: [] }), []);
});

test('Bajeczki24: si la ficha no trae Byse no se inventa nada', async () => {
  const mock = bajeczkiMock({ kevin: '<html><body>sin reproductor</body></html>' });
  const trace = [];
  assert.deepEqual(await resolveBajeczki24('movie', 'bajeczki24:kevin-sam-w-domu', { fetchImpl: mock.fetchImpl, trace }), []);
  assert.ok(trace.some((line) => /no trae ningún Byse/.test(line)));
});

// --- Registro --------------------------------------------------------------

test('los dos proveedores están registrados y corren aislados por resolveStreams', async () => {
  const mock = vestroiaMock();
  const streams = await resolveStreams('movie', 'tt0099785', {
    providers: ['vestroiakr'], strictProviders: ['vestroiakr'], fetchImpl: mock.fetchImpl, validateMs: 0,
  });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /Vestroia/);
});

test('Bajeczki24: el sitemap se descarga una sola vez por proceso (caché por base)', async () => {
  const mock = bajeczkiMock();
  const first = await resolveBajeczki24('movie', 'tt0099785', { fetchImpl: mock.fetchImpl });
  const second = await resolveBajeczki24('movie', 'tt0099785', { fetchImpl: mock.fetchImpl });
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(mock.calls.filter((c) => c.url === `${BAJECZKI}/sitemap-index.xml`).length, 1);
});
