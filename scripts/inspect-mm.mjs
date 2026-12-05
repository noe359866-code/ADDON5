// Diagnóstico de moviemaster contra la web real: descarga la ficha, repliega el
// flujo (pass → embed → servers) y muestra status, cabeceras y cuerpos.
// Nunca lanza: cualquier error se escribe en el archivo de salida.
const BASE = process.env.BASE_URL || 'http://127.0.0.1:7000';
const PAGE = process.env.MM_PAGE || 'https://demo.moviemaster.lat/movie/resident-evil-noche-cero-2026';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

async function main() {
  const lineas = [];
  const log = (s) => lineas.push(s);

  async function probe(nombre, url, opts = {}) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(25000), ...opts });
      const text = await res.text();
      log(`${nombre}: HTTP ${res.status} ct=${res.headers.get('content-type') || ''} len=${text.length}`);
      log(`  ${text.slice(0, 300).replace(/\s+/g, ' ')}`);
      return { res, text };
    } catch (err) {
      log(`${nombre}: ERROR ${String(err && err.message ? err.message : err)}`);
      return null;
    }
  }

  const res = await probe('ficha', PAGE, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9' },
  });
  if (!res) return lineas.join('\n');
  const html = res.text;
  log(`ficha: ${html.length} bytes`);
  const em = html.match(/data-embed\s*=\s*"([^"]*)"/i);
  log(`data-embed: ${em ? em[1].slice(0, 240) : 'NO ENCONTRADO'}`);
  const embedSrc = html.match(/https?:\/\/[^"&]*?\/embed\/(movie|tv)\/(\d+)[^" ]*/i);
  const passUrl = (html.match(/data-pass=&quot;([^&"]+)/i) || html.match(/data-pass="([^"]+)/i) || [])[1];
  log(`embedSrc: ${embedSrc ? embedSrc[0] : 'NO ENCONTRADO'}`);
  log(`passUrl: ${passUrl || 'NO ENCONTRADO'}`);

  const passAbs = passUrl ? new URL(passUrl, PAGE).href : PAGE;
  const pass = await probe('pass', passAbs, { headers: { 'User-Agent': UA, Referer: PAGE } });
  let passValue = null;
  if (pass) {
    try {
      passValue = JSON.parse(pass.text).pass || null;
    } catch {
      passValue = null;
    }
  }
  log(`passValue: ${passValue ? passValue.slice(0, 18) + '…' : 'null'}`);

  const baseEmbed = embedSrc
    ? embedSrc[0].replace(/&quot;.*$/, '').replace(/"$/, '')
    : 'https://api-encrypted.moviemaster.lat/embed/movie/1423191?lang=LAT';
  const conPass = baseEmbed + (baseEmbed.includes('?') ? '&' : '?') + 'pass=' + encodeURIComponent(passValue || '');
  await probe('embed+pass', conPass, { headers: { 'User-Agent': UA } });
  await probe('embed+pass+ref', conPass, {
    headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/' },
  });
  await probe('embed+pass+origin', conPass, {
    headers: { 'User-Agent': UA, Origin: 'https://demo.moviemaster.lat', Referer: 'https://demo.moviemaster.lat/' },
  });
  await probe('embed sin pass', baseEmbed, { headers: { 'User-Agent': UA } });
  await probe('embed+addon-headers', conPass, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://api-encrypted.moviemaster.lat/',
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
    },
  });
  await probe('embed+ref-demo+lang', conPass, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://demo.moviemaster.lat/',
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
    },
  });

  const qs = 'tmdb=1423191&type=movie';
  const origins = ['https://api-encrypted.moviemaster.lat', 'https://api.moviemaster.lat'];
  for (const origin of origins) {
    const sufijos = passValue ? [`&pass=${encodeURIComponent(passValue)}`, ''] : [''];
    for (const s of sufijos) {
      await probe(`servers ${origin}${s ? ' +pass' : ''}`, `${origin}/servers?${qs}${s}`, {
        headers: { 'User-Agent': UA, Referer: 'https://demo.moviemaster.lat/', Accept: 'application/json' },
      });
      if (s) {
        await probe(`servers ${origin} +pass +addon-headers`, `${origin}/servers?${qs}${s}`, {
          headers: {
            'User-Agent': UA,
            Referer: `${origin}/`,
            'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
            Accept: 'application/json',
          },
        });
      }
    }
  }

  const dbg = await probe('debug', `${BASE}/debug/movie/${encodeURIComponent(PAGE)}`);
  let traza = 'sin traza';
  if (dbg) {
    try {
      const data = JSON.parse(dbg.text);
      traza = JSON.stringify(data.trace);
      traza += `\nstreams=${data.streams.length}`;
      traza += `\nfetches=${JSON.stringify(data.fetches)}`;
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
