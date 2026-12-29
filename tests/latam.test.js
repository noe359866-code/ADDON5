// Tests de los proveedores latinos y embeds nuevos (Cuevana,
// Cuevana3, VidSrc, 2Embed) y de sus piezas compartidas
// (titleinfo, parsePrefixedId). Todas las respuestas son fixtures locales:
// certifican parseo y cableado, no la disponibilidad real de los sitios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams, EXTRA_PROVIDERS } from '../src/resolve.js';
import { parseServers, parseCuevanaTarget } from '../src/cuevana.js';
import { parsePrefixedId } from '../src/genericids.js';
import { getTitleInfo, getTitleInfoByTmdb } from '../src/titleinfo.js';
import { resolveVimeus, vimeusEmbedUrl, parseVimeusData, vimeusSpanishEmbeds, isStremioCompatibleUrl } from '../src/vimeus.js';
import { encodeNxshaData, decodeNxshaPayload } from '../src/vidsrc.js';
import { createHash, createCipheriv } from 'node:crypto';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

// La validación de streams sondea las URLs finales: las rutas de medio no
// declaradas sirven un medio válido mínimo (playlist o cabecera MP4) para
// que la sonda las verifique como vivas, igual que el sitio real.
const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm|avi|ts|m2ts|mts|mpg|mpeg|wmv|flv|ogv|3gp)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  }
  if (/\.mpd$/i.test(pathname)) {
    return new Response('<?xml version="1.0"?><MPD></MPD>', { headers: { 'content-type': 'application/dash+xml' } });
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
  words.forEach((word, i) => {
    packed = packed.split(word).join(i.toString(36));
  });
  return `eval(function(p,a,c,k,e,d){}('${packed}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
high.m3u8
`;

// Factorías: una Response solo se puede consumir una vez, y varios tests
// comparten estas rutas de Cinemeta.
const CINEMETA_FIGHT = () => json({
  meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
});
const CINEMETA_GOT = () => json({
  meta: { name: 'Game of Thrones', moviedb_id: '1399', releaseInfo: '2011' },
});

function hyperToken(server, plain) {
  const key = 'a45f04ce-2394-47c3-b718-0ecd97ce51d6';
  let xored = '';
  for (let i = 0; i < plain.length; i += 1) {
    xored += String.fromCharCode(plain.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  }
  return `${server}${Buffer.from(xored, 'latin1').toString('base64')}`;
}

/* ------------------------------- Piezas base ------------------------------ */

test('parsePrefixedId: prefijo propio, alias tmdb:, tt pelado y slugs', () => {
  assert.deepEqual(
    parsePrefixedId('cuevana:tt0137523:1:2', 'series', 'cuevana'),
    { imdbId: 'tt0137523', kind: 'series', season: 1, episode: 2, prefixed: true },
  );
  // Alias legado cuevana3k_: lo normaliza parseCuevanaTarget antes de delegar.
  assert.equal(parseCuevanaTarget('cuevana3k:tt0137523:1:2', 'series').imdbId, 'tt0137523');
  assert.equal(parseCuevanaTarget('https://cuevana3z.pro/serie/game-of-thrones-2011', 'series').slug, 'serie/game-of-thrones-2011');
  assert.equal(parsePrefixedId('vidsrc:550', 'movie', 'vidsrc').tmdbId, '550');
  assert.equal(parsePrefixedId('tmdb:550', 'movie', 'vidsrc').tmdbId, '550');
  assert.equal(parsePrefixedId('tt0137523', 'movie', 'cuevana').imdbId, 'tt0137523');
  assert.equal(parsePrefixedId('el-club-de-la-pelea', 'movie', 'cuevana'), null);
  assert.equal(parsePrefixedId('cuevana:el-club-de-la-pelea', 'movie', 'cuevana').slug, 'el-club-de-la-pelea');
  assert.equal(parsePrefixedId('https://cuevana3k.pro/pelicula/x', 'movie', 'cuevana'), null);
  assert.equal(parsePrefixedId('2embed:tt0137523', 'movie', '2embed').imdbId, 'tt0137523');
});

test('titleinfo cae a Cinemeta sin clave TMDB', async () => {
  delete process.env.TMDB_TOKEN;
  delete process.env.TMDB_API_KEY;
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
  });
  const info = await getTitleInfo('tt0137523', 'movie', { fetchImpl });
  assert.deepEqual(info.names, ['Fight Club']);
  assert.equal(info.year, 1999);
  assert.equal(info.tmdbId, '550');
  // Sin clave no hay detalles por TMDb numérico.
  assert.equal(await getTitleInfoByTmdb('550', 'movie', { fetchImpl }), null);
});

test('EXTRA_PROVIDERS registra los latinos y VidSrc', () => {
  for (const name of ['cuevana', 'vidsrc', 'poseidonhd', 'lamovie', 'entrepeliculas', 'megadede', 'cinecalidad', 'pelis182', 'hackstore', 'vimeus']) {
    assert.equal(typeof EXTRA_PROVIDERS[name], 'function', name);
  }
});

/* -------------------------------- Cuevana ------------------------------- */

test('Cuevana: token Hyper → FileMoon HLS, ?v= sin directo no se entrega y Castellano MP4', async () => {
  const token = hyperToken('2', 'fmToken1');
  const vParam = Buffer.from('https://vidlink.pro/movie/550', 'utf8').toString('base64');
  const master = 'https://cdnfm.example/hls/m/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'cuevana3k.pro/explorar': `<a class="movie-item" href="https://cuevana3k.pro/pelicula/fight-club-1999"><div class="item-detail"><p>Fight Club</p></div><span class="year">1999</span></a>`,
    'cuevana3k.pro/pelicula/fight-club-1999': `
      <ul class="tabs-video">
        <li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
          <li data-server="https://cuevana3k.pro/?token=${token}">Hyper</li>
          <li data-server="https://cuevana3k.pro/?v=${vParam}">VidLink</li>
        </ul></li>
        <li class="tab-video-item"><span class="tab-item-name">Castellano</span><ul>
          <li data-server="https://filemoon.sx/e/fmCast">FileMoon</li>
        </ul></li>
      </ul>`,
    'filemoon.sx/d/fmToken1': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/m/master.m3u8': MASTER,
    'filemoon.sx/d/fmCast': packEval('file:"https://cdnfm.example/plain.mp4";', ['https://cdnfm.example/plain.mp4', 'file']),
  });

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cuevana'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana'));

  const hls = mine.find((s) => s.url === 'https://cdnfm.example/hls/m/high.m3u8');
  assert.ok(hls, JSON.stringify(mine));
  assert.match(hls.title, /Latino · FileMoon/);

  const mp4 = mine.find((s) => s.url === 'https://cdnfm.example/plain.mp4');
  assert.ok(mp4, JSON.stringify(mine));
  assert.match(mp4.title, /Castellano · FileMoon/);

  // La pestaña VidLink solo traía un enlace a su embed: prohibido entregarlo.
  assert.ok(!mine.some((s) => s.externalUrl), JSON.stringify(mine));
  assert.ok(!mine.some((s) => s.url === 'https://vidlink.pro/movie/550'), JSON.stringify(mine));
});

test('Cuevana: el dominio nuevo cuevana3m.pro también resuelve el token Hyper', async () => {
  const token = hyperToken('2', 'fmTokenM');
  const master = 'https://cdnfm.example/hls/m/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    // La base .pro redirige a .m.pro: las tarjetas ya apuntan al dominio nuevo.
    'cuevana3k.pro/explorar': `<a class="movie-item" href="https://cuevana3m.pro/pelicula/fight-club-1999"><div class="item-detail"><p>Fight Club</p></div><span class="year">1999</span></a>`,
    'cuevana3m.pro/pelicula/fight-club-1999': `
      <ul class="tabs-video">
        <li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
          <li data-server="https://cuevana3m.pro/?token=${token}">Hyper</li>
        </ul></li>
      </ul>`,
    'filemoon.sx/d/fmTokenM': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/m/master.m3u8': MASTER,
  });

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cuevana'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana'));
  assert.ok(mine.some((s) => s.url === 'https://cdnfm.example/hls/m/high.m3u8'), JSON.stringify(mine));
});

test('Cuevana: tarjeta solo con miniatura (título en el alt) también casa', async () => {
  const token = hyperToken('2', 'fmTokenAlt');
  const master = 'https://cdnfm.example/hls/m/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'cuevana3k.pro/explorar': `<a class="movie-item" href="https://cuevana3m.pro/pelicula/fight-club"><img alt="película Fight Club"><span class="year">1999</span></a>`,
    'cuevana3m.pro/pelicula/fight-club': `
      <ul class="tabs-video">
        <li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
          <li data-server="https://cuevana3m.pro/?token=${token}">Hyper</li>
        </ul></li>
      </ul>`,
    'filemoon.sx/d/fmTokenAlt': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/m/master.m3u8': MASTER,
  });

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cuevana'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana'));
  assert.ok(mine.some((s) => s.url === 'https://cdnfm.example/hls/m/high.m3u8'), JSON.stringify(mine));
});

test('Cuevana: cualquier letra de la serie cuevana3[a-z].pro vale para el token Hyper', () => {
  const token = hyperToken('2', 'fmAnyLetter');
  for (const letter of ['a', 'k', 'm', 'x', 'z']) {
    const html = `<ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
      <li data-server="https://cuevana3${letter}.pro/?token=${token}">Hyper</li></ul></li></ul>`;
    const servers = parseServers(html, `https://cuevana3${letter}.pro/pelicula/x`);
    assert.equal(servers.length, 1, letter);
    assert.equal(servers[0].url, 'https://filemoon.sx/e/fmAnyLetter');
    assert.equal(servers[0].external, false);
  }
});

test('Cuevana: payload ?h= del reproductor → embed directo según el mapa shell', () => {
  const html = `<ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
    <li data-server="https://tungtungsahur.cuevana3m.pro/?h=1abc123XYZ">Servidor Hyper</li>
    <li data-server="https://tungtungsahur.cuevana3m.pro/?h=3zz999">Servidor Hyper</li>
    <li data-server="https://tungtungsahur.cuevana3m.pro/?h=9nope">Servidor Hyper</li>
    </ul></li></ul>`;
  const servers = parseServers(html, 'https://cuevana3m.pro/pelicula/el-club-de-la-pelea');
  assert.deepEqual(servers.map((srv) => srv.url), [
    'https://morencius.com/v/abc123XYZ',
    'https://vibuxer.com/e/zz999',
  ]);
  assert.ok(servers.every((srv) => !srv.external && srv.lang === 'Latino'));
});

test('Cuevana: ?token= en el subdominio del reproductor usa el mapa shell, no el clásico', () => {
  const token = hyperToken('1', 'shellId42');
  const html = `<ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Castellano</span><ul>
    <li data-server="https://tungtungsahur.cuevana3m.pro/?token=${token}">Servidor Hyper</li></ul></li></ul>`;
  const servers = parseServers(html, 'https://cuevana3m.pro/pelicula/x');
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, 'https://morencius.com/v/shellId42');
  assert.equal(servers[0].lang, 'Castellano');
});

test('Cuevana: el buscador indexa el título en español y la ficha actual trae ?h=', async () => {
  const master = 'https://cdnfm.example/hls/m/ip3.m3u8';
  const vParam = Buffer.from('https://vidlink.pro/movie/550', 'utf8').toString('base64');
  // Sin clave TMDB, el título en español llega por Nuvio (config es-ES en la ruta).
  const nuvioHost = `catalog.nuvio.tv/${encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'US' }))}/meta/movie/tt0137523.json`;
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': () => json({
      meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' },
    }),
    [nuvioHost]: () => json({
      meta: {
        type: 'movie', id: 'tt0137523', name: 'El club de la pelea', original_name: 'Fight Club', releaseInfo: '1999',
        links: [{ category: 'source', url: 'https://www.themoviedb.org/movie/550' }],
      },
    }),
    'cuevana3k.pro/explorar': (url) => {
      const q = (url.searchParams.get('s') || '').toLowerCase();
      const card = q.includes('club de la')
        ? `<a class="movie-item" href="https://cuevana3m.pro/pelicula/el-club-de-la-pelea"><div class="item-detail"><p>El club de la pelea</p></div><span class="year">1999</span></a>`
        : `<a class="movie-item" href="https://cuevana3m.pro/pelicula/female-fight-club"><div class="item-detail"><p>El duelo final</p></div><span class="year">2017</span></a>`;
      return html(card);
    },
    'cuevana3m.pro/pelicula/el-club-de-la-pelea': `
      <ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
        <li data-server="https://tungtungsahur.cuevana3m.pro/?h=1ip3token">Servidor Hyper</li>
        <li data-server="https://tungtungsahur.cuevana3m.pro/?v=${vParam}">Servidor Death Star</li>
      </ul></li></ul>`,
    'morencius.com/v/ip3token': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/hls/m/ip3.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cuevana'], fetchImpl });
  const mine = streams.filter((srv) => srv.name.startsWith('Cuevana'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  // La entrega expande la playlist MASTER a su variante alta (como en los
  // tests hermanos); lo propio de esta prueba es que vino del embed ?h=.
  assert.equal(mine[0].url, 'https://cdnfm.example/hls/m/high.m3u8');
  assert.ok(calls.some(({ url }) => url.host === 'morencius.com' && url.pathname === '/v/ip3token'), 'extrajo el embed ?h= de morencius');
});

test('Cuevana serie: resuelve la página del episodio S01E01', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'cuevana3k.pro/explorar': `<a class="movie-item" href="https://cuevana3k.pro/serie/game-of-thrones"><div class="item-detail"><p>Game of Thrones</p></div><span class="year">2011</span></a>`,
    'cuevana3k.pro/serie/game-of-thrones/episodio-1x1': `
      <ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
      <li data-server="https://filemoon.sx/e/fmEp1">FileMoon</li></ul></li></ul>`,
    'filemoon.sx/d/fmEp1': packEval('file:"https://cdnfm.example/ep1.mp4";', ['https://cdnfm.example/ep1.mp4', 'file']),
  });

  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['cuevana'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdnfm.example/ep1.mp4');
  assert.match(mine[0].title, /S01E01/);
});

/* --------------------------------- Cuevana -------------------------------- */

/* ---------------------------------- VidSrc -------------------------------- */

test('VidSrc: cadena RCP desempaquetada con m3u8 y subtítulo', async () => {
  const m3u8 = 'https://vidsrc-cdn.example/hls9/m/master.m3u8?t=1';
  const vtt = 'https://subs.example/es.vtt';
  const { fetchImpl } = mock({
    'vidsrcme.ru/embed/movie/550': '<html><body><script src="/rcp/abc123hash"></script></body></html>',
    'vidsrcme.ru/rcp/abc123hash': packEval(`var cfg={source:"${m3u8}",cap:"${vtt}"};`, [m3u8, vtt, 'source']),
  });

  const streams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vidsrc'],
    vidsrcMirrors: ['vidsrcme.ru'],
    fetchImpl,
  });
  const mine = streams.filter((s) => s.name.startsWith('VidSrc'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, m3u8);
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, 'https://vidsrcme.ru/embed/movie/550');
  assert.equal(mine[0].subtitles?.length, 1);
});

test('VidSrc sin cadena RCP: sin directo no entrega el embed (prohibido)', async () => {
  const { fetchImpl } = mock({
    'vidsrcme.ru/embed/movie/550': '<html><body>sin reproductor</body></html>',
  });
  const streams = await resolveStreams('movie', 'vidsrc:550', {
    providers: ['vidsrc'],
    vidsrcMirrors: ['vidsrcme.ru'],
    fetchImpl,
  });
  const mine = streams.filter((s) => s.name.startsWith('VidSrc'));
  assert.equal(mine.length, 0, JSON.stringify(mine));
});

test('VidSrc: cadena actual iframe → hashes → rcp → prorcp con file plano', async () => {
  const m3u8 = 'https://player-cdn.example/hls/main.m3u8?tok=9';
  const { fetchImpl } = mock({
    'vidsrcme.ru/embed/movie/550': '<html><body><iframe src="https://whisper.example/player/550"></iframe></body></html>',
    'whisper.example/player/550': '<div class="serversList"><div class="server" data-hash="HASH1">Server 1</div><div class="server" data-hash="HASH2">Server 2</div></div>',
    'whisper.example/rcp/HASH1': "<script>var x={src: '/prorcp/deadbeef'};</script>",
    'whisper.example/prorcp/deadbeef': `<script>var p={file: '${m3u8}'};</script>`,
  });
  const streams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vidsrc'],
    vidsrcMirrors: ['vidsrcme.ru'],
    fetchImpl,
  });
  const mine = streams.filter((s) => s.name.startsWith('VidSrc'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, m3u8);
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, 'https://whisper.example/');
});

test('VidSrc: cadena data-api (JSON → CONFIG → stream_urls firmada)', async () => {
  const m3u8 = 'https://player-cdn.example/hls/main.m3u8';
  const { fetchImpl } = mock({
    'vidsrcme.ru/embed/movie/550': '<html><body><iframe data-api="https://apiplayer.example/get?x=1"></iframe></body></html>',
    'apiplayer.example/get': json({ src: 'https://apiplayer.example/nested/550' }),
    'apiplayer.example/nested/550': '<script>window.CONFIG={"playerUrl":"https://apiplayer.example/stream/550"};</script>',
    'apiplayer.example/stream/550': '<script>window.CONFIG={"api":"https://apiplayer.example/streams?k=2"};</script>',
    'apiplayer.example/streams': json({ data: { stream_urls: [m3u8] } }),
    'player-cdn.example/generate.php': 'tok-abc-123',
  });
  const streams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vidsrc'],
    vidsrcMirrors: ['vidsrcme.ru'],
    fetchImpl,
  });
  const mine = streams.filter((s) => s.name.startsWith('VidSrc'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, `${m3u8}?token=tok-abc-123`);
  assert.equal(mine[0].behaviorHints.proxyHeaders.request.Referer, 'https://apiplayer.example/stream/550');
});

test('VidSrc: respaldo NXSHA cuando ningún espejo trae reproductor', async () => {
  const m3u8 = 'https://nx-cdn.example/hls/movie.m3u8?s=1';
  const { fetchImpl } = mock({
    'vidsrcme.ru/embed/movie/550': html('', 404),
    'web.nxsha.app/api/servers': json({ _hash: encodeNxshaData({ servers: [
      { name: 'Plain', scraper: 'plain', web_support: true },
      { name: 'Nitro Multi-Lang', scraper: 'nitro', web_support: true, default: true },
    ] }) }),
    'web.nxsha.app/api/sources': json({ _hash: encodeNxshaData({ sources: [
      { url: m3u8, type: 'hls', label: '[English]' },
    ] }) }),
  });
  const streams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vidsrc'],
    vidsrcMirrors: ['vidsrcme.ru'],
    fetchImpl,
  });
  const mine = streams.filter((s) => s.name.startsWith('VidSrc'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, m3u8);
});

test('NXSHA: el payload viaja cifrado y vuelve (ida y vuelta OpenSSL)', () => {
  const encoded = encodeNxshaData({ tmdbId: 550, type: 'movie' });
  const decoded = decodeNxshaPayload(encoded);
  assert.equal(decoded.tmdbId, 550);
  assert.equal(decoded.type, 'movie');
});

/* -------------------------------- filmmakers ------------------------------ */

/* --------------------- PoseidonHD, PelisPlus, LaMovie -------------------- */

function nextDataPage(nodeKey, videos) {
  return `<html><head><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { [nodeKey]: { videos } } } })}</script></head></html>`;
}

test('PoseidonHD: __NEXT_DATA__ latino/spanish vía player.php + StreamWish; inglés no se toca', async () => {
  const routes = {
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'www.poseidonhd2.co/search': '<a href="/pelicula/550/el-club-de-la-pelea" title="Fight Club">Fight Club (1999)</a><a href="/pelicula/603/matrix" title="Matrix">Matrix</a>',
    'www.poseidonhd2.co/pelicula/550/el-club-de-la-pelea': nextDataPage('thisMovie', {
      latino: [{ cyberlocker: 'StreamWish', result: 'https://player.poseidonhd2.co/player.php?e=lat1', quality: '1080p' }],
      spanish: [{ cyberlocker: 'StreamWish', result: 'https://player.poseidonhd2.co/player.php?e=cast1', quality: '720p' }],
      english: [{ cyberlocker: 'StreamWish', result: 'https://player.poseidonhd2.co/player.php?e=eng1', quality: '720p' }],
    }),
    'player.poseidonhd2.co/player.php': (url) => {
      const map = {
        lat1: 'https://hlswish.com/e/posLat',
        cast1: 'https://hlswish.com/e/posCast',
        eng1: 'https://hlswish.com/e/posEng',
      };
      return html(`<script>var url = '${map[url.searchParams.get('e')] || ''}';</script>`);
    },
    'hlswish.com/e/posLat': packEval('var links={"hls4":"https://cdnpos.example/hls/master.m3u8"};', ['https://cdnpos.example/hls/master.m3u8', 'hls4']),
    'hlswish.com/e/posCast': packEval('file:"https://cdnpos.example/cast.mp4";', ['https://cdnpos.example/cast.mp4', 'file']),
    'hlswish.com/e/posEng': packEval('file:"https://cdnpos.example/eng.mp4";', ['https://cdnpos.example/eng.mp4', 'file']),
    'cdnpos.example/hls/master.m3u8': MASTER,
  };
  const { calls, fetchImpl } = mock(routes);
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['poseidonhd'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('PoseidonHD'));
  assert.equal(mine.length, 2, JSON.stringify(mine));

  const lat = mine.find((s) => s.url === 'https://cdnpos.example/hls/high.m3u8');
  assert.ok(lat, JSON.stringify(mine));
  assert.equal(lat.name, 'PoseidonHD · Latino · 1080p · HLS');
  assert.match(lat.title, /Latino · Streamwish/);

  const cast = mine.find((s) => s.url === 'https://cdnpos.example/cast.mp4');
  assert.ok(cast, JSON.stringify(mine));
  assert.match(cast.name, /Castellano/);
  assert.doesNotMatch(cast.name, /Latino · MP4|· Latino$/);
  assert.match(cast.title, /Castellano · Streamwish/);

  assert.ok(!mine.some((s) => s.externalUrl), 'sin embeds externos');
  assert.ok(!calls.some((c) => String(c.url).includes('posEng')), 'el embed en inglés ni se pide');
});

test('PoseidonHD serie: episodio desde la ficha (temporada/episodio) con FileMoon directo', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'www.poseidonhd2.co/search': '<a href="/serie/1399/game-of-thrones" title="Game of Thrones">Game of Thrones</a>',
    'www.poseidonhd2.co/serie/1399/game-of-thrones/temporada/1/episodio/1': nextDataPage('episode', {
      latino: [{ cyberlocker: 'FileMoon', result: 'https://filemoon.sx/e/posEp1', quality: 'HD' }],
    }),
    'filemoon.sx/d/posEp1': packEval('file:"https://cdnpos.example/ep1.mp4";', ['https://cdnpos.example/ep1.mp4', 'file']),
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['poseidonhd'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('PoseidonHD'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdnpos.example/ep1.mp4');
  assert.match(mine[0].title, /Latino · FileMoon/);
  assert.match(mine[0].title, /S01E01/);
});

test('LaMovie película: search con score + player Latino; Subtitulado se descarta', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'lamovie.org/wp-api/v1/search': () => json({
      data: {
        posts: [
          { _id: '99', type: 'movies', title: 'Fight Club (1999)' },
          { _id: '100', type: 'movies', title: 'Fight Club 2' },
        ],
      },
    }),
    'lamovie.org/wp-api/v1/player': (url) => (url.searchParams.get('postId') === '99'
      ? json({
        data: {
          embeds: [
            { url: 'https://hlswish.com/e/lmLat', lang: 'Latino', quality: '1080p' },
            { url: 'https://hlswish.com/e/lmSub', lang: 'Subtitulado', quality: '720p' },
          ],
        },
      })
      : json({ data: { embeds: [] } })),
    'hlswish.com/e/lmLat': packEval('var links={"hls4":"https://cdnlm.example/hls/master.m3u8"};', ['https://cdnlm.example/hls/master.m3u8', 'hls4']),
    'hlswish.com/e/lmSub': packEval('file:"https://cdnlm.example/sub.mp4";', ['https://cdnlm.example/sub.mp4', 'file']),
    'cdnlm.example/hls/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['lamovie'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('LaMovie'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].name, 'LaMovie · Latino · 1080p · HLS');
  assert.equal(mine[0].url, 'https://cdnlm.example/hls/high.m3u8');
  assert.match(mine[0].title, /Latino · Streamwish/);
  assert.ok(!calls.some((c) => String(c.url).includes('lmSub')), 'el subtitulado ni se pide');
});

test('LaMovie serie: episodios/list elige el _id correcto (S01E01)', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'lamovie.org/wp-api/v1/search': () => json({
      data: { posts: [{ _id: '50', type: 'tvshows', title: 'Game of Thrones (2011)' }] },
    }),
    'lamovie.org/wp-api/v1/single/episodes/list': () => json({
      data: {
        posts: [
          { _id: '51', season_number: 1, episode_number: 1 },
          { _id: '52', season_number: 1, episode_number: 2 },
        ],
      },
    }),
    'lamovie.org/wp-api/v1/player': (url) => (url.searchParams.get('postId') === '51'
      ? json({ data: { embeds: [{ url: 'https://filemoon.sx/e/lmEp1', lang: 'Castellano', quality: '720p' }] } })
      : json({ data: { embeds: [] } })),
    'filemoon.sx/d/lmEp1': packEval('file:"https://cdnlm.example/ep1.mp4";', ['https://cdnlm.example/ep1.mp4', 'file']),
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['lamovie'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('LaMovie'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdnlm.example/ep1.mp4');
  assert.match(mine[0].name, /Castellano/);
  assert.match(mine[0].title, /Castellano · FileMoon/);
  assert.match(mine[0].title, /S01E01/);
});

test('LaMovie: título sin score suficiente no entrega nada (sin falsos positivos)', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'lamovie.org/wp-api/v1/search': () => json({
      data: { posts: [{ _id: '7', type: 'movies', title: 'Cooking Masters 2020' }] },
    }),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['lamovie'], fetchImpl });
  assert.equal(streams.filter((s) => s.name.startsWith('LaMovie')).length, 0, JSON.stringify(streams));
});

/* --------------------- EntrePeliculas, MegaDede, CineCalidad, Pelis182 ------------------- */

function embed69Token(plainUrl, challenge = 'chal', salt = 'sal') {
  const key = createHash('sha256').update(challenge + salt).digest();
  const iv = Buffer.alloc(16, 7);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const ct = Buffer.concat([cipher.update(plainUrl, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, ct]).toString('base64');
}

function embed69Page(items, challenge = 'chal', salt = 'sal') {
  return `<html><script>const LINK_CHALLENGE = '${challenge}'; const LINK_SALT = '${salt}'; let dataLink = ${JSON.stringify(items)};</script></html>`;
}

function jwtLikeLink(url) {
  const payload = Buffer.from(JSON.stringify({ link: url }), 'utf8').toString('base64url');
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
}

test('EntrePeliculas: /vidurl/<imdb> con token AES; descarga y SUB se descartan', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'entrepeliculasyseries.nz/vidurl/tt0137523/': embed69Page([
      {
        video_language: 'LAT',
        sortedEmbeds: [
          { link: embed69Token('https://hlswish.com/e/enLat'), servername: 'StreamWish' },
          { link: 'https://www.mediafire.com/file/xyz/peli.mp4', servername: 'Descarga' },
        ],
      },
      { video_language: 'SUB', sortedEmbeds: [{ link: embed69Token('https://hlswish.com/e/enSub'), servername: 'StreamWish' }] },
    ]),
    'hlswish.com/e/enLat': packEval('var links={"hls4":"https://cdnentre.example/hls/master.m3u8"};', ['https://cdnentre.example/hls/master.m3u8', 'hls4']),
    'hlswish.com/e/enSub': packEval('file:"https://cdnentre.example/sub.mp4";', ['https://cdnentre.example/sub.mp4', 'file']),
    'cdnentre.example/hls/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['entrepeliculas'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('EntrePeliculas'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].name, 'EntrePeliculas · Latino · 1080p · HLS');
  assert.equal(mine[0].url, 'https://cdnentre.example/hls/high.m3u8');
  assert.match(mine[0].title, /Latino · Streamwish/);
  assert.ok(!mine.some((s) => s.externalUrl));
  assert.ok(!calls.some((c) => String(c.url).includes('enSub') || String(c.url).includes('mediafire')), 'SUB y descarga ni se piden');
});

test('MegaDede serie: /vidurl/<imdb>-1x01 Castellano vía FileMoon', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'megadede.mobi/vidurl/tt0944947-1x01/': embed69Page([
      { video_language: 'ESP', sortedEmbeds: [{ link: embed69Token('https://filemoon.sx/e/mdEp'), servername: 'FileMoon' }] },
    ]),
    'filemoon.sx/d/mdEp': packEval('file:"https://cdnmd.example/ep1.mp4";', ['https://cdnmd.example/ep1.mp4', 'file']),
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['megadede'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('MegaDede'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdnmd.example/ep1.mp4');
  assert.match(mine[0].name, /Castellano/);
  assert.match(mine[0].title, /Castellano · FileMoon/);
  assert.match(mine[0].title, /S01E01/);
});

test('CineCalidad: misma API wp-api que LaMovie (search + player Latino)', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'cinecalidad.org/wp-api/v1/search': () => json({
      data: { posts: [{ _id: '77', type: 'movies', title: 'Fight Club (1999)' }] },
    }),
    'cinecalidad.org/wp-api/v1/player': (url) => (url.searchParams.get('postId') === '77'
      ? json({
        data: {
          embeds: [
            { url: 'https://hlswish.com/e/ccLat', lang: 'Latino', quality: '1080p' },
            { url: 'https://hlswish.com/e/ccSub', lang: 'Subtitulado', quality: '720p' },
          ],
        },
      })
      : json({ data: { embeds: [] } })),
    'hlswish.com/e/ccLat': packEval('var links={"hls4":"https://cdncc.example/hls/master.m3u8"};', ['https://cdncc.example/hls/master.m3u8', 'hls4']),
    'hlswish.com/e/ccSub': packEval('file:"https://cdncc.example/sub.mp4";', ['https://cdncc.example/sub.mp4', 'file']),
    'cdncc.example/hls/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cinecalidad'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('CineCalidad'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].name, 'CineCalidad · Latino · 1080p · HLS');
  assert.equal(mine[0].url, 'https://cdncc.example/hls/high.m3u8');
  assert.ok(!calls.some((c) => String(c.url).includes('ccSub')), 'el subtitulado ni se pide');
});

test('Hackstore película: API wp-api de hackstore.mx, solo embed Latino (dual) a directo', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'hackstore.mx/wp-api/v1/search': () => json({
      data: { posts: [{ _id: '151421', type: 'movies', title: 'Fight Club (1999)', slug: 'fight-club-1999' }] },
    }),
    'hackstore.mx/wp-api/v1/player': (url) => (url.searchParams.get('postId') === '151421'
      ? json({
        data: {
          embeds: [
            { url: 'https://hlswish.com/e/hsDual', language: 'Latino - Inglés', lang: 'latino - inglés', quality: 'Dual 1080p' },
            { url: 'https://hlswish.com/e/hsSub', language: 'Subtitulado', lang: 'subtitulado', quality: '720p' },
          ],
        },
      })
      : json({ data: { embeds: [] } })),
    'hlswish.com/e/hsDual': packEval('var links={"hls4":"https://cdnhs.example/hls/master.m3u8"};', ['https://cdnhs.example/hls/master.m3u8', 'hls4']),
    'hlswish.com/e/hsSub': packEval('file:"https://cdnhs.example/sub.mp4";', ['https://cdnhs.example/sub.mp4', 'file']),
    'cdnhs.example/hls/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['hackstore'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Hackstore'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.match(mine[0].name, /Latino/);
  assert.equal(mine[0].url, 'https://cdnhs.example/hls/high.m3u8');
  assert.ok(!calls.some((c) => String(c.url).includes('hsSub')), 'el subtitulado ni se pide');
});

test('Hackstore serie: episodes/list elige S01E01 y sale a directo', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'hackstore.mx/wp-api/v1/search': () => json({
      data: { posts: [{ _id: '880', type: 'tvshows', title: 'Game of Thrones (2011)', slug: 'game-of-thrones-2011' }] },
    }),
    'hackstore.mx/wp-api/v1/single/episodes/list': () => json({
      data: { posts: [
        { _id: '881', season_number: 1, episode_number: 1 },
        { _id: '882', season_number: 1, episode_number: 2 },
      ] },
    }),
    'hackstore.mx/wp-api/v1/player': (url) => (url.searchParams.get('postId') === '881'
      ? json({ data: { embeds: [{ url: 'https://hlswish.com/e/hsEp1', lang: 'latino', quality: '720p' }] } })
      : json({ data: { embeds: [] } })),
    'hlswish.com/e/hsEp1': packEval('var links={"hls4":"https://cdnhs.example/ep1/master.m3u8"};', ['https://cdnhs.example/ep1/master.m3u8', 'hls4']),
    'cdnhs.example/ep1/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['hackstore'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Hackstore'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.match(mine[0].url, /cdnhs\.example\/ep1\//);
});

test('Hackstore: título sin coincidencia (score bajo el umbral) no entrega nada', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'hackstore.mx/wp-api/v1/search': () => json({
      data: { posts: [{ _id: '999', type: 'movies', title: 'Otra Película (2005)', slug: 'otra-pelicula-2005' }] },
    }),
    'hackstore.mx/wp-api/v1/player': () => json({ data: { embeds: [{ url: 'https://hlswish.com/e/hsBad', lang: 'latino', quality: '1080p' }] } }),
    'hlswish.com/e/hsBad': packEval('var links={"hls4":"https://cdnbad.example/master.m3u8"};', ['https://cdnbad.example/master.m3u8', 'hls4']),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['hackstore'], fetchImpl });
  assert.equal(streams.filter((s) => s.name.startsWith('Hackstore')).length, 0);
});

const VIMEUS_PAGE = (embeds) => `<!doctype html><html><head><script>var x=1;</script></head><body><script type="text/json" id="data">${JSON.stringify({ embeds })}</script></body></html>`;

test('Vimeus: URL de página (movie/serie, IMDb o TMDB) y bloque text/json id=data', () => {
  assert.equal(
    vimeusEmbedUrl('https://vimeus.net', { imdbId: 'tt0137523' }, 'movie', undefined, undefined, 'KEY'),
    'https://vimeus.net/e/movie?imdb=tt0137523&view_key=KEY',
  );
  assert.equal(
    vimeusEmbedUrl('https://vimeus.net', { tmdbId: '1399' }, 'series', 2, 5, 'KEY'),
    'https://vimeus.net/e/serie?tmdb=1399&se=2&ep=5&view_key=KEY',
  );
  const payload = parseVimeusData(VIMEUS_PAGE([{ url: '//vimeos.net/embed-a.html', lang: 'Latino - Ingles', server: 'vimeos' }]));
  assert.equal(payload.embeds.length, 1);
  assert.equal(parseVimeusData('<html>sin datos</html>'), null);
  assert.equal(parseVimeusData('<script id="data" type="application/json">{}</script>'), null);
});

test('Vimeus: solo embeds Latino/Castellano con URL absoluta, Latino primero', () => {
  const list = vimeusSpanishEmbeds({ embeds: [
    { url: 'https://vimeos.net/embed-sub.html', lang: 'Subtitulado', quality: '720p' },
    { url: 'https://voe.sx/e/cas', lang: 'Castellano', quality: '1080p' },
    { url: '//vimeos.net/embed-lat.html', lang: 'Latino - Ingles - Portugues', quality: 'Dual 1080p' },
    { url: 'javascript:alert(1)', lang: 'Latino' },
    { url: 'https://vimeos.net/embed-noidea.html' },
  ] });
  assert.deepEqual(list.map((e) => e.lang), ['Latino', 'Castellano']);
  assert.equal(list[0].url, 'https://vimeos.net/embed-lat.html');
});

test('Vimeus: solo entrega HLS, MP4, MKV, WEBM o M4V (DASH, TS y sin extensión fuera)', () => {
  assert.equal(isStremioCompatibleUrl('https://cdn.example/a/master.m3u8'), true);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/v.mp4?token=1'), true);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/v.mkv'), true);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/v.webm'), true);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/v.m4v'), true);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/manifest.mpd'), false);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/seg.ts'), false);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/file.zip'), false);
  assert.equal(isStremioCompatibleUrl('https://vimeos.net/embed-abc.html'), false);
  assert.equal(isStremioCompatibleUrl('https://cdn.example/stream'), false);
});

test('Vimeus película: embed vimeos Latino a HLS directo; subtitulado no se pide', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'vimeus.net/e/movie': (url) => (url.searchParams.get('view_key') ? html(VIMEUS_PAGE([
      { url: 'https://vimeos.net/embed-vmlat.html', lang: 'Latino - Ingles', quality: 'Dual 1080p', server: 'vimeos' },
      { url: 'https://vimeos.net/embed-vmsub.html', lang: 'Subtitulado', quality: '720p', server: 'vimeos' },
      { url: 'https://host-desconocido.example/e/1', lang: 'Latino', quality: '720p', server: 'desconocido' },
    ])) : html('', 404)),
    'vimeos.net/embed-vmlat.html': packEval('var links={"hls4":"https://cdnvm.example/hls/master.m3u8"};', ['https://cdnvm.example/hls/master.m3u8', 'hls4']),
    'vimeos.net/embed-vmsub.html': packEval('file:"https://cdnvm.example/sub.m3u8";', ['https://cdnvm.example/sub.m3u8', 'file']),
    'cdnvm.example/hls/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['vimeus'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Vimeus'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdnvm.example/hls/high.m3u8');
  assert.match(mine[0].name, /Latino/);
  const pageCall = calls.find((c) => c.url.pathname === '/e/movie');
  assert.equal(pageCall.url.searchParams.get('imdb'), 'tt0137523');
  assert.ok(!calls.some((c) => String(c.url).includes('vmsub')), 'el subtitulado ni se pide');
  assert.ok(!calls.some((c) => String(c.url).includes('host-desconocido')), 'host sin extractor no se consulta');
});

test('Vimeus: un embed que entrega DASH (.mpd) no se entrega aunque el host resuelva', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'vimeus.net/e/movie': html(VIMEUS_PAGE([
      { url: 'https://vimeos.net/embed-dash.html', lang: 'Latino', quality: '1080p', server: 'vimeos' },
    ])),
    'vimeos.net/embed-dash.html': packEval('file:"https://cdndash.example/dash/manifest.mpd";', ['https://cdndash.example/dash/manifest.mpd', 'file']),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['vimeus'], fetchImpl });
  assert.equal(streams.filter((s) => s.name.startsWith('Vimeus')).length, 0, JSON.stringify(streams));
});

test('Vimeus serie: /e/serie con se/ep y view_key; S01E01 a directo', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'vimeus.net/e/serie': html(VIMEUS_PAGE([
      { url: 'https://vimeos.net/embed-ep1.html', lang: 'Castellano', quality: '1080p', server: 'vimeos' },
    ])),
    'vimeos.net/embed-ep1.html': packEval('var links={"hls4":"https://cdnvm.example/ep1/master.m3u8"};', ['https://cdnvm.example/ep1/master.m3u8', 'hls4']),
    'cdnvm.example/ep1/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['vimeus'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Vimeus'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.match(mine[0].url, /cdnvm\.example\/ep1\//);
  const pageCall = calls.find((c) => c.url.pathname === '/e/serie');
  assert.equal(pageCall.url.searchParams.get('se'), '1');
  assert.equal(pageCall.url.searchParams.get('ep'), '1');
  assert.ok(pageCall.url.searchParams.get('view_key'));
});

test('Vimeus: sin clave de embed en la respuesta o sin página → no entrega nada', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'vimeus.net/e/movie': html('<html>sin bloque de datos</html>'),
  });
  assert.deepEqual(await resolveVimeus('movie', 'tt0137523', { fetchImpl }), []);
});

test('Pelis182 película: tarjeta por score + botones data-iframe Latino', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'pelis182.net/': '<article class="p182-card"><a href="/pelicula/fight-club-1999"></a><h3>Fight Club</h3><span class="p182-card__badge">Película</span><div class="p182-card__meta"><span>1999</span></div></article>',
    'pelis182.net/pelicula/fight-club-1999': `<article class="watch-page"><span class="watch-kicker">Película</span><h1 class="watch-title">Fight Club (1999)</h1><div id="p182-theater"><div class="server-row"><button class="server-button" data-iframe="https://hlswish.com/e/p182Lat">Latino</button></div><div class="server-row"><button class="server-button" data-iframe="https://hlswish.com/e/p182Sub">Subtitulado</button></div></div></article>`,
    'hlswish.com/e/p182Lat': packEval('var links={"hls4":"https://cdn182.example/hls/master.m3u8"};', ['https://cdn182.example/hls/master.m3u8', 'hls4']),
    'hlswish.com/e/p182Sub': packEval('file:"https://cdn182.example/sub.mp4";', ['https://cdn182.example/sub.mp4', 'file']),
    'cdn182.example/hls/master.m3u8': MASTER,
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['pelis182'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Pelis182'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].name, 'Pelis182 · Latino · 1080p · HLS');
  assert.equal(mine[0].url, 'https://cdn182.example/hls/high.m3u8');
  assert.ok(!calls.some((c) => String(c.url).includes('p182Sub')), 'el subtitulado ni se pide');
});

test('Pelis182 serie: botones por episodio (Ep 1 Latino) con FileMoon', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'pelis182.net/': '<article class="p182-card"><a href="/serie/game-of-thrones"></a><h3>Game of Thrones</h3><span class="p182-card__badge">Serie</span><div class="p182-card__meta"><span>2011</span></div></article>',
    'pelis182.net/serie/game-of-thrones': `<span class="watch-kicker">Serie</span><h1 class="watch-title">Game of Thrones</h1><button class="server-button" data-iframe="https://filemoon.sx/e/p182Ep1">Ep 1 Latino</button><button class="server-button" data-iframe="https://filemoon.sx/e/p182Ep2">Ep 2 Latino</button>`,
    'filemoon.sx/d/p182Ep1': packEval('file:"https://cdn182.example/ep1.mp4";', ['https://cdn182.example/ep1.mp4', 'file']),
    'filemoon.sx/d/p182Ep2': packEval('file:"https://cdn182.example/ep2.mp4";', ['https://cdn182.example/ep2.mp4', 'file']),
  });
  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['pelis182'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Pelis182'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdn182.example/ep1.mp4');
  assert.match(mine[0].title, /Latino · FileMoon/);
  assert.match(mine[0].title, /S01E01/);
});

test('selección estricta: el primario por ID se omite si no está elegido', async () => {
  const master = 'https://cdnvix.example/m/master.m3u8';
  const routes = {
    'vixsrc.to/api/movie/550': () => json({ src: '/embed/170060?token=tok&expires=99' }),
    'vixsrc.to/embed/170060': `{"token":"tok","expires":"99","masterPlaylist":{"url":"${master}"}}`,
  };
  const traceStrict = [];
  const strictStreams = await resolveStreams('movie', 'tmdb:550', {
    providers: ['vixsrc'], strictProviders: ['vixsrc'], fetchImpl: mock(routes).fetchImpl, trace: traceStrict,
  });
  assert.ok(strictStreams.length >= 1 && strictStreams.every((s) => s.name.startsWith('VixSrc')), JSON.stringify(strictStreams));
  assert.ok(
    traceStrict.some((t) => /primario omitido por selección: 4movie/.test(t)),
    `se esperaba la omisión del primario 4movie en la traza: ${JSON.stringify(traceStrict)}`,
  );

  const tracePlain = [];
  await resolveStreams('movie', 'tmdb:550', {
    providers: ['vixsrc'], fetchImpl: mock(routes).fetchImpl, trace: tracePlain,
  });
  assert.ok(!tracePlain.some((t) => /primario omitido/.test(t)), 'sin modo estricto el primario no se omite');
});

test('Vimeus: embed vimeos con guard #playback entrega HLS con cabecera XVS', async () => {
  const credential = 'b'.repeat(64);
  const master = 'https://p4.vimeos.zip/hls2/pg/02/00015/gated1_,n,h,.urlset/master.m3u8?pg=tok&s=1';
  const gateForm = `<form id="playback" action="/embed-gated1.html" method="post">
    <input type="hidden" name="op" value="embed">
    <input type="hidden" name="pg_challenge" value="chal">
    <input type="hidden" name="pg_credential" value="${credential}">
    <input type="hidden" name="pg_context" value="ctx">
  </form>`;
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'vimeus.net/e/movie': (url) => (url.searchParams.get('view_key') ? html(VIMEUS_PAGE([
      { url: 'https://vimeos.net/embed-gated1.html', lang: 'Latino - Ingles', quality: 'Dual 1080p', server: 'vimeos' },
    ])) : html('', 404)),
    'vimeos.net/embed-gated1.html': (url, init) => (init?.method === 'POST'
      ? html(`<script>window.xvsPlayback = XVSPlaybackGuard.create(${JSON.stringify({ credential, url: master })});</script>`)
      : html(gateForm)),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['vimeus'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Vimeus'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, master);
  assert.equal(mine[0].behaviorHints.proxyHeaders.request['X-XVS-Playback'], credential);
  assert.ok(calls.some((c) => c.url.pathname === '/embed-gated1.html' && c.init?.method === 'POST'), 'el guard debe enviar el POST');
});
