// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream, unpackEval } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const masterFrom = (html) => (unpackEval(html) || html).match(/file:\s*["'](https:[^"']+)["']/)?.[1];
const scenarios = [
  ['strip-range', { strip: true, referer: 'original' }],
  ['master-ref', { strip: false, referer: 'master' }],
  ['both', { strip: true, referer: 'master' }],
  ['master-url-both', { strip: true, referer: 'embed', useMaster: true }],
];
for (const [name, scenario] of scenarios) {
  let master = '';
  const captureFetch = async (input, init = {}) => {
    const url = String(input);
    const res = await fetch(url, { ...init, redirect: 'manual' });
    if (url.includes('/embed-')) master = masterFrom(await res.clone().text()) || '';
    return res;
  };
  const extracted = await extractHostStream(embed, 'https://fastream.to/', { fetchImpl: captureFetch });
  const target = scenario.useMaster ? master : extracted?.url;
  console.log(`\nSCENARIO ${name} MASTER ${master} TARGET ${target || 'ninguno'}`);
  if (!target) continue;
  const probeFetch = async (input, init = {}) => {
    const url = String(input);
    const headers = { ...(init.headers || {}) };
    if (scenario.strip && /\.m3u8/i.test(url)) delete headers.Range;
    if (scenario.referer === 'master') headers.Referer = master;
    if (scenario.referer === 'embed') headers.Referer = embed;
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    console.log(`PROBE ${name} ${url} -> ${res.status}`);
    if (res.status === 200 && /\.m3u8/i.test(url)) console.log(`PLAYLIST ${name} ${JSON.stringify((await res.clone().text()).slice(0, 100))}`);
    return res;
  };
  const verdict = await probeStream(
    { url: target, behaviorHints: { proxyHeaders: { request: { Referer: 'https://fastream.to/' } } } },
    { fetchImpl: probeFetch, timeoutMs: 10000 },
  );
  console.log(`VERDICT ${name}: ${verdict}`);
}
