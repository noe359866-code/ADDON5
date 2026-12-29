// Descodificadores prorcp de VidSrc (src/vidsrc-decoder.js): vectores con la
// transformación inversa de cada variante conocida. Sin red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptVidSrc } from '../src/vidsrc-decoder.js';

const b64 = (s) => Buffer.from(String(s), 'latin1').toString('base64');
const rev = (s) => String(s).split('').reverse().join('');
const shift = (s, d) => [...String(s)].map((c) => String.fromCharCode(c.charCodeAt(0) + d)).join('');
const xorKey = (s, key) => [...String(s)].map((c, i) => String.fromCharCode(c.charCodeAt(0) ^ key.charCodeAt(i % key.length))).join('');

const URL_PLAIN = 'https://cdn.example/hls42/master.m3u8?tok=abc123';

function shiftedB64Cipher(plain, amt) {
  const b64url = b64(shift(plain, amt)).replace(/\+/g, '-').replace(/\//g, '_');
  return rev(b64url);
}

test('variantes base64url desplazado: laM1dAi3vO (+5), GuxKGDsA2T (+7), LXVUMCoAHJ (+3)', () => {
  assert.equal(decryptVidSrc('laM1dAi3vO', shiftedB64Cipher(URL_PLAIN, 5)), URL_PLAIN);
  assert.equal(decryptVidSrc('GuxKGDsA2T', shiftedB64Cipher(URL_PLAIN, 7)), URL_PLAIN);
  assert.equal(decryptVidSrc('LXVUMCoAHJ', shiftedB64Cipher(URL_PLAIN, 3)), URL_PLAIN);
});

test('IGLImMhWrI: reverso + rot13 de letras + reverso + base64', () => {
  const rotSwap = (s) => String(s).replace(/[a-zA-Z]/g, (c) => (
    String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13))
  ));
  const cipher = rev(rotSwap(rev(b64(URL_PLAIN))));
  assert.equal(decryptVidSrc('IGLImMhWrI', cipher), URL_PLAIN);
});

test('Iry9MQXnLs: hex + XOR con clave + (-3) + base64', () => {
  const K1 = 'pWB9V)[*4I`Jpp?ozyB~dbr9yt!_n4u';
  const xored = xorKey(shift(b64(URL_PLAIN), 3), K1);
  const cipher = [...xored].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  assert.equal(decryptVidSrc('Iry9MQXnLs', cipher), URL_PLAIN);
});

test('detdj7JHiK: recorta 10/16, base64 y XOR con la clave repetida', () => {
  const K3 = '3SAY~#%Y(V%>5d/Yg"$G[Lh1rK4a;7ok';
  const cipher = `0123456789${b64(xorKey(URL_PLAIN, K3))}0123456789abcdef`;
  assert.equal(decryptVidSrc('detdj7JHiK', cipher), URL_PLAIN);
});

test('nZlUnj2VSo: sustitución letra a letra conocida', () => {
  assert.equal(decryptVidSrc('nZlUnj2VSo', 'aAwWzZ'), 'dDzZcC');
});

test('nombre desconocido o entrada mala → null, nunca lanza', () => {
  assert.equal(decryptVidSrc('NoExiste', 'abc'), null);
  assert.equal(decryptVidSrc('laM1dAi3vO', null), null);
  assert.equal(decryptVidSrc('', ''), null);
});
