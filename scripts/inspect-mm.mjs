// Diagnóstico de moviemaster contra la web real: descarga la ficha, repliega el
// flujo (pass → embed → servers) y muestra status, cabeceras y cuerpos.
const BASE = process.env.BASE_URL || 'http://127.0.0.1:7000';
const PAGE = process.env.MM_PAGE || 'https://demo.moviemaster.lat/movie/resident-evil-noche-cero-2026';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const out = [];
const log = (s) => { out.push(s); };

async function probe(nombre, url, opts = {}) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(25000), ...opts });
    const text = await res.text();
    log(`${nombre}: HTTP ${res.status} ct=${res.headers.get('content-type') || ''} len=${text.length}`);
    log(`  ${text.slice(0, 500).replace(/\s+/g, ' ')}`);
    return { res, text };
  } catch (err) {
    log(`${nombre}: ERROR ${String(err && err.message ? err.message : err)}`);
    return null;
  }
}

const lineas = [];
const res = await fetch(PAGE, {
  headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9' },
  signal: AbortSignal.timeout(30000),
});
const html = await res.text();
lineas.push(`ficha: HTTP ${res.status} · ${html.length} bytes`);
const em = html.match(/data-embed\s*=\s*"([^"]*)"/i);
lineas.push(`data-embed: ${em ? em[1].slice(0, 240) : 'NO ENCONTRADO'}`);
const embedSrc = html.match(/https?:\/\/[^"&]*?\/embed\/(movie|tv)\/(\d+)[^" ]*/i);
const passUrl = (html.match(/data-pass=&quot;([^&"]+)/i) || html.match(/data-pass="([^"]+)/i) || [])[1];
lineas.push(`embedSrc: ${embedSrc ? embedSrc[0] : 'NO ENCONTRADO'}`);
lineas.push(`passUrl: ${passUrl || 'NO ENCONTRADO'}`);
lineas.push(`contiene PM_UI: ${/PM_UI/.test(html)} · /servers: ${/\/servers/.test(html)} · api.moviemaster: ${/api\.moviemaster\.lat/.test(html)}`);

// Flujo completo con sondeo detallado.
const passAbs = passUrl ? new URL(passUrl, PAGE).href : PAGE;
const pass = await probe('pass', passAbs, { headers: { 'User-Agent': UA, Referer: PAGE } });
const passValue = pass ? (() => { try { return JSON.parse(pass.text).pass; } catch { return null; } })() : null;
lineas.push(`passValue: ${passValue ? passValue.slice(0, 18) + '…' : 'null'}`);

const baseEmbed = embedSrc ? embedSrc[0].replace(/&quot;.*$/, '') : 'https://api-encrypted.moviemaster.lat/embed/movie/1423191?lang=LAT';
const variantes = [
  { nombre: 'embed+pass', url: baseEmbed + (baseEmbed.includes('?') ? '&' : '?') + 'pass=' + encodeURIComponent(passValue || '') },
  { nombre: 'embed+pass+ref', url: baseEmbed + (baseEmbed.includes('?') ? '&' : '?') + 'pass=' + encodeURIComponent(passValue || ''), headers: { Referer: 'https://demo.moviemaster.lat/' } },
  { nombre: 'embed+pass+origin', url: baseEmbed + (baseEmbed.includes('?') ? '&' : '?') + 'pass=' + encodeURIComponent(passValue || ''), headers: { Origin: 'https://demo.moviemaster.lat', Referer: 'https://demo.moviemaster.lat/' } },
  { nombre: 'embed+pass+xhr', url: baseEmbed + (baseEmbed.includes('?') ? '&' : '?') + 'pass=' + encodeURIComponent(passValue || ''), headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' } },
  { nombre: 'embed sin pass', url: baseEmbed },
];
for (const v of variantes) {
  await probe(v.nombre, v.url, { headers: { 'User-Agent': UA, ...(v.headers || {}) } });
}

const qs = 'tmdb=1423191&type=movie';
const origins = ['https://api-encrypted.moviemaster.lat', 'https://api.moviemaster.lat'];
for (const origin of origins) {
  const sufijos = passValue ? [`&pass=${encodeURIComponent(passValue)}`, ''] : [''];
  for (const s of sufijos) {
    await probe(`servers ${origin}${s ? ' +pass' : ''}`, `${origin}/servers?${qs}${s}`, {
      headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/', Accept: 'application/json' },
    });
  }
}

const encoded = encodeURIComponent(PAGE);
const dbg = await fetch(`${BASE}/debug/movie/${encoded}`, { signal: AbortSignal.timeout(180000) });
const data = await dbg.json();
lineas.push(`traza: ${JSON.stringify(data.trace)}`);
lineas.push(`streams: ${data.streams.length}`);

const salida = lineas.concat(out).join('\n');
console.log(salida);
const fs = await import('node:fs');
fs.writeFileSync(process.env.INSPECT_FILE || 'inspect-mm.txt', salida + '\n');
