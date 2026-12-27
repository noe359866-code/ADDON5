// Comprobación en vivo del add-on: arranca contra las webs reales y verifica
// que /stream/:type/:id devuelve enlaces reproducibles.
// Se usa desde GitHub Actions, que sí tiene salida a internet. Incluye IDs
// explícitos de 4movie, CinemaOS, SvStream y Cyneva, además del ID IMDb habitual de Stremio.
import { sanitizeTrace as safe } from './trace-sanitize.mjs';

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
    nombre: 'pelispanda · película (IMDb)',
    type: 'movie',
    id: 'pelispanda:tt0137523',
  },
  {
    nombre: 'pelispanda · episodio (IMDb)',
    type: 'series',
    id: 'pelispanda:tt0944947:1:1',
  },
  {
    nombre: 'pelisplushd · película (IMDb)',
    type: 'movie',
    id: 'pelisplushd:tt0133093',
  },
  {
    nombre: 'pelisplushd · episodio (IMDb)',
    type: 'series',
    id: 'pelisplushd:tt0455275:1:2',
  },
  {
    nombre: 'repelis24 · película (IMDb)',
    type: 'movie',
    id: 'repelis24:tt0133093',
  },
  {
    nombre: 'moviemaster · película (IMDb)',
    type: 'movie',
    id: 'moviemaster:tt0133093',
  },
  {
    nombre: 'moviemaster · episodio (IMDb)',
    type: 'series',
    id: 'moviemaster:tt0455275:1:2',
  },
  {
    nombre: 'hdplay4u · película (IMDb)',
    type: 'movie',
    id: 'hdplay4u:tt0137523',
  },
  {
    nombre: 'hdplay4u · episodio (IMDb)',
    type: 'series',
    id: 'hdplay4u:tt0944947:1:1',
  },
  {
    nombre: 'moviebox · película (IMDb)',
    type: 'movie',
    id: 'tt0133093',
  },
  // Proveedores añadidos después (fixtures en los tests; aquí, red real).
  {
    nombre: 'hackstore · película (IMDb)',
    type: 'movie',
    id: 'hackstore:tt0137523',
  },
  {
    nombre: 'hackstore · episodio (IMDb)',
    type: 'series',
    id: 'hackstore:tt0944947:1:1',
  },
  {
    nombre: 'vimeus · película (IMDb)',
    type: 'movie',
    id: 'vimeus:tt0137523',
  },
  {
    nombre: 'vimeus · episodio (IMDb)',
    type: 'series',
    id: 'vimeus:tt0944947:1:1',
  },
  // Catálogos polacos: su reproductor es Byse. Se les pasa la ficha por URL
  // para medir el extractor (PoW + AES) sin depender del casado por título.
  {
    nombre: 'vestroiakr · película (post del blog)',
    type: 'movie',
    id: encodeURIComponent('https://vestroiakr.blogspot.com/2022/12/kevin-sam-w-domu-1990.html'),
  },
  {
    nombre: 'bajeczki24 · película (ficha del sitemap)',
    type: 'movie',
    id: encodeURIComponent('https://bajeczki24.pl/filmy/swiateczne/kevin-sam-w-domu/'),
  },
  // CDA.pl: vídeo concreto, sin buscador (mide extractCda: player_data + RPC).
  {
    nombre: 'cdapl · película (vídeo de cda.pl)',
    type: 'movie',
    id: encodeURIComponent('cdapl:5749950c'),
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// /debug exige DEBUG_TOKEN en el servidor (sin él responde 404): si el
// entorno lo trae se manda como Bearer y el script ve el trace de siempre;
// si no, devuelve null y cada comprobación degrada a /stream.
const DEBUG_HEADERS = process.env.DEBUG_TOKEN ? { Authorization: `Bearer ${process.env.DEBUG_TOKEN}` } : {};
async function fetchDebug(type, id, timeoutMs = 180000) {
  const res = await fetch(`${BASE}/debug/${type}/${id}`, { headers: DEBUG_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 404 || res.status === 401) return null;
  return res.json();
}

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
console.log(`Add-on activo en ${safe(BASE)}\n`);

const disabled = ['videoapp:550', 'flystream:278', 'streamlyfun:278', 'ghostflix:550', 'youplex:550'];
for (const id of disabled) {
  const data = await fetchDebug('movie', encodeURIComponent(id), 5000);
  if (!data) {
    // /debug oculto: al menos /stream debe seguir sin dar nada para este ID.
    const res = await fetch(`${BASE}/stream/movie/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10000) });
    const streamData = await res.json();
    if (!res.ok || streamData.streams?.length) {
      console.error(`Proveedor retirado consultado: ${id}`);
      process.exitCode = 1;
    } else console.log(`OK   retirado sin streams (vía /stream): ${id}`);
    continue;
  }
  if (data.streams?.length || data.fetches?.length) {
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
    // Solo cuenta como resuelto un stream con URL directa. Los externos
    // («Discord ->», sin url) no reproducen nada y no deben marcar OK.
    const conUrl = streams.find((stream) => stream && stream.url) || null;
    fila.resueltos = streams.filter((stream) => stream && stream.url).length;
    if (conUrl) {
      fila.estado = 'ok';
      // Las muestras se recortan: GitHub trunca las anotaciones en4096
      // caracteres y con14 filas el reporte entero se salía del límite.
      fila.muestra = `${conUrl.name} -> ${String(conUrl.url || '')}`.slice(0, 130);
      if (CHECK_STREAMS) {
        const sondeo = await checkStreamUrl(conUrl);
        fila.sondeo = (sondeo.error
          ? `sondeo: ${sondeo.error}`
          : `sondeo: HTTP ${sondeo.status} ${sondeo.contentType}`).slice(0, 60);
      }
    } else if (data.error) {
      fila.muestra = `error: ${data.error}`;
    } else if (streams.length > 0) {
      // Solo externos: se muestra el trace del proveedor para saber por qué no hay URL directa.
      const base = `solo externos (sin URL directa): ${streams.map((x) => x.name).join(', ')}`;
      try {
        const debug = await fetchDebug(caso.type, caso.id);
        // Los casos con URL (codificada) no llevan prefijo de proveedor: ahí el
        // nombre del caso («vestroiakr · …») sí identifica la traza.
        const tag = /^https?:/i.test(caso.id) || /^https?%3A/i.test(caso.id)
          ? caso.nombre.split(' · ')[0]
          : caso.id.split(':')[0];
        const lineas = debug && Array.isArray(debug.trace)
          ? debug.trace.filter((l) => String(l).toLowerCase().includes(String(tag).toLowerCase()))
          : [];
        fila.muestra = `${base} | trace: ${lineas.join(' | ') || 'sin detalles'}`.slice(0, 240);
      } catch {
        fila.muestra = base.slice(0, 130);
      }
    } else if (/^(4movie|cinemaos|svstream|cyneva|hackstore|vimeus|pelispanda|moviemaster|pelisplushd|repelis24|hdplay4u|vestroiakr|bajeczki24|cdapl)/.test(caso.nombre)) {
      try {
        const debug = await fetchDebug(caso.type, caso.id);
        fila.muestra = debug
          ? `sin streams; trace: ${(debug.trace || []).join(' | ') || 'sin detalles'}`.slice(0, 240)
          : 'sin streams (/debug oculto: define DEBUG_TOKEN para ver el trace)';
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
  if (fila.muestra) console.log(`      ${safe(fila.muestra)}`);
  if (fila.sondeo) console.log(`      ${safe(fila.sondeo)}`);
}

// Aportación propia de los proveedores cuyo caso también lo resuelve el
// primario (4movie): el trace lleva su línea «<tag>: N streams».
const aportaciones = [
  { tag: 'tungtube', id: 'tt0099685', host: 'media.tung.download' },
  { tag: 'moviebox', id: 'tt0133093', host: 'aoneroom.com' },
];
for (const chequeo of aportaciones) {
  try {
    const debug = await fetchDebug('movie', chequeo.id);
    if (!debug) {
      console.log(`AVISO comprobación ${chequeo.tag}: /debug oculto (define DEBUG_TOKEN para ver la aportación)`);
      continue;
    }
    const trace = Array.isArray(debug.trace) ? debug.trace.map(String) : [];
    const propia = trace.find((line) => line.startsWith(`${chequeo.tag}:`)) || '';
    const fetchLine = trace.find((line) => line.includes(chequeo.host)) || '';
    const match = propia.match(new RegExp(`^${chequeo.tag}: (\\d+) streams`));
    const aporto = match ? Number(match[1]) > 0 : false;
    let extra = '';
    if (chequeo.tag === 'tungtube') {
      // ¿Cloudflare deja pasar a los servidores? Endpoint real del sitio.
      try {
        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
        const direct = await fetch('https://media.tung.download/api/streams/movie/278?hevc=1', {
          headers: { 'User-Agent': ua, Accept: 'application/json', Referer: 'https://media.tung.download/' },
          signal: AbortSignal.timeout(15000),
        });
        const body = await direct.text();
        extra = ` · real HTTP ${direct.status} ${String(body).slice(0, 50)}`;
      } catch (err) {
        extra = ` · real error ${String(err && err.message ? err.message : err).slice(0, 40)}`;
      }
    }
    resultados.push({
      caso: `${chequeo.tag} · aportación`,
      estado: aporto ? 'ok' : 'fallo',
      resueltos: aporto ? Number(match[1]) : 0,
      muestra: [propia || 'sin línea propia', fetchLine].filter(Boolean).join(' · ').slice(0, 110) + extra,
      sondeo: '',
    });
    console.log(safe(`${aporto ? 'OK  ' : 'FALLO'} ${chequeo.tag} · aportación: ${propia || 'sin datos'}${extra}`));
  } catch (err) {
    console.log(safe(`AVISO comprobación ${chequeo.tag}: ${String(err && err.message ? err.message : err)}`));
  }
}

const ok = resultados.filter((r) => r.estado === 'ok').length;
console.log(`\nResumen: ${ok}/${resultados.length} casos resolvieron streams.`);

// Reporte en markdown (se publica como resumen del check run para poder leerlo
// sin acceder a los logs de Actions). Las URLs se sanitizan antes de salir:
// pueden contener firmas, tokens o query strings que no deben compartirse.
const safeResultados = resultados.map((row) => ({
  ...row,
  caso: safe(row.caso),
  muestra: safe(row.muestra),
  sondeo: safe(row.sondeo),
}));
const lineas = [
  `# Verificación de streams en vivo`,
  '',
  `Base: \`${safe(BASE)}\` · Fecha: ${new Date().toISOString()}`,
  '',
  '| Caso | Estado | Streams | Muestra | Sondeo |',
  '|---|---|---:|---|---|',
  ...safeResultados.map((r) => `| ${r.caso} | ${r.estado === 'ok' ? 'OK' : 'fallo'} | ${r.resueltos} | ${r.muestra || ''} | ${r.sondeo || ''} |`),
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
