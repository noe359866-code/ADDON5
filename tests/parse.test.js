// Parsing y validación de IDs de las fuentes permitidas (sin red).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decodeGnrdPayload, extractPlayerCiphertext, parsePlayerPayload,
  extractInlineCredentials, extractEpisodeCards,
} from '../src/gnulahd.js';
import { parseTarget, resolveStreams } from '../src/resolve.js';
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
      { label: 'SUB', servers: [{ title: 'Directo', src: 'https://cdn.example/movie.mp4' }] },
    ],
    dl: [{ name: '1fichier', lang: 'CAST', url: 'https://1fichier.com/?x' }],
  });
  const payload = parsePlayerPayload(decoded);
  assert.equal(payload.langs.length, 2);
  assert.equal(payload.langs[0].label, 'Latino');
  assert.equal(payload.langs[0].servers[0].src, 'https://vidara.to/e/abc');
  assert.equal(payload.langs[1].label, 'Subtitulado');
  assert.equal(payload.langs[1].servers[0].src, 'https://cdn.example/movie.mp4');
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

test('VideoApp y Vimeos están retirados y no consultan red', async () => {
  const ids = ['videoapp:550', 'videoapp:tv:1399:1:2', 'videoapp.zip/e/movie/550', 'www.videoapp.zip/e/movie/550',
    'https://videoapp.zip/e/movie/550', 'https://www.videoapp.zip/e/tv/1399/1/2', 'https://vimeos.net/e/abc', 'vimeos:abc'];
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); throw new Error('Proveedor retirado'); };
  for (const id of ids) {
    assert.deepEqual(parseTarget('movie', id), { site: 'unsupported', kind: 'movie' }, id);
    assert.deepEqual(await resolveStreams('movie', id, { fetchImpl }), [], id);
  }
  assert.deepEqual(calls, []);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.idPrefixes.some((prefix) => prefix.includes('videoapp') || prefix.includes('vimeos')), false);
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
});

test('unpackPacker desempaqueta código sin eval', () => {
  const source = "eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(36)]=k[c]||c.toString(36)}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('var\\ links\\ =\\ {hls4:\\ \\'https://h/m.m3u8\\'}\\ ;',62,4,'hls4|file|var|links'.split('|'),0,{}))";
  assert.match(unpackPacker(source), /hls4/);
  assert.equal(unpackPacker('sin packer'), null);
});

test('FlixLatam reconoce sus IDs/URLs pero embed69 sigue sin ser fuente; IMDb se despacha solo a 4movie', () => {
  assert.equal(parseTarget('movie', 'https://flixlatam.com/pelicula/kill-aCckV8').site, 'flixlatam');
  assert.equal(parseTarget('movie', 'https://embed69.org/f/tt1234567').site, 'unsupported');
  assert.deepEqual(parseTarget('movie', 'tt1234567'), { site: '4movie', kind: 'movie', imdbId: 'tt1234567' });
  assert.equal(parseTarget('movie', 'flixlatam:kill-aCckV8').site, 'flixlatam');
});

test('FlyStream y StreamlyFun no se anuncian ni se resuelven como GnulaHD', async () => {
  const ids = [
    'flystream:278', 'streamlyfun:278', 'streamly:1399:1:1', 'flystream.net/movie/278',
    'streamlyfun.nl/?watch=278&type=movie', 'https://flystream.net/movie/278?play=1',
    'https://streamlyfun.nl/?watch=278&type=movie',
  ];
  const fetchImpl = async () => { throw new Error('No se deben consultar fuentes no verificadas'); };
  for (const id of ids) {
    assert.deepEqual(parseTarget('movie', id), { site: 'unsupported', kind: 'movie' });
    assert.deepEqual(await resolveStreams('movie', id, { fetchImpl }), []);
  }
  assert.deepEqual(await resolveStreams('series', 'streamlyfun:tv:1399:1:1', { fetchImpl }), []);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const source of ['flystream', 'streamlyfun', 'streamly']) {
    assert.equal(manifest.idPrefixes.some((prefix) => prefix.includes(source)), false);
  }
  assert.equal(parseTarget('movie', 'https://cinemaos.live.evil.test/player/278').site, 'unsupported');
});
