// Diagnóstico de moviemaster contra la web real: descarga la ficha, muestra su
// estructura y la traza del resolutor. Se usa desde GitHub Actions.
const BASE = process.env.BASE_URL || 'http://127.0.0.1:7000';
const PAGE = process.env.MM_PAGE || 'https://demo.moviemaster.lat/movie/resident-evil-noche-cero-2026';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const lineas = [];

const res = await fetch(PAGE, {
  headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9' },
  signal: AbortSignal.timeout(30000),
});
const html = await res.text();
lineas.push(`ficha: HTTP ${res.status} · ${html.length} bytes`);
const em = html.match(/data-embed\s*=\s*"([^"]*)"/i);
lineas.push(`data-embed: ${em ? em[1].slice(0, 220) : 'NO ENCONTRADO'}`);
const pass = html.match(/data-pass\s*=\s*"([^"]*)"/i);
lineas.push(`data-pass: ${pass ? pass[1] : 'NO ENCONTRADO'}`);
const embedSrc = html.match(/\/embed\/(movie|tv)\/(\d+)/i);
lineas.push(`embed src: ${embedSrc ? embedSrc[0] : 'NO ENCONTRADO'}`);
const tmdb = html.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
lineas.push(`tmdb: ${tmdb ? tmdb[0] : 'NO ENCONTRADO'}`);
lineas.push(`contiene player-pass: ${/player-pass/.test(html)}`);
lineas.push(`contiene PM_UI: ${/PM_UI/.test(html)}`);
lineas.push(`contiene /servers: ${/\/servers/.test(html)}`);

const encoded = encodeURIComponent(PAGE);
const dbg = await fetch(`${BASE}/debug/movie/${encoded}`, { signal: AbortSignal.timeout(180000) });
const data = await dbg.json();
lineas.push(`traza: ${JSON.stringify(data.trace)}`);
lineas.push(`fetches: ${JSON.stringify(data.fetches)}`);
lineas.push(`streams: ${data.streams.length}`);

const salida = lineas.join('\n');
console.log(salida);
const fs = await import('node:fs');
fs.writeFileSync(process.env.INSPECT_FILE || 'inspect-mm.txt', salida + '\n');
