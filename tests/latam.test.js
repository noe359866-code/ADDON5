// Tests de los proveedores latinos y embeds nuevos (Cuevana3K, HomeCine,
// Cuevana3, VidSrc, 2Embed, Unlimplay) y de sus piezas compartidas
// (titleinfo, parsePrefixedId). Todas las respuestas son fixtures locales:
// certifican parseo y cableado, no la disponibilidad real de los sitios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams, EXTRA_PROVIDERS } from '../src/resolve.js';
import { parsePrefixedId } from '../src/genericids.js';
import { getTitleInfo, getTitleInfoByTmdb } from '../src/titleinfo.js';
import { resolveTwoEmbed } from '../src/twoembed.js';
import { resolveUnlimplay } from '../src/unlimplay.js';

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
    parsePrefixedId('cuevana3k:tt0137523:1:2', 'series', 'cuevana3k'),
    { imdbId: 'tt0137523', kind: 'series', season: 1, episode: 2, prefixed: true },
  );
  assert.equal(parsePrefixedId('vidsrc:550', 'movie', 'vidsrc').tmdbId, '550');
  assert.equal(parsePrefixedId('tmdb:550', 'movie', 'vidsrc').tmdbId, '550');
  assert.equal(parsePrefixedId('tt0137523', 'movie', 'homecine').imdbId, 'tt0137523');
  assert.equal(parsePrefixedId('el-club-de-la-pelea', 'movie', 'cuevana'), null);
  assert.equal(parsePrefixedId('cuevana:el-club-de-la-pelea', 'movie', 'cuevana').slug, 'el-club-de-la-pelea');
  assert.equal(parsePrefixedId('https://cuevana3k.pro/pelicula/x', 'movie', 'cuevana3k'), null);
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

test('EXTRA_PROVIDERS registra los latinos, VidSrc y 2Embed (Unlimplay retirado)', () => {
  for (const name of ['cuevana3k', 'homecine', 'cuevana', 'vidsrc', '2embed']) {
    assert.equal(typeof EXTRA_PROVIDERS[name], 'function', name);
  }
  // Unlimplay solo entregaba el embed como enlace externo: prohibido.
  assert.equal(EXTRA_PROVIDERS.unlimplay, undefined);
});

/* -------------------------------- Cuevana3K ------------------------------- */

test('Cuevana3K: token Hyper → FileMoon HLS, ?v= sin directo no se entrega y Castellano MP4', async () => {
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

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cuevana3k'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana3K'));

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

test('Cuevana3K serie: resuelve la página del episodio S01E01', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/series/tt0944947.json': CINEMETA_GOT,
    'cuevana3k.pro/explorar': `<a class="movie-item" href="https://cuevana3k.pro/serie/game-of-thrones"><div class="item-detail"><p>Game of Thrones</p></div><span class="year">2011</span></a>`,
    'cuevana3k.pro/serie/game-of-thrones/episodio-1x1': `
      <ul class="tabs-video"><li class="tab-video-item"><span class="tab-item-name">Latino</span><ul>
      <li data-server="https://filemoon.sx/e/fmEp1">FileMoon</li></ul></li></ul>`,
    'filemoon.sx/d/fmEp1': packEval('file:"https://cdnfm.example/ep1.mp4";', ['https://cdnfm.example/ep1.mp4', 'file']),
  });

  const streams = await resolveStreams('series', 'tt0944947:1:1', { providers: ['cuevana3k'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana3K'));
  assert.equal(mine.length, 1, JSON.stringify(mine));
  assert.equal(mine[0].url, 'https://cdnfm.example/ep1.mp4');
  assert.match(mine[0].title, /S01E01/);
});

/* --------------------------------- HomeCine ------------------------------- */

test('HomeCine: oldtitle → pestañas Latino/Castellano con Fastream y FileMoon', async () => {
  const master = 'https://s40.fastream.to/hls9/hc1/master.m3u8?tok=7';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'www3.homecine.to/': '<a oldtitle="Fight Club" href="https://www3.homecine.to/pelicula/fight-club-1999">Fight Club</a>',
    'www3.homecine.to/pelicula/fight-club-1999': `
      <div class="player_nav"><div class="les-content">
        <a href="#tab1">HD 1080p - Latino</a><a href="#tab2">HD 720p - Castellano</a>
      </div></div>
      <div id="tab1"><div class="movieplay"><iframe src="https://s40.fastream.to/e/hc1"></iframe></div></div>
      <div id="tab2"><div class="movieplay"><iframe src="//filemoon.sx/e/fm9"></iframe></div></div>`,
    's40.fastream.to/embed-hc1': packEval(`file:"${master}";`, [master, 'file']),
    's40.fastream.to/hls9/hc1/master.m3u8': MASTER,
    'filemoon.sx/d/fm9': packEval('file:"https://cdnfm.example/hc9.mp4";', ['https://cdnfm.example/hc9.mp4', 'file']),
  });

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['homecine'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('HomeCine'));

  const hls = mine.find((s) => s.url === 'https://s40.fastream.to/hls9/hc1/high.m3u8');
  assert.ok(hls, JSON.stringify(mine));
  assert.equal(hls.name, 'HomeCine · 1080p · HLS');
  assert.match(hls.title, /Latino · Fastream/);

  const mp4 = mine.find((s) => s.url === 'https://cdnfm.example/hc9.mp4');
  assert.ok(mp4, JSON.stringify(mine));
  assert.match(mp4.title, /Castellano · FileMoon/);
});

/* --------------------------------- Cuevana -------------------------------- */

test('Cuevana3: goto_ddh decodificado a FileMoon y VOE legacy directo', async () => {
  const master = 'https://cdnfm.example/cue1/master.m3u8';
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'www3.cuevana3.is/search/Fight%20Club/': '<a href="https://www3.cuevana3.is/pelicula/fight-club"><h2 class="Title">Fight Club (1999)</h2></a>',
    'www3.cuevana3.is/pelicula/fight-club': `
      <div class="open_submenu"><div class="sub-tab-lang"><span>Idioma Latino</span>
        <li class="clili" data-tr="https://www3.cuevana3.is/ir/goto_ddh.php?h=abc123">Servidor 1</li>
        <li class="clili" data-tr="https://voeunited.com/e/voeC1">VOE</li>
      </div></div>`,
    'www3.cuevana3.is/ir/goto_ddh.php': "var url = 'https://filemoon.sx/e/fmCue1';",
    'filemoon.sx/d/fmCue1': packEval(`file:"${master}";`, [master, 'file']),
    'cdnfm.example/cue1/master.m3u8': MASTER,
    'voeunited.com/e/voeC1': '<script>var o = {"hls":"https://cdn.voe.example/cue1.m3u8"};</script>',
  });

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['cuevana'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('Cuevana3'));

  const fm = mine.find((s) => s.url === 'https://cdnfm.example/cue1/high.m3u8');
  assert.ok(fm, JSON.stringify(mine));
  assert.match(fm.title, /Latino · FileMoon/);

  const voe = mine.find((s) => s.url === 'https://cdn.voe.example/cue1.m3u8');
  assert.ok(voe, JSON.stringify(mine));
  assert.match(voe.title, /Latino · VOE/);
});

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

/* -------------------------------- filmmakers ------------------------------ */

test('2Embed: sin m3u8 en el HTML no entrega el embed (prohibido)', async () => {
  const { fetchImpl } = mock({
    '2embed.cc/embed/tt0137523': '<html><body><div id="player"></div></body></html>',
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['2embed'], fetchImpl, validateMs: 0 });
  assert.equal(streams.filter((s) => s.name.startsWith('2Embed')).length, 0, JSON.stringify(streams));
});

test('2Embed: con m3u8 en el HTML lo sirve directo', async () => {
  const { fetchImpl } = mock({
    '2embed.cc/embedtv/tt0944947/1/2': '<script>var s = "https://cdn2e.example/h/master.m3u8?x=1";</script>',
  });
  const streams = await resolveTwoEmbed('series', 'tt0944947:1:2', { fetchImpl });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn2e.example/h/master.m3u8?x=1');
  assert.match(streams[0].title, /S01E02/);
});

test('2Embed sin IMDb (numérico pelado) no resuelve', async () => {
  const streams = await resolveTwoEmbed('movie', 'tmdb:550', { fetchImpl: async () => { throw new Error('red'); } });
  assert.deepEqual(streams, []);
});

test('Unlimplay: embed externo por IMDb sin tocar la red', async () => {
  const noNet = async () => { throw new Error('sin red'); };
  const movie = await resolveUnlimplay('movie', 'tt0137523', { fetchImpl: noNet });
  assert.equal(movie[0].externalUrl, 'https://unlimplay.com/f/embed/movie/tt0137523');

  const series = await resolveUnlimplay('series', 'unlimplay:tt0944947:2:3', { fetchImpl: noNet });
  assert.equal(series[0].externalUrl, 'https://unlimplay.com/f/embed/tv/tt0944947/2/3');
  assert.match(series[0].title, /S02E03/);
});
