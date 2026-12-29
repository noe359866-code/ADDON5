// Sonda temporal de candidatos de anime (polaco, español/latino, hindi, inglés
// y otros idiomas). Corre en GitHub Actions, que sí tiene salida a internet:
// desde el sandbox de desarrollo esos dominios no son alcanzables.
// No forma parte del add-on: solo mide si cada sitio responde, si hay reto de
// Cloudflare y, en los que tienen buscador o API conocidos, si devuelven
// resultados. El informe se publica como anotación del check run.
import { sanitizeTrace } from './trace-sanitize.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const CHALLENGE = /just a moment|cf-browser-verification|challenge-platform|attention required|cf_chl_|enable javascript and cookies/i;

// ── Candidatos por idioma ───────────────────────────────────────────────────
// Fuente: extensiones abiertas de Aniyomi (yuzono/anime-extensions, 267
// fuentes) y plugins CloudStream, más los dominios citados en listas públicas.
const SITES = [
  // Polaco
  ['pl', 'docchi', 'https://docchi.pl'],
  ['pl', 'docchi-api', 'https://api.docchi.pl/v1/series/list?limit=5'],
  ['pl', 'ogladajanime', 'https://ogladajanime.pl'],
  ['pl', 'shinden', 'https://shinden.pl'],
  ['pl', 'animezone', 'https://animezone.pl'],
  ['pl', 'desu-online', 'https://desu-online.pl'],
  ['pl', 'naszeanime', 'https://naszeanime.pl'],
  ['pl', 'animeni', 'https://animeni.pl'],
  ['pl', 'wbijam', 'https://wbijam.pl'],
  ['pl', 'fumetsu', 'https://fumetsu.pl'],
  ['pl', 'anime-odcinki', 'https://anime-odcinki.pl'],
  // Español / latino
  ['es', 'latanime', 'https://latanime.org'],
  ['es', 'jkanime', 'https://jkanime.net'],
  ['es', 'tioanime', 'https://tioanime.com'],
  ['es', 'monoschinos', 'https://monoschinos.st'],
  ['es', 'animeav1', 'https://animeav1.com'],
  ['es', 'animelatinohd', 'https://www.animelatinohd.com'],
  ['es', 'katanime', 'https://katanime.net'],
  ['es', 'veranime', 'https://verani.me'],
  ['es', 'animejl', 'https://www.anime-jl.net'],
  ['es', 'serieskao', 'https://serieskao.top'],
  ['es', 'animefenix', 'https://www.animefenix.com'],
  ['es', 'animeflv-one', 'https://vww.animeflv.one'],
  ['es', 'somosanime', 'https://www.somosanime.com'],
  ['es', 'animeid', 'https://animeid.sx'],
  ['es', 'mundodonghua', 'https://www.mundodonghua.com'],
  // Hindi
  ['hi', 'desidubanime', 'https://www.desidubanime.me'],
  ['hi', 'subdubanime', 'https://www.subdubanime.site'],
  ['hi', 'subdubanime-api', 'https://blakiteapi.xyz/api/getAllAnime.php'],
  ['hi', 'watchanimeworld', 'https://watchanimeworld.ro'],
  ['hi', 'watchanimeworld-top', 'https://watchanimeworld.top'],
  ['hi', 'tooniboy', 'https://tooniboy.xyz'],
  ['hi', 'animesaltcx', 'https://animesalt.cx'],
  ['hi', 'yomovies', 'https://yomovies.academy'],
  // Inglés
  ['en', 'animepahe', 'https://animepahe.pw'],
  ['en', 'aniwave', 'https://animewave.to'],
  ['en', 'animesuge', 'https://animesuge.cz'],
  ['en', 'kickassanime', 'https://kaa.al'],
  ['en', 'mkissa', 'https://mkissa.to'],
  ['en', 'mkissa-api', 'https://api.mkissa.net'],
  ['en', 'animegg', 'https://www.animegg.org'],
  ['en', 'animeheaven', 'https://animeheaven.me'],
  ['en', 'anikoto', 'https://anikoto.cz'],
  ['en', 'animenosub', 'https://animenosub.to'],
  ['en', 'animetake', 'https://animetake.tv'],
  ['en', 'asiaflix', 'https://asiaflix.net'],
  ['en', 'animesalt', 'https://animesalt.me'],
  ['en', 'blzone', 'https://blzone.net'],
  ['en', 'anihq', 'https://anihq.cc'],
  ['en', 'animeparadise', 'https://www.animeparadise.moe'],
  ['en', 'animesogo', 'https://animesogo.to'],
  ['en', 'animetoki', 'https://animetoki.com'],
  ['en', 'hianime', 'https://hianime.to'],
  ['en', '9anime', 'https://9anime.org.lv'],
  ['en', 'anipm', 'https://anipm.pk'],
  ['en', 'ani-pm-viejo', 'https://ani.pm'],
  // Más idiomas
  ['pt', 'animefire', 'https://animefire.one'],
  ['pt', 'betteranime', 'https://betteranime.io'],
  ['pt', 'animesdigital', 'https://animesdigital.org'],
  ['pt', 'animesonlinecc', 'https://animesonlinecc.to'],
  ['pt', 'anitube', 'https://www.anitube.vip'],
  ['pt', 'goyabu', 'https://goyabu.io'],
  ['pt', 'sushianimes', 'https://sushianimes.com.br'],
  ['de', 'aniworld', 'https://aniworld.to'],
  ['de', 'serienstream', 'https://serienstream.to'],
  ['de', 'anime-loads', 'https://www.anime-loads.org'],
  ['de', 'anime-stream', 'https://anime-stream.to'],
  ['de', 'anime-base', 'https://anime-base.net'],
  ['fr', 'voiranime', 'https://voiranime.cx'],
  ['fr', 'anime-sama', 'https://anime-sama.to'],
  ['fr', 'otakufr', 'https://otakufr.cc'],
  ['fr', 'jetanime', 'https://ssl.jetanimes.com'],
  ['fr', 'french-anime', 'https://french-anime.com'],
  ['fr', 'vostfree', 'https://ipv4.vostfree.ws'],
  ['it', 'animeunity', 'https://animeunity.cx'],
  ['it', 'animeworld', 'https://www.animeworld.ac'],
  ['it', 'animesaturn', 'https://www.animemars.org'],
  ['it', 'aniplay', 'https://aniplay.co'],
  ['ar', 'witanime', 'https://witanime.site'],
  ['ar', 'animelek', 'https://animelek.me'],
  ['ar', 'anime4up', 'https://animee4up.com'],
  ['ar', 'okanime', 'https://www.okanime.xyz'],
  ['id', 'otakudesu', 'https://otakudesu.blog'],
  ['id', 'samehadaku', 'https://v2.samehadaku.how'],
  ['id', 'kuramanime', 'https://v20.kuramanime.ing'],
  ['id', 'oploverz', 'https://aku.oploverz.diy'],
  ['id', 'nimegami', 'https://nimegami.id'],
  ['ru', 'animelib', 'https://animelib.org/ru'],
  ['ru', 'animego', 'https://animego.studio'],
  ['ru', 'animevost', 'https://animevost.org'],
  ['ru', 'yummyanime', 'https://ru.yummyani.me'],
  ['tr', 'animeler', 'https://animeler.pw'],
  ['tr', 'anizm', 'https://anizm.net'],
  ['tr', 'asyaanimeleri', 'https://asyaanimeleri.top'],
  ['tr', 'tranimaci', 'https://tranimaci.com'],
];

const TIMEOUT_MS = 12000;

async function fetchText(url, init = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      ...init,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/json', 'Accept-Language': 'en;q=0.9', ...(init.headers || {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    return { ok: true, status: res.status, ms: Date.now() - started, text, final: res.url };
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - started, text: '', error: String(error?.cause?.code || error?.message || error).slice(0, 48) };
  }
}

function titleOf(html) {
  return (String(html).match(/<title[^>]*>([^<]{0,90})/i)?.[1] || '').replace(/\s+/g, ' ').trim();
}

function verdictOf(result) {
  if (!result.ok) return `RED-${result.error}`;
  if (CHALLENGE.test(result.text.slice(0, 120000))) return 'RETO-CF';
  if (result.status === 403 || result.status === 429) return `BLOQ-${result.status}`;
  if (result.status >= 400) return `HTTP-${result.status}`;
  return `OK-${result.status}`;
}

const lines = [];
const baseRows = [];

async function probeSite([lang, name, url]) {
  const result = await fetchText(url);
  const verdict = verdictOf(result);
  const title = result.ok ? titleOf(result.text) : '';
  baseRows.push({ lang, name, url, verdict, ms: result.ms, bytes: result.text.length, final: result.final || '', title });
  console.log(`${verdict.padEnd(14)} ${lang} ${name.padEnd(20)} ${String(result.ms).padStart(5)}ms ${String(result.text.length).padStart(7)}b ${title.slice(0, 50)}`);
}

// ── Buscadores / APIs concretos ────────────────────────────────────────────
const SEARCHES = [
  ['es', 'latanime', `https://latanime.org/buscar?q=${encodeURIComponent('one piece')}`, /href="[^"]*\/anime\//i],
  ['es', 'jkanime', `https://jkanime.net/buscar/${encodeURIComponent('one piece')}`, /anime__item|anime-item|href="[^"]*\/[^"]*one-piece/i],
  ['es', 'tioanime', `https://tioanime.com/directorio?q=${encodeURIComponent('one piece')}`, /href="[^"]*\/anime\//i],
  ['es', 'monoschinos', `https://monoschinos.st/buscar?q=${encodeURIComponent('one piece')}`, /href="[^"]*\/anime\//i],
  ['es', 'animeav1', `https://animeav1.com/catalogo?search=${encodeURIComponent('one piece')}`, /\/catalogo\/|\/media\//i],
  ['es', 'katanime', `https://katanime.net/buscar?q=${encodeURIComponent('one piece')}`, /href="[^"]*\/anime\//i],
  ['es', 'animelatinohd', `https://www.animelatinohd.com/directorio?search=${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['es', 'animejl', `https://www.anime-jl.net/animes?search=${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['en', 'animepahe', `https://animepahe.pw/?s=${encodeURIComponent('one piece')}`, /\/anime\/|\/play\//i],
  ['en', 'animesuge', `https://animesuge.cz/?s=${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['en', 'anikoto', `https://anikoto.cz/?s=${encodeURIComponent('one piece')}`, /\/watch\//i],
  ['en', 'animeheaven', `https://animeheaven.me/search.php?s=${encodeURIComponent('one piece')}`, /anime\.php\?/i],
  ['hi', 'tooniboy', `https://tooniboy.xyz/?s=${encodeURIComponent('one piece')}`, /series|pelicula|anime/i],
  ['hi', 'yomovies', `https://yomovies.academy/?s=${encodeURIComponent('one piece')}`, /movie|episode/i],
  ['pt', 'animefire', `https://animefire.one/search/${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['de', 'aniworld', `https://aniworld.to/search?q=${encodeURIComponent('one piece')}`, /\/anime\/stream\//i],
  ['fr', 'voiranime', `https://voiranime.cx/?s=${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['it', 'animeunity', `https://animeunity.cx/ricerca?q=${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['ar', 'witanime', `https://witanime.site/?search=${encodeURIComponent('one piece')}`, /\/anime\//i],
  ['id', 'otakudesu', `https://otakudesu.blog/?s=${encodeURIComponent('one piece')}`, /\/anime\//i],
];

async function probeSearch([lang, name, url, pattern]) {
  const result = await fetchText(url);
  const verdict = verdictOf(result);
  const hits = result.ok ? (result.text.match(new RegExp(pattern.source, 'gi')) || []).length : 0;
  console.log(`SEARCH ${verdict.padEnd(12)} ${lang} ${name.padEnd(16)} ${String(result.ms).padStart(5)}ms hits=${hits}`);
  return { lang, name, verdict, ms: result.ms, hits };
}

// Cadena de Docchi (polaco): API → slug → episodio → reproductores.
async function probeDocchi() {
  const api = 'https://api.docchi.pl/v1';
  const related = await fetchText(`${api}/series/related/${encodeURIComponent('jujutsu kaisen')}`);
  if (!related.ok || related.status >= 400) {
    console.log(`DOCCHI related ${verdictOf(related)}`);
    return { related: verdictOf(related) };
  }
  let items = [];
  try { items = JSON.parse(related.text); } catch { /* no JSON */ }
  const first = Array.isArray(items) ? items[0] : null;
  console.log(`DOCCHI related OK n=${Array.isArray(items) ? items.length : 0} first=${first?.slug || first?.title || '?'}`);
  let players = null;
  if (first?.slug) {
    const ep = await fetchText(`${api}/episodes/find/${first.slug}/1`);
    let list = [];
    try { list = JSON.parse(ep.text); } catch { /* no JSON */ }
    const hosts = Array.isArray(list) ? [...new Set(list.map((p) => p.player_hosting).filter(Boolean))] : [];
    console.log(`DOCCHI episode ${verdictOf(ep)} hosts=${hosts.join(',')}`);
    players = { status: ep.status, hosts };
  }
  return { related: 'OK', slug: first?.slug || '', players };
}

// Ogladajanime (polaco): buscador por POST a manager.php.
async function probeOgladajanime() {
  const body = new URLSearchParams({ page: '1', search_type: 'name', search: 'jujutsu' }).toString();
  const res = await fetchText('https://ogladajanime.pl/manager.php?action=get_search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://ogladajanime.pl/', Origin: 'https://ogladajanime.pl' },
    body,
  });
  const count = res.ok ? (res.text.match(/anime-item/g) || []).length : 0;
  console.log(`OGLADAJA ${verdictOf(res)} items=${count}`);
  return { verdict: verdictOf(res), count };
}

// SubDubAnime (hindi): API JSON de blakiteapi.
async function probeBlakite() {
  const res = await fetchText('https://blakiteapi.xyz/api/getAllAnime.php');
  let n = -1;
  try { const parsed = JSON.parse(res.text); n = Array.isArray(parsed) ? parsed.length : (Array.isArray(parsed?.data) ? parsed.data.length : -1); } catch { /* no JSON */ }
  console.log(`BLAKITE ${verdictOf(res)} n=${n}`);
  return { verdict: verdictOf(res), n };
}

const CONCURRENCY = 8;
async function runPool(items, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor;
      cursor += 1;
      await worker(items[i]);
    }
  });
  await Promise.all(runners);
}

await runPool(SITES, probeSite);
const searchRows = [];
await runPool(SEARCHES, async (item) => { searchRows.push(await probeSearch(item)); });
const [docchi, ogladajanime, blakite] = await Promise.all([probeDocchi(), probeOgladajanime(), probeBlakite()]);

// ── Reporte ────────────────────────────────────────────────────────────────
const byLang = new Map();
for (const row of baseRows) {
  if (!byLang.has(row.lang)) byLang.set(row.lang, []);
  byLang.get(row.lang).push(row);
}
lines.push('# Sonda de anime por idioma', '');
for (const [lang, rows] of byLang) {
  const ok = rows.filter((r) => r.verdict.startsWith('OK')).length;
  lines.push(`## ${lang} — ${ok}/${rows.length} responden`, '', '| Sitio | Veredicto | ms | Bytes | Título |', '|---|---|---:|---:|---|');
  for (const row of rows.sort((a, b) => a.verdict.localeCompare(b.verdict))) {
    lines.push(`| ${row.name} | ${row.verdict} | ${row.ms} | ${row.bytes} | ${String(row.title).replace(/\|/g, '/').slice(0, 44)} |`);
  }
  lines.push('');
}
lines.push('## Buscadores', '', '| Idioma | Sitio | Veredicto | Coincidencias |', '|---|---|---|---:|');
for (const row of searchRows.sort((a, b) => a.lang.localeCompare(b.lang))) {
  lines.push(`| ${row.lang} | ${row.name} | ${row.verdict} | ${row.hits} |`);
}
lines.push('', '## Docchi / Ogladajanime / Blakite', '');
lines.push(`- docchi: related=${JSON.stringify(docchi)}`);
lines.push(`- ogladajanime: ${JSON.stringify(ogladajanime)}`);
lines.push(`- blakite: ${JSON.stringify(blakite)}`);

const report = sanitizeTrace(lines.join('\n'));
console.log('\n' + report);
try {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(process.env.REPORTE_FILE || 'reporte-anime.md', report);
} catch { /* sin archivo */ }
