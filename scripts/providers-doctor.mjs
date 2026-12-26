#!/usr/bin/env node
// Doctor de proveedores: resuelve UN título contra cada proveedor por
// separado y muestra cuántos streams aporta, cuánto tarda y, si devuelve [],
// por qué (variable sin configurar, presupuesto agotado, vacío por diseño…).
//
//   npm run doctor                      → tt0137523 (película)
//   npm run doctor -- tt0944947:1:1     → episodio
//   npm run doctor -- tt0137523 movy    → solo ese proveedor
//
// Habla con las webs reales: necesita salida a internet. No forma parte de
// las pruebas (`npm test`), que nunca tocan la red.
import { EXTRA_PROVIDERS, PRIMARY_PROVIDER_IDS, providerConfigHints, providerIdHints, resetProviderBreakers, resolveStreams } from '../src/resolve.js';

const args = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const rawId = args[0] || 'tt0137523';
const only = args[1] || '';
const type = args[2] || (/:(\d+):(\d+)$/.test(rawId) ? 'series' : 'movie');
const CONCURRENCY = Number(process.env.DOCTOR_CONCURRENCY) || 4;
const providerMs = Number(process.env.DOCTOR_PROVIDER_MS) || 9000;

const hints = new Map(providerConfigHints().map((hint) => [hint.provider.split('/')[0], `${hint.env} (opcional): ${hint.note}`]));
// Proveedores de ID propio: un [] instantáneo ahí es por diseño, no un fallo.
const idHints = new Map(providerIdHints().map((hint) => [hint.provider, hint.note]));
const extras = Object.keys(EXTRA_PROVIDERS).filter((name) => !only || name === only);
const primaries = PRIMARY_PROVIDER_IDS.filter((name) => !only || name === only);
const targets = [...extras, ...primaries];

async function probe(name, id = rawId) {
  const started = Date.now();
  resetProviderBreakers();
  const trace = [];
  // Contador de peticiones reales: el trace solo registra los fallos, así que
  // «sin fetch en la traza» no significaba «sin red». Envolver el fetch da el
  // dato exacto para culpar al id o al sitio.
  let net = 0;
  const baseFetch = globalThis.fetch;
  const countingFetch = (url, init) => { net += 1; return baseFetch(url, init); };
  try {
    const streams = await resolveStreams(type, id, {
      fetchImpl: countingFetch,
      // Sin el resto del fan-out y sin el primario salvo que sea su turno:
      // cada fila mide SOLO ese proveedor.
      providers: extras.includes(name) ? [name] : [],
      strictProviders: [name],
      validateMs: 0,
      providerMaxMs: providerMs,
      deadlineMs: Math.max(providerMs + 2000, 12000),
      trace,
    });
    return { name, streams: streams.length, ms: Date.now() - started, trace, id, net };
  } catch (error) {
    return { name, streams: 0, ms: Date.now() - started, trace: [...trace, `error: ${error?.message || error}`], id, net };
  }
}

// Markdown del informe (para la anotación del check run en CI: los logs de
// Actions no se pueden leer desde fuera).
const reportLines = [];

function noteOf(row) {
  const discarded = row.trace.find((line) => line.startsWith('entrega: descartados'));
  if (row.streams > 0) return discarded || row.trace.find((line) => line.startsWith('entrega:')) || '';
  if (hints.has(row.name)) return `sin configurar → ${hints.get(row.name)}`;
  // Sin una sola petición y con ID propio conocido, el vacío es del ID pedido,
  // no del sitio: se dice qué ID acepta antes de culpar a la red.
  if (idHints.has(row.name) && !row.net) return `solo con su ID → ${idHints.get(row.name)}`;
  const budget = row.trace.find((line) => line.includes('proveedor lento') || line.includes('breaker'));
  if (budget) return budget;
  const fetchError = row.trace.find((line) => line.startsWith('fetch ') || line.startsWith('fetch error'));
  if (fetchError) return fetchError;
  // Medido con el contador del fetch, no con la traza: sin una sola petición
  // la culpa no es del sitio (id no entendido o falta de configuración).
  if (!row.net) return 'sin peticiones de red (no entiende el id o falta configuración)';
  return `sin fuentes directas para este título (${row.net} peticiones)`;
}

console.log(`Doctor de proveedores · ${type} ${rawId} · ${targets.length} proveedores · ${providerMs} ms por proveedor\n`);
reportLines.push(`# Doctor de proveedores`, '', `Titulo: \`${type} ${rawId}\` - ${targets.length} proveedores - ${providerMs} ms por proveedor`, '', '| Proveedor | Streams | ms | Motivo |', '|---|---:|---:|---|');

const rows = [];
let cursor = 0;
async function worker() {
  while (cursor < targets.length) {
    const name = targets[cursor];
    cursor += 1;
    let row = await probe(name);
    // Varios proveedores solo entienden SU id («kissbae:<slug>», «hackstore:…»):
    // con un id ajeno devuelven [] sin tocar la red en 1 ms. Si el vacío es
    // instantáneo se reintenta con el prefijo propio antes de darlo por roto
    // (los primarios se saltan: su id propio no es «nombre:tt…»).
    if (row.streams === 0 && row.ms < 60 && extras.includes(name)) {
      const own = await probe(name, `${name}:${rawId}`);
      if (own.streams > 0) {
        row = { ...own, trace: [...own.trace, `con id propio ${name}:${rawId}`] };
      } else if (own.ms > 60) {
        row = { ...own, trace: own.trace };
      }
    }
    rows.push(row);
    const note = noteOf(row);
    console.log(`${row.streams > 0 ? 'OK   ' : 'VACÍO'} ${name.padEnd(14)} ${String(row.streams).padStart(2)} stream(s)  ${String(row.ms).padStart(5)} ms  ${note}`);
    reportLines.push(`| ${name} | ${row.streams} | ${row.ms} | ${note || ''} |`);
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () => worker()));

rows.sort((a, b) => b.streams - a.streams);
const working = rows.filter((row) => row.streams > 0);
console.log(`\nResumen: ${working.length}/${rows.length} proveedores aportaron streams.`);
if (working.length) console.log(`Con streams: ${working.map((row) => row.name).join(', ')}`);
const victims = rows.filter((row) => row.streams === 0).map((row) => row.name);
if (victims.length) console.log(`Sin streams: ${victims.join(', ')}`);
reportLines.push('', `**Resumen: ${working.length}/${rows.length} proveedores aportaron streams.**`, '');
if (working.length) reportLines.push(`Con streams: ${working.map((row) => row.name).join(', ')}`);
if (victims.length) reportLines.push(`Sin streams: ${victims.join(', ')}`);

// --- Auditoría de enlaces -----------------------------------------------------
// El doctor mide qué proveedor aporta streams; esta segunda parte mira los
// enlaces tal cual: se pide cada host que el código usa (base, API y espejos)
// y se informa del estado, el tipo de contenido y la redirección. Así un
// dominio caducado, aparcado o con Cloudflare se distingue de un proveedor
// que simplemente no tiene el título pedido.
const LINKS = [
  ['4movie', 'https://4movie.in'],
  ['cinemaos', 'https://cinemaos.live'],
  ['svstream', 'https://svstream.cc'],
  ['svstream-api', 'https://streamstart.cfd', 'api'],
  ['cyneva', 'https://cyneva.space'],
  ['cyneva-api', 'https://api.cyneva.space', 'api'],
  ['uniquestream', 'https://anime.uniquestream.net'],
  ['gnulahd', 'https://ww3.gnulahd.nu'],
  ['sevenmovies', 'https://7movies.mn'],
  ['vidlink', 'https://vidlink.pro'],
  ['enc-dec', 'https://enc-dec.app', 'api'],
  ['dramahq', 'https://dramahq.tv'],
  ['movy', 'https://www.movy.sc'],
  ['wecollege', 'https://api.wecollege.net', 'api'],
  ['oneflow', 'https://www.1flow.st'],
  ['vidzee', 'https://player.vidzee.wtf', 'api'],
  ['mp4hydra', 'https://mp4hydra.org'],
  ['mp4hydra-top', 'https://mp4hydra.top'],
  ['tungtube', 'https://media.tung.download'],
  ['moviebox', 'https://movieboxonline.net'],
  ['moviebox-api', 'https://h5-api.aoneroom.com', 'api'],
  ['cuevana3k', 'https://cuevana3k.pro'],
  ['homecine', 'https://www3.homecine.to'],
  ['cuevana', 'https://www3.cuevana3.is'],
  ['vidsrc', 'https://vidsrcme.ru'],
  ['vidsrc-to', 'https://vidsrc.to'],
  ['vidsrc-pm', 'https://vidsrc.pm'],
  ['2embed', 'https://2embed.cc'],
  ['cinejoy', 'https://cinejoy.pk'],
  ['cinejoy-api', 'https://api.wing.st', 'api'],
  ['kaizoku', 'https://kaizoku.site'],
  ['kaizoku-api', 'https://api.kaizoku.site', 'api'],
  ['framextv', 'https://framextv.app'],
  ['framextv-api', 'https://api.framextv.cc', 'api'],
  ['mapple', 'https://mapple.fun'],
  ['mapple-subs', 'https://sub.wyzie.io', 'api'],
  ['cinesrc', 'https://cinesrc.st'],
  ['zoryva', 'https://zoryva.me'],
  ['unlimplay', 'https://unlimplay.com'],
  ['moanatv-api', 'https://stream.lfmx.app/api/v', 'api'],
  ['moanatv-scrapper', 'https://scrapper.rivestream.app', 'api'],
  ['chillflix', 'https://www.chillflix.pw'],
  ['kissbae', 'https://kissbae.com'],
  ['vidbolt', 'https://vidbolt.pro', 'api'],
  ['bingebox', 'https://popcornmovies.st'],
  ['zxcstream', 'https://r1.zxcstream.xyz'],
  ['zxcstream-com', 'https://zxcstream.com'],
  ['zxcprime', 'https://zxcprime.xyz'],
  ['bikiniflix', 'https://bikiniflix.xyz'],
  ['bikiniflix-media', 'https://media.bikiniflix.xyz', 'api'],
  ['movienerds', 'https://movienerds.site'],
  ['movienerds-api', 'https://api.movienerds.online', 'api'],
  ['vixsrc', 'https://vixsrc.to'],
  ['vidprime', 'https://vidprime.top'],
  ['vidspark', 'https://vidspark.to'],
  ['vidnest', 'https://vidnest.fun'],
  ['vidnest-api', 'https://new.vidnest.fun', 'api'],
  ['vidnest-w1', 'https://long-night-d802.streamed-5.workers.dev', 'api'],
  ['vidora', 'https://vidora.stream'],
  ['poseidonhd', 'https://www.poseidonhd2.co'],
  ['pelisplus', 'https://www.pelisplushd.la'],
  ['lamovie', 'https://lamovie.org'],
  ['entrepeliculas', 'https://entrepeliculasyseries.nz'],
  ['megadede', 'https://megadede.mobi'],
  ['sololatino', 'https://sololatino.net'],
  ['embed69', 'https://embed69.org', 'api'],
  ['cinecalidad', 'https://cinecalidad.org'],
  ['pelis182', 'https://pelis182.net'],
  ['seriesflix', 'https://seriesflixhd.casa'],
  ['hackstore', 'https://hackstore.mx'],
  ['vimeus', 'https://vimeus.net'],
  ['vestroiakr', 'https://vestroiakr.blogspot.com'],
  ['bajeczki24', 'https://bajeczki24.pl'],
  ['maxvod', 'https://maxvod.tv'],
  ['ghostflix', 'https://ghostflix.st'],
  ['youplex', 'https://youplex.site'],
  ['cinemeta', 'https://v3-cinemeta.strem.io/meta/movie/tt0137523.json', 'api'],
  ['tmdb', 'https://api.themoviedb.org/3/movie/550', 'api'],
];

const AUDIT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PARKED = /domain (?:is |name is )?(?:for sale|available)|buy this domain|this domain (?:may be|is) for sale|sedoparking|afternic|hugedomains|parkingpage/i;
const CHALLENGE = /just a moment|cf-browser-verification|challenge-platform|attention required|cf_chl_/i;

function verdictOf({ status, type, body, finalHost, host, kind }) {
  if (!status) return 'sin respuesta';
  if (status === 403 || status === 429 || status === 503 || status === 1020) return 'muro (WAF)';
  if (status >= 500) return `error ${status}`;
  // En una base de API un 404/401 en «/» solo dice que no hay ruta raíz: el
  // servicio está vivo. Contarlo como enlace roto daba falsos positivos.
  if (status === 401 && kind === 'api') return 'API viva (pide token)';
  if (status === 404 && kind === 'api') return 'API viva (sin ruta en la raiz)';
  if (status >= 400) return `roto ${status}`;
  if (PARKED.test(body)) return 'dominio aparcado';
  if (CHALLENGE.test(body)) return 'ok (reto anti-bot)';
  if (finalHost && finalHost !== host) return `ok, redirige a ${finalHost}`;
  if (type === 'text/html' && !/<html|<!doctype html/i.test(body)) return 'ok, sin HTML (¿bloqueo?)';
  return 'ok';
}

async function auditLink([name, url, kind = 'site']) {
  const started = Date.now();
  const host = new URL(url).hostname.toLowerCase();
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': AUDIT_UA, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8', 'Accept-Language': 'es,en;q=0.8' },
    });
    const type = (response.headers.get('content-type') || '').split(';')[0].trim() || '-';
    let body = '';
    try { body = (await response.text()).slice(0, 60000); } catch { /* cuerpo no legible */ }
    const finalHost = response.url ? new URL(response.url).hostname.toLowerCase() : host;
    return { name, url, kind, status: response.status, type, body, finalHost, host, ms: Date.now() - started };
  } catch (error) {
    return { name, url, kind, status: 0, type: '-', body: '', finalHost: host, host, ms: Date.now() - started, error: error?.name || 'fetch error' };
  }
}

const auditTargets = LINKS.filter(([name]) => !only || name === only || name.startsWith(`${only}-`));
if (auditTargets.length) {
  const results = [];
  let linkCursor = 0;
  async function linkWorker() {
    while (linkCursor < auditTargets.length) {
      const target = auditTargets[linkCursor];
      linkCursor += 1;
      const row = await auditLink(target);
      row.verdict = verdictOf(row);
      results.push(row);
      console.log(`ENLACE ${String(row.status || row.error).padEnd(4)} ${row.name.padEnd(18)} ${row.url.padEnd(46)} ${row.type.padEnd(16)} ${row.verdict}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, auditTargets.length) }, () => linkWorker()));
  // Orden estable: el de la tabla, no el de llegada.
  const order = new Map(auditTargets.map(([name], index) => [name, index]));
  results.sort((a, b) => order.get(a.name) - order.get(b.name));
  const bad = results.filter((row) => row.verdict !== 'ok' && !/^ok,/.test(row.verdict));
  reportLines.push('', '## Enlaces', '', '| Enlace | URL | Estado | Tipo | Veredicto |', '|---|---|---:|---|---|');
  for (const row of results) {
    reportLines.push(`| ${row.name} | ${row.url} | ${row.status || row.error || '-'} | ${row.type} | ${row.verdict} |`);
  }
  reportLines.push('', `**Enlaces: ${results.length - bad.length}/${results.length} responden bien.**`);
  if (bad.length) reportLines.push(`Con problemas: ${bad.map((row) => `${row.name} (${row.verdict})`).join(', ')}`);
  console.log(`\nEnlaces: ${results.length - bad.length}/${results.length} responden bien.`);
}

// Informe para la anotación del check run (CI); sin la variable no se escribe.
const reportFile = process.env.DOCTOR_REPORTE_FILE;
if (reportFile) {
  const fs = await import('node:fs');
  fs.writeFileSync(reportFile, `${reportLines.join('\n')}\n`);
  console.log(`\nInforme escrito en ${reportFile}`);
}
process.exit(0);
