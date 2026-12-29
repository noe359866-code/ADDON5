// Tercera sonda temporal de candidatos de anime.
// Cierra las cadenas que las dos primeras dejaron a medias:
//  1) Docchi (pl): usa el listado de episodios real (episodes/count) para
//     saber qué animes tienen episodios y pide los reproductores de uno.
//  2) tioanime.com, animeav1.com, latanime.org: entra por los selectores
//     reales de sus extensiones y saca los hosts (y los decodifica si hace falta).
//  3) AnimeHeaven (en): cadena anime.php → gate.php con cookie key → .mp4.
//  4) SubDubAnime (hi): API blakite + CDN de Rumble.
// Para cada host que encontremos se intenta extractHostStream y se distingue
// "sin extractor" de "extractor que falló".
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
const log = (...parts) => { out.push(parts.join(' ')); };

// ── 1) Docchi ───────────────────────────────────────────────────────────────
async function probeDocchi() {
  log('## Docchi (Polaco)');
  const api = 'https://api.docchi.pl/v1';
  const latest = await get(`${api}/episodes/latest?limit=5`);
  let items = [];
  try { items = JSON.parse(latest.text); } catch { /* no JSON */ }
  const arr = Array.isArray(items) ? items : (Array.isArray(items?.data) ? items.data : []);
  log(`- /episodes/latest: HTTP ${latest.status}, ${arr.length} elementos; inicio: \`${latest.text.replace(/\s+/g, ' ').slice(0, 200)}\``);
  const ep0 = arr[0];
  const slug = ep0?.series?.slug || ep0?.slug || ep0?.anime_slug || '';
  if (!slug) { log('- sin slug en la respuesta; no se puede seguir la cadena', ''); return; }
  const epNum = ep0?.number ?? ep0?.anime_episode_number ?? ep0?.episode ?? 1;
  log(`- slug: \`${slug}\`, episodio ${epNum}`);
  const count = await get(`${api}/episodes/count/${slug}`);
  log(`- /episodes/count: HTTP ${count.status}, ${count.text.replace(/\s+/g, ' ').slice(0, 200)}`);
  const ep = await get(`${api}/episodes/find/${slug}/${epNum}`);
  let list = [];
  try { list = JSON.parse(ep.text); } catch { /* no JSON */ }
  if (!Array.isArray(list)) {
    log(`- /episodes/find/${slug}/${epNum}: HTTP ${ep.status}, cuerpo: \`${ep.text.replace(/\s+/g, ' ').slice(0, 220)}\``, '');
    return;
  }
  const hosts = [...new Set(list.map((p) => String(p.player_hosting || '').toLowerCase()).filter(Boolean))];
  log(`- /episodes/find/${slug}/${epNum}: HTTP ${ep.status}, ${list.length} reproductores`);
  log(`- hosts: ${hosts.join(', ')}`);
  for (const p of list.slice(0, 6)) log(`  - ${p.player_hosting}: ${String(p.player || '').slice(0, 120)} (traductor: ${p.translator_title || '?'})`);
  for (const p of list.slice(0, 4)) {
    if (!p.player) continue;
    const r = await extractHostStream(p.player, 'https://docchi.pl/');
    log(`  · extractHostStream(${p.player_hosting}): ${r?.url ? `OK → ${String(r.url).slice(0, 110)}` : 'null'}`);
  }
  log('');
}

// ── 2) tioanime / animeav1 / latanime ──────────────────────────────────────
const HOST_HINT = /^https?:\/\//;

async function probeTioAnime() {
  log('## tioanime.com (es)');
  const search = await get(`https://tioanime.com/directorio?q=one%20piece`);
  const link = search.text.match(/href="(\/anime\/[^"]+)"/i)?.[1];
  log(`- /directorio?q=one%20piece: HTTP ${search.status}, enlace: ${link || 'ninguno'}`);
  if (!link) { log(''); return; }
  const detail = await get(`https://tioanime.com${link}`);
  const eps = [...detail.text.matchAll(/href="(\/ver\/[^"]+)"/gi)].map((m) => m[1]);
  log(`- ficha: HTTP ${detail.status}, ${eps.length} episodios; primero: ${eps[0] || '—'}`);
  if (!eps.length) { log(''); return; }
  const epUrl = `https://tioanime.com${eps[0]}`;
  const ep = await get(epUrl, { headers: { Referer: `https://tioanime.com${link}` } });
  const raw = ep.text.match(/var videos\s*=\s*\[\[([\s\S]*?)\]\]/)?.[1] || '';
  log(`- episodio: HTTP ${ep.status}, bloque videos: ${raw ? 'sí' : 'no'} (${raw.length} bytes)`);
  const entries = raw ? raw.split('],[').map((s) => s.replace(/"/g, '').split(',')) : [];
  for (const [name, url] of entries) {
    if (!url) continue;
    log(`  - ${name}: ${url}`);
    if (HOST_HINT.test(url)) {
      const r = await extractHostStream(url, epUrl);
      log(`    · extract: ${r?.url ? `OK → ${String(r.url).slice(0, 110)}` : `null (etiqueta ${hostLabelOf(url) || 'sin extractor'})`}`);
    }
  }
  log('');
}

async function probeAnimeAv1() {
  log('## animeav1.com (es)');
  const search = await get(`https://animeav1.com/catalogo?search=one%20piece`);
  const href = search.text.match(/href="(\/media\/[^"]+)"/i)?.[1];
  log(`- /catalogo?search=: HTTP ${search.status}, enlace: ${href || 'ninguno'}`);
  if (!href) { log(''); return; }
  const detail = await get(`https://animeav1.com${href}`);
  const script = detail.text.match(/episodes\s*:\s*\[([^\]]*)\]/)?.[1] || '';
  const nums = [...script.matchAll(/number\s*:\s*([0-9.]+)/g)].map((m) => m[1]);
  log(`- ficha ${href}: HTTP ${detail.status}, episodios: ${nums.length}; primero: ${nums[0] || '—'}`);
  if (!nums.length) { log(''); return; }
  const epUrl = `https://animeav1.com${href}/${nums[0]}`;
  const ep = await get(epUrl);
  const hasNode = /node_ids/.test(ep.text);
  log(`- episodio ${epUrl}: HTTP ${ep.status}, node_ids: ${hasNode}`);
  const embeds = ep.text.match(/embeds\s*:\s*([\s\S]*?)downloads\s*:/)?.[1] || '';
  const pairs = [...embeds.matchAll(/\{\s*server\s*:\s*"([^"]*)"\s*,\s*url\s*:\s*"([^"]*)"/g)];
  for (const [, name, url] of pairs) {
    log(`  - ${name}: ${url}`);
    const r = await extractHostStream(url, epUrl);
    log(`    · extract: ${r?.url ? `OK → ${String(r.url).slice(0, 110)}` : `null (etiqueta ${hostLabelOf(url) || 'sin extractor'})`}`);
  }
  if (!pairs.length) log(`  (sin pares server/url; inicio del bloque: ${embeds.replace(/\s+/g, ' ').slice(0, 200)})`);
  log('');
}

async function probeLatanime() {
  log('## latanime.org (es)');
  const search = await get(`https://latanime.org/buscar?q=one%20piece`);
  const href = search.text.match(/href="(\/anime\/[^"]+)"/i)?.[1];
  log(`- /buscar?q=: HTTP ${search.status}, enlace: ${href || 'ninguno'}`);
  if (!href) { log(''); return; }
  const detail = await get(`https://latanime.org${href}`);
  const eps = [...detail.text.matchAll(/href="(\/ver\/[^"]+)"/gi)].map((m) => m[1]);
  const q = new Set(eps);
  log(`- ficha: HTTP ${detail.status}, ${q.size} episodios; primero: ${eps[0] || '—'}`);
  if (!q.size) { log(''); return; }
  const ep = await get(`https://latanime.org${eps[0]}`);
  const encoded = [...ep.text.matchAll(/data-player="([^"]+)"/g)].map((m) => m[1]);
  log(`- episodio: HTTP ${ep.status}, data-player: ${encoded.length}`);
  for (const raw of encoded.slice(0, 8)) {
    let url = '';
    try { url = Buffer.from(raw, 'base64').toString('utf8').trim(); } catch { /* base64 inválido */ }
    const src = url.match(/src=["']([^"']+)/i)?.[1] || url;
    log(`  - ${src.slice(0, 130)}`);
    if (HOST_HINT.test(src)) {
      const r = await extractHostStream(src, `https://latanime.org${eps[0]}`);
      log(`    · extract: ${r?.url ? `OK → ${String(r.url).slice(0, 110)}` : `null (etiqueta ${hostLabelOf(src) || 'sin extractor'})`}`);
    }
  }
  log('');
}

// ── 3) AnimeHeaven (en) ────────────────────────────────────────────────────
async function probeAnimeHeaven() {
  log('## animeheaven.me (en)');
  const search = await get(`https://animeheaven.me/search.php?s=one%20piece`);
  log(`- search.php: HTTP ${search.status}, ${search.text.length} bytes`);
  const link = search.text.match(/href="(anime\.php\?[^"]+)"/i)?.[1] || search.text.match(/(anime\.php\?[a-z0-9]+)/i)?.[1];
  log(`- enlace de ficha: ${link || 'ninguno'}`);
  if (!link) { log(''); return; }
  const detail = await get(`https://animeheaven.me/${link}`);
  const gate = detail.text.match(/gate[ah]\s*\(\s*['"]([a-f0-9]{32})['"]/i)?.[1] || detail.text.match(/id="([a-f0-9]{32})"/)?.[1];
  log(`- ficha: HTTP ${detail.status}, gate key: ${gate || 'ninguna'}`);
  if (!gate) {
    const hrefs = [...detail.text.matchAll(/gate\.php\?[^"']+/g)].slice(0, 3).map((m) => m[0]);
    log(`- referencias gate.php: ${hrefs.join(' | ') || 'ninguna'}`, '');
    return;
  }
  const animeId = link.includes('anime.php?') ? link.split('anime.php?')[1] : '';
  const gateRes = await get(`https://animeheaven.me/gate.php?key=${gate}&anime=${animeId}`, {
    headers: { Cookie: `key=${gate}`, Referer: `https://animeheaven.me/anime.php?${animeId}` },
  });
  log(`- gate.php: HTTP ${gateRes.status}, ${gateRes.text.length} bytes`);
  const videos = [...gateRes.text.matchAll(/https?:\/\/[^"'<> ]*video\.mp4\?[^"'<> ]*/g)].map((m) => m[0].replace(/&amp;/g, '&'));
  log(`- URLs video.mp4: ${videos.length}`);
  if (videos.length) {
    const head = await get(videos[0], { headers: { Referer: 'https://animeheaven.me/', Range: 'bytes=0-1023' } });
    log(`- cabecera del primero: HTTP ${head.status}, ${head.text.length} bytes leídos${head.error ? ` (${head.error})` : ''}`);
  }
  log('');
}

// ── 4) SubDubAnime (hi) ────────────────────────────────────────────────────
async function probeSubDub() {
  log('## subdubanime.site (hi)');
  const all = await get('https://blakiteapi.xyz/api/getAllAnime.php');
  let data = null;
  try { data = JSON.parse(all.text); } catch { /* no JSON */ }
  const movies = data?.data?.movies || {};
  const series = data?.data?.series || data?.data?.tv || {};
  const firstMovie = Object.values(movies)[0];
  const firstSeries = Object.values(series)[0];
  log(`- getAllAnime.php: HTTP ${all.status}, películas: ${Object.keys(movies).length}, series: ${Object.keys(series).length}`);
  log(`- ejemplo película: ${JSON.stringify(firstMovie)?.slice(0, 260)}`);
  log(`- ejemplo serie: ${JSON.stringify(firstSeries)?.slice(0, 260)}`);
  const id = firstMovie?.originalTmdbId || firstMovie?.tmdbId;
  if (id) {
    const stream = await get(`https://blakiteapi.xyz/api/get.php?tmdbId=${id}`);
    log(`- get.php?tmdbId=${id}: HTTP ${stream.status}, ${stream.text.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  const rid = firstMovie?.TMDB_DATA?.rid || firstMovie?.rid;
  if (rid) {
    const rumble = await get(`https://rumble.com/embedJS/u3/?ifr=0&dref=rumble.com&request=video&ver=2&v=${rid}`);
    log(`- rumble embed ${rid}: HTTP ${rumble.status}, ${rumble.text.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  log('');
}

for (const probe of [probeDocchi, probeTioAnime, probeAnimeAv1, probeLatanime, probeAnimeHeaven, probeSubDub]) {
  try {
    await probe();
  } catch (error) {
    log(`- ERROR en ${probe.name}: ${String(error?.message || error).slice(0, 200)}`, '');
  }
  console.log(out.slice(printed).join('\n'));
  printed = out.length;
}

const report = out.join('\n');
const { writeFileSync } = await import('node:fs');
writeFileSync(process.env.REPORTE_FILE || 'reporte-anime3.md', report);
