// Sonda temporal de SeriesMetro; se retira después de la investigación.
import { extractHostStream } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';

const SITE = 'https://www3.seriesmetro.net';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const baseHeaders = { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5', Accept: 'text/html,application/json,*/*' };
const get = async (url, init = {}) => {
  try {
    const res = await fetch(url, { ...init, headers: { ...baseHeaders, ...(init.headers || {}) }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    return { status: res.status, url: res.url, type: res.headers.get('content-type') || '', text: (await res.text()).slice(0, 900000) };
  } catch (error) {
    return { status: 0, url, type: '', text: '', error: String(error?.message || error).slice(0, 180) };
  }
};
const clean = (value) => String(value || '').replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').slice(0, 500);
const paramsOf = (value) => {
  try {
    return [...new URL(value).searchParams.entries()]
      .filter(([key]) => ['trembed', 'trid', 'trtype'].includes(key))
      .map(([key, val]) => `${key}=${val}`).join('&');
  } catch { return ''; }
};
const optionLabels = (html) => [...String(html).matchAll(/href=["']#options-(\d+)["'][\s\S]*?<span class=["']server["']>([\s\S]*?)<\/span>/gi)]
  .map((m) => `${m[1]}:${clean(m[2].replace(/<[^>]+>/g, ' '))}`).join('|');
const snippets = (html) => String(html).split(/\r?\n/).filter((line) => /trembed|data-post|options-|trid|trtype|iframe|admin-ajax|capitulo|fastream/i.test(line)).slice(0, 35).map((line) => clean(line));
const trembedUrls = (html, pageUrl) => {
  const raw = [...String(html).matchAll(/https?:\/\/[^\s"'<>]+|\?trembed=[^\s"'<>]+/gi)]
    .map((m) => m[0]).filter((value) => value.includes('trembed='));
  console.log(`TREMBED_RAW ${JSON.stringify(raw.slice(0, 12))}`);
  return [...new Set(raw.map((value) => clean(value)).map((value) => {
    try { return new URL(value, pageUrl).href; } catch { return null; }
  }))].filter(Boolean);
};
const iframeUrls = (html) => [...new Set([...String(html).matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)].map((m) => clean(m[1])))];
const reportPage = async (name, url, init) => {
  const page = await get(url, init);
  console.log(`\nPAGE ${name} ${url} -> ${page.status} ${page.type} len=${page.text.length} final=${page.url} ${page.error || ''}`);
  console.log(`TITLE ${(page.text.match(/<title[^>]*>([^<]+)/i) || [])[1] || ''}`);
  for (const line of snippets(page.text)) console.log(`HTML ${clean(line)}`);
  console.log(`TREMBED_CONTEXT ${JSON.stringify((page.text.match(/.{0,120}trembed.{0,300}/gi) || []).slice(0, 8))}`);
  const trembed = trembedUrls(page.text, url);
  console.log(`TREMBED ${JSON.stringify(trembed)}`);
  console.log(`TREMBED_PARAMS ${trembed.map(paramsOf).join(' | ')}`);
  console.log(`OPTIONS ${optionLabels(page.text)}`);
  const post = (page.text.match(/data-post=["'](\d+)["']/) || [])[1];
  console.log(`DATA_POST ${post || 'no'}`);
  return { page, trembed, post };
};
const probeEmbed = async (embedUrl, pageUrl) => {
  console.log(`\nEMBED ${embedUrl}`);
  console.log(`EMBED_PARAMS ${paramsOf(embedUrl)}`);
  const embedPage = await get(embedUrl, { headers: { Referer: pageUrl } });
  console.log(`EMBED_PAGE -> ${embedPage.status} ${embedPage.type} len=${embedPage.text.length} ${embedPage.error || ''}`);
  for (const line of snippets(embedPage.text)) console.log(`EMBED_HTML ${clean(line)}`);
  const frames = iframeUrls(embedPage.text);
  console.log(`FRAMES ${JSON.stringify(frames)}`);
  for (const frame of frames) {
    if (!/fastream\.to/i.test(frame)) continue;
    const extracted = await extractHostStream(frame, pageUrl, {});
    console.log(`EXTRACTED ${JSON.stringify(extracted)}`);
    if (!extracted?.url) continue;
    const verdict = await probeStream(
      { url: extracted.url, behaviorHints: { proxyHeaders: { request: { Referer: extracted.referer || pageUrl } } } },
      { timeoutMs: 10000 },
    );
    console.log(`VERDICT ${verdict}`);
  }
};

try {
  const series = await reportPage('serie', `${SITE}/serie/breaking-bad/`);
  if (series.post) {
    const ajax = await get(`${SITE}/wp-admin/admin-ajax.php`, {
      method: 'POST',
      headers: { Referer: series.page.url, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ action: 'action_select_season', post: series.post, season: '1' }).toString(),
    });
    console.log(`\nAJAX -> ${ajax.status} ${ajax.type} len=${ajax.text.length} ${ajax.error || ''}`);
    for (const line of snippets(ajax.text)) console.log(`AJAX_HTML ${clean(line)}`);
    console.log(`AJAX_HREFS ${JSON.stringify([...ajax.text.matchAll(/href=["']([^"']*capitulo[^"']*)["']/gi)].map((m) => clean(m[1])).slice(0, 20))}`);
  }
  const episode = await reportPage('episodio', `${SITE}/capitulo/breaking-bad-temporada-1-capitulo-1/`);
  for (const url of [...new Set([...series.trembed, ...episode.trembed])]) await probeEmbed(url, episode.page.url);
  const movie = await reportPage('pelicula', `${SITE}/pelicula/el-club-de-la-lucha/`);
  for (const url of movie.trembed) await probeEmbed(url, movie.page.url);
} catch (error) {
  console.error(`PROBE_ERROR ${error?.stack || error}`);
  process.exitCode = 1;
}
