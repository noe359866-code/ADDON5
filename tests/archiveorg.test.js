// Internet Archive: contratos de metadata, licencias y entrega directa.
// No hay red: el fetch simulado reproduce advancedsearch, metadata y el
// contenedor MP4 que después debe aceptar la validación del resolver.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  archiveItemStreams, archiveLicense, archiveTitleMatches, parseArchiveItemId,
  resolveArchiveOrg,
} from '../src/archiveorg.js';
import { CONDITIONAL_PROVIDERS, EXTRA_PROVIDERS, parseTarget, resolveStreams } from '../src/resolve.js';

const BASE = 'https://archive.org';
const ID = 'polski-film-pan-tadeusz-1928';
const STORAGE = 'https://ia601901.us.archive.org';
const DIR = `/21/items/${ID}`;
const DERIVATIVE = 'Pan Tadeusz - 1928.ia.mp4';
const ORIGINAL = 'Pan Tadeusz - 1928.mp4';
const MKV = 'Pan Tadeusz - 1928.mkv';
const encodePath = (name) => name.split('/').map(encodeURIComponent).join('/');
const mediaUrl = (name) => `${STORAGE}${DIR}/${encodePath(name)}`;
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json' },
});
const mp4 = () => {
  const bytes = Buffer.alloc(64, 0);
  bytes.write('ftypisom', 4, 'ascii');
  return new Response(bytes, { status: 206, headers: { 'content-type': 'video/mp4' } });
};
const mkv = () => new Response(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60, 0)]), {
  status: 206, headers: { 'content-type': 'video/x-matroska' },
});

function item(overrides = {}) {
  return {
    d1: 'ia601901.us.archive.org',
    d2: 'ia801901.us.archive.org',
    dir: DIR,
    metadata: {
      identifier: ID,
      mediatype: 'movies',
      title: 'Pan Tadeusz (1928)',
      year: '1928',
      language: 'pol',
      licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
    },
    files: [
      { name: DERIVATIVE, format: 'h.264 IA', source: 'derivative', size: '789198364', height: 360 },
      { name: ORIGINAL, format: 'MPEG4', source: 'original', size: '281356847', height: 360 },
      { name: MKV, format: 'Matroska', source: 'original', size: '1000000', height: 1080 },
      { name: 'Pan Tadeusz - 1928.mp3', format: 'MP3', size: '90632516' },
      { name: 'Pan Tadeusz - 1928_sample.mp4', format: 'MPEG4', size: '1000' },
      { name: `${ID}.thumbs/frame.jpg`, format: 'Thumbnail', size: '1000' },
    ],
    ...overrides,
  };
}

function router({ data = item(), docs = [], cinemeta = true, media = true } = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: url.href, init });
    if (url.href === `${BASE}/metadata/${ID}`) return json(data);
    if (url.hostname === 'archive.org' && url.pathname === '/advancedsearch.php') {
      return json({ response: { docs } });
    }
    if (url.href === 'https://v3-cinemeta.strem.io/meta/movie/tt0000001.json' && cinemeta) {
      return json({ meta: { id: 'tt0000001', type: 'movie', name: 'Pan Tadeusz', releaseInfo: '1928', moviedb_id: 123 } });
    }
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/123') {
      return json({ title: 'Pan Tadeusz', original_title: 'Pan Tadeusz', release_date: '1928-10-24' });
    }
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/123/external_ids') {
      return json({ imdb_id: 'tt0000001' });
    }
    if (media && url.href === mediaUrl(DERIVATIVE)) return mp4();
    if (media && url.href === mediaUrl(ORIGINAL)) return mp4();
    if (media && url.href === mediaUrl(MKV)) return mkv();
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  };
  return { calls, fetchImpl };
}

test('parsea solo IDs propios y URLs /details de Archive', () => {
  assert.deepEqual(parseArchiveItemId(`archiveorg:${ID}`), { identifier: ID });
  assert.deepEqual(parseArchiveItemId(`https://archive.org/details/${ID}`), { identifier: ID });
  assert.deepEqual(parseArchiveItemId(`https://www.archive.org/details/${ID}?foo=1`), { identifier: ID });
  assert.equal(parseArchiveItemId('archiveorg:tt0000001'), null);
  assert.equal(parseArchiveItemId(`https://archive.org/download/${ID}/x.mp4`), null);
  assert.equal(parseArchiveItemId('archiveorg:../secreto'), null);
  assert.equal(parseTarget('movie', `archiveorg:${ID}`).site, 'archiveorg');
  assert.equal(parseTarget('movie', `https://archive.org/details/${ID}`).site, 'archiveorg');
});

test('el casado exige título exacto y año cuando se pide uno', () => {
  const wanted = { titles: ['Pan Tadeusz'], year: 1928 };
  assert.equal(archiveTitleMatches('Pan Tadeusz (1928)', '1928', wanted, true), true);
  assert.equal(archiveTitleMatches('Pan Tadeusz [PL]', '1928', wanted, true), true);
  assert.equal(archiveTitleMatches('Pan Tadeusz', '', wanted, false), true, 'el año se comprueba en metadata');
  assert.equal(archiveTitleMatches('Pan Tadeusz', '', wanted, true), false);
  assert.equal(archiveTitleMatches('Pan Tadeusz (1928)', '1929', wanted, true), false);
  assert.equal(archiveTitleMatches('Pan Tadeusz (1928)', '', wanted, true), true, 'el año del título también es evidencia');
  assert.equal(archiveTitleMatches('Pan Tadeusz (1929)', '1928', wanted, true), false, 'título y year no pueden contradecirse');
  assert.equal(archiveTitleMatches('Pan Tadeusz DVD Video', '1928', wanted, true), false);
  assert.equal(archiveTitleMatches('Otra película', '1928', wanted, true), false);
  assert.equal(archiveTitleMatches('Walka na cegły', '2024', { titles: ['Walka na cegly'], year: 2024 }, true), true);
});

test('solo licencia CC/PD explícita y idioma polaco', () => {
  assert.ok(archiveLicense(item().metadata));
  assert.equal(archiveLicense({ licenseurl: 'https://example.org/license' }), '');
  assert.equal(archiveLicense({ licenseurl: 'https://creativecommons.org/licenses/by/4.0/' }), 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(archiveItemStreams(item({ metadata: { ...item().metadata, licenseurl: '' } })).length, 0);
  assert.equal(archiveItemStreams(item({ metadata: { ...item().metadata, language: 'eng' } })).length, 0);
  assert.equal(archiveItemStreams(item({ metadata: { ...item().metadata, mediatype: 'audio' } })).length, 0);
});

test('selecciona MP4/MKV directamente desde storage y excluye audio, muestras y thumbnails', () => {
  const streams = archiveItemStreams(item());
  assert.equal(streams.length, 3);
  assert.equal(streams[0].url, mediaUrl(DERIVATIVE));
  assert.equal(streams[1].url, mediaUrl(ORIGINAL));
  assert.equal(streams[2].url, mediaUrl(MKV));
  assert.equal(streams[0].audioLanguage, 'pl');
  assert.equal(streams[0].behaviorHints.filename, DERIVATIVE);
  assert.match(streams[0].name, /^Archive\.org · MP4/);
  assert.ok(streams.every((stream) => !stream.url.includes('/download/')));
  assert.ok(streams.every((stream) => !/\.mp3|sample|thumbs/.test(stream.url)));
});

test('no emite otros contenedores ni rutas de archivo inseguras', () => {
  const base = item();
  const data = item({ files: [
    ...base.files,
    { name: 'Pan Tadeusz - 1928.webm', format: 'WebM', size: '1000', height: 720 },
    { name: 'Pan Tadeusz - 1928.ogv', format: 'Ogg Video', size: '1000', height: 720 },
    { name: 'audio-disfrazada.mp4', format: 'MP3', size: '1000', height: 720 },
    { name: 'download/otro.mp4', format: 'MPEG4', size: '1000', height: 720 },
    { name: '../fuera.mp4', format: 'MPEG4', size: '1000', height: 720 },
  ] });
  const streams = archiveItemStreams(data);
  assert.equal(streams.length, 3);
  assert.ok(streams.every((stream) => !/\.webm|\.ogv|fuera|audio-disfrazada|download\//.test(stream.url)));
});

test('un host de storage ajeno a archive.org no se acepta', () => {
  const data = item({ d1: 'evil.example', d2: '', server: '' });
  assert.deepEqual(archiveItemStreams(data), []);
  assert.equal(archiveItemStreams(item({ alternate_locations: { workable: {} } })).length, 3);
});

test('ID propio: metadata con licencia produce streams directos', async () => {
  const mock = router();
  const streams = await resolveArchiveOrg('movie', `archiveorg:${ID}`, { fetchImpl: mock.fetchImpl });
  assert.equal(streams.length, 3);
  assert.equal(streams[0].url, mediaUrl(DERIVATIVE));
  assert.ok(mock.calls.some((call) => call.url === `${BASE}/metadata/${ID}`));
});

test('IMDb: búsqueda por título, revalidación en metadata y entrega polaca', async () => {
  const mock = router({ docs: [{ identifier: ID, title: 'Pan Tadeusz (1928)', year: '1928' }] });
  const streams = await resolveArchiveOrg('movie', 'tt0000001', { fetchImpl: mock.fetchImpl });
  assert.equal(streams.length, 3);
  assert.equal(streams[0].audioLanguage, 'pl');
  assert.ok(mock.calls.some((call) => call.url.includes('/advancedsearch.php?')));
  assert.ok(mock.calls.some((call) => call.url === `${BASE}/metadata/${ID}`));
});

test('TMDb: obtiene el título/año y aplica la misma revalidación estricta', async () => {
  const mock = router({ docs: [{ identifier: ID, title: 'Pan Tadeusz (1928)', year: '1928' }] });
  const streams = await resolveArchiveOrg('movie', 'tmdb:123', {
    fetchImpl: mock.fetchImpl, tmdbToken: 'token-de-prueba',
  });
  assert.equal(streams.length, 3);
  assert.ok(mock.calls.some((call) => call.url.includes('api.themoviedb.org/3/movie/123')));
  assert.ok(mock.calls.some((call) => call.url.includes('/advancedsearch.php?')));
});

test('una coincidencia de búsqueda que metadata contradice no se entrega', async () => {
  const data = item();
  data.metadata.title = 'Otra película';
  const mock = router({ data, docs: [{ identifier: ID, title: 'Pan Tadeusz (1928)', year: '1928' }] });
  assert.deepEqual(await resolveArchiveOrg('movie', 'tt0000001', { fetchImpl: mock.fetchImpl }), []);
});

test('series y items sin licencia devuelven vacío', async () => {
  const mock = router();
  assert.deepEqual(await resolveArchiveOrg('series', `archiveorg:${ID}:1:1`, { fetchImpl: mock.fetchImpl }), []);
  assert.deepEqual(await resolveArchiveOrg('movie', 'tt0000001:1:1', { fetchImpl: mock.fetchImpl }), []);
  assert.equal(mock.calls.length, 0, 'un episodio no debe disparar búsqueda ni metadata');
  const unlicensed = item({ metadata: { ...item().metadata, licenseurl: undefined } });
  const second = router({ data: unlicensed });
  assert.deepEqual(await resolveArchiveOrg('movie', `archiveorg:${ID}`, { fetchImpl: second.fetchImpl }), []);
});

test('el manifiesto anuncia el ID propio y las URLs de ficha', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.idPrefixes.includes('archiveorg:'));
  assert.ok(manifest.idPrefixes.includes('https://archive.org/details/'));
  assert.ok(manifest.idPrefixes.includes('https://www.archive.org/details/'));
});

test('el resolver integrado valida el MP4 y conserva el idioma polaco', async () => {
  const mock = router();
  const streams = await resolveStreams('movie', `archiveorg:${ID}`, {
    providers: ['archiveorg'], strictProviders: ['archiveorg'], fetchImpl: mock.fetchImpl,
    deadlineMs: 5000, providerMaxMs: 5000, validateMs: 3000,
  });
  assert.equal(streams.length, 3);
  assert.equal(streams[0].url, mediaUrl(DERIVATIVE));
  assert.equal(streams[0].audioLanguage, 'pl');
  assert.match(streams[0].name, /Polski/);
  assert.ok(EXTRA_PROVIDERS.archiveorg);
  assert.ok(CONDITIONAL_PROVIDERS.includes('archiveorg'));
});

test('una redirección del storage no pasa la validación estricta', async () => {
  const mock = router({ media: false });
  const originalFetch = mock.fetchImpl;
  mock.fetchImpl = async (input, init = {}) => {
    if (String(input) === mediaUrl(DERIVATIVE)) {
      return new Response(null, { status: 302, headers: { location: 'https://ia801901.us.archive.org/elsewhere' } });
    }
    return originalFetch(input, init);
  };
  const streams = await resolveStreams('movie', `archiveorg:${ID}`, {
    providers: ['archiveorg'], strictProviders: ['archiveorg'], fetchImpl: mock.fetchImpl,
    deadlineMs: 5000, providerMaxMs: 5000, validateMs: 3000,
  });
  assert.equal(streams.some((stream) => stream.url === mediaUrl(DERIVATIVE)), false);
});
