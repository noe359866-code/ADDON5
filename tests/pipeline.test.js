// Pruebas de extremo a extremo con HTML sintético (sin red).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { resolveStreams } from '../src/resolve.js';

const FLIX_KEY = createHash('sha256').update('CHAL' + 'SALT').digest();
const VIDHIDE_URL = 'https://cdn.minochinos.test/hls/master.m3u8';

function encrypt(plain) {
  const iv = Buffer.alloc(16, 9);
  const c = createCipheriv('aes-256-cbc', FLIX_KEY, iv);
  return Buffer.concat([iv, c.update(plain, 'utf8'), c.final()]).toString('base64');
}

const flix = {
  'https://flixlatam.com/pelicula/kill-aCckV8': `<html><body>
    <div data-embed="&lt;iframe src=&quot;/vidurl/tt1234567/&quot; width=&quot;600&quot;&gt;&lt;/iframe&gt;"></div>
  </body></html>`,
  'https://flixlatam.com/vidurl/tt1234567/': `<html><body><script>
    const LINK_CHALLENGE = "CHAL";
    const LINK_SALT = "SALT";
    let dataLink = [{"video_language":"LAT","sortedEmbeds":[
      {"servername":"minochinos","link":"${encrypt('https://vidhide.com/e/abc')}"},
      {"servername":"voe","link":"${encrypt('https://voe.sx/e/zzz')}"}
    ]}];
  </script></body></html>`,
  'https://vidhide.com/e/abc': `<html><body><script>
    eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(36)]=k[c]||c.toString(36)}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('var\\ links\\ =\\ {hls4:\\ \\'${VIDHIDE_URL}\\'}\\ ;',62,3,'hls4|var|links'.split('|'),0,{}))
  </script></body></html>`,
};

const VIDHIDE_HTML = flix['https://vidhide.com/e/abc'];

test('pipeline flixlatam: ficha → reproductor → embed → hls', async () => {
  const streams = await resolveStreams('movie', 'https://flixlatam.com/pelicula/kill-aCckV8', {
    flixlatamBase: 'https://flixlatam.com',
    fetchImpl: async (url) => {
      const key = String(url).split('?')[0];
      let html = flix[key];
      if (!html && key === 'https://vidhide.com/e/abc') html = VIDHIDE_HTML;
      if (!html) throw new Error('404 ' + url);
      return { ok: true, status: 200, text: async () => html, url: String(url) };
    },
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, VIDHIDE_URL);
  assert.match(streams[0].name, /Latino/);
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.ok(streams[0].behaviorHints.proxyHeaders.request.Referer);
});

test('pipeline flixlatam por IMDb', async () => {
  const streams = await resolveStreams('movie', 'tt1234567', {
    flixlatamBase: 'https://flixlatam.com',
    fetchImpl: async (url) => {
      const key = String(url);
      if (key === 'https://embed69.org/f/tt1234567' || key === 'https://embed69.org/f/tt1234567/') {
        return { ok: true, status: 200, text: async () => flix['https://flixlatam.com/vidurl/tt1234567/'], url };
      }
      if (key === 'https://vidhide.com/e/abc') {
        return { ok: true, status: 200, text: async () => VIDHIDE_HTML, url };
      }
      throw new Error('404 ' + url);
    },
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, VIDHIDE_URL);
});

const mm = {
  'https://demo.moviemaster.lat/movie/foo-2026': `<html><head>
    <script type="application/ld+json">{"sameAs":["https://www.themoviedb.org/movie/1423191"]}</script>
  </head><body>
    <div data-embed="&lt;iframe src=&quot;https://api-encrypted.moviemaster.lat/embed/movie/1423191?lang=LAT&quot; data-pass=&quot;/api/player-pass?ref=x&quot; allowfullscreen&gt;&lt;/iframe&gt;"></div>
  </body></html>`,
  'https://demo.moviemaster.lat/api/player-pass?ref=x': '{"ok":true,"pass":"PASE123"}',
  'https://api-encrypted.moviemaster.lat/embed/movie/1423191?lang=LAT&pass=PASE123':
    '<html><script>window.PM_UI = "UI-XYZ";</script></html>',
  'https://api-encrypted.moviemaster.lat/servers?tmdb=1423191&type=movie&pass=PASE123&ui=UI-XYZ':
    '{"servers":[{"id":"srv1","lang":"LAT","site":"auto"},{"id":"srv2","lang":"ESP"}]}',
  'https://api-encrypted.moviemaster.lat/video?tmdb=1423191&type=movie&noiframe=1&embed=srv1&r=1&ui=UI-XYZ&pass=PASE123':
    '{"url":"https://cdn.mm.test/movie/master.m3u8","type":"hls"}',
  'https://api-encrypted.moviemaster.lat/video?tmdb=1423191&type=movie&noiframe=1&embed=srv2&r=1&ui=UI-XYZ&pass=PASE123':
    '{"url":"https://cdn.mm.test/movie/master-esp.m3u8","type":"hls"}',
};

function mmFetch(url) {
  const u = new URL(String(url));
  const path = u.pathname;
  const embed = u.searchParams.get('embed') || '';
  for (const k of Object.keys(mm)) {
    const ku = new URL(k);
    if (ku.pathname !== path) continue;
    if (embed && ku.searchParams.get('embed') && ku.searchParams.get('embed') !== embed) continue;
    return { ok: true, status: 200, text: async () => mm[k], url: String(url) };
  }
  throw new Error('404 ' + url);
}

test('pipeline moviemaster: ficha → pass → ui → servidores → vídeo', async () => {
  const streams = await resolveStreams('movie', 'https://demo.moviemaster.lat/movie/foo-2026', {
    moviemasterBase: 'https://demo.moviemaster.lat',
    fetchImpl: async (url) => mmFetch(url),
  });
  assert.equal(streams.length, 2);
  assert.ok(streams.every((s) => /m3u8/.test(s.url)));
  assert.deepEqual(streams.map((s) => s.name).sort(), [
    'MovieMaster · Español · Opción 1', 'MovieMaster · Latino · Opción 1',
  ]);
});
