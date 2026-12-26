// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream, unpackEval } from '../src/hostextract.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const clean = (value) => {
  try {
    const u = new URL(String(value).replace(/&amp;/g, '&'));
    u.search = '';
    u.hash = '';
    return u.href;
  } catch { return String(value).slice(0, 180); }
};
const textOf = async (url, init = {}) => {
  try {
    const res = await fetch(url, {
      ...init,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json,*/*', ...(init.headers || {}) },
      redirect: 'follow', signal: AbortSignal.timeout(20000),
    });
    return { status: res.status, url: res.url, type: res.headers.get('content-type') || '', text: (await res.text()).slice(0, 700000) };
  } catch (error) {
    return { status: 0, url, type: '', text: '', error: String(error?.message || error).slice(0, 100) };
  }
};
const mediaUrls = (html) => [...new Set((String(html).match(/https?:\/\/[^\s"'<>\\]+/g) || [])
  .map((value) => value.replace(/&amp;/g, '&').replace(/\\\//g, '/'))
  .filter((value) => /\.m3u8|\.mp4(?:[?#]|$)|fastream\.to\/(?:dl|embed|e|d)/i.test(value)))]
  .slice(0, 30);
const snippet = (html) => String(html).split('\n').filter((line) => /sources|file\s*:|m3u8|hls|player|file_code|auto|dl/i.test(line)).slice(0, 18).map((line) => line.replace(/https?:\/\/[^\s"'<>]+/g, (u) => clean(u)).slice(0, 500));

const targets = [
  ['embed actual', 'https://fastream.to/embed-lg1pxvbvk7s7.html', {}],
  ['embed actual + dl', 'https://fastream.to/dl', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://fastream.to/' }, body: new URLSearchParams({ op: 'embed', file_code: 'lg1pxvbvk7s7', auto: '1' }).toString() }],
  ['pagina pública', 'https://fastream.to/lg1pxvbvk7s7', {}],
  ['e actual', 'https://fastream.to/e/lg1pxvbvk7s7', {}],
];
for (const [name, url, init] of targets) {
  console.log(`\n### ${name}`);
  const page = await textOf(url, init);
  console.log(`HTTP ${page.status} ${page.type} len=${page.text.length} final=${clean(page.url)} ${page.error || ''}`);
  console.log(`título=${(page.text.match(/<title[^>]*>([^<]+)/i) || [])[1] || ''}`);
  for (const line of snippet(page.text)) console.log(`script: ${line}`);
  const found = mediaUrls(page.text);
  for (const foundUrl of found) console.log(`media: ${clean(foundUrl)}`);
  const playlists = found.filter((value) => /\.m3u8/i.test(value));
  for (const playlist of playlists.slice(0, 3)) {
    const probe = await textOf(playlist, { headers: { Referer: url, Accept: '*/*' } });
    console.log(`playlist ${clean(playlist)} -> HTTP ${probe.status} ${probe.type} len=${probe.text.length} inicio=${JSON.stringify(probe.text.slice(0, 100))}`);
    const segment = (probe.text.match(/^([^#\s][^\n]+)$/m) || [])[1];
    if (segment) {
      const segmentUrl = new URL(segment, playlist).href;
      const seg = await textOf(segmentUrl, { headers: { Referer: playlist, Range: 'bytes=0-255' } });
      console.log(`segmento ${clean(segmentUrl)} -> HTTP ${seg.status} ${seg.type} len=${seg.text.length} inicio=${JSON.stringify(seg.text.slice(0, 30))}`);
    }
  }
  if (name === 'embed actual') {
    const extracted = await extractHostStream(url, 'https://fastream.to/', {});
    console.log(`extractor local: ${extracted ? clean(extracted.url) : 'sin stream'}`);
    if (extracted?.url) {
      console.log(`parámetros de la variante: ${[...new URL(extracted.url).searchParams.keys()].join(',') || 'ninguno'}`);
      for (const referer of ['https://fastream.to/', url]) {
        const playlist = await textOf(extracted.url, { headers: { Referer: referer, Accept: '*/*' } });
        console.log(`variante extraída ref=${clean(referer)} -> HTTP ${playlist.status} ${playlist.type} len=${playlist.text.length} inicio=${JSON.stringify(playlist.text.slice(0, 100))}`);
      }
      const unpacked = unpackEval(page.text) || page.text;
      const signed = (unpacked.match(/file:\\s*[\"'](https:[^\"']+)[\"']/) || [])[1];
      if (signed) {
        const signedUrl = signed.replace(/\\\//g, '/').replace(/&amp;/g, '&');
        console.log(`master firmada: ${clean(signedUrl)} params=${[...new URL(signedUrl).searchParams.keys()].join(',')}`);
        for (const referer of ['https://fastream.to/', url]) {
          const master = await textOf(signedUrl, { headers: { Referer: referer, Accept: '*/*' } });
          console.log(`master firmada ref=${clean(referer)} -> HTTP ${master.status} ${master.type} len=${master.text.length} inicio=${JSON.stringify(master.text.slice(0, 180))}`);
          if (master.status !== 200 || !/#EXTM3U/.test(master.text)) continue;
          const variants = [...master.text.matchAll(/RESOLUTION=(\\d+)x(\\d+)[^\\n]*\\n([^\\n]+)/g)].slice(0, 3);
          for (const variant of variants) {
            const base = new URL(variant[3].trim(), signedUrl);
            for (const inherit of [false, true]) {
              const candidate = new URL(base.href);
              if (inherit) candidate.search = new URL(signedUrl).search;
              const probe = await textOf(candidate.href, { headers: { Referer: url, Accept: '*/*' } });
              console.log(`variante ${variant[2]}p firma=${inherit ? 'heredada' : 'sin'} ${clean(candidate.href)} -> HTTP ${probe.status} ${probe.type} len=${probe.text.length}`);
              if (probe.status === 200 && /#EXTM3U/.test(probe.text)) {
                const segment = (probe.text.match(/^([^#\\s][^\\n]+)$/m) || [])[1];
                if (segment) {
                  const segmentUrl = new URL(segment, candidate.href).href;
                  const seg = await textOf(segmentUrl, { headers: { Referer: candidate.href, Range: 'bytes=0-255' } });
                  console.log(`segmento ${clean(segmentUrl)} -> HTTP ${seg.status} ${seg.type} len=${seg.text.length} inicio=${JSON.stringify(seg.text.slice(0, 40))}`);
                }
              }
            }
          }
        }
      }
    }
  }
}
