// Cuarta sonda temporal de candidatos de anime. Cierra las cadenas que faltaban:
//  - Docchi (pl): usa anime_id de /episodes/latest → /episodes/count → /episodes/find.
//  - AnimeGG (en): /search?q= → serie → episodio → iframe → var videoSources.
//  - AnimeHeaven (en): ya vista en la sonda 3; aquí se prueba el primer .mp4.
//  - SubDubAnime (hi): get.php?tmdbId= → CDN Rumble → fichero real.
//  - Voe / Byse: se llama al extractor propio y se dice si devuelve medio o no.
// Cada resultado va en su propia línea para que el sanitizador no recorte la
// línea siguiente (corta en el primer '?' de cada línea).
import { extractHostStream, isVoeHost, hostLabelOf } from '../src/hostextract.js';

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

async function probeDocchi() {
  log('## Docchi (Polaco)');
  const api = 'https://api.docchi.pl/v1';
  const latest = await get(`${api}/episodes/latest?limit=5`);
  const items = JSON.parse(latest.text);
  const ep0 = Array.isArray(items) ? items[0] : null;
  if (!ep0) { log('- /episodes/latest sin elementos', ''); return; }
  log(`- /episodes/latest: HTTP ${latest.status}, claves: ${Object.keys(ep0).join(', ')}`);
  const animeId = ep0.anime_id;
  const num = ep0.anime_episode_number;
  log(`- anime_id: ${animeId}, episodio ${num}, traductor: ${ep0.translator_title || '?'}`);
  const count = await get(`${api}/episodes/count/${animeId}`);
  log(`- /episodes/count: HTTP ${count.status}, cuerpo (primeros 160): ${count.text.slice(0, 160).replace(/\s+/g, ' ')}`);
  const ep = await get(`${api}/episodes/find/${animeId}/${num}`);
  let list = [];
  try { list = JSON.parse(ep.text); } catch { /* no JSON */ }
  if (!Array.isArray(list)) {
    log(`- /episodes/find: HTTP ${ep.status}, cuerpo (primeros 200): ${ep.text.slice(0, 200).replace(/\s+/g, ' ')}`, '');
    return;
  }
  log(`- /episodes/find: HTTP ${ep.status}, ${list.length} reproductores`);
  for (const p of list) log(`  - ${p.player_hosting} | ${String(p.player || '').split('?')[0]} | ${p.translator_title || ''}`);
  for (const p of list.slice(0, 5)) {
    if (!p.player) continue;
    const r = await extractHostStream(p.player, 'https://docchi.pl/');
    log(`  · extract(${p.player_hosting}): ${r?.url ? `OK ${String(r.url).split('?')[0]}` : `null (${hostLabelOf(p.player) || 'sin extractor'})`}`);
  }
  log('');
}

async function probeAnimeGG() {
  log('## animegg.org (Inglés)');
  const search = await get('https://www.animegg.org/search/?q=one%20piece');
  log(`- /search: HTTP ${search.status}, ${search.text.length} bytes`);
  const series = search.text.match(/href="(\/[a-z0-9-]+-episode-[^"]*-1)"/i)?.[1]
    || search.text.match(/class="mse"[^>]*|href="(\/[^"]+)"/i)?.[1];
  const links = [...search.text.matchAll(/href="(\/[^"#]+)"/g)].map((m) => m[1]).filter((h) => /ep|series|one-piece/i.test(h)).slice(0, 6);
  log(`- enlaces candidatos: ${links.join(' | ').slice(0, 240)}`);
  const epPath = links.find((l) => /episode/i.test(l)) || links[0];
  if (!epPath) { log('- sin enlace de episodio', ''); return; }
  const epUrl = `https://www.animegg.org${epPath}`;
  const ep = await get(epUrl);
  log(`- episodio ${epPath.split('?')[0]}: HTTP ${ep.status}, ${ep.text.length} bytes`);
  const iframe = ep.text.match(/<iframe[^>]+src="([^"]+)"/i)?.[1];
  log(`- iframe: ${iframe ? iframe.split('?')[0] : 'ninguno'}`);
  if (!iframe) {
    const ifs = [...ep.text.matchAll(/iframe[^>]{0,120}/gi)].slice(0, 3).map((m) => m[0].slice(0, 120));
    log(`- iframes crudos: ${ifs.join(' || ').slice(0, 300)}`, '');
    return;
  }
  const player = await get(iframe, { headers: { Referer: epUrl } });
  const srcBlock = player.text.match(/var videoSources\s*=\s*(\[[\s\S]*?\]);/)?.[1] || '';
  log(`- reproductor: HTTP ${player.status}, videoSources: ${srcBlock ? srcBlock.slice(0, 300).replace(/\s+/g, ' ') : 'no'}`);
  if (srcBlock) {
    const files = [...srcBlock.matchAll(/file\s*:\s*["']([^"']+)["']/g)].map((m) => m[1]);
    log(`- ficheros: ${files.map((f) => f.split('?')[0]).join(' | ')}`);
    if (files.length) {
      const head = await get(new URL(files[0], iframe).href, { headers: { Referer: new URL(iframe).origin + '/', Range: 'bytes=0-1023' } });
      log(`- cabecera del primero: HTTP ${head.status}, ${head.text.length} bytes`);
    }
  }
  log('');
}

async function probeAnimeHeaven() {
  log('## animeheaven.me (Inglés)');
  const search = await get('https://animeheaven.me/search.php?s=one%20piece');
  const link = search.text.match(/href="(anime\.php\?[^"]+)"/i)?.[1];
  if (!link) { log('- sin ficha en el buscador', ''); return; }
  const detail = await get(`https://animeheaven.me/${link}`);
  const gate = detail.text.match(/gate[ah]\s*\(\s*['"]([a-f0-9]{32})['"]/i)?.[1];
  if (!gate) { log('- sin gate key', ''); return; }
  const animeId = link.split('anime.php?')[1] || '';
  const gateRes = await get(`https://animeheaven.me/gate.php?key=${gate}&anime=${animeId}`, { headers: { Cookie: `key=${gate}`, Referer: `https://animeheaven.me/${link}` } });
  const videos = [...gateRes.text.matchAll(/https?:\/\/[^"'<> ]*video\.mp4\?[^"'<> ]*/g)].map((m) => m[0].replace(/&amp;/g, '&'));
  log(`- gate.php: HTTP ${gateRes.status}, ${videos.length} URLs video.mp4`);
  if (videos.length) {
    const u = new URL(videos[0]);
    log(`- primero: host ${u.host}, ruta ${u.pathname}`);
    const head = await get(videos[0], { headers: { Referer: 'https://animeheaven.me/', Range: 'bytes=0-2047' } });
    log(`- cabecera: HTTP ${head.status}, ${head.text.length} bytes`);
  }
  log('');
}

async function probeSubDub() {
  log('## subdubanime.site (Hindi)');
  const all = await get('https://blakiteapi.xyz/api/getAllAnime.php');
  const data = JSON.parse(all.text);
  const movies = data?.data?.movies || {};
  const first = Object.values(movies)[0];
  if (!first) { log('- sin películas en la API', ''); return; }
  log(`- getAllAnime.php: HTTP ${all.status}, películas ${Object.keys(movies).length}, series ${Object.keys(data?.data?.series || {}).length}`);
  log(`- película: ${first.title}, tmdbId ${first.originalTmdbId}, claves TMDB_DATA: ${Object.keys(first.TMDB_DATA || {}).slice(0, 12).join(',')}`);
  const rid = first.TMDB_DATA?.rid || first.rid || first.TMDB_DATA?.RID;
  log(`- rid de Rumble: ${rid || 'ninguno'}`);
  if (!rid) {
    const streams = await get(`https://blakiteapi.xyz/api/get.php?tmdbId=${first.originalTmdbId}`);
    log(`- get.php: HTTP ${streams.status}, ${streams.text.slice(0, 250).replace(/\s+/g, ' ')}`);
  } else {
    const rumble = await get(`https://rumble.com/embedJS/u3/?ifr=0&dref=rumble.com&request=video&ver=2&v=${rid}`);
    const mp4 = rumble.text.match(/"(https:[^"]+\.mp4)"/)?.[1];
    log(`- rumble embed: HTTP ${rumble.status}, ${rumble.text.length} bytes`);
    if (mp4) {
      log(`- mp4: ${mp4.split('?')[0].slice(0, 120)}`);
      const head = await get(mp4, { headers: { Range: 'bytes=0-1023' } });
      log(`- cabecera: HTTP ${head.status}, ${head.text.length} bytes`);
    }
  }
  log('');
}

async function probeExtractors() {
  log('## Extractores propios en hosts vistos');
  const pruebas = [
    ['voe.sx (animeav1/monoschinos)', 'https://voe.sx/e/bkvxsyie9vmw', 'https://animeav1.com/'],
    ['byselapuix.com (animeav1)', 'https://byselapuix.com/e/48hpdh861199', 'https://animeav1.com/'],
    ['filemoon.sx (monoschinos)', 'https://filemoon.sx/d/t6i1irlozfvh', 'https://monoschinos.st/'],
  ];
  for (const [name, url, ref] of pruebas) {
    log(`- ${name}: isVoeHost=${isVoeHost(new URL(url).hostname)}, etiqueta=${hostLabelOf(url)}`);
    const r = await extractHostStream(url, ref);
    log(`  · extract: ${r?.url ? `OK ${r.label} ${String(r.url).split('?')[0].slice(0, 100)}` : 'null'}`);
  }
  log('');
}

for (const probe of [probeDocchi, probeAnimeGG, probeAnimeHeaven, probeSubDub, probeExtractors]) {
  try { await probe(); } catch (error) { log(`- ERROR en ${probe.name}: ${String(error?.message || error).slice(0, 200)}`, ''); }
  flush();
}

const { writeFileSync } = await import('node:fs');
writeFileSync(process.env.REPORTE_FILE || 'reporte-anime4.md', out.join('\n'));
