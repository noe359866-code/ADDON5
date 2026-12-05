// Comprobación en vivo del add-on: arranca contra las webs reales y verifica
// que /stream/:type/:id devuelve enlaces reproducibles.
// Se usa desde GitHub Actions, que sí tiene salida a internet. Incluye una
// prueba de VideoApp por ID TMDb ya conocido (sin llamadas a metadatos externos).
const BASE = process.env.BASE_URL || 'http://127.0.0.1:7000';
const CHECK_STREAMS = process.env.CHECK_STREAMS === '1';

const casos = [
  {
    nombre: 'flixlatam · ficha',
    type: 'movie',
    id: 'https%3A%2F%2Fflixlatam.com%2Fpelicula%2Fkill-aCckV8',
  },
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
    nombre: 'imdb · embed69 (película)',
    type: 'movie',
    id: 'tt35538033',
  },
  {
    nombre: 'imdb · embed69 (episodio)',
    type: 'series',
    id: 'tt0944947:1:1',
  },
  {
    nombre: 'videoapp · película (TMDb 550)',
    type: 'movie',
    id: 'videoapp:550',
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
      headers,
      signal: AbortSignal.timeout(20000),
    });
    const text = res.status === 200 ? (await res.text()).slice(0, 80) : '';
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
      fila.muestra = `${streams[0].name} -> ${streams[0].url}`;
      if (CHECK_STREAMS) {
        const sondeo = await checkStreamUrl(streams[0]);
        fila.sondeo = sondeo.error
          ? `sondeo: ${sondeo.error}`
          : `sondeo: HTTP ${sondeo.status} ${sondeo.contentType}`;
      }
    } else if (data.error) {
      fila.muestra = `error: ${data.error}`;
    } else if (caso.nombre.startsWith('videoapp')) {
      try {
        const debugRes = await fetch(`${BASE}/debug/${caso.type}/${caso.id}`, { signal: AbortSignal.timeout(180000) });
        const debug = await debugRes.json();
        fila.muestra = `sin streams; trace: ${(debug.trace || []).join(' | ') || 'sin detalles'}`;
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
