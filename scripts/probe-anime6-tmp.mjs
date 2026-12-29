// Sexta y última sonda temporal de candidatos de anime.
//  - tioanime.com: scripts `var episodes` / `var videos` → hosts → extracción.
//  - tooniboy.xyz: buscador real `/s?q=` (el de la extensión) → episodio → hosts.
//  - animegg.org: fragmento del HTML del buscador para ver si cambió el marcado.
//  - vidara.so (Docchi): ¿usa el mismo POST /api/stream que vidara.to?
//  - animeheaven.me: segunda verificación de gate.php.
// Cada resultado en su propia línea (el sanitizador corta la línea en el '?').
import { extractHostStream, hostLabelOf } from '../src/hostextract.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const TIMEOUT_MS = 15000;

async function get(url, init = {}) {
  try {
    const res = await fetch(url, {
      ...init,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/json', 'Accept-Language': 'es;q=0.9,en;q=0.8', ...(init.headers || {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    return { status: res.status, text, final: res.url };
  } catch (error) {
    return { status: 0, text: '', error: String(error?.cause?.code || error?.message || error).slice(0, 60) };
  }
}

const out = [];
let printed = 0;
const log = (...parts) => out.push(parts.join(' '));
const flush = () => { console.log(out.slice(printed).join('\n')); printed = out.length; };
const clean = (u) => String(u || '').split('?')[0];

async function probeTioAnime() {
  log('## tioanime.com (es)');
  const search = await get('https://tioanime.com/directorio?q=one%20piece');
  const link = search.text.match(/href="(\/anime\/[^"]+)"/i)?.[1];
  log(`- buscador HTTP ${search.status}, ficha: ${clean(link) || 'ninguna'}`);
  if (!link) { log(''); return; }
  const detail = await get(`https://tioanime.com${link}`);
  const epScript = detail.text.match(/var episodes\s*=\s*\[([^\]]*)\]/)?.[1] || '';
  const infoScript = detail.text.match(/var anime_info\s*=\s*\[([^\]]*)\]/)?.[1] || '';
  const epNums = epScript.split(',').map((s) => s.trim()).filter(Boolean);
  const info = infoScript.split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
  log(`- ficha HTTP ${detail.status}, episodios: ${epNums.length}, primero: ${epNums[0] || '—'}, slug: ${info[1] || '—'}`);
  if (!epNums.length || !info[1]) { log(''); return; }
  const epUrl = `https://tioanime.com/ver/${info[1]}-${epNums[0]}`;
  const ep = await get(epUrl, { headers: { Referer: `https://tioanime.com${link}` } });
  const videosBlock = ep.text.match(/var videos\s*=\s*\[\[([\s\S]*?)\]\]/)?.[1] || '';
  const entries = videosBlock ? videosBlock.split('],[').map((s) => s.replace(/"/g, '').split(',')) : [];
  log(`- episodio HTTP ${ep.status}, hosts en var videos: ${entries.length}`);
  for (const [name, url] of entries) {
    if (!url) continue;
    const r = await extractHostStream(url, epUrl).catch(() => null);
    log(`  - ${name}: ${clean(url)} → ${r?.url ? `OK ${clean(r.url)}` : `sin medio (${hostLabelOf(url) || 'sin extractor'})`}`);
  }
  log('');
}

async function probeTooniboy() {
  log('## tooniboy.xyz (hi)');
  const search = await get('https://tooniboy.xyz/s?q=one+piece&type=series');
  log(`- /s HTTP ${search.status}, ${search.text.length} bytes`);
  const links = [...search.text.matchAll(/href="(https:\/\/tooniboy\.xyz\/(?:series|movies)\/[^"]+)"/g)].map((m) => m[1]);
  const fallback = [...search.text.matchAll(/href="(\/(?:series|movies)\/[^"]+)"/g)].map((m) => m[1]);
  const all = [...new Set([...links, ...fallback])];
  log(`- fichas encontradas: ${all.length}; primera: ${clean(all[0] || '')}`);
  if (!all.length) {
    const sample = search.text.match(/class="[^"]*(?:item|card|post)[^"]*"/i)?.[0] || '';
    log(`- pista de marcado: ${sample}`, '');
    return;
  }
  const detail = await get(new URL(all[0], 'https://tooniboy.xyz').href);
  const seasonUrls = [...detail.text.matchAll(/season-btn[^>]+data-url="([^"]+)"/g)].map((m) => m[1]);
  log(`- ficha HTTP ${detail.status}, temporadas: ${seasonUrls.length}`);
  let epUrl = '';
  for (const s of seasonUrls.slice(0, 1)) {
    const season = await get(new URL(s, 'https://tooniboy.xyz').href);
    const href = season.text.match(/href="(https:\/\/tooniboy\.xyz\/episodes?\/[^"]+)"/)?.[1] || season.text.match(/href="(\/episodes?\/[^"]+)"/)?.[1];
    if (href) { epUrl = new URL(href, 'https://tooniboy.xyz').href; break; }
  }
  if (!epUrl) {
    const href = detail.text.match(/href="(https:\/\/tooniboy\.xyz\/episodes?\/[^"]+)"/)?.[1] || detail.text.match(/href="(\/episodes?\/[^"]+)"/)?.[1];
    epUrl = href ? new URL(href, 'https://tooniboy.xyz').href : '';
  }
  log(`- episodio: ${clean(epUrl) || 'ninguno'}`);
  if (!epUrl) { log(''); return; }
  const ep = await get(epUrl);
  const embeds = [...new Set([...ep.text.matchAll(/https?:\/\/[^"'<> ]+/g)].map((m) => m[0].replace(/\\\//g, '/')).filter((u) => /vidara|voe\.|streamruby|ruby|filemoon|dood|uqload|streamtape|ok\.ru|dailymotion|sendvid|abyss/i.test(u)))];
  log(`- episodio HTTP ${ep.status}, embeds: ${embeds.length}`);
  for (const u of embeds.slice(0, 8)) {
    const r = await extractHostStream(u, epUrl).catch(() => null);
    log(`  - ${clean(u)} → ${r?.url ? `OK ${clean(r.url)}` : `sin medio (${hostLabelOf(u) || 'sin extractor'})`}`);
  }
  log('');
}

async function probeAnimeGG() {
  log('## animegg.org (en) — marcado del buscador');
  const search = await get('https://www.animegg.org/search/?q=one%20piece');
  log(`- HTTP ${search.status}, ${search.text.length} bytes, título: ${(search.text.match(/<title[^>]*>([^<]{0,60})/i)?.[1] || '').trim()}`);
  const classes = [...new Set([...search.text.matchAll(/class="([a-z0-9_ -]{2,40})"/gi)].map((m) => m[1]).filter((c) => /mse|first|anime|result|media|search/i.test(c)))];
  log(`- clases con pinta de resultado: ${classes.slice(0, 12).join(' | ') || 'ninguna'}`);
  const items = [...search.text.matchAll(/<a[^>]+href="([^"]+)"[^>]*>/gi)].map((m) => m[1]).filter((h) => /-episode-|series\/|anime\//i.test(h)).slice(0, 8);
  log(`- enlaces con pinta de anime: ${items.join(' | ').slice(0, 260) || 'ninguno'}`);
  log('');
}

async function probeVidaraSo() {
  log('## vidara.so (mismo protocolo que vidara.to?)');
  const embed = 'https://vidara.so/e/84pGYnEk4OPwn';
  const page = await get(embed, { headers: { Referer: 'https://docchi.pl/' } });
  log(`- embed HTTP ${page.status}, ${page.text.length} bytes, redirige a: ${clean(page.final || '')}`);
  const filecode = embed.split('/').pop();
  try {
    const res = await fetch('https://vidara.so/api/stream', {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://vidara.so', Referer: embed },
      body: JSON.stringify({ filecode, device: 'web' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.text().catch(() => '');
    let parsed = null;
    try { parsed = JSON.parse(body); } catch { /* texto */ }
    log(`- POST /api/stream HTTP ${res.status}; cuerpo: ${(parsed ? JSON.stringify(parsed) : body).replace(/\s+/g, ' ').slice(0, 220)}`);
  } catch (error) {
    log(`- POST /api/stream error: ${String(error?.message || error).slice(0, 100)}`);
  }
  log('');
}

async function probeAnimeHeaven() {
  log('## animeheaven.me (en) — segunda pasada');
  const search = await get('https://animeheaven.me/search.php?s=one%20piece');
  log(`- search.php HTTP ${search.status}, ${search.text.length} bytes`);
  const link = search.text.match(/href="(anime\.php\?[^"]+)"/i)?.[1];
  log(`- ficha: ${link ? 'sí' : 'no'}`);
  if (!link) { log(''); return; }
  const detail = await get(`https://animeheaven.me/${link}`);
  const gate = detail.text.match(/gate[ah]\s*\(\s*['"]([a-f0-9]{32})['"]/i)?.[1];
  log(`- gate key presente: ${gate ? 'sí' : 'no'}`);
  if (!gate) { log(''); return; }
  const animeId = link.split('anime.php?')[1] || '';
  const gateRes = await get(`https://animeheaven.me/gate.php?key=${gate}&anime=${animeId}`, { headers: { Cookie: `key=${gate}`, Referer: `https://animeheaven.me/${link}` } });
  const videos = [...gateRes.text.matchAll(/https?:\/\/[^"'<> ]*video\.mp4\?[^"'<> ]*/g)].map((m) => m[0].replace(/&amp;/g, '&'));
  log(`- gate.php HTTP ${gateRes.status}, URLs video.mp4: ${videos.length}`);
  if (videos.length) {
    const head = await get(videos[0], { headers: { Referer: 'https://animeheaven.me/', Range: 'bytes=0-1023' } });
    log(`- Range: HTTP ${head.status}, ${head.text.length} bytes`);
  }
  log('');
}

for (const probe of [probeTioAnime, probeTooniboy, probeAnimeGG, probeVidaraSo, probeAnimeHeaven]) {
  try { await probe(); } catch (error) { log(`- ERROR en ${probe.name}: ${String(error?.message || error).slice(0, 200)}`, ''); }
  flush();
}

const { writeFileSync } = await import('node:fs');
writeFileSync(process.env.REPORTE_FILE || 'reporte-anime6.md', out.join('\n'));
