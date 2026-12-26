// Sonda temporal de Fastream; se retira después de la investigación.
import { unpackEval } from '../src/hostextract.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const getMaster = async () => {
  const page = await fetch(embed, { headers: { 'User-Agent': UA } });
  const html = await page.text();
  const unpacked = unpackEval(html) || html;
  return (unpacked.match(/file:\s*["'](https:[^"']+)["']/) || [])[1];
};
const modes = [
  ['plain', (master) => ({ Referer: embed })],
  ['range-playlist', () => ({ Referer: embed, Range: 'bytes=0-65535' })],
  ['root-referer', () => ({ Referer: 'https://fastream.to/' })],
  ['origin', () => ({ Referer: embed, Origin: 'https://fastream.to' })],
];
for (const [name, headersFor] of modes) {
  const master = await getMaster();
  console.log(`\nMODE ${name} MASTER ${master}`);
  if (!master) continue;
  const headers = { 'User-Agent': UA, Accept: '*/*', ...headersFor(master) };
  const response = await fetch(master, { headers, redirect: 'manual' });
  const text = (await response.text()).slice(0, 100000);
  console.log(`MASTER RESPONSE ${response.status} ${response.headers.get('content-type')} len=${text.length} inicio=${JSON.stringify(text.slice(0, 180))}`);
  if (response.status !== 200 || !text.includes('#EXTM3U')) continue;
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const variant = lines.find((line) => !line.startsWith('#'));
  if (!variant) continue;
  const variantUrl = new URL(variant, master).href;
  const variantResponse = await fetch(variantUrl, { headers: { ...headers, Referer: master }, redirect: 'manual' });
  const variantText = (await variantResponse.text()).slice(0, 100000);
  console.log(`VARIANT RESPONSE ${variantResponse.status} ${variantResponse.headers.get('content-type')} len=${variantText.length}`);
  if (variantResponse.status !== 200 || !variantText.includes('#EXTM3U')) continue;
  const segment = variantText.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
  if (!segment) continue;
  const segmentUrl = new URL(segment, variantUrl).href;
  const segmentResponse = await fetch(segmentUrl, { headers: { 'User-Agent': UA, Referer: variantUrl, Range: 'bytes=0-255' }, redirect: 'manual' });
  const segmentBytes = (await segmentResponse.arrayBuffer()).byteLength;
  console.log(`SEGMENT RESPONSE ${segmentResponse.status} ${segmentResponse.headers.get('content-type')} bytes=${segmentBytes}`);
}
