// Comprobación en vivo del add-on: arranca contra las webs reales y verifica
// que /stream/:type/:id devuelve enlaces reproducibles.
// Se usa desde GitHub Actions, que sí tiene salida a internet. Incluye IDs
// explícitos de 4movie, CinemaOS, SvStream y Cyneva, además del ID IMDb habitual de Stremio.
const BASE = process.env.BASE_URL || 'http://127.0.0.1:7000';
const CHECK_STREAMS = process.env.CHECK_STREAMS === '1';

const casos = [
  {
    nombre: 'gnulahd · ficha',
    type: 'movie',
    id: 'https%3A%2F%2Fww3.gnulahd.nu%2Fver%2Fpacifico%2F',
  },
  {
    nombre: 'gnulahd · episodio',
    type: 'series',
    id: 'https%3A%2F%2Fww3.gnulahd.nu%2Fel-senor-de-los-anillos-los-anillos-de-poder-1x01%2F',
  },
  {
    nombre: '4movie · película (TMDb 278)',
    type: 'movie',
    id: '4movie:278',
  },
  {
    nombre: '4movie · episodio (IMDb)',
    type: 'series',
    id: 'tt0944947:1:1',
  },
  {
    nombre: 'cinemaos · película (TMDb 278)',
    type: 'movie',
    id: 'cinemaos:278',
  },
  {
    nombre: 'cinemaos · episodio (TMDb 1399)',
    type: 'series',
    id: 'cinemaos:tv:1399:1:2',
  },
  {
    nombre: 'svstream · película (TMDb 550)',
    type: 'movie',
    id: 'svstream:550',
  },
  {
    nombre: 'svstream · episodio (TMDb 1399)',
    type: 'series',
    id: 'svstream:tv:1399:1:1',
  },
  {
    nombre: 'cyneva · película (TMDb 550)',
    type: 'movie',
    id: 'cyneva:550',
  },
  {
    nombre: 'cyneva · episodio (TMDb 1399)',
    type: 'series',
    id: 'cyneva:tv:1399:1:1',
  },
  {
    nombre: 'tungtube · película (IMDb)',
    type: 'movie',
    id: 'tt0099685',
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(timeoutMs = 45000) {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      /* reintentar */
    }
    if (Date.now() - start > timeoutMs) return false;
    await sleep(1000);
  }
}

async function checkStreamUrl(stream) {
  const headers = (stream.behaviorHints && stream.behaviorHints.proxyHeaders
    && stream.behaviorHints.proxyHeaders.request) || {};
  try {
    const res = await fetch(stream.url, {
      method: 'GET',
      headers: { ...headers, Range: 'bytes=0-1023' },
      signal: AbortSignal.timeout(20000),
    });
    let text = '';
    if ((res.status === 200 || res.status === 206) && res.body) {
      const reader = res.body.getReader();
      try {
        const chunk = await reader.read();
        if (chunk.value) text = new TextDecoder().decode(chunk.value).slice(0, 80);
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    return { status: res.status, contentType: res.headers.get('content-type') || '', muestra: text };
  } catch (err) {
    return { status: 0, error: String(err && err.message ? err.message : err) };
  }
}

const resultados = [];

if (!(await waitForHealth())) {
  console.error('El add-on no respondió en /health');
  process.exit(1);
}
console.log(`Add-on activo en ${BASE}\n`);

const disabled = ['videoapp:550', 'flystream:278', 'streamlyfun:278', 'ghostflix:550', 'youplex:550'];
for (const id of disabled) {
  const res = await fetch(`${BASE}/debug/movie/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(5000) });
  const data = await res.json();
  if (!res.ok || data.streams?.length || data.fetches?.length) {
    console.error(`Proveedor retirado consultado: ${id}`);
    process.exitCode = 1;
  } else console.log(`OK   retirado sin red: ${id}`);
}

for (const caso of casos) {
  const url = `${BASE}/stream/${caso.type}/${caso.id}`;
  const fila = { caso: caso.nombre, resueltos: 0, estado: 'fallo', muestra: '', sondeo: '' };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
    const data = await res.json();
    const streams = Array.isArray(data.streams) ? data.streams : [];
    fila.resueltos = streams.length;
    if (streams.length > 0) {
      fila.estado = 'ok';
      // Las muestras se recortan: GitHub trunca las anotaciones en4096
      // caracteres y una URL larga (firmas CDN) se comía el resto del
      // reporte, incluida la fila de TungTube y el resumen.
      fila.muestra = `${streams[0].name} -> ${String(streams[0].url || '').slice(0, 110)}`;
      if (CHECK_STREAMS) {
        const sondeo = await checkStreamUrl(streams[0]);
        fila.sondeo = sondeo.error
          ? `sondeo: ${sondeo.error}`
          : `sondeo: HTTP ${sondeo.status} ${sondeo.contentType}`;
      }
    } else if (data.error) {
      fila.muestra = `error: ${data.error}`;
    } else if (caso.nombre.startsWith('4movie') || caso.nombre.startsWith('cinemaos') || caso.nombre.startsWith('svstream') || caso.nombre.startsWith('cyneva')) {
      try {
        const debugRes = await fetch(`${BASE}/debug/${caso.type}/${caso.id}`, { signal: AbortSignal.timeout(180000) });
        const debug = await debugRes.json();
        fila.muestra = `sin streams; trace: ${(debug.trace || []).join(' | ') || 'sin detalles'}`.slice(0, 240);
      } catch {
        fila.muestra = 'sin streams (debug no disponible)';
      }
    } else {
      fila.muestra = 'sin streams';
    }
  } catch (err) {
    fila.muestra = String(err && err.message ? err.message : err);
  }
  resultados.push(fila);
  console.log(`${fila.estado === 'ok' ? 'OK  ' : 'FALLO'} ${fila.caso}: ${fila.resueltos} stream(s)`);
  if (fila.muestra) console.log(`      ${fila.muestra}`);
  if (fila.sondeo) console.log(`      ${fila.sondeo}`);
}

// TungTube: el caso anterior también lo cubre el primario (4movie resuelve
// tt…), así que se comprueba aparte que su API respondió y aportó streams
// (el trace lleva la línea propia «tungtube: N streams»).
try {
  const debugRes = await fetch(`${BASE}/debug/movie/tt0099685`, { signal: AbortSignal.timeout(180000) });
  const debug = await debugRes.json();
  const trace = Array.isArray(debug.trace) ? debug.trace.map(String) : [];
  const propia = trace.find((line) => line.startsWith('tungtube:')) || '';
  const fetchLine = trace.find((line) => line.includes('media.tung.download')) || '';
  const match = propia.match(/^tungtube: (\d+) streams/);
  const aporto = match ? Number(match[1]) > 0 : false;
  const fetches = Array.isArray(debug.fetches) ? debug.fetches : [];
  const consultado = fetches.some((entry) => String(entry?.url ?? entry).includes('media.tung.download'));
  // Sondeo directo con cabeceras de navegador completas + cookies de la
  // portada: el addon recibe403, hace falta ver qué acepta la API.
  let directo = '';
  try {
    const site = 'https://media.tung.download';
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    const home = await fetch(`${site}/`, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(15000), redirect: 'follow' });
    const cookie = (typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [])
      .map((part) => String(part).split(';')[0]).join('; ');
    const direct = await fetch(`${site}/api/streams?type=movie&imdb=tt0099685`, {
      headers: {
        'User-Agent': ua,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
        Referer: `${site}/`,
        Origin: site,
        'sec-ch-ua': '"Chromium";v="126", "Not(A:Brand";v="24"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-site',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal: AbortSignal.timeout(15000),
    });
    const body = await direct.text();
    directo = ` · directo HTTP ${direct.status} ${body.slice(0, 170)}`;
  } catch (err) {
    directo = ` · directo error ${String(err && err.message ? err.message : err)}`;
  }
  resultados.push({
    caso: 'tungtube · aportación',
    estado: aporto ? 'ok' : 'fallo',
    resueltos: aporto ? Number(match[1]) : 0,
    muestra: [propia || (consultado ? 'fetch sin línea tungtube' : 'sin fetch a media.tung.download'), fetchLine]
      .filter(Boolean).join(' · ').slice(0, 170) + directo,
    sondeo: '',
  });
  console.log(`${aporto ? 'OK  ' : 'FALLO'} tungtube · aportación: ${propia || 'sin datos'}${fetchLine ? ` (${fetchLine})` : ''}${directo}`);
} catch (err) {
  console.log(`AVISO comprobación tungtube: ${err && err.message ? err.message : err}`);
}

const ok = resultados.filter((r) => r.estado === 'ok').length;
console.log(`\nResumen: ${ok}/${resultados.length} casos resolvieron streams.`);

// Reporte en markdown (se publica como resumen del check run para poder leerlo
// sin acceder a los logs de Actions).
const lineas = [
  `# Verificación de streams en vivo`,
  '',
  `Base: \`${BASE}\` · Fecha: ${new Date().toISOString()}`,
  '',
  '| Caso | Estado | Streams | Muestra | Sondeo |',
  '|---|---|---:|---|---|',
  ...resultados.map((r) => `| ${r.caso} | ${r.estado === 'ok' ? 'OK' : 'fallo'} | ${r.resueltos} | ${r.muestra || ''} | ${r.sondeo || ''} |`),
  '',
  `**Resumen: ${ok}/${resultados.length} casos resolvieron streams.**`,
];
try {
  const fs = await import('node:fs');
  fs.writeFileSync(process.env.REPORTE_FILE || 'reporte.md', lineas.join('\n') + '\n');
} catch {
  /* el reporte es opcional */
}

if (ok === 0) {
  console.error('NINGÚN CASO RESOLVIÓ STREAMS');
  process.exit(1);
}
