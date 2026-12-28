// Proveedores en inglés añadidos en 2026-12-28: VidFast (token → worker de
// descifrado → servidores → máster) y SuperEmbed (API JSON seapi.link →
// página del hoster → directo). Fixtures locales: certifican el parseo y el
// cableado; la disponibilidad real la mide el doctor en CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  extractVidfastToken, parseVidfastId, resolveVidfast, vidfastPagePath,
} from '../src/vidfast.js';
import {
  parseSuperembedId, resolveSuperembed, superembedEmbedUrls, superembedResults,
} from '../src/superembed.js';
import {
  CONDITIONAL_PROVIDERS, EXTRA_PROVIDERS, parseTarget, resetProviderBreakers, resolveStreams,
} from '../src/resolve.js';

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}
function html(value, status = 200) {
  return new Response(value, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function played(url) {
  const response = new Response('ok', { status: 200 });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}
function mock(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: String(url), init });
    const route = routes[`${url.host}${url.pathname}`];
    if (route instanceof Error) throw route;
    if (route instanceof Response) return route;
    if (typeof route === 'function') return route(url, init);
    if (route !== undefined) return html(String(route));
    return html('', 404);
  };
  return { calls, fetchImpl };
}
function bodyOf(init) {
  try { return JSON.parse(String(init?.body || '{}')); } catch { return {}; }
}

// ── VidFast ────────────────────────────────────────────────────────────────

function vidfastRoutes() {
  return {
    'vidfast.test/movie/tt0137523': '<script>var x = "{\\"en\\":\\"TOKEN_A\\"}";</script>',
    'worker.test/route-config': (url, init) => {
      assert.equal(init.method, 'POST');
      return json({
        data: { static_path: 's1', server_path: 'srv', stream_path: 'str' },
        headers: { Referer: 'https://vidfast.test/', 'X-CSRF-Token': 'csrf1', Cookie: 'no-pasa' },
      });
    },
    'worker.test/generate': (url, init) => {
      assert.equal(bodyOf(init).siteData, 'TOKEN_A');
      return json({ payload: 'PAY1' });
    },
    'vidfast.test/s1/srv/PAY1': 'ENC_SERVERS',
    'worker.test/decrypt': (url, init) => {
      const response = bodyOf(init).response;
      if (response === 'ENC_SERVERS') return json({ data: [{ name: 'vFast', data: 'id1' }, { name: 'vRapid', data: 'id2' }] });
      if (response === 'ENC_1') return json({ data: { url: 'https://cdn.test/vf/master.m3u8', tracks: [{ kind: 'captions', file: 'https://subs.test/en.vtt', label: 'English' }] } });
      if (response === 'ENC_2') return json({ data: { url: 'https://cdn.test/vr/movie.mp4', quality: '720' } });
      return json({ error: '?' }, 404);
    },
    'vidfast.test/s1/str/id1': 'ENC_1',
    'vidfast.test/s1/str/id2': 'ENC_2',
  };
}

const VF_OPTS = { vidfastBase: 'https://vidfast.test', vidfastWorkerUrl: 'https://worker.test' };

test('VidFast: token escapado o plano, ruta de serie y parseo de IDs', () => {
  assert.equal(extractVidfastToken('<script>"{\\"en\\":\\"ABC\\"}"</script>'), 'ABC');
  assert.equal(extractVidfastToken('<script>{"en":"XYZ"}</script>'), 'XYZ');
  assert.equal(extractVidfastToken('<p>sin token</p>'), '');
  assert.equal(vidfastPagePath(parseVidfastId('tt0944947:1:2', 'series')), '/tv/tt0944947/1/2');
  assert.equal(vidfastPagePath(parseVidfastId('tmdb:550', 'movie')), '/movie/550');
  assert.equal(parseTarget('movie', 'vidfast:tt0137523').site, 'vidfast');
  assert.equal(parseTarget('series', 'superembed:tt0944947:1:2').site, 'superembed');
});

test('VidFast película: cadena completa hasta HLS y MP4 directos con subtítulos', async () => {
  const { calls, fetchImpl } = mock(vidfastRoutes());
  const streams = await resolveVidfast('movie', 'tt0137523', { fetchImpl, ...VF_OPTS });
  assert.deepEqual(streams.map((s) => s.url), [
    'https://cdn.test/vf/master.m3u8',
    'https://cdn.test/vr/movie.mp4',
  ]);
  assert.match(streams[0].name, /VidFast · vFast · HLS/);
  assert.match(streams[1].name, /VidFast · vRapid · MP4 · 720p/);
  assert.equal(streams[0].subtitles[0].lang, 'en');
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://vidfast.test/');
  assert.ok(streams.every((s) => !s.externalUrl && !/vidfast\.test\/(?:movie|tv|s1)\//.test(s.url)));
  // Las cabeceras de ruta llegan al POST de servidores, pero la Cookie no.
  const serversCall = calls.find((c) => c.url.includes('/s1/srv/PAY1'));
  assert.equal(serversCall.init.headers['X-CSRF-Token'], 'csrf1');
  assert.equal(serversCall.init.headers.Cookie, undefined);
});

test('VidFast sin token en la página devuelve [] sin llamar al resto de la cadena', async () => {
  const { calls, fetchImpl } = mock({});
  assert.deepEqual(await resolveVidfast('movie', 'tt0137523', { fetchImpl, ...VF_OPTS }), []);
  assert.ok(!calls.some((c) => c.url.includes('/decrypt')));
});

// ── SuperEmbed ─────────────────────────────────────────────────────────────

test('SuperEmbed parsea resultados exactos y descarta coincidencias parciales', () => {
  const results = superembedResults({
    title: 'Fight Club',
    results: [
      { server: 'dood', quality: '720p', exact_match: 0, url: 'https://play.test/partial' },
      { server: 'streamtape', quality: '1080p', exact_match: 1, url: 'https://play.test/abc' },
      { server: 'x', exact_match: 1, url: 'javascript:alert(1)' },
    ],
  }, 'https://superembed.stream/');
  assert.equal(results.length, 1);
  assert.equal(results[0].server, 'streamtape');
  assert.equal(results[0].quality, '1080p');
  assert.equal(results[0].url.href, 'https://play.test/abc');
});

test('SuperEmbed extrae iframes y atob de la página del hoster', () => {
  const encoded = Buffer.from('https://streamtape.com/e/tape9', 'utf8').toString('base64');
  const urls = superembedEmbedUrls(
    `<iframe src="https://h.example/e/1"></iframe><script>atob('${encoded}')</script>`,
    'https://play.test/play/x',
  ).map((u) => u.href);
  assert.deepEqual(urls, ['https://h.example/e/1', 'https://streamtape.com/e/tape9']);
});

test('SuperEmbed película: API → página → Streamtape directo, sin entregar la página', async () => {
  const routes = {
    'seapi.test/': (url) => {
      assert.equal(url.searchParams.get('type'), 'imdb');
      assert.equal(url.searchParams.get('id'), '0137523');
      return json({
        title: 'Fight Club',
        results: [
          { server: 'streamtape', title: 'Fight Club 1080p', quality: '1080p', exact_match: 1, url: 'https://play.test/play/abc' },
          { server: 'dood', title: 'Fight Club trailer', quality: '720p', exact_match: 0, url: 'https://play.test/play/partial' },
        ],
      });
    },
    'play.test/play/abc': '<iframe src="https://streamtape.com/e/tape1"></iframe>',
    'play.test/play/partial': '<iframe src="https://streamtape.com/e/tape2"></iframe>',
    'streamtape.com/e/tape1': `<script>document.getElementById('v').innerHTML = '//srv1.example/' + 'ZZget_video?id=9'.substring(2);</script>`,
    'srv1.example/get_video': played('https://srv1.example/v/file9.mp4'),
  };
  const { calls, fetchImpl } = mock(routes);
  const streams = await resolveSuperembed('movie', 'tt0137523', {
    fetchImpl, superembedApiBase: 'https://seapi.test',
  });
  assert.deepEqual(streams.map((s) => s.url), ['https://srv1.example/v/file9.mp4']);
  assert.match(streams[0].name, /SuperEmbed · streamtape · 1080p · MP4/);
  assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, 'https://streamtape.com/e/tape1');
  assert.ok(!calls.some((c) => c.url.includes('tape2')), 'la coincidencia parcial no se abre');
});

test('SuperEmbed acepta un resultado que ya es medio directo y pide el episodio exacto', async () => {
  const routes = {
    'seapi.test/': (url) => {
      assert.equal(url.searchParams.get('type'), 'tmdb');
      assert.equal(url.searchParams.get('id'), '1399');
      assert.equal(url.searchParams.get('season'), '1');
      assert.equal(url.searchParams.get('episode'), '2');
      return json({ results: [{ server: 'direct', quality: 'HD', exact_match: 1, url: 'https://cdn.test/ep.mp4' }] });
    },
  };
  const { fetchImpl } = mock(routes);
  const streams = await resolveSuperembed('series', '1399:1:2', {
    fetchImpl, superembedApiBase: 'https://seapi.test',
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.test/ep.mp4');
  assert.equal(parseSuperembedId('superembed:550', 'movie').tmdbId, '550');
});

// ── Cableado ───────────────────────────────────────────────────────────────

test('VidFast y SuperEmbed quedan condicionales, anunciados y fuera de la lista base', async () => {
  for (const name of ['vidfast', 'superembed']) {
    assert.equal(typeof EXTRA_PROVIDERS[name], 'function', name);
    assert.ok(CONDITIONAL_PROVIDERS.includes(name), name);
  }
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.idPrefixes.includes('vidfast:'));
  assert.ok(manifest.idPrefixes.includes('superembed:'));
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const defaults = index.match(/const DEFAULT_PROVIDERS =[\s\S]*?\.split\(','\)/)?.[0] || '';
  assert.equal(defaults.includes('vidfast'), false);
  assert.equal(defaults.includes('superembed'), false);

  resetProviderBreakers();
  try {
    const { fetchImpl } = mock(vidfastRoutes());
    const streams = await resolveStreams('movie', 'vidfast:tt0137523', {
      providers: ['vidfast'], strictProviders: ['vidfast'], fetchImpl, ...VF_OPTS, validateMs: 0,
    });
    assert.ok(streams.some((s) => s.url === 'https://cdn.test/vf/master.m3u8'), JSON.stringify(streams.map((s) => s.name)));
  } finally {
    resetProviderBreakers();
  }
});
