import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { extractAnubisChallenge, solveAnubisPow, fetchWithAnubis } from '../src/anubis.js';

const CHALLENGE = JSON.stringify({
  rules: { algorithm: 'fast', difficulty: 4 },
  challenge: { id: 'abc-123', randomData: 'deadbeef', difficulty: 4, method: 'fast' },
});

test('extractAnubisChallenge lee el reto incrustado', () => {
  const html = `<html><body><script id="anubis_challenge" type="application/json">${CHALLENGE}</script></body></html>`;
  const c = extractAnubisChallenge(html);
  assert.ok(c);
  assert.equal(c.id, 'abc-123');
  assert.equal(c.randomData, 'deadbeef');
  assert.equal(c.difficulty, 4);
  assert.equal(c.algorithm, 'fast');
  assert.equal(extractAnubisChallenge('<html>sin reto</html>'), null);
});

test('solveAnubisPow halla un nonce con los ceros pedidos', () => {
  const { hash, nonce } = solveAnubisPow('deadbeef', 4);
  assert.ok(nonce >= 0);
  assert.match(hash, /^0{4}/);
  assert.equal(hash, crypto.createHash('sha256').update('deadbeef' + nonce, 'utf8').digest('hex'));
});

test('fetchWithAnubis resuelve el reto y reenvía las cookies', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), cookie: (init && init.headers && init.headers.Cookie) || '' });
    if (String(url).includes('pass-challenge')) {
      return new Response('', {
        status: 302,
        headers: { 'set-cookie': 'anubis-auth=token; Path=/' },
      });
    }
    if (calls.length === 1) {
      return new Response(`<script id="anubis_challenge">${CHALLENGE}</script>`, {
        status: 403,
        headers: { 'set-cookie': 'anubis-cookie-verification=ver; Path=/' },
      });
    }
    return new Response('OK', { status: 200 });
  };

  const res = await fetchWithAnubis('https://embed69.org/f/tt1/', { fetchImpl });
  assert.ok(res);
  assert.equal(res.status, 200);
  assert.equal(res.text, 'OK');
  assert.equal(calls.length, 3);
  assert.ok(calls[1].cookie.includes('anubis-cookie-verification=ver'));
  assert.ok(calls[2].cookie.includes('anubis-auth=token'));
});
