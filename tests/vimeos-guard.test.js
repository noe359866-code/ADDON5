import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractHostStream,
  isVimeosHost,
  readVimeosGrant,
  parseVimeosPlaybackForm,
} from '../src/hostextract.js';
import { latinoDirectStream } from '../src/latino-common.js';
import { probeStream } from '../src/validate.js';

const CREDENTIAL = 'a'.repeat(64);
const EMBED = 'https://vimeos.net/embed-abc123.html';
const MASTER = 'https://p4.vimeos.zip/hls2/pg/02/00015/abc123_,n,h,.urlset/master.m3u8?pg=token&s=1';
const HIGH = 'https://p4.vimeos.zip/hls2/pg/02/00015/abc123_,n,h,.urlset/high.m3u8';
const SEGMENT = 'https://p4.vimeos.zip/hls2/pg/02/00015/abc123_,n,h,.urlset/seg1.ts';
const MASTER_BODY = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhigh.m3u8\n`;
const HIGH_BODY = `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n`;

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function gateHtml() {
  return `<!doctype html><form id="playback" action="/embed-abc123.html" method="post">
    <input type="hidden" name="op" value="embed">
    <input type="hidden" name="file_code" value="abc123">
    <input type="hidden" name="pg_challenge" value="pg1.challenge&amp;token">
    <input type="hidden" name="pg_credential" value="${CREDENTIAL}">
    <input type="hidden" name="pg_context" value="context">
  </form>`;
}

function gate() {
  return html(gateHtml());
}

function playerHtml() {
  return `<script>window.xvsPlayback = XVSPlaybackGuard.create(${JSON.stringify({ credential: CREDENTIAL, url: MASTER })});</script>`;
}

function player() {
  return html(playerHtml());
}

function authorized(init) {
  const headers = init?.headers || {};
  return headers['X-XVS-Playback'] === CREDENTIAL && /Mozilla\/5\.0/.test(headers['User-Agent'] || '');
}

function mockLive() {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.host === 'vimeos.net' && url.pathname === '/embed-abc123.html') {
      return init.method === 'POST' ? player() : gate();
    }
    if (url.host === 'p4.vimeos.zip') {
      if (!authorized(init)) return html('403 Forbidden', 403);
      if (url.pathname.endsWith('/master.m3u8')) {
        return new Response(MASTER_BODY, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      }
      if (url.pathname.endsWith('/high.m3u8')) {
        return new Response(HIGH_BODY, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      }
      if (url.pathname.endsWith('/seg1.ts')) {
        const bytes = Buffer.from('video-segment');
        return new Response(bytes, { status: 206, headers: { 'content-type': 'video/mp2t' } });
      }
    }
    return html('', 404);
  };
  return { calls, fetchImpl };
}

test('Vimeos: el formulario conserva campos y no permite POST a otro origin', () => {
  const form = parseVimeosPlaybackForm(`<form id="playback" action="/embed-abc123.html" method="post"><input type="hidden" name="op" value="embed"><input type="hidden" name="pg_challenge" value="a&amp;b"></form>`, EMBED);
  assert.equal(form.action, EMBED);
  assert.equal(form.origin, 'https://vimeos.net');
  assert.equal(form.fields.op, 'embed');
  assert.equal(form.fields.pg_challenge, 'a&b');
  assert.match(form.body, /pg_challenge=a%26b/);
  assert.equal(parseVimeosPlaybackForm('<form id="playback" action="https://evil.example/post"><input name="pg_credential" value="secret"></form>', EMBED), null);
});

test('Vimeos: el grant conserva el host exacto y rechaza hosts ajenos', () => {
  const grant = readVimeosGrant(playerHtml(), EMBED);
  assert.equal(grant.url, MASTER);
  assert.equal(grant.format, 'HLS');
  assert.equal(grant.credential, CREDENTIAL);
  assert.equal(readVimeosGrant(`<script>XVSPlaybackGuard.create(${JSON.stringify({ credential: CREDENTIAL, url: 'https://evil.example/master.m3u8' })});</script>`, EMBED), null);
  assert.equal(isVimeosHost('p4.vimeos.zip'), true);
  assert.equal(isVimeosHost('vimeos.net'), true);
  assert.equal(isVimeosHost('evil.example'), false);
});

test('los proveedores latino opt-in solo admiten HLS y MP4 cuando se limita el formato', () => {
  const extracted = { url: 'https://cdn.example/video.mkv', format: 'MKV' };
  assert.ok(latinoDirectStream({ brand: 'FanPelis', lang: 'Latino', extracted }));
  assert.equal(latinoDirectStream({ brand: 'FanPelis', lang: 'Latino', extracted, allowedFormats: ['HLS', 'MP4'] }), null);
  assert.ok(latinoDirectStream({ brand: 'FanPelis', lang: 'Latino', extracted: { ...extracted, url: 'https://cdn.example/video.mp4', format: 'MP4' }, allowedFormats: ['HLS', 'MP4'] }));
});

test('Vimeos: POST → grant → headers → validación HLS con Range', async () => {
  const { calls, fetchImpl } = mockLive();
  const extracted = await extractHostStream(EMBED, 'https://fanpelis.to/', { fetchImpl, allowVimeosGuard: true });
  // El grant conserva exactamente el master y su shard; la sonda posterior
  // es la que comprueba las variantes y el segmento.
  assert.equal(extracted.url, MASTER);
  assert.equal(extracted.label, 'Vimeos');
  assert.equal(extracted.headers['X-XVS-Playback'], CREDENTIAL);
  assert.match(extracted.headers['User-Agent'], /Mozilla\/5\.0/);
  assert.equal(extracted.referer, '');

  const post = calls.find(({ url, init }) => url.host === 'vimeos.net' && init.method === 'POST');
  assert.ok(post, 'debe enviar el formulario #playback');
  assert.equal(post.init.headers.Origin, 'https://vimeos.net');
  assert.equal(post.init.headers.Referer, EMBED);
  assert.match(post.init.headers['Content-Type'], /application\/x-www-form-urlencoded/);
  assert.match(post.init.body, /file_code=abc123/);
  assert.match(post.init.body, /pg_challenge=pg1.challenge%26token/);

  const stream = latinoDirectStream({
    brand: 'FanPelis', lang: 'Latino', extracted,
    kind: 'movie', season: null, episode: null,
    allowVimeos: true,
  });
  assert.equal(stream.url, MASTER);
  assert.equal(stream.behaviorHints.proxyHeaders.request['X-XVS-Playback'], CREDENTIAL);
  assert.equal(stream.behaviorHints.proxyHeaders.request.Referer, undefined);

  const verdict = await probeStream(stream, { fetchImpl, timeoutMs: 1000 });
  assert.equal(verdict, 'ok');
  const masterRequest = calls.find(({ url, init }) => url.pathname.endsWith('/master.m3u8') && init.headers?.Range);
  assert.ok(masterRequest, 'la validación debe leer el master concedido');
  assert.ok(authorized(masterRequest.init));
  assert.equal(masterRequest.init.headers.Referer, undefined);
  const highRequest = calls.find(({ url }) => url.pathname.endsWith('/high.m3u8'));
  const segmentRequest = calls.find(({ url }) => url.pathname.endsWith('/seg1.ts'));
  assert.ok(highRequest, 'la sonda debe seguir la variante del master');
  assert.equal(segmentRequest.init.headers.Range, 'bytes=0-1023');
  assert.ok(authorized(highRequest.init));
  assert.ok(authorized(segmentRequest.init));
});
