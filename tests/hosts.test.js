// Pruebas de los extractores de hosts (sin red: con HTML sintético).
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEmbed, extractFromEmbed } from '../src/hosts.js';
import { unpackPacker } from '../src/packer.js';

const PACKER_HTML = `
<html><head></head><body>
<script>
eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(36)]=k[c]||c.toString(36)}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('var\\ links\\ =\\ {hls4:\\ \\'https://cdn.vidhide.test/master.m3u8\\'}\\ ;',62,3,'hls4|var|links'.split('|'),0,{}))
</script>
</body></html>`;

const NETU_HTML = `
<html><head></head><body>
<script>
jwplayer("player").setup({sources:[{file:"https://cdn.netu.test/e/abc/index.m3u8"}]});
</script>
</body></html>`;

test('classifyEmbed reconoce los hosts', () => {
  assert.equal(classifyEmbed('https://vidhide.com/e/abc', ''), 'vidhide');
  assert.equal(classifyEmbed('https://morencius.com/e/abc', 'Minochinos'), 'vidhide');
  assert.equal(classifyEmbed('https://voe.sx/e/abc', ''), 'voe');
  assert.equal(classifyEmbed('https://waaw.to/e/abc', 'Netu'), 'netu');
  assert.equal(classifyEmbed('https://filemoon.sx/e/abc', ''), 'generic');
});

test('extractFromEmbed resuelve VidHide con P.A.C.K.E.R.', async () => {
  const result = await extractFromEmbed('https://vidhide.com/e/abc', {
    server: 'Minochinos',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => PACKER_HTML }),
  });
  assert.ok(result);
  assert.equal(result.url, 'https://cdn.vidhide.test/master.m3u8');
  assert.match(result.referer, /vidhide\.com/);
});

test('extractFromEmbed resuelve netu', async () => {
  const result = await extractFromEmbed('https://waaw.to/e/abc', {
    server: 'Netu',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => NETU_HTML }),
  });
  assert.ok(result);
  assert.equal(result.url, 'https://cdn.netu.test/e/abc/index.m3u8');
});

test('extractFromEmbed resuelve embebidos genéricos', async () => {
  const html = `<script>var player = new Playerjs({file:"https://cdn.filemoon.test/m.m3u8"});</script>`;
  const result = await extractFromEmbed('https://filemoon.sx/e/abc', {
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => html }),
  });
  assert.ok(result);
  assert.equal(result.url, 'https://cdn.filemoon.test/m.m3u8');
});

test('unpackPacker devuelve null con entrada inválida', () => {
  assert.equal(unpackPacker('nada'), null);
});
