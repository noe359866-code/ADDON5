// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream, unpackEval } from '../src/hostextract.js';
import { probeStreamDetailed } from '../src/validate.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const logFetch = async (input, init = {}) => {
  const url = String(input);
  const res = await fetch(url, { ...init, redirect: 'manual' });
  const location = res.headers.get('location') || '';
  console.log(`FETCH ${url} -> ${res.status} location=${location || '-'}`);
  if (res.status === 200 && /\.m3u8/i.test(url)) {
    const text = await res.clone().text();
    console.log(`PLAYLIST ${url}\n${text.slice(0, 5000)}`);
  }
  return res;
};
const page = await fetch(embed, { headers: { 'User-Agent': 'Mozilla/5.0' } });
const html = await page.text();
const unpacked = unpackEval(html) || html;
const master = (unpacked.match(/file:\s*["'](https:[^"']+)["']/) || [])[1];
console.log(`MASTER ORIGINAL ${master || 'no encontrado'}`);
const extracted = await extractHostStream(embed, 'https://fastream.to/', { fetchImpl: logFetch });
console.log(`EXTRACTO ${JSON.stringify(extracted)}`);
for (const [name, url] of [['master original', master], ['extractor', extracted?.url]]) {
  if (!url) continue;
  const verdict = await probeStreamDetailed(
    { url, behaviorHints: { proxyHeaders: { request: { Referer: 'https://fastream.to/' } } } },
    { fetchImpl: logFetch, timeoutMs: 10000, allowRedirects: false },
  );
  console.log(`VALIDADOR ${name}: ${verdict}`);
}
