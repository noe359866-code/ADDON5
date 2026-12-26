// Sonda temporal de Fastream; se retira después de la investigación.
import { unpackEval } from '../src/hostextract.js';
import { fetchText, defaultHeaders } from '../src/http.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const masterFrom = (html) => (unpackEval(html) || html).match(/file:\s*["'](https:[^"']+)["']/)?.[1];
const getMaster = async (mode) => {
  if (mode === 'fetchText') {
    const page = await fetchText(embed, { referer: 'https://fastream.to/' });
    return masterFrom(page?.text || '');
  }
  const page = await fetch(embed, { headers: defaultHeaders() });
  return masterFrom(await page.text());
};
const readMaster = async (master, mode) => {
  if (mode === 'fetchText') return fetchText(master, { referer: 'https://fastream.to/' });
  const res = await fetch(master, { headers: { ...defaultHeaders(), Referer: 'https://fastream.to/' }, redirect: 'manual' });
  return { status: res.status, text: await res.text(), url: res.url };
};
for (const mode of ['global', 'fetchText']) {
  const master = await getMaster(mode);
  console.log(`\nMODE ${mode} MASTER ${master}`);
  const masterResult = await readMaster(master, mode);
  console.log(`MASTER RESULT ${masterResult?.status} len=${masterResult?.text?.length} inicio=${JSON.stringify(masterResult?.text?.slice(0, 100))}`);
  const variant = masterResult?.text?.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
  if (!variant) continue;
  const variantUrl = new URL(variant, master).href;
  for (const [name, headers] of [
    ['master-ref', { Referer: master }],
    ['embed-ref', { Referer: embed }],
    ['root-ref-range', { Referer: 'https://fastream.to/', Range: 'bytes=0-65535' }],
  ]) {
    // Cada variante usa un embed y master nuevos para no consumir la misma firma.
    if (name !== 'master-ref') break;
    const res = await fetch(variantUrl, { headers: { ...defaultHeaders(), ...headers }, redirect: 'manual' });
    const text = await res.text();
    console.log(`VARIANT ${name} ${res.status} len=${text.length} inicio=${JSON.stringify(text.slice(0, 100))}`);
  }
}
