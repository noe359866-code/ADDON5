// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream, unpackEval } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const masterFrom = (html) => (unpackEval(html) || html).match(/file:\s*["'](https:[^"']+)["']/)?.[1];
const streamFor = (url) => ({ url, behaviorHints: { proxyHeaders: { request: { Referer: 'https://fastream.to/' } } } });
const loggingFetch = async (input, init = {}) => {
  const url = String(input);
  const res = await fetch(url, { ...init, redirect: 'manual' });
  console.log(`FETCH ${url} -> ${res.status}`);
  if (res.status === 200 && /\.m3u8/i.test(url)) {
    const text = await res.clone().text();
    console.log(`PLAYLIST ${url}\n${text.slice(0, 1800)}`);
  }
  return res;
};

// Una sola lectura del embed: el master debe poder validarse inmediatamente.
const firstPage = await fetch(embed, { headers: { 'User-Agent': UA } });
const firstMaster = masterFrom(await firstPage.text());
console.log(`DIRECT MASTER ${firstMaster}`);
console.log(`DIRECT VERDICT ${await probeStream(streamFor(firstMaster), { fetchImpl: loggingFetch, timeoutMs: 10000 })}`);

// Captura el embed y el master usados por el extractor, sin otra lectura del embed.
let capturedMaster = '';
const captureFetch = async (input, init = {}) => {
  const url = String(input);
  const res = await fetch(url, { ...init, redirect: 'manual' });
  console.log(`CAPTURE FETCH ${url} -> ${res.status}`);
  if (url.includes('/embed-')) {
    capturedMaster = masterFrom(await res.clone().text()) || '';
    console.log(`CAPTURED MASTER ${capturedMaster}`);
  }
  if (res.status === 200 && /\.m3u8/i.test(url)) {
    console.log(`CAPTURE PLAYLIST ${await res.clone().text()}`);
  }
  return res;
};
const extracted = await extractHostStream(embed, 'https://fastream.to/', { fetchImpl: captureFetch });
console.log(`EXTRACTED ${JSON.stringify(extracted)}`);
if (capturedMaster) console.log(`CAPTURED MASTER VERDICT ${await probeStream(streamFor(capturedMaster), { fetchImpl: loggingFetch, timeoutMs: 10000 })}`);
if (extracted?.url) console.log(`EXTRACTED VERDICT ${await probeStream(streamFor(extracted.url), { fetchImpl: loggingFetch, timeoutMs: 10000 })}`);
