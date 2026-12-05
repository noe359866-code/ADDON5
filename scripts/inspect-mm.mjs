// Diagnóstico de moviemaster contra la web real: repliega el flujo
// (pass → embed → servers) mostrando solo status y cabeceras. Nunca lanza.
const BASE = process.env.BASE_URL || 'http://127.0.0.1:7000';
const PAGE = process.env.MM_PAGE || 'https://demo.moviemaster.lat/movie/resident-evil-noche-cero-2026';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const LANG = 'es-ES,es;q=0.9,en;q=0.5';

async function main() {
  const lineas = [];
  const log = (s) => lineas.push(s);

  async function probe(nombre, url, opts = {}) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(25000), ...opts });
      const text = await res.text();
      log(`${nombre}: HTTP ${res.status} ct=${res.headers.get('content-type') || ''} len=${text.length}`);
      return text;
    } catch (err) {
      log(`${nombre}: ERROR ${String(err && err.message ? err.message : err)}`);
      return null;
    }
  }

  const html = await probe('ficha', PAGE, { headers: { 'User-Agent': UA, 'Accept-Language': LANG } });
  if (!html) return lineas.join('\n');
  log(`ficha: ${html.length} bytes`);
  const embedSrc = html.match(/https?:\/\/[^"&]*?\/embed\/(movie|tv)\/(\d+)[^" ]*/i);
  const passUrl = (html.match(/data-pass=&quot;([^&"]+)/i) || html.match(/data-pass="([^"]+)/i) || [])[1];
  log(`embedSrc: ${embedSrc ? embedSrc[0] : 'NO ENCONTRADO'}`);
  log(`passUrl: ${passUrl || 'NO ENCONTRADO'}`);

  const passAbs = passUrl ? new URL(passUrl, PAGE).href : PAGE;
  const passText = await probe('pass', passAbs, { headers: { 'User-Agent': UA, Referer: PAGE } });
  let passValue = null;
  if (passText) {
    try {
      passValue = JSON.parse(passText).pass || null;
    } catch {
      passValue = null;
    }
  }
  log(`pass: ${passValue ? 'OK (' + passValue.slice(0, 14) + '…)' : 'null'}`);

  const baseEmbed = embedSrc
    ? embedSrc[0].replace(/&quot;.*$/, '').replace(/"$/, '')
    : 'https://api-encrypted.moviemaster.lat/embed/movie/1423191?lang=LAT';
  const conPass = baseEmbed + (baseEmbed.includes('?') ? '&' : '?') + 'pass=' + encodeURIComponent(passValue || '');
  const qs = 'tmdb=1423191&type=movie';

  await probe('embed+pass (sin más)', conPass, { headers: { 'User-Agent': UA } });
  await probe('embed+pass+ref-demo', conPass, {
    headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/' },
  });
  await probe('embed+pass+addon-headers', conPass, {
    headers: { 'User-Agent': UA, Referer: 'https://api-encrypted.moviemaster.lat/', 'Accept-Language': LANG },
  });
  await probe('embed+pass+ref-demo+lang', conPass, {
    headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/', 'Accept-Language': LANG },
  });
  await probe('embed+pass+ref-demo+origin', conPass, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://demo.moviemaster.lat/',
      Origin: 'https://demo.moviemaster.lat',
    },
  });

  const serversUrl = `https://api-encrypted.moviemaster.lat/servers?${qs}&pass=${encodeURIComponent(passValue || '')}`;
  await probe('servers+pass', serversUrl, {
    headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/', Accept: 'application/json' },
  });
  await probe('servers+pass+addon-headers', serversUrl, {
    headers: { 'User-Agent': UA, Referer: 'https://api-encrypted.moviemaster.lat/', 'Accept-Language': LANG, Accept: 'application/json' },
  });
  await probe('servers+pass+ref-demo+lang', serversUrl, {
    headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/', 'Accept-Language': LANG, Accept: 'application/json' },
  });

  const dbgText = await probe('debug', `${BASE}/debug/movie/${encodeURIComponent(PAGE)}`);
  let traza = 'sin traza';
  if (dbgText) {
    try {
      const data = JSON.parse(dbgText);
      traza = JSON.stringify(data.trace);
      traza += `\nstreams=${data.streams.length}`;
    } catch {
      traza = 'debug: respuesta no JSON';
    }
  }
  const fs = await import('node:fs');
  fs.writeFileSync(process.env.TRACE_FILE || 'inspect-trace.txt', traza + '\n');
  return lineas.join('\n');
}

let salida = '';
try {
  salida = await main();
} catch (err) {
  salida = `ERROR: ${String(err && err.stack ? err.stack : err)}`;
}
console.log(salida);
const fs = await import('node:fs');
fs.writeFileSync(process.env.INSPECT_FILE || 'inspect-mm.txt', salida + '\n');
