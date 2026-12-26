// Sonda temporal de Fastream; se retira después de la investigación.
import { unpackEval } from '../src/hostextract.js';
import { fetchText, defaultHeaders } from '../src/http.js';

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const masterFrom = (html) => (unpackEval(html) || html).match(/file:\s*["'](https:[^"']+)["']/)?.[1];
for (const client of ['global', 'fetchText']) {
  for (const pick of ['first', 'highest']) {
    let master;
    if (client === 'fetchText') {
      const page = await fetchText(embed, { referer: 'https://fastream.to/' });
      master = masterFrom(page?.text || '');
    } else {
      const page = await fetch(embed, { headers: defaultHeaders() });
      master = masterFrom(await page.text());
    }
    const masterResult = client === 'fetchText'
      ? await fetchText(master, { referer: 'https://fastream.to/' })
      : await (async () => {
          const res = await fetch(master, { headers: { ...defaultHeaders(), Referer: 'https://fastream.to/' }, redirect: 'manual' });
          return { status: res.status, text: await res.text() };
        })();
    const variants = (masterResult?.text || '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
    const selected = pick === 'highest' ? variants.find((line) => line.includes('_n/')) || variants.at(-1) : variants[0];
    console.log(`\nCASE ${client} ${pick} MASTER_STATUS ${masterResult?.status} VARIANTS ${variants.length}`);
    if (!selected) continue;
    const variantUrl = new URL(selected, master).href;
    const variantResponse = await fetch(variantUrl, { headers: { ...defaultHeaders(), Referer: master }, redirect: 'manual' });
    const variantText = await variantResponse.text();
    console.log(`VARIANT ${pick} ${variantResponse.status} len=${variantText.length} inicio=${JSON.stringify(variantText.slice(0, 80))}`);
    if (variantResponse.status !== 200 || !variantText.includes('#EXTM3U')) continue;
    const segment = variantText.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
    if (!segment) continue;
    const segmentUrl = new URL(segment, variantUrl).href;
    const segmentResponse = await fetch(segmentUrl, { headers: { ...defaultHeaders(), Referer: variantUrl, Range: 'bytes=0-255' }, redirect: 'manual' });
    console.log(`SEGMENT ${pick} ${segmentResponse.status} ${segmentResponse.headers.get('content-type')} bytes=${(await segmentResponse.arrayBuffer()).byteLength}`);
  }
}
