// Sonda temporal para GitHub Actions; no forma parte del add-on.
import { resolveSeriesMetro } from '../src/seriesmetro.js';
import { probeStream } from '../src/validate.js';
import { sanitizeTrace } from './trace-sanitize.mjs';

const cases = [
  { name: 'movie', type: 'movie', id: 'seriesmetro:el-club-de-la-lucha' },
  { name: 'episode', type: 'series', id: 'seriesmetro:breaking-bad:1:1' },
];
let failed = false;
for (const item of cases) {
  const trace = [];
  try {
    const streams = await resolveSeriesMetro(item.type, item.id, {
      trace,
      seriesmetroTimeoutMs: 7000,
      seriesmetroHostTimeoutMs: 7000,
      seriesmetroHlsTimeoutMs: 7000,
    });
    console.log(`CASE ${item.name} count=${streams.length}`);
    for (const [index, stream] of streams.entries()) {
      console.log(`STREAM ${item.name} ${index} ${JSON.stringify({ name: stream.name, title: stream.title, url: stream.url, audioLanguage: stream.audioLanguage || '', referer: stream.behaviorHints?.proxyHeaders?.request?.Referer || '' })}`);
    }
    if (!streams.length) {
      failed = true;
      console.log(`TRACE ${item.name} ${sanitizeTrace(trace.join('\n'))}`);
      continue;
    }
    for (const [index, stream] of streams.entries()) {
      const verdict = await probeStream(stream, { timeoutMs: 15000 });
      console.log(`VERDICT ${item.name} ${index} ${verdict}`);
      if (verdict !== 'ok') failed = true;
    }
  } catch (error) {
    failed = true;
    console.log(`ERROR ${item.name} ${String(error?.message || error).slice(0, 300)}`);
    console.log(`TRACE ${item.name} ${sanitizeTrace(trace.join('\n'))}`);
  }
}
if (failed) process.exitCode = 1;
