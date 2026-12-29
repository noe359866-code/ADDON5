// Regresión 2026-12-29 (polacos): «todos los proveedores polacos no
// resuelven». Misma causa que en los latinos pero en polaco: Cinemeta da
// el título internacional («Home Alone») y Vestroia/Bajeczki24/CDA.pl/
// Archive.org indexan el polaco («Kevin sam w domu»). Además CDA.pl
// pedía el alias de Nuvio en español (defecto es-ES), que allí no casa
// nada. Estos mocks solo devuelven la ficha con el título en polaco:
// sin el alias pl-PL el resultado es [] y con él, streams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import {
  getTitleInfo, getTitleInfoByTmdb, withLocalizedTitleInfo,
} from '../src/titleinfo.js';
import { resolveVestroiakr } from '../src/vestroiakr.js';
import { resolveBajeczki24, resetBajeczki24Index } from '../src/bajeczki24.js';
import { resolveArchiveOrg } from '../src/archiveorg.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  }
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
  words.forEach((word, i) => { packed = packed.split(word).join(i.toString(36)); });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

function rot13(value) {
  return String(value).replace(/[a-z]/gi, (char) => {
    const code = char.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(base + ((code - base + 13) % 26));
  });
}

function withoutTmdbToken(t) {
  const token = process.env.TMDB_TOKEN;
  const key = process.env.TMDB_API_KEY;
  delete process.env.TMDB_TOKEN;
  delete process.env.TMDB_API_KEY;
  t.after(() => {
    if (token === undefined) delete process.env.TMDB_TOKEN; else process.env.TMDB_TOKEN = token;
    if (key === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = key;
  });
}

const CINEMETA_HOME = () => json({
  meta: { name: 'Home Alone', moviedb_id: '772', releaseInfo: '1990' },
});
const nuvioConfig = (language, region) => encodeURIComponent(JSON.stringify({ language, region }));
const NUVIO_PL_IMDB = `catalog.nuvio.tv/${nuvioConfig('pl-PL', 'PL')}/meta/movie/tt0099785.json`;
const NUVIO_PL_TMDB = `catalog.nuvio.tv/${nuvioConfig('pl-PL', 'PL')}/meta/movie/tmdb:772.json`;
const nuvioHomePl = (id) => () => json({
  meta: {
    type: 'movie', id, name: 'Kevin sam w domu', original_name: 'Home Alone', releaseInfo: '1990',
    links: [
      { category: 'source', url: 'https://www.themoviedb.org/movie/772' },
      { category: 'source', url: 'https://www.imdb.com/title/tt0099785/' },
    ],
  },
});

test('titleLanguage pl-PL: Nuvio se pide en polaco (idioma y región)', async (t) => {
  withoutTmdbToken(t);
  const { calls, fetchImpl } = mock({
    [NUVIO_PL_TMDB]: nuvioHomePl('tmdb:772'),
  });
  const info = await getTitleInfoByTmdb('772', 'movie', { fetchImpl, titleLanguage: 'pl-PL' });
  assert.equal(info.names[0], 'Kevin sam w domu', JSON.stringify(info));
  assert.ok(info.names.includes('Home Alone'));
  const nuvioCall = calls.find(({ url }) => url.host === 'catalog.nuvio.tv');
  assert.ok(nuvioCall, 'consultó Nuvio');
  const config = JSON.parse(decodeURIComponent(nuvioCall.url.pathname.split('/')[1]));
  assert.deepEqual(config, { language: 'pl-PL', region: 'PL' });
});

test('withLocalizedTitleInfo pl-PL: el título polaco va primero sobre el inglés', async (t) => {
  withoutTmdbToken(t);
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0099785.json': CINEMETA_HOME,
    [NUVIO_PL_IMDB]: nuvioHomePl('tt0099785'),
  });
  const info = await getTitleInfo('tt0099785', 'movie', { fetchImpl });
  assert.deepEqual(info.names, ['Home Alone']);
  const localized = await withLocalizedTitleInfo(info, 'movie', { fetchImpl, titleLanguage: 'pl-PL' });
  assert.equal(localized.names[0], 'Kevin sam w domu');
  assert.ok(localized.names.includes('Home Alone'));
  assert.equal(localized.year, 1990);
});

test('Bajeczki24: el slug inglés no casa; el polaco sí (mismo sitemap)', async (t) => {
  withoutTmdbToken(t);
  resetBajeczki24Index();
  const BAJECZKI = 'https://bajeczki24.pl';
  const trace = [];
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0099785.json': CINEMETA_HOME,
    [NUVIO_PL_IMDB]: nuvioHomePl('tt0099785'),
    'bajeczki24.pl/sitemap-index.xml': `<sitemapindex><sitemap><loc>${BAJECZKI}/sitemap-0.xml</loc></sitemap></sitemapindex>`,
    'bajeczki24.pl/sitemap-0.xml': `<urlset><url><loc>${BAJECZKI}/filmy/swiateczne/kevin-sam-w-domu/</loc></url></urlset>`,
    // Sin Byse a propósito: lo que se prueba es que la ficha se encuentra
    // (queda en la traza) gracias al slug polaco.
    'bajeczki24.pl/filmy/swiateczne/kevin-sam-w-domu/': '<html><body>Kevin sam w domu</body></html>',
  });
  const streams = await resolveBajeczki24('movie', 'tt0099785', { fetchImpl, trace });
  assert.deepEqual(streams, []);
  assert.ok(
    trace.some((line) => line.includes('/filmy/swiateczne/kevin-sam-w-domu/')),
    `traza: ${trace.join(' | ')}`,
  );
});

test('Vestroia: el post polaco solo casa con el título polaco', async (t) => {
  withoutTmdbToken(t);
  const mp4 = 'https://cdnfm.example/ves.mp4';
  const entry = {
    title: { $t: 'Kevin sam w domu (1990)' },
    link: [{ rel: 'alternate', type: 'text/html', href: 'https://vestroiakr.blogspot.com/2022/12/kevin-sam-w-domu-1990.html' }],
    // Nada de «Home Alone» en el texto: la prueba del resumen con el
    // título internacional debe fallar, como pasa en vivo.
    content: { $t: '<p>Kevin sam w domu. Dubbing polski, jakość HD.</p><a href="https://filemoon.sx/e/fmVes">Oglądaj</a>' },
  };
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0099785.json': CINEMETA_HOME,
    [NUVIO_PL_IMDB]: nuvioHomePl('tt0099785'),
    'vestroiakr.blogspot.com/feeds/posts/default': () => json({ feed: { entry: [entry] } }),
    'filemoon.sx/d/fmVes': packEval(`file:"${mp4}";`, [mp4, 'file']),
  });
  const streams = await resolveVestroiakr('movie', 'tt0099785', { fetchImpl, trace: [] });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].name, /^Vestroia/);
  assert.equal(streams[0].url, mp4);
});

test('CDA.pl: búsqueda en inglés sin ficha; el título polaco la encuentra', async (t) => {
  withoutTmdbToken(t);
  const cdaPage = (id) => `<html><script>player_data={"video":{"file":"${rot13(`https://vho.cda.pl/${id}/video.mp4`)}","quality":"1080p"}};</script></html>`;
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0099785.json': CINEMETA_HOME,
    [NUVIO_PL_IMDB]: nuvioHomePl('tt0099785'),
    'www.cda.pl/szukaj': (url) => {
      const q = String(url.searchParams.get('q') || '').toLowerCase();
      return q.includes('kevin sam')
        ? html('<a href="/video/abc12345/kevin-sam-w-domu-1990">Kevin sam w domu (1990)</a>')
        : html('<a href="/video/qqq111/otra">Otra película (2001)</a>');
    },
    'www.cda.pl/video/abc12345/vfilm': cdaPage('abc12345'),
  });
  const streams = await resolveStreams('movie', 'tt0099785', { providers: ['cdapl'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('CDApl'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://vho.cda.pl/abc12345/video.mp4');
  assert.equal(mine[0].audioLanguage, 'pl');
});

test('Archive.org: sin título polaco no hay candidato exacto; con él sí', async (t) => {
  withoutTmdbToken(t);
  const ID = 'kevin-sam-w-domu-1990';
  const item = {
    d1: 'ia601901.us.archive.org',
    d2: 'ia801901.us.archive.org',
    dir: `/21/items/${ID}`,
    metadata: {
      identifier: ID,
      mediatype: 'movies',
      title: 'Kevin sam w domu (1990)',
      year: '1990',
      language: 'pol',
      licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
    },
    files: [
      { name: 'Kevin sam w domu - 1990.ia.mp4', format: 'h.264 IA', source: 'derivative', size: '789198364', height: 360 },
    ],
  };
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0099785.json': CINEMETA_HOME,
    [NUVIO_PL_IMDB]: nuvioHomePl('tt0099785'),
    'archive.org/advancedsearch.php': (url) => {
      const q = String(url.searchParams.get('q') || '').toLowerCase();
      return json({
        response: {
          docs: q.includes('kevin sam w domu')
            ? [{ identifier: ID, title: 'Kevin sam w domu (1990)', year: '1990' }]
            : [],
        },
      });
    },
    [`archive.org/metadata/${ID}`]: () => json(item),
  });
  const streams = await resolveArchiveOrg('movie', 'tt0099785', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].url, /\.mp4$/i);
});
