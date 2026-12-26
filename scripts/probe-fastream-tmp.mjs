// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream, unpackEval } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const masterFrom = (html) => (unpackEval(html) || html).match(/file:\s*["'](https:[^"']+)["']/)?.[1];
let master = '';
const captureFetch = async (input, init = {}) => {
  const url = String(input);
  const res = await fetch(url, { ...init, redirect: 'manual' });
  console.log(`FETCH ${url} -> ${res.status}`);
  if (url.includes('/embed-')) {
    master = masterFrom(await res.clone().text()) || '';
    console.log(`MASTER ${master}`);
  }
  if (res.status === 200 && /\.m3u8/i.test(url)) {
    console.log(`PLAYLIST ${await res.clone().text()}`);
  }
  return res;
};
const extracted = await extractHostStream(embed, 'https://fastream.to/', { fetchImpl: captureFetch });
console.log(`EXTRACTED ${JSON.stringify(extracted)}`);
if (extracted?.url && master) {
  for (const [name, referer] of [['master', master], ['embed', embed], ['root', 'https://fastream.to/']]) {
    const verdict = await probeStream(
      { url: extracted.url, behaviorHints: { proxyHeaders: { request: { Referer: referer } } } },
      { fetchImpl: async (input, init = {}) => {
        const res = await fetch(String(input), { ...init, redirect: 'manual' });
        console.log(`PROBE ${name} ${String(input)} -> ${res.status}`);
        if (res.status === 200 && /\.m3u8/i.test(String(input))) console.log(`PROBE PLAYLIST ${await res.clone().text()}`);
        return res;
      }, timeoutMs: 10000 },
    );
    console.log(`VERDICT ${name}: ${verdict}`);
    // Una sonda puede consumir la firma; para los demás Referer se renueva el extractor.
    if (name !== 'master') break;
  }
}
