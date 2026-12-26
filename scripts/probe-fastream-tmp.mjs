// Sonda temporal de Fastream; se retira después de la investigación.
import { extractHostStream } from '../src/hostextract.js';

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
      const playlist = await textOf(extracted.url, { headers: { Referer: 'https://fastream.to/', Accept: '*/*' } });
      console.log(`playlist extraída -> HTTP ${playlist.status} ${playlist.type} len=${playlist.text.length} inicio=${JSON.stringify(playlist.text.slice(0, 180))}`);
      const segment = (playlist.text.match(/^([^#\s][^\n]+)$/m) || [])[1];
      if (segment) {
        const segmentUrl = new URL(segment, extracted.url).href;
        const seg = await textOf(segmentUrl, { headers: { Referer: extracted.url, Range: 'bytes=0-255' } });
        console.log(`segmento extraído ${clean(segmentUrl)} -> HTTP ${seg.status} ${seg.type} len=${seg.text.length} inicio=${JSON.stringify(seg.text.slice(0, 40))}`);
      }
    }
  }
}
