// Tests de la familia embed69 (EntrePeliculas, MegaDede y helpers compartidos
// con FlixLatam/PelisPedia). Fixtures locales: acreditan parseo, tolerancia a
// espejos y el transporte con reto Anubis, no la disponibilidad de los sitios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createCipheriv } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';
import {
  embed69Language,
  embed69LooksMedia,
  embed69PageCandidates,
  embed69RefererOf,
  embed69BaseOf,
  balanceEmbed69Tasks,
  isEmbed69Download,
  parseEmbed69PageUrl,
  vidurlHosts,
  collectEmbed69PlainEmbeds,
  resolveEmbed69Page,
} from '../src/embed69.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
}

const MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|mov|mkv|webm)$/i;
function mediaFixture(pathname) {
  if (/\.m3u8$/i.test(pathname)) {
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n', {
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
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
    const key = `${url.host}${url.pathname}`;
    const route = routes[key];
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

const CINEMETA_FIGHT = () => json({ meta: { name: 'Fight Club', moviedb_id: '550', releaseInfo: '1999' } });

/* ------------------------------- idioma ---------------------------------- */

test('embed69Language: acepta las etiquetas reales y descarta subtitulado/otros idiomas', () => {
  for (const value of ['LAT', 'Latino', 'LATAM', 'lat', 'Dual Audio', 'MEX']) {
    assert.equal(embed69Language(value), 'Latino', value);
  }
  for (const value of ['ESP', 'CAST', 'SPA', 'Castellano', 'Español', 'Spanish', 'es']) {
    assert.equal(embed69Language(value), 'Castellano', value);
  }
  for (const value of ['SUB', 'Subtitulado', 'VOSE', 'Inglés', 'English', 'Japonés', 'Português', '', null]) {
    assert.equal(embed69Language(value), null, String(value));
  }
});

test('isEmbed69Download: el reproductor /d/ de un host de vídeo no es descarga', () => {
  assert.equal(isEmbed69Download('https://filemoon.sx/d/abc123', 'FileMoon'), false);
  assert.equal(isEmbed69Download('https://streamwish.to/d/abc123', 'StreamWish'), false);
  assert.equal(isEmbed69Download('https://www.mediafire.com/file/x/peli.mp4', 'Servidor'), true);
  assert.equal(isEmbed69Download('https://mega.nz/file/x', 'Mega'), true);
  assert.equal(isEmbed69Download('https://cdn.example/peli.mp4', 'Descarga directa'), true);
  assert.equal(isEmbed69Download('https://cdn.example/download/peli.mp4', 'Servidor'), true);
});

test('embed69LooksMedia: MKV y HLS sin extensión pasan; la página embed no', () => {
  assert.equal(embed69LooksMedia('https://cdn.example/peli.mkv'), true);
  assert.equal(embed69LooksMedia('https://cdn.example/peli.mp4'), true);
  assert.equal(embed69LooksMedia('https://cdn.example/live/master.m3u8?token=1'), true);
  assert.equal(embed69LooksMedia('https://cdn.example/live?format=hls&token=1'), true);
  assert.equal(embed69LooksMedia('https://cdn.example/hls/index'), true);
  assert.equal(embed69LooksMedia('https://filemoon.sx/e/abc'), false);
  assert.equal(embed69LooksMedia(''), false);
});

test('balanceEmbed69Tasks: reparte Latino/Castellano en vez de cortar por orden', () => {
  const tasks = [
    ...Array.from({ length: 10 }, (_, i) => ({ lang: 'Latino', url: `https://l/${i}`, server: 'S' })),
    { lang: 'Castellano', url: 'https://c/0', server: 'S' },
  ];
  const picked = balanceEmbed69Tasks(tasks);
  assert.ok(picked.length <= 8, String(picked.length));
  assert.ok(picked.some((t) => t.lang === 'Castellano'), 'el castellano entra en el primer turno');
  assert.ok(picked.filter((t) => t.lang === 'Latino').length >= 3);
  assert.equal(picked[0].lang, 'Latino');
});

/* ------------------------------ candidatos -------------------------------- */

test('vidurlHosts: opción, env, base y fábrica, sin duplicados ni basura', () => {
  const hosts = vidurlHosts({ entreBase: 'https://a.example/', entreBaseHosts: 'https://b.example, no-es-url' }, 'entreBase', 'ENTREPELICULAS_BASE', 'https://c.example');
  assert.deepEqual(hosts, ['https://b.example', 'https://a.example', 'https://c.example']);
});

test('embed69PageCandidates: espejos con /vidurl/ y Embed69 /f/ como último recurso', () => {
  const movie = embed69PageCandidates('tt0137523', 'movie', undefined, undefined, { megadedeBase: 'https://megadede.mobi' }, {
    optName: 'megadedeBase', envName: 'MEGADEDE_BASE', fallback: 'https://megadede.mobi',
  });
  assert.deepEqual(movie, ['https://megadede.mobi/vidurl/tt0137523/', 'https://embed69.org/f/tt0137523/']);

  const series = embed69PageCandidates('tt0944947', 'series', 1, 2, {}, {
    optName: 'entreBase', envName: 'ENTREPELICULAS_BASE', fallback: 'https://entrepeliculasyseries.nz',
  });
  assert.equal(series[0], 'https://entrepeliculasyseries.nz/vidurl/tt0944947-1x02/');
  assert.ok(series.includes('https://entrepeliculasyseries.nz/vidurl/tt0944947-1x2/'));
  assert.ok(series.includes('https://embed69.org/f/tt0944947-1x02/'));
  assert.deepEqual(embed69PageCandidates('tt0137523', 'movie', undefined, undefined, {}, {
    optName: 'x', envName: 'Y_BASE', fallback: 'ftp://nope',
  }), ['https://embed69.org/f/tt0137523/']);
});

test('parseEmbed69PageUrl: /vidurl/ y /f/ con o sin episodio', () => {
  assert.deepEqual(parseEmbed69PageUrl('https://megadede.mobi/vidurl/tt0944947-3x07/'), {
    url: 'https://megadede.mobi/vidurl/tt0944947-3x07/', imdbId: 'tt0944947', season: 3, episode: 7,
  });
  assert.deepEqual(parseEmbed69PageUrl('https://embed69.org/f/tt0137523/'), {
    url: 'https://embed69.org/f/tt0137523/', imdbId: 'tt0137523', season: undefined, episode: undefined,
  });
  assert.equal(parseEmbed69PageUrl('https://megadede.mobi/pelicula/otra-cosa'), null);
});

test('embed69RefererOf: origen de la página, con EMBED69_REFERER como override', () => {
  assert.equal(embed69RefererOf({}, 'https://megadede.mobi/vidurl/tt1/'), 'https://megadede.mobi/');
  assert.equal(embed69RefererOf({ embed69Referer: 'https://sitio.example/' }, 'https://megadede.mobi/x'), 'https://sitio.example/');
  assert.equal(embed69RefererOf({}, 'no-es-url'), '');
  assert.equal(embed69BaseOf({}), 'https://embed69.org');
  assert.equal(embed69BaseOf({ embed69Base: 'https://espejo.example/' }), 'https://espejo.example');
});

/* ------------------------- espejos y transporte --------------------------- */

test('EntrePeliculas: si el dominio base cae, prueba el espejo configurado', async () => {
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'entre.espejo/vidurl/tt0137523/': embed69Page([
      { video_language: 'LAT', sortedEmbeds: [{ link: embed69Token('https://hlswish.com/e/mirror'), servername: 'StreamWish' }] },
    ]),
    'hlswish.com/e/mirror': packEval('file:"https://cdn.espejo/peli.mp4";', ['https://cdn.espejo/peli.mp4', 'file']),
    'cdn.espejo/peli.mp4': () => mediaFixture('peli.mp4'),
  });
  const streams = await resolveStreams('movie', 'tt0137523', {
    providers: ['entrepeliculas'], fetchImpl, entreBaseHosts: 'https://entre.espejo',
  });
  const mine = streams.filter((s) => s.name.startsWith('EntrePeliculas'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.ok(calls.some((c) => c.url.host === 'entre.espejo'), 'usa el espejo');
});

test('EntrePeliculas: reto Anubis resuelto (cookie + pass-challenge) en vez de devolver []', async () => {
  const challenge = { id: 'ch-1', randomData: 'rd-abc', difficulty: 1 };
  let pageHits = 0;
  const { calls, fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'entrepeliculasyseries.nz/vidurl/tt0137523/': () => {
      pageHits += 1;
      if (pageHits === 1) {
        return html(
          `<html><script id="anubis_challenge">${JSON.stringify({ challenge })}</script>Comprobando…</html>`,
          503,
          { 'set-cookie': 'anubis=abc; Path=/; HttpOnly' },
        );
      }
      return html(embed69Page([
        { video_language: 'LAT', sortedEmbeds: [{ link: embed69Token('https://hlswish.com/e/anubis'), servername: 'StreamWish' }] },
      ]));
    },
    'entrepeliculasyseries.nz/.within.website/x/cmd/anubis/api/pass-challenge': () => new Response(null, {
      status: 302, headers: { location: '/vidurl/tt0137523/', 'set-cookie': 'anubis=ok; Path=/' },
    }),
    'hlswish.com/e/anubis': packEval('file:"https://cdn.anubis/peli.mp4";', ['https://cdn.anubis/peli.mp4', 'file']),
    'cdn.anubis/peli.mp4': () => mediaFixture('peli.mp4'),
  });

  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['entrepeliculas'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('EntrePeliculas'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.equal(mine[0].url, 'https://cdn.anubis/peli.mp4');
  const passCall = calls.find((c) => c.url.pathname.includes('pass-challenge'));
  assert.ok(passCall, 'se llama al endpoint del reto');
  assert.match(passCall.url.searchParams.get('response') || '', /^[0-9a-f]{64}$/);
});

test('MegaDede: /d/ de un host de vídeo no se descarta como descarga', async () => {
  const { fetchImpl } = mock({
    'v3-cinemeta.strem.io/meta/movie/tt0137523.json': CINEMETA_FIGHT,
    'megadede.mobi/vidurl/tt0137523/': embed69Page([
      { video_language: 'CAST', sortedEmbeds: [{ link: embed69Token('https://filemoon.sx/d/abc'), servername: 'FileMoon' }] },
    ]),
    'filemoon.sx/d/abc': packEval('file:"https://cdn.md/peli.mp4";', ['https://cdn.md/peli.mp4', 'file']),
    'cdn.md/peli.mp4': () => mediaFixture('peli.mp4'),
  });
  const streams = await resolveStreams('movie', 'tt0137523', { providers: ['megadede'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('MegaDede'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.match(mine[0].name, /Castellano/);
});

test('MegaDede: URL de reproductor pegada a mano no pasa por búsqueda', async () => {
  const { calls, fetchImpl } = mock({
    'megadede.mobi/vidurl/tt0137523/': embed69Page([
      { video_language: 'LAT', sortedEmbeds: [{ link: embed69Token('https://hlswish.com/e/direct'), servername: 'StreamWish' }] },
    ]),
    'hlswish.com/e/direct': packEval('file:"https://cdn.direct/peli.mp4";', ['https://cdn.direct/peli.mp4', 'file']),
    'cdn.direct/peli.mp4': () => mediaFixture('peli.mp4'),
  });
  const streams = await resolveStreams('movie', 'https://megadede.mobi/vidurl/tt0137523/', {
    providers: ['megadede'], fetchImpl,
  });
  const mine = streams.filter((s) => s.name.startsWith('MegaDede'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.ok(!calls.some((c) => c.url.host.startsWith('v3-cinemeta')), 'no consulta metadatos');
});

/* --------------------- formato plano <li data-url> (dic-2026)-------------- */

const PLAIN_MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhigh.m3u8\n';

test('collectEmbed69PlainEmbeds: data-lang 0=Latino, 2=subtitulado fuera, descarga fuera, sin duplicados', () => {
  const html = `<ul>
    <li data-url="https://vidhide.com/e/a1" data-lang="0"><span>VidHide</span></li>
    <li data-url="https://streamwish.to/e/b2" data-lang="0"><span>StreamWish</span></li>
    <li data-url="https://vidhide.com/e/sub" data-lang="2"><span>VidHide</span></li>
    <li data-url="https://vidhide.com/e/dl" data-lang="0" data-download="1"><span>VidHide</span></li>
    <li data-url="https://vidhide.com/e/a1" data-lang="0"><span>VidHide</span></li>
    <li data-url="https://voe.sx/e/c3"><span>Castellano</span></li>
  </ul>`;
  const embeds = collectEmbed69PlainEmbeds(html, 'https://embed69.org/f/tt1');
  assert.deepEqual(embeds.map((e) => [e.url, e.lang]), [
    ['https://vidhide.com/e/a1', 'Latino'],
    ['https://streamwish.to/e/b2', 'Latino'],
    ['https://voe.sx/e/c3', 'Castellano'],
  ]);
  assert.deepEqual(collectEmbed69PlainEmbeds('<p>sin lista</p>'), []);
});

test('embed69RefererOf: embed69.org pide referer de su socio sololatino.net', () => {
  assert.equal(embed69RefererOf({}, 'https://embed69.org/f/tt0137523/'), 'https://sololatino.net/');
  assert.equal(embed69RefererOf({}, 'https://pelispedia.mov/vidurl/tt1/'), 'https://pelispedia.mov/');
  assert.equal(
    embed69RefererOf({ embed69Referer: 'https://sitio.example/' }, 'https://embed69.org/f/tt1'),
    'https://sitio.example/',
  );
});

test('resolveEmbed69Page: página /f/ en formato plano entrega el directo', async () => {
  const master = 'https://cdnvh.example/vh/master.m3u8';
  const pageHtml = `<html><body><ul>
    <li data-url="https://vidhide.com/e/vhplain" data-lang="0"><span>VidHide</span></li>
    <li data-url="https://vidhide.com/e/subbed" data-lang="2"><span>VidHide</span></li>
  </ul></body></html>`;
  const { fetchImpl } = mock({
    'embed69.org/f/tt0137523': pageHtml,
    'vidhide.com/e/vhplain': packEval(`file:"${master}";`, [master, 'file']),
    'cdnvh.example/vh/master.m3u8': PLAIN_MASTER,
  });
  const streams = await resolveEmbed69Page('https://embed69.org/f/tt0137523', 'Embed69', 'movie', null, null, { fetchImpl });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdnvh.example/vh/high.m3u8');
  assert.match(streams[0].title, /Latino/);
});
