// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const extracted = await extractHostStream(embed, 'https://fastream.to/', {});
console.log(`EXTRACTED ${JSON.stringify(extracted)}`);
if (!extracted?.url) process.exit(1);
const verdict = await probeStream(
  { url: extracted.url, behaviorHints: { proxyHeaders: { request: { Referer: extracted.referer } } } },
  { timeoutMs: 10000 },
);
console.log(`VERDICT ${verdict}`);
if (verdict !== 'ok') process.exit(1);
