// DramaHQ: enlaces DASH (.mpd) de su CDN firmado. Se entregan solo si el
// MPD es real (la validación busca <MPD); un MPD que devuelve HTML se descarta.
// URLs de prueba: nunca se usa un enlace firmado real en el repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreams } from '../src/resolve.js';
import { extractMediaUrls } from '../src/dramahq.js';

const MPD = '<?xml version="1.0" encoding="UTF-8"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1H"></MPD>';
const WATCH = '<html><body><video><source src="https://cdn.dhq.example/dash/tv-1/es/index.mpd?st=test&amp;exp=1798243200"></video></body></html>';

function dashMock({ mpdBody = MPD, mpdType = 'application/dash+xml' } = {}) {
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    const key = `${url.host}${url.pathname}`;
    if (key === 'dramahq.tv/watch/movie/test-film') return new Response(WATCH, { headers: { 'content-type': 'text/html' } });
    if (key === 'cdn.dhq.example/dash/tv-1/es/index.mpd') return new Response(mpdBody, { headers: { 'content-type': mpdType } });
    return new Response('', { status: 404 });
  };
  return { fetchImpl };
}

test('DramaHQ extrae URLs .mpd de la página de reproducción', () => {
  assert.deepEqual(
    extractMediaUrls(WATCH),
    ['https://cdn.dhq.example/dash/tv-1/es/index.mpd?st=test&exp=1798243200'],
  );
});

test('DramaHQ: MPD válido se entrega como DASH', async () => {
  const { fetchImpl } = dashMock();
  const streams = await resolveStreams('movie', 'dramahq:test-film', { providers: ['dramahq'], fetchImpl });
  const mine = streams.filter((s) => s.name.startsWith('DramaHQ'));
  assert.equal(mine.length, 1, JSON.stringify(streams));
  assert.match(mine[0].url, /\/dash\/tv-1\/es\/index\.mpd\?/);
  assert.match(mine[0].name, /DASH/);
});

test('DramaHQ: un .mpd que devuelve HTML (sin <MPD) no se entrega', async () => {
  const { fetchImpl } = dashMock({ mpdBody: '<!doctype html><html><body>expired</body></html>', mpdType: 'text/html' });
  const streams = await resolveStreams('movie', 'dramahq:test-film', { providers: ['dramahq'], fetchImpl });
  assert.equal(streams.filter((s) => s.name.startsWith('DramaHQ')).length, 0);
});
