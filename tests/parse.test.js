// Parsing y validación de IDs de las fuentes permitidas (sin red).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeGnrdPayload, extractPlayerCiphertext, parsePlayerPayload,
  extractInlineCredentials, extractEpisodeCards,
} from '../src/gnulahd.js';
import { parseTarget } from '../src/resolve.js';
import { buildVideoAppUrl, extractVideoAppFrame, extractVideoAppHls } from '../src/videoapp.js';
import { unpackPacker } from '../src/packer.js';

function xorEncode(json) {
  const raw = Buffer.from(json, 'utf8');
  const key = Buffer.from('gN7d', 'utf8');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw[i] ^ key[i & 3];
  return out.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

test('decodeGnrdPayload descifra Base64 url-safe + XOR gN7d', () => {
  const json = JSON.stringify({ langs: [{ label: 'Latino', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/abc' }] }] });
  assert.equal(decodeGnrdPayload(xorEncode(json)), json);
});

test('extractPlayerCiphertext acepta JSON y texto entre comillas', () => {
  assert.equal(extractPlayerCiphertext('{"p":"ABC"}'), 'ABC');
  assert.equal(extractPlayerCiphertext('"XYZ"'), 'XYZ');
  assert.equal(extractPlayerCiphertext('   '), null);
});

test('parsePlayerPayload lee idiomas y servidores', () => {
  const decoded = JSON.stringify({
    langs: [
      { label: 'LAT', flag: '🇲🇽', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/abc' }] },
      { label: 'SUB', servers: [{ title: 'Voe', src: 'https://voe.sx/e/zzz' }] },
    ],
    dl: [{ name: '1fichier', lang: 'CAST', url: 'https://1fichier.com/?x' }],
  });
  const payload = parsePlayerPayload(decoded);
  assert.equal(payload.langs.length, 2);
  assert.equal(payload.langs[0].label, 'Latino');
  assert.equal(payload.langs[0].servers[0].src, 'https://vidara.to/e/abc');
  assert.equal(payload.langs[1].label, 'Subtitulado');
  assert.equal(payload.downloads.length, 1);
  assert.equal(payload.downloads[0].lang, 'Español');
});

test('extractInlineCredentials lee _gnrdPid y _gnrdTok', () => {
  assert.deepEqual(extractInlineCredentials('<script>var _gnrdPid = 525774, _gnrdTok = "abcDEF123";</script>'),
    { pid: '525774', tok: 'abcDEF123' });
});

test('extractEpisodeCards obtiene temporada y episodio', () => {
  const html = '<a class="gnrd-epc" href="/the-crown-6x10/" data-id="9988" data-t="tok1"></a>'
    + '<a class="gnrd-epc" href="/the-crown-6x09/" data-id="9987" data-t="tok2" data-s="6" data-e="9"></a>';
  const cards = extractEpisodeCards(html);
  assert.equal(cards.length, 2);
  assert.deepEqual([cards[0].season, cards[0].episode, cards[0].id], [6, 10, '9988']);
  assert.equal(cards[1].episode, 9);
});

test('parseTarget entiende URLs y alias de GnulaHD', () => {
  assert.deepEqual(parseTarget('movie', 'https%3A%2F%2Fww3.gnulahd.nu%2Fver%2Fpacifico%2F'), {
    site: 'gnulahd', url: 'https://ww3.gnulahd.nu/ver/pacifico/', kind: 'movie', slug: 'pacifico',
  });
  assert.deepEqual(parseTarget('series', 'https://ww3.gnulahd.nu/the-crown-6x10/'), {
    site: 'gnulahd', url: 'https://ww3.gnulahd.nu/the-crown-6x10/', kind: 'series',
    slug: 'the-crown', season: 6, episode: 10,
  });
  assert.deepEqual(parseTarget('series', 'gnulahd:the-crown-2x05'), {
    site: 'gnulahd', kind: 'series', slug: 'the-crown', season: 2, episode: 5,
  });
});

test('parseTarget entiende enlace e IDs conocidos de VideoApp', () => {
  assert.deepEqual(parseTarget('movie', 'https://videoapp.zip/e/movie/550'), {
    site: 'videoapp', url: 'https://videoapp.zip/e/movie/550', kind: 'movie', routeKind: 'movie', tmdbId: '550',
  });
  assert.deepEqual(parseTarget('series', 'videoapp:tv:1399:1:2'), {
    site: 'videoapp', kind: 'series', routeKind: 'tv', tmdbId: '1399', season: 1, episode: 2,
  });
  assert.deepEqual(parseTarget('movie', 'videoapp:550'), { site: 'videoapp', kind: 'movie', tmdbId: '550' });
  assert.equal(buildVideoAppUrl({ tmdbId: '550', kind: 'movie' }), 'https://videoapp.zip/e/movie/550');
  assert.equal(buildVideoAppUrl({ tmdbId: '1399', kind: 'series', routeKind: 'anime', season: 1, episode: 2 }),
    'https://videoapp.zip/e/anime/1399/1/2');
});

test('VideoApp sigue el iframe Vimeos, no confunde imágenes con iframes y encuentra HLS', () => {
  assert.equal(extractVideoAppFrame('<iframe id="frame" src="https://vimeos.net/e/abc?x=1&amp;y=2"></iframe>',
    'https://videoapp.zip/e/movie/550'), 'https://vimeos.net/e/abc?x=1&y=2');
  assert.equal(extractVideoAppFrame('<iframe src="https://evil.example/embed"></iframe>', 'https://videoapp.zip/e/movie/550'), null);
  assert.equal(extractVideoAppFrame('<img src="https://s1.vimeos.net/i/poster.jpg">', 'https://videoapp.zip/e/movie/550'), null);
  assert.equal(extractVideoAppHls('<script>file: "https://cdn.example/media/master.m3u8?sig=ok"</script>'),
    'https://cdn.example/media/master.m3u8?sig=ok');
});

test('unpackPacker desempaqueta código sin eval', () => {
  const source = "eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(36)]=k[c]||c.toString(36)}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('var\\ links\\ =\\ {hls4:\\ \\'https://h/m.m3u8\\'}\\ ;',62,4,'hls4|file|var|links'.split('|'),0,{}))";
  assert.match(unpackPacker(source), /hls4/);
  assert.equal(unpackPacker('sin packer'), null);
});

test('FlixLatam, embed69 e IMDb ya no son fuentes aceptadas', () => {
  assert.equal(parseTarget('movie', 'https://flixlatam.com/pelicula/kill-aCckV8').site, 'unsupported');
  assert.equal(parseTarget('movie', 'https://embed69.org/f/tt1234567').site, 'unsupported');
  assert.equal(parseTarget('movie', 'tt1234567').site, 'unsupported');
  assert.equal(parseTarget('movie', 'flixlatam:kill-aCckV8').site, 'unsupported');
});
