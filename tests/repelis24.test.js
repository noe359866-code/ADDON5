// RePelis24 (DooPlay): búsqueda REST → ficha (postid) → admin-ajax → nupload.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  repelis24Base,
  repelis24Candidates,
  repelis24EmbedUrl,
  repelis24EpisodeUrl,
  repelis24PostId,
  repelis24RestCandidates,
  repelis24SearchUrl,
  pickRepelis24Item,
  resolveRepelis24,
} from '../src/repelis24.js';

const SITE = 'repelis24.pm';
const BASE = `https://${SITE}`;
const NUP = 'nupload.my';
const OCTETO = 8424524;

function nuploadPage(target, { sesz = 'tok-1', offset = OCTETO } = {}) {
  const values = [...target]
    .map((ch) => `"${Buffer.from(String(ch.charCodeAt(0) + offset), 'utf8').toString('base64')}"`)
    .join(',');
  const script = 'var HgqeLzfu = ""; kgnejsOGF.forEach(function (value) { HgqeLzfu += String.fromCharCode(' +
    'parseInt(atob(value).replace(/\\D/g,\'\')) - ' + offset + '); } );' +
    'var kgnejsOGF=[' + values + '];' +
    'var sesz="' + sesz + '",t="0";';
  return `<html><script>${script}</script></html>`;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function playlist(text = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\n1080/index.m3u8\n') {
  return new Response(text, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
}

function mock(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    for (const key of [`${url.host}${url.pathname}${url.search}`, `${url.host}${url.pathname}`, url.toString()]) {
      const route = routes[key];
      if (route instanceof Response) return route.clone();
      if (typeof route === 'function') return route(url, init);
      if (route !== undefined) return String(route).trimStart().startsWith('<') ? html(String(route)) : json(route);
    }
    return html('', 404);
  };
  return { calls, fetchImpl };
}

const CINEMETA = {
  'v3-cinemeta.strem.io/meta/movie/tt0133093.json': json({ meta: { name: 'The Matrix', moviedb_id: '603', releaseInfo: '1999' } }),
  'v3-cinemeta.strem.io/meta/series/tt0455275.json': json({ meta: { name: 'Prison Break', moviedb_id: '2288', releaseInfo: '2005' } }),
};

const SEARCH_JSON = [
  { id: 196169, title: 'Matrix génération', url: `${BASE}/pelicula/matrix-generation/`, subtype: 'movies' },
  { id: 12, title: 'Matrix', url: `${BASE}/pelicula/matrix-1999/`, subtype: 'movies' },
];

const FICHA = `<body class="single single-movies postid-204804 wp-theme-dooplay"><div>hola</div></body>`;

test('configuración, búsqueda REST y postid', () => {
  assert.equal(repelis24Base({}), 'https://repelis24.pm');
  assert.equal(repelis24SearchUrl(BASE, 'Matrix 1999', 'movies'), `${BASE}/wp-json/wp/v2/search?search=Matrix%201999&per_page=12&subtype=movies`);
  const candidatos = repelis24RestCandidates(SEARCH_JSON, BASE);
  assert.equal(candidatos.length, 2);
  assert.equal(candidatos[1].title, 'Matrix');
  assert.equal(candidatos[1].kind, 'movie');
  assert.equal(candidatos[1].year, 1999);
  const series = repelis24RestCandidates([{ title: 'Prison Break', url: `${BASE}/serie/prison-break/` }], BASE);
  assert.equal(series[0].kind, 'series');
  assert.equal(repelis24PostId(FICHA), '204804');
  assert.equal(repelis24PostId('<html>nada</html>'), '');
  assert.equal(repelis24EmbedUrl('{"embed_url":"https:\\/\\/nupload.my\\/watch\\/x","type":"iframe"}'), 'https://nupload.my/watch/x');
  assert.equal(repelis24EmbedUrl('sin json'), '');
  assert.equal(pickRepelis24Item(repelis24Candidates('', BASE), 'movie', { names: ['Matrix'], year: 1999 }), null);
  const elegido = pickRepelis24Item(repelis24RestCandidates(SEARCH_JSON, BASE), 'movie', { names: ['Matrix'], year: 1999 });
  assert.equal(elegido.url, `${BASE}/pelicula/matrix-1999/`);
});

test('episodio de la serie por su enlace 1x2', () => {
  const serie = '<a href="https://repelis24.pm/episodio/prison-break-1x1/">1x1</a><a href="https://repelis24.pm/episodio/prison-break-1x2/">1x2</a>';
  assert.equal(repelis24EpisodeUrl(serie, 1, 2), 'https://repelis24.pm/episodio/prison-break-1x2/');
  assert.equal(repelis24EpisodeUrl('<html></html>', 1, 3), '');
});

test('película: REST → ficha → admin-ajax → nupload → playlist', async () => {
  const routes = {
    ...CINEMETA,
    [`${SITE}/wp-json/wp/v2/search`]: SEARCH_JSON,
    [`${SITE}/pelicula/matrix-1999/`]: FICHA,
    [`${SITE}/wp-admin/admin-ajax.php`]: (url, init) => {
      const body = String(init?.body || '');
      if (body.includes('nume=4')) return json({ embed_url: `https://${NUP}/watch/ok4`, type: 'iframe' });
      return json({ embed_url: `https://dr0pstream.com/e/muerto`, type: 'iframe' });
    },
    [`${NUP}/watch/ok4`]: nuploadPage('https://sj4.ibra.lat/', { sesz: 'tok-9' }),
    'sj4.ibra.lat/': playlist(),
    'dr0pstream.com/e/muerto': html('<html>sin reproductor</html>'),
  };
  const { fetchImpl, calls } = mock(routes);
  const trace = [];
  const streams = await resolveRepelis24('movie', 'repelis24:tt0133093', { fetchImpl, trace });
  assert.equal(streams.length, 1, JSON.stringify(streams) + ' CALLS ' + JSON.stringify(calls.map((c) => c.url.href)) + ' TRACE ' + JSON.stringify(trace));
  assert.equal(streams[0].name, 'RePelis24 · Latino · 1080p · HLS');
  assert.equal(streams[0].url, 'https://sj4.ibra.lat/?s=tok-9');
  assert.deepEqual(streams[0].behaviorHints.proxyHeaders, { request: { Referer: 'https://nupload.my/' } });
  assert.equal(streams[0].audioLanguage, 'es');
  const ajax = calls.filter((c) => c.url.pathname === '/wp-admin/admin-ajax.php');
  assert.equal(ajax.length, 4);
  assert.match(String(ajax[0].init.body), /action=doo_player_ajax/);
  assert.match(String(ajax[0].init.body), /type=movie/);
  assert.match(String(ajax[0].init.body), /post=204804/);
});

test('episodio: serie → episodio → admin-ajax con type=tv', async () => {
  const routes = {
    ...CINEMETA,
    [`${SITE}/wp-json/wp/v2/search`]: [{ title: 'Prison Break', url: `${BASE}/serie/prison-break/`, subtype: 'tvshows' }],
    [`${SITE}/serie/prison-break/`]: html('<a href="https://repelis24.pm/episodio/prison-break-1x2/">1x2</a>'),
    [`${SITE}/episodio/prison-break-1x2/`]: FICHA,
    [`${SITE}/wp-admin/admin-ajax.php`]: json({ embed_url: `https://${NUP}/watch/ep`, type: 'iframe' }),
    [`${NUP}/watch/ep`]: nuploadPage('https://sj3.ibra.lat/', { sesz: 'tok-ep' }),
    'sj3.ibra.lat/': playlist('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720/index.m3u8\n'),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolveRepelis24('series', 'repelis24:tt0455275:1:2', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].title, /S01E02/);
  const ajax = calls.filter((c) => c.url.pathname === '/wp-admin/admin-ajax.php');
  assert.match(String(ajax[0].init.body), /type=tv/);
  assert.equal(streams[0].name, 'RePelis24 · Latino · 720p · HLS');
});

test('guardas: sin temporada, sin postid, sin embed y sin playlist', async () => {
  const base = { ...CINEMETA, [`${SITE}/wp-json/wp/v2/search`]: SEARCH_JSON };
  const sinPost = mock({ ...base, [`${SITE}/pelicula/matrix-1999/`]: html('<html>sin id</html>') });
  assert.deepEqual(await resolveRepelis24('movie', 'repelis24:tt0133093', { fetchImpl: sinPost.fetchImpl }), []);
  const sinEmbed = mock({ ...base, [`${SITE}/pelicula/matrix-1999/`]: FICHA, [`${SITE}/wp-admin/admin-ajax.php`]: json({}) });
  assert.deepEqual(await resolveRepelis24('movie', 'repelis24:tt0133093', { fetchImpl: sinEmbed.fetchImpl }), []);
  const sinPlaylist = mock({
    ...base,
    [`${SITE}/pelicula/matrix-1999/`]: FICHA,
    [`${SITE}/wp-admin/admin-ajax.php`]: json({ embed_url: `https://${NUP}/watch/ok`, type: 'iframe' }),
    [`${NUP}/watch/ok`]: nuploadPage('https://sj4.ibra.lat/', { sesz: 'tok' }),
    'sj4.ibra.lat/': html('<html><body>File deleted by DMCA request</body></html>'),
  });
  assert.deepEqual(await resolveRepelis24('movie', 'repelis24:tt0133093', { fetchImpl: sinPlaylist.fetchImpl }), []);
  const vacio = mock({});
  assert.deepEqual(await resolveRepelis24('series', 'repelis24:tt0455275', { fetchImpl: vacio.fetchImpl }), []);
  assert.deepEqual(await resolveRepelis24('movie', 'repelis24:tt9999999', { fetchImpl: vacio.fetchImpl }), []);
});

test('consultas: el artículo inicial da una segunda oportunidad', async () => {
  const { repelis24Queries } = await import('../src/repelis24.js');
  assert.deepEqual(repelis24Queries(['The Matrix', 'The Matrix']), ['The Matrix', 'Matrix']);
  assert.deepEqual(repelis24Queries(['Prison Break']), ['Prison Break']);
  assert.deepEqual(repelis24Queries([]), []);
});
