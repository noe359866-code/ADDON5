// Pruebas de parsing y de criptografía (sin red).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractDataLink, deriveAesKey, parsePlayerPage, findPlayerUrls,
} from '../src/flixlatam.js';
import { parseTarget } from '../src/resolve.js';
import { buildVideoAppUrl, extractVideoAppFrame, extractVideoAppHls } from '../src/videoapp.js';
import { unpackPacker } from '../src/packer.js';
import { aesDecryptCbc, sha256Bytes, solvePow, decodeDottedLink } from '../src/crypto.js';
import {
  decodeGnrdPayload, extractPlayerCiphertext, parsePlayerPayload,
  extractInlineCredentials, extractEpisodeCards,
} from '../src/gnulahd.js';
import { createCipheriv, createHash } from 'node:crypto';

const CHALLENGE = 'RE9NQUlORV9DSEFMTEVOR0U=';
const SALT = 'c2FsdC1xdWljaw==';
const AES_KEY = createHash('sha256').update(CHALLENGE + SALT).digest();
const PLAIN_URL = 'https://cdn.minochinos.test/hls/abc/index.m3u8';

function encryptLink(plain) {
  const iv = Buffer.alloc(16, 5);
  const cipher = createCipheriv('aes-256-cbc', AES_KEY, iv);
  return Buffer.concat([iv, cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

const PLAYER_HTML = `
<html><head><title>Reproducir</title></head><body>
<script>
const LINK_CHALLENGE = "${CHALLENGE}";
const LINK_SALT = "${SALT}";
let dataLink = [{"video_language":"LAT","sortedEmbeds":[{"servername":"minochinos","link":"${encryptLink(PLAIN_URL)}"}]}];
</script>
</body></html>`;

test('extractDataLink lee la lista de embebidos', () => {
  const dataLink = extractDataLink(PLAYER_HTML);
  assert.ok(Array.isArray(dataLink));
  assert.equal(dataLink[0].video_language, 'LAT');
  assert.equal(dataLink[0].sortedEmbeds[0].servername, 'minochinos');
});

test('deriveAesKey usa LINK_CHALLENGE + LINK_SALT', () => {
  const key = deriveAesKey(PLAYER_HTML);
  assert.ok(Buffer.isBuffer(key));
  assert.equal(key.length, 32);
});

test('parsePlayerPage descifra el enlace del host', () => {
  const embeds = parsePlayerPage(PLAYER_HTML);
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].server, 'minochinos');
  assert.equal(embeds[0].lang, 'LAT');
  assert.equal(embeds[0].url, PLAIN_URL);
});

test('findPlayerUrls detecta el reproductor prioritario', () => {
  const html = `
    <div data-embed="&lt;iframe src=&quot;/vidurl/tt1234567/&quot; width=&quot;600&quot;&gt;&lt;/iframe&gt;"></div>
    <iframe src="https://embed69.org/f/tt1234567/"></iframe>
    <iframe src="https://waaw.to/e/abc"></iframe>`;
  const urls = findPlayerUrls(html);
  assert.equal(urls[0], '/vidurl/tt1234567/');
  assert.ok(urls.includes('https://embed69.org/f/tt1234567/'));
});

test('solvePow encuentra la clave de la prueba de trabajo', () => {
  const challenge = 'abc';
  const salt = 'sal';
  const key = solvePow(challenge, 4, salt, 5000);
  assert.ok(key);
  assert.equal(key.length, 32);
  assert.deepEqual(key, solvePow(challenge, 4, salt, 5000));
  assert.equal(solvePow(challenge, 8, salt, 20), null);
});

test('decodeDottedLink decodifica el formato antiguo', () => {
  const inner = Buffer.from(JSON.stringify({ link: 'https://ejemplo.com/hls.m3u8' })).toString('base64');
  const dotted = 'aaa.' + inner.replace(/\+/g, '-').replace(/\//g, '_') + '.bbb';
  assert.equal(decodeDottedLink(dotted), 'https://ejemplo.com/hls.m3u8');
});

test('unpackPacker desempaqueta sin eval', () => {
  const dict = ['hls4', 'file', 'var', 'links'];
  const payload = "eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(36)]=k[c]||c.toString(36)}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('var\\ links\\ =\\ {hls4:\\ \\'https://h/m.m3u8\\'}\\ ;',62,4,'hls4|file|var|links'.split('|'),0,{}))";
  const out = unpackPacker(payload);
  assert.ok(out);
  assert.match(out, /hls4/);
});

test('decodeGnrdPayload descifra Base64 url-safe + XOR gN7d', () => {
  const json = JSON.stringify({ langs: [{ label: 'Latino', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/abc' }] }] });
  const raw = Buffer.from(json, 'utf8');
  const key = Buffer.from('gN7d', 'utf8');
  const xored = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i += 1) xored[i] = raw[i] ^ key[i & 3];
  const b64 = xored.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const decoded = decodeGnrdPayload(b64);
  assert.equal(decoded, json);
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
  const html = `<script>var _gnrdPid = 525774, _gnrdTok = "abcDEF123";</script>`;
  assert.deepEqual(extractInlineCredentials(html), { pid: '525774', tok: 'abcDEF123' });
});

test('extractEpisodeCards lee las tarjetas de episodio', () => {
  const html = `<a class="gnrd-epc" href="/the-crown-6x10/" data-id="9988" data-t="tok1"><span class="gnrd-epc-n">6x10</span></a>`
    + `<a class="gnrd-epc" href="/the-crown-6x09/" data-id="9987" data-t="tok2" data-s="6" data-e="9"></a>`;
  const cards = extractEpisodeCards(html);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].season, 6);
  assert.equal(cards[0].episode, 10);
  assert.equal(cards[0].id, '9988');
  assert.equal(cards[1].episode, 9);
});

test('parseTarget normaliza urls codificadas', () => {
  const url = 'https%3A%2F%2Fflixlatam.com%2Fpelicula%2Fkill-aCckV8';
  const t = parseTarget('movie', url);
  assert.equal(t.site, 'flixlatam');
  assert.equal(t.slug, 'kill-aCckV8');
  assert.equal(t.kind, 'movie');
});

test('parseTarget entiende tt de episodio', () => {
  const t = parseTarget('series', 'tt0944947:3:1');
  assert.equal(t.site, 'imdb');
  assert.equal(t.imdb, 'tt0944947');
  assert.equal(t.season, 3);
  assert.equal(t.episode, 1);
});

test('parseTarget entiende flixlatam:slug', () => {
  assert.deepEqual(parseTarget('movie', 'flixlatam:kill-aCckV8'), {
    site: 'flixlatam', kind: 'movie', slug: 'kill-aCckV8',
  });
  assert.deepEqual(parseTarget('series', 'flixlatam:got:1:2'), {
    site: 'flixlatam', kind: 'series', slug: 'got', season: 1, episode: 2,
  });
});

test('parseTarget entiende enlaces y IDs de VideoApp sin consultar catálogos', () => {
  const direct = parseTarget('movie', 'https://videoapp.zip/e/movie/550');
  assert.deepEqual(direct, {
    site: 'videoapp', url: 'https://videoapp.zip/e/movie/550', kind: 'movie',
    routeKind: 'movie', tmdbId: '550',
  });
  assert.deepEqual(parseTarget('series', 'videoapp:tv:1399:1:2'), {
    site: 'videoapp', kind: 'series', routeKind: 'tv', tmdbId: '1399', season: 1, episode: 2,
  });
  assert.deepEqual(parseTarget('movie', 'videoapp:550'), {
    site: 'videoapp', kind: 'movie', tmdbId: '550',
  });
  assert.equal(buildVideoAppUrl({ tmdbId: '550', kind: 'movie' }), 'https://videoapp.zip/e/movie/550');
  assert.equal(buildVideoAppUrl({ tmdbId: '1399', kind: 'series', routeKind: 'anime', season: 1, episode: 2 }),
    'https://videoapp.zip/e/anime/1399/1/2');
});

test('VideoApp sigue iframe Vimeos y extrae HLS', () => {
  const frame = extractVideoAppFrame('<iframe id="frame" src="https://vimeos.net/e/abc?x=1&amp;y=2"></iframe>',
    'https://videoapp.zip/e/movie/550');
  assert.equal(frame, 'https://vimeos.net/e/abc?x=1&y=2');
  assert.equal(extractVideoAppFrame('<iframe src="https://evil.example/embed"></iframe>', 'https://videoapp.zip/e/movie/550'), null);
  assert.equal(extractVideoAppFrame('<img src="https://s1.vimeos.net/i/poster.jpg">', 'https://videoapp.zip/e/movie/550'), null);
  assert.equal(extractVideoAppHls('<script>file: "https://cdn.example/media/master.m3u8?sig=ok"</script>'),
    'https://cdn.example/media/master.m3u8?sig=ok');
});

test('parseTarget entiende gnulahd', () => {
  const url = parseTarget('movie', 'https://ww3.gnulahd.nu/ver/pacifico/');
  assert.equal(url.site, 'gnulahd');
  assert.equal(url.slug, 'pacifico');
  const ep = parseTarget('series', 'https://ww3.gnulahd.nu/the-crown-6x10/');
  assert.equal(ep.site, 'gnulahd');
  assert.equal(ep.slug, 'the-crown');
  assert.equal(ep.season, 6);
  assert.equal(ep.episode, 10);
  assert.deepEqual(parseTarget('movie', 'gnulahd:pacifico'), {
    site: 'gnulahd', kind: 'movie', slug: 'pacifico',
  });
  assert.deepEqual(parseTarget('series', 'gnulahd:the-crown-2x05'), {
    site: 'gnulahd', kind: 'series', slug: 'the-crown', season: 2, episode: 5,
  });
});

test('sha256 de la clave coincide con el hex esperado', () => {
  const key = sha256Bytes('abc' + 'sal');
  assert.equal(key.toString('hex'), createHash('sha256').update('abcsal').digest('hex'));
});

test('aesDecryptCbc descifra un payload válido', () => {
  const key = Buffer.alloc(32, 7);
  const iv = Buffer.alloc(16, 3);
  const c = createCipheriv('aes-256-cbc', key, iv);
  const payload = Buffer.concat([iv, c.update('hola-mundo', 'utf8'), c.final()]).toString('base64');
  assert.equal(aesDecryptCbc(payload, key), 'hola-mundo');
});
