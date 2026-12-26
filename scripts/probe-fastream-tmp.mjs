// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream, unpackEval } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';
import { defaultHeaders } from '../src/http.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const masterFrom = (html) => (unpackEval(html) || html).match(/file:\s*["'](https:[^"']+)["']/)?.[1];
for (const mode of ['full', 'accept-language']) {
  let master = '';
  const captureFetch = async (input, init = {}) => {
    const url = String(input);
    const res = await fetch(url, { ...init, redirect: 'manual' });
    if (url.includes('/embed-')) master = masterFrom(await res.clone().text()) || '';
    return res;
  };
  const extracted = await extractHostStream(embed, 'https://fastream.to/', { fetchImpl: captureFetch });
  console.log(`\nMODE ${mode} EXTRACTED ${JSON.stringify(extracted)}`);
  if (!extracted?.url) continue;
  const probeFetch = async (input, init = {}) => {
    const url = String(input);
    const headers = { ...defaultHeaders(), ...(init.headers || {}) };
    if (mode === 'full') {
      if (/\.m3u8/i.test(url)) delete headers.Range;
      headers.Referer = master;
    }
    console.log(`PROBE ${mode} ${url} -> headers=${JSON.stringify(headers)}`);
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    console.log(`RESPONSE ${mode} ${res.status}`);
    if (res.status === 200 && /\.m3u8/i.test(url)) console.log(`PLAYLIST ${mode} ${JSON.stringify((await res.clone().text()).slice(0, 100))}`);
    return res;
  };
  const verdict = await probeStream(
    { url: extracted.url, behaviorHints: { proxyHeaders: { request: { Referer: 'https://fastream.to/' } } } },
    { fetchImpl: probeFetch, timeoutMs: 10000 },
  );
  console.log(`VERDICT ${mode}: ${verdict}`);
}
