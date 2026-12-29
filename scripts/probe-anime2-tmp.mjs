// Segunda sonda temporal de candidatos de anime.
// 1) Cadena completa de Docchi (polaco): API → slug → episodios → hosts.
// 2) Reproductores que sirven los candidatos en español que sí respondieron
//    (monoschinos.st, tioanime.com, animeav1.com, latanime.org, serieskao):
//    se listan los hosts y se intenta resolver con nuestro extractor propio
//    (src/hostextract.js), es decir, se mide cobertura real, no supuesta.
import { extractHostStream } from '../src/hostextract.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const TIMEOUT_MS = 15000;

async function get(url, init = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      ...init,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/json', 'Accept-Language': 'es;q=0.9,en;q=0.8', ...(init.headers || {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    return { status: res.status, ms: Date.now() - started, text, final: res.url };
  } catch (error) {
    return { status: 0, ms: Date.now() - started, text: '', error: String(error?.cause?.code || error?.message || error).slice(0, 60) };
  }
}

const out = [];

// ── 1) Docchi ───────────────────────────────────────────────────────────────
async function probeDocchi() {
  const api = 'https://api.docchi.pl/v1';
  const related = await get(`${api}/series/related/${encodeURIComponent('jujutsu kaisen')}`);
  let items = [];
  try { items = JSON.parse(related.text); } catch { /* no JSON */ }
  const first = Array.isArray(items) ? items.find((i) => i.slug) : null;
  if (!first) {
    out.push(`## Docchi`, `- related status=${related.status} sin resultados parseables (${related.text.slice(0, 120)})`, '');
    return;
  }
  const slug = first.slug;
  const name = first.title || slug;
  const count = await get(`${api}/episodes/count/${slug}`);
  const countBody = count.text.slice(0, 200);
  const ep = await get(`${api}/episodes/find/${slug}/1`);
  let episodes = [];
  try { episodes = JSON.parse(ep.text); } catch { /* no JSON */ }
  const hosts = Array.isArray(episodes) ? [...new Set(episodes.map((p) => String(p.player_hosting || '').toLowerCase()).filter(Boolean))] : [];
  const sample = Array.isArray(episodes) && episodes[0] ? Object.keys(episodes[0]).join(',') : '';
  out.push('## Docchi (Polaco)', `- slug: \`${slug}\` (${name})`, `- /episodes/count: HTTP ${count.status} → ${countBody.replace(/\s+/g, ' ').slice(0, 120)}`, `- /episodes/find/${slug}/1: HTTP ${ep.status}, ${episodes.length} reproductores`, `- claves: ${sample}`, `- hosts: ${hosts.join(', ') || '(ninguno)'}`, `- muestra: ${JSON.stringify(episodes[0] || {}).slice(0, 400)}`, '');

  // Intento de resolución con nuestro extractor del primer host que reconozcamos.
  const firstPlayer = Array.isArray(episodes) ? episodes[0] : null;
  if (firstPlayer?.player) {
    const resolved = await extractHostStream(firstPlayer.player, 'https://docchi.pl/').catch((e) => ({ error: String(e?.message || e) }));
    out.push(`- extractHostStream(${firstPlayer.player_hosting}): ${resolved?.url ? `OK ${resolved.url.slice(0, 90)}` : JSON.stringify(resolved).slice(0, 200)}`, '');
  }
}

// ── 2) Hosts de candidatos en español ──────────────────────────────────────
const ES_WATCH = [
  ['monoschinos', 'https://monoschinos.st/anime/one-piece', /<a[^>]+href="([^"]*\/ver\/[^"]+)"/i],
  ['tioanime', 'https://tioanime.com/anime/one-piece', /<a[^>]+href="([^"]*\/ver\/[^"]+)"/i],
  ['animeav1', 'https://animeav1.com/media/one-piece', /\/catalogo\/one-piece/i],
  ['latanime', 'https://latanime.org/anime/one-piece', /\/episodio\/|\/ver\//i],
  ['serieskao', 'https://serieskao.top/serie/one-piece', /\/capitulo\/|\/episodio\//i],
];
const HOST_RE = /(?:src|data-src|data-player|data-url|data-video|href)=["'](https?:\/\/[^"'<>]+)/gi;
const PLAYER_HINT = /streamtape|filemoon|byse|dood|mixdrop|vidhide|lulustream|vidmoly|vidoza|uqload|voe|fastream|ok\.ru|okru|streamwish|wishembed|vidguard|voe|netu|hls|mp4|uns\.bio|player\.zilla|mega\.nz|mediafire|mp4upload|streamlare|supervideo|dropload|vidara|goodstream|streamhub|wolfstream|veev|abysscdn|abyss|rumble|pixeldrain|sendvid|yourupload|dailymotion|sibnet|vk\.com/i;

async function probeSpanish() {
  out.push('## Hosts de candidatos en español');
  for (const [name, pageUrl, epRe] of ES_WATCH) {
    const page = await get(pageUrl);
    if (page.status !== 200) {
      out.push(`- **${name}**: la ficha ${pageUrl} devolvió HTTP ${page.status || page.error}`, '');
      continue;
    }
    const epMatch = page.text.match(epRe);
    const epUrl = epMatch && epMatch[1] ? new URL(epMatch[1], pageUrl).href : (epMatch && epMatch[0]?.startsWith('http') ? epMatch[0] : '');
    if (!epUrl) {
      out.push(`- **${name}**: ficha OK (${page.text.length}b) pero sin enlace de episodio reconocible`, '');
      continue;
    }
    const ep = await get(epUrl, { headers: { Referer: pageUrl } });
    const found = new Set();
    for (const match of ep.text.matchAll(HOST_RE)) {
      const raw = match[1];
      if (PLAYER_HINT.test(raw)) found.add(raw.slice(0, 160));
    }
    const list = [...found].slice(0, 12);
    out.push(`- **${name}**: episodio ${epUrl} HTTP ${ep.status}; hosts detectados: ${list.length}`);
    for (const hostUrl of list) out.push(`  - ${hostUrl}`);
    // Prueba de extracción con el primero
    for (const hostUrl of list.slice(0, 3)) {
      const resolved = await extractHostStream(hostUrl, epUrl).catch((e) => ({ error: String(e?.message || e) }));
      const verdict = resolved?.url ? `OK → ${String(resolved.url).slice(0, 100)}` : (resolved?.error || resolved?.reason || 'no resuelto');
      out.push(`    · extract(${new URL(hostUrl).hostname}): ${String(verdict).slice(0, 160)}`);
    }
    out.push('');
  }
}

await probeDocchi();
await probeSpanish();
// SubDubAnime (hindi): forma real de la API JSON
const blak = await get('https://blakiteapi.xyz/api/getAllAnime.php');
out.push('## SubDubAnime (hindi)', `- getAlAlAnime.php HTTP ${blak.status}, ${blak.text.length} bytes, inicio: \`${blak.text.replace(/\s+/g, ' ').slice(0, 300)}\``, '');

const report = out.join('\n');
console.log(report);
const { writeFileSync } = await import('node:fs');
writeFileSync(process.env.REPORTE_FILE || 'reporte-anime2.md', report);
