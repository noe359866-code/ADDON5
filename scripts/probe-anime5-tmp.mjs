// Quinta sonda temporal de candidatos de anime.
// Mide lo que falta para decidir qué vale la pena implementar:
//  1) Docchi (pl): con el anime_id real, prueba extractHostStream en TODOS los
//     reproductores y cuenta cuántos devuelven medio directo (cobertura real).
//  2) AnimeGG (en): búsqueda por .mse → ficha → episodio → iframe →
//     «var videoSources» → fichero directo.
//  3) SubDubAnime (hi): dataId + qid → CDN Rumble directo, y rid → Rumble embed.
//  4) Tooniboy (hi): buscador WP → episodio → vidara / voe / streamruby.
// Cada resultado en su línea (el sanitizador corta la línea en el primer '?').
import { extractHostStream, hostLabelOf } from '../src/hostextract.js';
import { extractByse, isByseHost } from '../src/byse.js';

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

async function headBytes(url, headers = {}) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers, Range: 'bytes=0-1023' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const buf = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
    return { status: res.status, type: res.headers.get('content-type') || '', bytes: buf.byteLength };
  } catch (error) {
    return { status: 0, type: '', bytes: 0, error: String(error?.cause?.code || error?.message || error).slice(0, 50) };
  }
}

const out = [];
let printed = 0;
const log = (...parts) => out.push(parts.join(' '));
const flush = () => { console.log(out.slice(printed).join('\n')); printed = out.length; };
const clean = (u) => String(u || '').split('?')[0];

// ── 1) Docchi: cobertura real de extractores ───────────────────────────────
async function probeDocchiCoverage() {
  log('## Docchi (pl) — cobertura de extractores propios');
  const api = 'https://api.docchi.pl/v1';
  const latest = await get(`${api}/episodes/latest?limit=3`);
  const ep0 = JSON.parse(latest.text)[0];
  const ep = await get(`${api}/episodes/find/${ep0.anime_id}/${ep0.anime_episode_number}`);
  const list = JSON.parse(ep.text);
  log(`- anime_id ${ep0.anime_id} ep ${ep0.anime_episode_number}: ${list.length} reproductores`);
  let ok = 0;
  for (const p of list) {
    if (!p.player) continue;
    const host = (() => { try { return new URL(p.player).hostname; } catch { return ''; } })();
    const byse = isByseHost(host);
    let res = null;
    try { res = byse ? await extractByse(p.player, 'https://docchi.pl/') : await extractHostStream(p.player, 'https://docchi.pl/'); } catch { res = null; }
    const media = Array.isArray(res) ? res[0] : res;
    if (media?.url) ok += 1;
    log(`  - ${String(p.player_hosting).toUpperCase().padEnd(9)} ${clean(p.player)} → ${media?.url ? `OK ${clean(media.url)}` : `sin medio (${hostLabelOf(p.player) || 'sin extractor'})`}`);
  }
  log(`- RESULTADO: ${ok}/${list.length} reproductores con medio directo`);
  log('');
}

// ── 2) AnimeGG ────────────────────────────────────────────────────────────
async function probeAnimeGG() {
  log('## animegg.org (en)');
  const search = await get('https://www.animegg.org/search/?q=one%20piece');
  const blocks = [...search.text.matchAll(/class="mse"[^>]*>[\s\S]{0,400}?href="([^"]+)"/g)].map((m) => m[1]);
  const alt = [...search.text.matchAll(/<a[^>]+href="(\/[a-z0-9-]+)"/gi)].map((m) => m[1]).filter((h) => h.split('/').filter(Boolean).length === 1).slice(0, 8);
  log(`- /search: HTTP ${search.status}; .mse: ${blocks.join(' | ').slice(0, 160) || 'no'}`);
  log(`- enlaces de primer nivel: ${alt.join(' | ').slice(0, 200)}`);
  const seriesPath = blocks[0] || alt[0];
  if (!seriesPath) { log('- sin ficha', ''); return; }
  const detail = await get(new URL(seriesPath, 'https://www.animegg.org').href);
  log(`- ficha ${seriesPath}: HTTP ${detail.status}, ${detail.text.length} bytes`);
  const epHref = detail.text.match(/href="([^"]*episode[^"]*)"/i)?.[1];
  log(`- episodio enlazado: ${clean(epHref || '') || 'ninguno'}`);
  if (!epHref) { log(''); return; }
  const epUrl = new URL(epHref, 'https://www.animegg.org').href;
  const ep = await get(epUrl);
  const iframe = ep.text.match(/<iframe[^>]+src="([^"]+)"/i)?.[1];
  log(`- episodio: HTTP ${ep.status}, iframe: ${clean(iframe || '') || 'ninguno'}`);
  if (!iframe) { log(''); return; }
  const player = await get(new URL(iframe, epUrl).href, { headers: { Referer: epUrl } });
  const block = player.text.match(/var videoSources\s*=\s*(\[[\s\S]*?\]);/)?.[1] || '';
  const files = [...block.matchAll(/file\s*:\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const labels = [...block.matchAll(/label\s*:\s*["']([^"']+)["']/g)].map((m) => m[1]);
  log(`- reproductor: HTTP ${player.status}, videoSources: ${files.length} ficheros (${labels.join(', ')})`);
  for (const f of files.slice(0, 3)) {
    const abs = new URL(f, new URL(iframe, epUrl).href).href;
    const head = await headBytes(abs, { Referer: new URL(iframe, epUrl).origin + '/' });
    log(`  - ${clean(abs)} → HTTP ${head.status} ${head.type} ${head.bytes}b`);
  }
  log('');
}

// ── 3) SubDubAnime ────────────────────────────────────────────────────────
async function probeSubDub() {
  log('## subdubanime.site (hi)');
  const all = await get('https://blakiteapi.xyz/api/getAllAnime.php');
  const data = JSON.parse(all.text).data;
  const movie = Object.values(data.movies)[0];
  const series = Object.values(data.series)[0];
  log(`- película: ${movie.title} rid=${movie.rid || 'no'}`);
  const sKey = Object.keys(data.series)[0];
  const seasonKeys = Object.keys(series.seasons || {});
  log(`- serie: ${series.title} (tmdbId ${series.originalTmdbId}); temporadas: ${seasonKeys.join(',')}; rid por temporada: ${JSON.stringify(series.seasons?.[seasonKeys[0]]?.rid || {})}`);
  const stream = await get(`https://blakiteapi.xyz/api/get.php?tmdbId=${movie.originalTmdbId}`);
  const sdata = JSON.parse(stream.text).data;
  log(`- get.php película: HTTP ${stream.status}, dataId=${sdata.dataId}, qid=${sdata.qid}, format=${sdata.format}, quality=${sdata.quality}`);
  const codes = ['oaa', 'baa', 'caa', 'gaa', 'haa'];
  for (const code of codes.slice(0, 3)) {
    const cdn = `https://hugh.cdn.rumble.cloud/video/${sdata.dataId}.${code}.mp4`;
    const head = await headBytes(cdn);
    log(`  - ${code}.mp4 → HTTP ${head.status} ${head.type} ${head.bytes}b`);
  }
  if (movie.rid) {
    const rumble = await get(`https://rumble.com/embedJS/u3/?ifr=0&dref=rumble.com&request=video&ver=2&v=${movie.rid}`);
    const mp4 = rumble.text.match(/"(https:[^"]+\.mp4[^"]*)"/)?.[1];
    log(`- rumble embed rid ${movie.rid}: HTTP ${rumble.status}, mp4: ${mp4 ? clean(mp4).slice(0, 110) : 'no'}`);
  }
  // Un episodio de serie: id=<temporada>-<episodio>
  const firstSeason = seasonKeys[0];
  if (firstSeason) {
    const ep = await get(`https://blakiteapi.xyz/api/get.php?tmdbId=${series.originalTmdbId}&id=${firstSeason}-1`);
    log(`- get.php serie T${firstSeason}E1: HTTP ${ep.status}, ${ep.text.slice(0, 220).replace(/\s+/g, ' ')}`);
  }
  log('');
}

// ── 4) Tooniboy ───────────────────────────────────────────────────────────
async function probeTooniboy() {
  log('## tooniboy.xyz (hi)');
  const search = await get('https://tooniboy.xyz/?s=one%20piece&type=series');
  const href = search.text.match(/href="(https:\/\/tooniboy\.xyz\/(?:series|movies)\/[^"]+)"/)?.[1]?.split('?')[0]
    || search.text.match(/href="(\/(?:series|movies)\/[^"]+)"/)?.[1];
  log(`- /?s=: HTTP ${search.status}; ficha: ${clean(href || '') || 'ninguna'}`);
  if (!href) { log(''); return; }
  const detail = await get(new URL(href, 'https://tooniboy.xyz').href);
  log(`- ficha: HTTP ${detail.status}, ${detail.text.length} bytes; temporadas: ${[...detail.text.matchAll(/season-btn[^>]+data-url="([^"]+)"/g)].map((m) => clean(m[1])).join(' | ').slice(0, 160) || 'no'}`);
  const epHref = detail.text.match(/href="([^"]*episode[^"]*)"/i)?.[1]
    || [...detail.text.matchAll(/href="(https:\/\/tooniboy\.xyz\/episodes?\/[^"]+)"/g)].map((m) => m[1])[0];
  if (!epHref) { log('- sin enlace de episodio en la ficha', ''); return; }
  const epUrl = new URL(epHref, 'https://tooniboy.xyz').href;
  const ep = await get(epUrl);
  const embeds = [...new Set([...ep.text.matchAll(/https?:\/\/[^"'<> ]+/g)].map((m) => m[0].replace(/\\\//g, '/')).filter((u) => /vidara|voe\.|streamruby|filemoon|dood|uqload|streamtape/i.test(u)))];
  log(`- episodio ${clean(epUrl).slice(0, 80)}: HTTP ${ep.status}; embeds: ${embeds.length}`);
  for (const u of embeds.slice(0, 6)) {
    const r = await extractHostStream(u, epUrl).catch(() => null);
    log(`  - ${clean(u)} → ${r?.url ? `OK ${clean(r.url)}` : `sin medio (${hostLabelOf(u) || 'sin extractor'})`}`);
  }
  log('');
}

for (const probe of [probeDocchiCoverage, probeAnimeGG, probeSubDub, probeTooniboy]) {
  try { await probe(); } catch (error) { log(`- ERROR en ${probe.name}: ${String(error?.message || error).slice(0, 200)}`, ''); }
  flush();
}

const { writeFileSync } = await import('node:fs');
writeFileSync(process.env.REPORTE_FILE || 'reporte-anime5.md', out.join('\n'));
