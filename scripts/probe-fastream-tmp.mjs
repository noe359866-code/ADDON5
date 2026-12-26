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
    return {
      status: res.status, url: res.url, type: res.headers.get('content-type') || '',
      headers: Object.fromEntries(res.headers), text: (await res.text()).slice(0, 700000),
    };
  } catch (error) {
    return { status: 0, url, type: '', text: '', headers: {}, error: String(error?.message || error).slice(0, 100) };
  }
};
const urlsIn = (html) => [...new Set((String(html).match(/https?:\/\/[^\s"'<>\\]+/g) || [])
  .map((value) => value.replace(/&amp;/g, '&').replace(/\\\//g, '/'))
  .filter((value) => /\.m3u8|\.mp4(?:[?#]|$)|fastream\.to\/(?:dl|embed|e|d)/i.test(value)))];
const snippet = (html) => String(html).split('\n').filter((line) => /sources|file\s*:|m3u8|hls|player|file_code|auto|dl/i.test(line)).slice(0, 20).map((line) => line.replace(/https?:\/\/[^\s"'<>]+/g, (u) => clean(u)).slice(0, 700));

const embed = 'https://fastream.to/embed-lg1pxvbvk7s7.html';
const post = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://fastream.to/' }, body: new URLSearchParams({ op: 'embed', file_code: 'lg1pxvbvk7s7', auto: '1' }).toString() };
const targets = [
  ['embed actual', embed, {}],
  ['embed actual + dl', 'https://fastream.to/dl', post],
  ['pagina pública', 'https://fastream.to/lg1pxvbvk7s7', {}],
  ['e actual', 'https://fastream.to/e/lg1pxvbvk7s7', {}],
];
let cookie = '';
const reportPlaylist = async (playlistUrl, referer) => {
  const probe = await textOf(playlistUrl, { headers: { Referer: referer, Accept: '*/*', ...(cookie ? { Cookie: cookie } : {}) } });
  console.log(`playlist ${playlistUrl} -> HTTP ${probe.status} ${probe.type} final=${probe.url} len=${probe.text.length} inicio=${JSON.stringify(probe.text.slice(0, 220))}`);
  if (probe.status !== 200 || !/#EXTM3U/.test(probe.text)) return;
  const lines = probe.text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const variants = lines.filter((line) => !line.startsWith('#'));
  for (const variant of variants.slice(0, 4)) {
    const variantUrl = new URL(variant, playlistUrl).href;
    const vprobe = await textOf(variantUrl, { headers: { Referer: playlistUrl, Accept: '*/*', ...(cookie ? { Cookie: cookie } : {}) } });
    console.log(`  variante ${variantUrl} -> HTTP ${vprobe.status} ${vprobe.type} final=${vprobe.url} len=${vprobe.text.length}`);
    if (vprobe.status !== 200 || !/#EXTM3U/.test(vprobe.text)) continue;
    const segment = vprobe.text.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
    if (!segment) continue;
    const segmentUrl = new URL(segment, variantUrl).href;
    const seg = await textOf(segmentUrl, { headers: { Referer: variantUrl, Range: 'bytes=0-255', Accept: '*/*', ...(cookie ? { Cookie: cookie } : {}) } });
    console.log(`  segmento ${clean(segmentUrl)} -> HTTP ${seg.status} ${seg.type} len=${seg.text.length} inicio=${JSON.stringify(seg.text.slice(0, 40))}`);
  }
};

for (const [name, url, init] of targets) {
  console.log(`\n### ${name}`);
  const page = await textOf(url, init);
  console.log(`HTTP ${page.status} ${page.type} len=${page.text.length} final=${clean(page.url)} ${page.error || ''}`);
  console.log(`título=${(page.text.match(/<title[^>]*>([^<]+)/i) || [])[1] || ''}`);
  for (const line of snippet(page.text)) console.log(`script: ${line}`);
  const found = urlsIn(page.text);
  for (const foundUrl of found) console.log(`media: ${clean(foundUrl)}`);
  const setCookie = page.headers['set-cookie'];
  if (setCookie) {
    cookie = setCookie.split(';')[0];
    console.log(`cookie de respuesta: ${cookie.slice(0, 100)}`);
  }
  if (name === 'embed actual') {
    const unpacked = unpackEval(page.text) || page.text;
    console.log(`desempaquetado:\n${unpacked.split('\n').filter((line) => /file|sources|m3u8|hls/i.test(line)).slice(0, 12).join('\n')}`);
    const extracted = await extractHostStream(embed, 'https://fastream.to/', {});
    console.log(`extractor local: ${extracted ? `${extracted.url} altura=${extracted.height || 'desconocida'}` : 'sin stream'}`);
    const candidates = [...new Set([...urlsIn(unpacked), ...(extracted?.url ? [extracted.url] : [])])];
    for (const candidate of candidates) {
      for (const mode of ['original', 'sin-query']) {
        const candidateUrl = new URL(candidate);
        if (mode === 'sin-query') candidateUrl.search = '';
        console.log(`candidato ${mode}: ${candidateUrl.href}`);
        await reportPlaylist(candidateUrl.href, embed);
      }
    }
  }
}
