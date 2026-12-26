import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeTrace } from '../scripts/trace-sanitize.mjs';

test('las trazas no publican query, credenciales ni valores sensibles', () => {
  const input = [
    'https://user:pass@cdn.example/video.m3u8?token=SECRETA&signature=SIG',
    '/relative/video.m3u8?token=SECRETA&foo=bar',
    '%7B%22tmdbToken%22%3A%22SECRETA%22%7D',
    'token=SECRETA signature="SIG" authorization: Bearer ABC cookie=XYZ',
    'https://cdn.example/token/SECRETA/video.m3u8',
    'ruta%3Ftoken%3DSECRETA',
  ].join('\n');
  const output = sanitizeTrace(input);
  assert.doesNotMatch(output, /SECRETA|SIG|ABC|XYZ|user:pass/);
  assert.doesNotMatch(output, /\?|%3F/i);
  assert.match(output, /https:\/\/cdn\.example\/video\.m3u8/);
  assert.match(output, /\[config redactada\]/);
});

test('la sanitización conserva las líneas y no confunde rutas con JWT', () => {
  const input = 'test at ../../../tmp/ci-failure-format.test.js:3:1\nhttps://cdn.example/a.m3u8?x=1';
  const output = sanitizeTrace(input);
  assert.match(output, /ci-failure-format\.test\.js/);
  assert.match(output, /https:\/\/cdn\.example\/a\.m3u8/);
  assert.doesNotMatch(output, /\?x=1/);
});
