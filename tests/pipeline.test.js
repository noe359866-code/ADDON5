// Pipelines completos de las fuentes activas con respuestas HTTP simuladas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';

const XOR_KEY = Buffer.from('gN7d', 'utf8');
const VIDARA_HLS = 'https://cdn.vidara.test/hls/master.m3u8';

function xorEncode(json) {
  const raw = Buffer.from(json, 'utf8');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw[i] ^ XOR_KEY[i & 3];
  return out.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const gnulaPayload = {
  langs: [
    { label: 'Latino', flag: '🇲🇽', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/abc123' }] },
  ],
  dl: [],
};
const gnulaCipher = xorEncode(JSON.stringify(gnulaPayload));

const gnulaCalls = [];
const gnulaFetch = async (url, init) => {
  const method = (init && init.method) || 'GET';
  const body = init && init.body;
  gnulaCalls.push(method + ' ' + url + (body ? ' ' + body : ''));
  const u = String(url);
  if (method === 'GET' && u === 'https://ww3.gnulahd.nu/ver/pacifico/') {
    return {
      ok: true, status: 200, url: u,
      text: async () => '<html><script>var _gnrdPid = 525774, _gnrdTok = "tokXYZ";</script></html>',
    };
  }
  if (method === 'GET' && u.includes('/wp-json/gnrd/v1/player')) {
    return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ p: gnulaCipher }) };
  }
  if (method === 'POST' && u === 'https://vidara.to/api/stream') {
    return {
      ok: true, status: 200, url: u,
      text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }),
    };
  }
  throw new Error('404 ' + u);
};

test('pipeline gnulahd: ficha → credenciales → player → Vidara', async () => {
  const streams = await resolveStreams('movie', 'gnulahd:pacifico', {
    gnulahdBase: 'https://ww3.gnulahd.nu',
    fetchImpl: gnulaFetch,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, VIDARA_HLS);
  assert.match(streams[0].name, /GnulaHD/);
  assert.match(streams[0].name, /Latino/);
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.ok(gnulaCalls.some((c) => c.startsWith('GET https://ww3.gnulahd.nu/wp-json/gnrd/v1/player')));
  assert.ok(gnulaCalls.some((c) => c.startsWith('POST https://vidara.to/api/stream')));
});

test('pipeline gnulahd: episodio por tarjeta gnrd-epc', async () => {
  const payload = {
    langs: [{ label: 'Subtitulado', servers: [{ title: 'Vidara', src: 'https://vidara.to/e/zzz' }] }],
    dl: [],
  };
  const cipher = xorEncode(JSON.stringify(payload));
  const fetchImpl = async (url, init) => {
    const method = (init && init.method) || 'GET';
    const u = String(url);
    if (method === 'GET' && u === 'https://ww3.gnulahd.nu/the-crown-2x05/') {
      return {
        ok: true, status: 200, url: u,
        text: async () => '<a class="gnrd-epc" href="/the-crown-2x05/" data-id="777" data-t="tok2"></a>',
      };
    }
    if (method === 'GET' && u.includes('/wp-json/gnrd/v1/player')) {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ p: cipher }) };
    }
    if (method === 'POST' && u === 'https://vidara.to/api/stream') {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ streaming_url: VIDARA_HLS }) };
    }
    throw new Error('404 ' + u);
  };
  const streams = await resolveStreams('series', 'https://ww3.gnulahd.nu/the-crown-2x05/', {
    gnulahdBase: 'https://ww3.gnulahd.nu',
    fetchImpl,
  });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /Subtitulado/);
});

test('pipeline VideoApp: enlace de película → iframe Vimeos → HLS', async () => {
  const calls = [];
  const streams = await resolveStreams('movie', 'https://videoapp.zip/e/movie/550', {
    fetchImpl: async (url) => {
      const value = String(url);
      calls.push(value);
      if (value === 'https://videoapp.zip/e/movie/550') {
        return { ok: true, status: 200, url: value,
          text: async () => '<html><head><title>Fight Club</title></head><iframe id="frame" src="https://vimeos.net/e/abc"></iframe></html>' };
      }
      if (value === 'https://vimeos.net/e/abc') {
        return { ok: true, status: 200, url: value,
          text: async () => '<script>file: "https://cdn.example/master.m3u8?token=live"</script>' };
      }
      throw new Error('Unexpected fetch ' + value);
    },
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/master.m3u8?token=live');
  assert.equal(streams[0].title, 'Fight Club');
  assert.equal(streams[0].behaviorHints.notWebReady, true);
  assert.deepEqual(calls, ['https://videoapp.zip/e/movie/550', 'https://vimeos.net/e/abc']);
});
