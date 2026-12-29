// MovieMaster: /api/suggest → ficha con `data-pass` → pass → embed (PM_UI) →
// /servers → /video → playlist HLS verificada. Todo con respuestas simuladas.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  moviemasterApiBase,
  moviemasterBase,
  moviemasterLanguage,
  moviemasterServersQuery,
  moviemasterSuggestUrl,
  parseMpConfig,
  parsePassQuery,
  parsePassToken,
  parsePmUi,
  pickMoviemasterServers,
  pickMoviemasterTitle,
  resolveMoviemaster,
} from '../src/moviemaster.js';
import { EXTRA_PROVIDERS } from '../src/resolve.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function playlist(width, height) {
  return new Response(
    `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=${width}x${height},CODECS="avc1.64001f,mp4a.40.2"\n${height}/index.m3u8\n`,
    { headers: { 'content-type': 'application/vnd.apple.mpegurl' } },
  );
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

const SITE = 'demo.moviemaster.lat';
const API = 'api-encrypted.moviemaster.lat';
const CINEMETA = {
  'v3-cinemeta.strem.io/meta/movie/tt0137523.json': json({ meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' } }),
  'v3-cinemeta.strem.io/meta/series/tt0455275.json': json({ meta: { name: 'Prison Break', moviedb_id: '2288', releaseInfo: '2005' } }),
};

const PAGE_HTML = `<html><head><script id="mp-config" type="application/json">{"hosts":[],"api":"/api/play/","papi":"https://${API}","prefer":"hls","startMax":1080}</script></head>
<body><div class="facade" data-embed="&lt;iframe data-pass=&quot;/api/player-pass?t=movie:550:nonce123&quot; src=&quot;https://${API}/embed/movie/550?lang=LAT&quot;&gt;&lt;/iframe&gt;"></div></body></html>`;

const SERIES_HTML = PAGE_HTML.replace('movie:550:nonce123', 'tv:2288:nonceXYZ').replace('/embed/movie/550', '/embed/tv/2288');

const EMBED_HTML = `<html><head><script>window.PM_UI="UI-TOKEN-123";</script><script>window.PM_EMBED={"tmdb":550,"type":"movie"};</script></head><body></body></html>`;

test('configuración del CMS: base, buscador, mp-config y papi', () => {
  assert.equal(moviemasterBase({ moviemasterBase: 'https://demo.moviemaster.lat/' }), 'https://demo.moviemaster.lat');
  assert.equal(
    moviemasterSuggestUrl('https://demo.moviemaster.lat', 'Fight Club'),
    'https://demo.moviemaster.lat/api/suggest?q=Fight%20Club',
  );
  const cfg = parseMpConfig(PAGE_HTML);
  assert.equal(cfg.papi, `https://${API}`);
  assert.equal(moviemasterApiBase(PAGE_HTML, `https://${SITE}`), `https://${API}`);
  assert.equal(moviemasterApiBase('<html></html>', 'https://demo.moviemaster.lat'), `https://api-encrypted.demo.moviemaster.lat`);
  assert.equal(parsePmUi(EMBED_HTML), 'UI-TOKEN-123');
  assert.equal(parsePmUi('<html></html>'), '');
  assert.equal(moviemasterLanguage('LAT').label, 'Latino');
  assert.equal(moviemasterLanguage('esp').code, 'es');
  assert.equal(moviemasterLanguage('ENG').code, 'en');
  assert.equal(moviemasterLanguage('SUB').code, '');
  assert.equal(moviemasterLanguage('XXX'), null);
  assert.ok(EXTRA_PROVIDERS.moviemaster, 'moviemaster debe estar registrado');
});

test('la fachada da el pass y el pass dice tipo y tmdb', () => {
  assert.equal(parsePassQuery(PAGE_HTML), '/api/player-pass?t=movie:550:nonce123');
  assert.equal(
    parsePassQuery('<div data-pass="/api/player-pass?t=tv:1399:x"></div>'),
    '/api/player-pass?t=tv:1399:x',
  );
  assert.equal(parsePassQuery('<div data-pass=&quot;/api/player-pass?t=movie:1:a&amp;b=2&quot;></div>'), '/api/player-pass?t=movie:1:a&b=2');
  assert.equal(parsePassQuery('<html></html>'), '');
  assert.deepEqual(parsePassToken('/api/player-pass?t=movie:550:nonce123'), { type: 'movie', tmdb: '550' });
  assert.deepEqual(parsePassToken('/api/player-pass?t=tv:1399:x'), { type: 'tv', tmdb: '1399' });
  assert.equal(parsePassToken('/api/player-pass?t=serie:1:x'), null);
  assert.equal(parsePassToken(''), null);
  assert.equal(moviemasterServersQuery({ tmdb: '550', type: 'movie' }), 'tmdb=550&type=movie');
  assert.equal(moviemasterServersQuery({ tmdb: '1399', type: 'tv', season: 1, episode: 2 }), 'tmdb=1399&type=tv&season=1&episode=2');
});

test('servidores: descarta iframes e idiomas raros, latino antes que castellano', () => {
  const servers = [
    { id: 'a', lang: 'ESP', mode: 'directo', host: 'x' },
    { id: 'b', lang: 'LAT', mode: 'proxy', host: 'y' },
    { id: 'c', lang: 'LAT', mode: 'directo', host: 'z' },
    { id: 'd', lang: 'XXX', mode: 'directo', host: 'w' },
    { id: 'e', lang: 'LAT', mode: 'directo', type: 'iframe', host: 'v' },
    { id: 'f', lang: 'ENG', mode: 'proxy', host: 'u' },
    { id: 'c', lang: 'LAT', mode: 'directo', host: 'z' },
  ];
  const picked = pickMoviemasterServers(servers);
  assert.deepEqual(picked.map((s) => s.id), ['c', 'b', 'a', 'f']);
  assert.equal(picked[0].lang, 'Latino');
  assert.equal(picked[0].langCode, 'es');
  assert.equal(picked[3].langCode, 'en');
  assert.deepEqual(pickMoviemasterServers(servers, { langs: ['ESP'] }).map((s) => s.id), ['a']);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, lang: 'LAT', mode: 'directo' }));
  assert.equal(pickMoviemasterServers(many).length, 5);
});

test('el título se casa por tipo, nombre y año', () => {
  const titles = [
    { title: 'Matrix', url: '/movie/matrix-1999', year: 1999, type: 'movie' },
    { title: 'Matrix recargado', url: '/movie/matrix-recargado-2003', year: 2003, type: 'movie' },
    { title: 'Prison Break', url: '/series/prison-break', year: 2005, type: 'series' },
  ];
  assert.equal(
    pickMoviemasterTitle(titles, 'movie', { names: ['Matrix', 'The Matrix'], year: 1999 }).url,
    '/movie/matrix-1999',
  );
  assert.equal(pickMoviemasterTitle(titles, 'series', { names: ['Prison Break'], year: 2005 }).url, '/series/prison-break');
  assert.equal(pickMoviemasterTitle(titles, 'series', { names: ['Matrix'], year: 1999 }), null);
  assert.equal(pickMoviemasterTitle(titles, 'movie', { names: ['Otra cosa'], year: 2024 }), null);
});

test('película: suggest → pass → servidores → playlist, saltando el que falla', async () => {
  const routes = {
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: PAGE_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.pass.value', ttl: 600 }),
    [`${API}/embed/movie/550`]: EMBED_HTML,
    [`${API}/servers`]: json({
      pendiente: false,
      meta: { title: 'Fight Club', year: 1999 },
      servers: [
        { id: 'dead', site: '2', host: 'hostmuerto.tv', lang: 'LAT', mode: 'directo', type: 'hls' },
        { id: 'ok1', site: '6', host: 'api-encrypted.moviemaster.lat', lang: 'LAT', mode: 'directo', type: 'hls' },
        { id: 'ok2', site: '2', host: 'px2.moviemaster.lat', lang: 'ESP', mode: 'proxy', type: 'hls' },
      ],
    }),
    [`${API}/video`]: (url) => {
      const embed = url.searchParams.get('embed');
      if (embed === 'dead') return json({ error: 'upstream' }, 502);
      return json({
        type: 'hls',
        url: embed === 'ok1' ? 'https://api-encrypted.moviemaster.lat/s/tok1' : 'https://px2.moviemaster.lat/n/tok2',
      });
    },
    [`${API}/s/tok1`]: playlist(1728, 720),
    'px2.moviemaster.lat/n/tok2': playlist(1920, 1080),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl });
  assert.equal(streams.length, 2, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://api-encrypted.moviemaster.lat/s/tok1');
  assert.equal(streams[0].name, 'MovieMaster · Latino · 720p · HLS');
  assert.match(streams[0].title, /Latino/);
  assert.match(streams[0].title, /api-encrypted\.moviemaster\.lat/);
  assert.equal(streams[0].audioLanguage, 'es');
  assert.equal(streams[0].behaviorHints.notWebReady, undefined);
  assert.equal(streams[1].name, 'MovieMaster · Castellano · 1080p · HLS');
  const pass = calls.find((c) => c.url.pathname === '/api/player-pass');
  assert.equal(pass.url.searchParams.get('t'), 'movie:550:nonce123');
  const video = calls.filter((c) => c.url.pathname === '/video');
  assert.equal(video.length, 3);
  assert.equal(video[0].url.searchParams.get('noiframe'), '1');
  assert.equal(video[0].url.searchParams.get('r'), '1');
});

test('serie: la ficha del episodio, y el episodio va en la consulta', async () => {
  const routes = {
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Prison Break', url: '/series/prison-break', year: 2005, type: 'series' }] }),
    [`${SITE}/series/prison-break/season/1/episode/2`]: SERIES_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.tv.pass' }),
    [`${API}/embed/tv/2288`]: EMBED_HTML,
    [`${API}/servers`]: json({
      pendiente: false,
      servers: [{ id: 'ok', site: '2', host: 'px2.moviemaster.lat', lang: 'LAT', mode: 'proxy', type: 'hls' }],
    }),
    [`${API}/video`]: json({ type: 'hls', url: 'https://px2.moviemaster.lat/n/ep12' }),
    'px2.moviemaster.lat/n/ep12': playlist(1280, 720),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolveMoviemaster('series', 'moviemaster:tt0455275:1:2', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.match(streams[0].title, /S01E02/);
  const servers = calls.find((c) => c.url.pathname === '/servers');
  assert.equal(servers.url.searchParams.get('type'), 'tv');
  assert.equal(servers.url.searchParams.get('season'), '1');
  assert.equal(servers.url.searchParams.get('episode'), '2');
  assert.equal(servers.url.searchParams.get('ui'), 'UI-TOKEN-123');
});

test('la lista «pendiente» se vuelve a pedir hasta que está lista', async () => {
  let intentos = 0;
  const routes = {
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: PAGE_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.pass' }),
    [`${API}/embed/movie/550`]: EMBED_HTML,
    [`${API}/servers`]: () => {
      intentos += 1;
      return intentos === 1
        ? json({ pendiente: true, servers: [] })
        : json({ pendiente: false, servers: [{ id: 'ok', host: 'px1.moviemaster.lat', lang: 'LAT', mode: 'proxy', type: 'hls' }] });
    },
    [`${API}/video`]: json({ type: 'hls', url: 'https://px1.moviemaster.lat/n/x' }),
    'px1.moviemaster.lat/n/x': playlist(1152, 480),
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl });
  assert.equal(intentos, 2);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, 'MovieMaster · Latino · 480p · HLS');
});

test('sin pass, con tipo cruzado o con iframes no se entrega nada', async () => {
  const sinPass = mock({
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: html('<html><head></head><body>sin reproductor</body></html>'),
  });
  assert.deepEqual(await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl: sinPass.fetchImpl }), []);

  // La ficha es de serie cuando se pide película: el token no cuadra.
  const cruzado = mock({
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: SERIES_HTML,
  });
  assert.deepEqual(await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl: cruzado.fetchImpl }), []);

  const soloIframe = mock({
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: PAGE_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.pass' }),
    [`${API}/embed/movie/550`]: EMBED_HTML,
    [`${API}/servers`]: json({ pendiente: false, servers: [{ id: 'i', host: 'video.example', lang: 'LAT', mode: 'directo', type: 'hls' }] }),
    [`${API}/video`]: json({ type: 'iframe', url: 'https://video.example/embed/1' }),
  });
  assert.deepEqual(await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl: soloIframe.fetchImpl }), []);
});

test('un slug propio va directo a su ficha, sin buscador', async () => {
  const routes = {
    [`${SITE}/movie/fight-club-1999`]: PAGE_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.pass' }),
    [`${API}/embed/movie/550`]: EMBED_HTML,
    [`${API}/servers`]: json({ pendiente: false, servers: [{ id: 'ok', host: 'px2.moviemaster.lat', lang: 'LAT', mode: 'proxy', type: 'hls' }] }),
    [`${API}/video`]: json({ type: 'hls', url: 'https://px2.moviemaster.lat/n/slug' }),
    'px2.moviemaster.lat/n/slug': playlist(1280, 720),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolveMoviemaster('movie', 'moviemaster:movie/fight-club-1999', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(calls.some((c) => c.url.pathname === '/api/suggest'), false);
});

test('series sin episodio o título desconocido no resuelven', async () => {
  const { fetchImpl } = mock({});
  assert.deepEqual(await resolveMoviemaster('series', 'moviemaster:tt0455275', { fetchImpl }), []);
  const sinCinemeta = mock({});
  assert.deepEqual(await resolveMoviemaster('movie', 'moviemaster:tt9999999', { fetchImpl: sinCinemeta.fetchImpl }), []);
});

test('el pass de otra ficha (TMDB distinto al buscado) no entrega nada', async () => {
  const otraFicha = PAGE_HTML.replace('movie:550:nonce123', 'movie:999:nonce123');
  const { fetchImpl, calls } = mock({
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: otraFicha,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.pass' }),
  });
  assert.deepEqual(await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl }), []);
  assert.equal(calls.some((c) => c.url.pathname === '/servers'), false);
  assert.equal(calls.some((c) => c.url.pathname === '/api/player-pass'), false, 'ni siquiera pide el pass de la ficha equivocada');
});

test('serie: si la sugerencia ya trae episodio, no se duplica el segmento', async () => {
  const routes = {
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Prison Break', url: '/series/prison-break/season/1/episode/2', year: 2005, type: 'series' }] }),
    [`${SITE}/series/prison-break/season/1/episode/2`]: SERIES_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.tv.pass' }),
    [`${API}/embed/tv/2288`]: EMBED_HTML,
    [`${API}/servers`]: json({
      pendiente: false,
      servers: [{ id: 'ok', host: 'px2.moviemaster.lat', lang: 'LAT', mode: 'proxy', type: 'hls' }],
    }),
    [`${API}/video`]: json({ type: 'hls', url: 'https://px2.moviemaster.lat/n/ep12' }),
    'px2.moviemaster.lat/n/ep12': playlist(1280, 720),
  };
  const { fetchImpl, calls } = mock(routes);
  const streams = await resolveMoviemaster('series', 'moviemaster:tt0455275:1:2', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(calls.some((c) => c.url.pathname.includes('/season/1/episode/2/season/')), false);
  assert.equal(calls.filter((c) => c.url.pathname === '/series/prison-break/season/1/episode/2').length, 1);
});

test('si la playlist redirige, se entrega la URL final verificada', async () => {
  const routes = {
    ...CINEMETA,
    [`${SITE}/api/suggest`]: json({ titles: [{ title: 'Fight Club', url: '/movie/fight-club-1999', year: 1999, type: 'movie' }] }),
    [`${SITE}/movie/fight-club-1999`]: PAGE_HTML,
    [`${SITE}/api/player-pass`]: json({ ok: true, pass: 'v1.pass' }),
    [`${API}/embed/movie/550`]: EMBED_HTML,
    [`${API}/servers`]: json({ pendiente: false, servers: [{ id: 'ok', host: 'px1.moviemaster.lat', lang: 'LAT', mode: 'proxy', type: 'hls' }] }),
    [`${API}/video`]: json({ type: 'hls', url: 'https://px1.moviemaster.lat/n/redir' }),
    'px1.moviemaster.lat/n/redir': () => {
      const res = playlist(1280, 720);
      Object.defineProperty(res, 'url', { value: 'https://api-encrypted.moviemaster.lat/s/finalTok' });
      return res;
    },
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveMoviemaster('movie', 'moviemaster:tt0137523', { fetchImpl });
  assert.equal(streams.length, 1, JSON.stringify(streams));
  assert.equal(streams[0].url, 'https://api-encrypted.moviemaster.lat/s/finalTok');
});
