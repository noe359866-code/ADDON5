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
import { classifyProbe, summarizeProbes } from '../src/sitehealth.js';
import { providerRegistryIssues } from '../src/provider-registry.js';

const registryIssues = providerRegistryIssues();
if (registryIssues.length) {
  console.error(`Registro de proveedores incompleto: ${registryIssues.join('; ')}`);
  process.exit(1);
}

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
  ['movy', 'https://www.movy.sc'],
  ['wecollege', 'https://api.wecollege.net', 'api'],
  ['oneflow', 'https://www.1flow.st'],
  ['vidzee', 'https://player.vidzee.wtf', 'api'],
  ['moviebox', 'https://movieboxonline.net'],
  ['moviebox-api', 'https://h5-api.aoneroom.com', 'api'],
  // Cuevana unificado: la familia rota por letras (cuevana3a.pro–cuevana3z.pro)
  // y todos redirigen al vigente (cuevana3m.pro en 2026-12); CuevanaS3 y
  // Cuevana2 se retiraron. Se sondea el dominio vigente.
  ['cuevana', 'https://cuevana3m.pro'],
  // Cuevana3.eu (wv3): clon Next.js del Cuevana 3 clásico, vivo y con otra
  // plantilla (/ver-pelicula/<slug>); candidato comparado, sin proveedor aún.
  ['cuevana3eu', 'https://cuevana3.eu'],
  ['homecine', 'https://www3.homecine.to'],
  ['vidsrc', 'https://vidsrcme.ru'],
  ['vidsrc-to', 'https://vidsrc.to'],
  ['cinejoy', 'https://cinejoy.pk'],
  ['cinejoy-api', 'https://api.wing.st', 'api'],
  ['kaizoku', 'https://kaizoku.site'],
  ['kaizoku-api', 'https://api.kaizoku.site', 'api'],
  ['framextv', 'https://framextv.app'],
  ['framextv-api', 'https://api.framextv.cc', 'api'],
  ['mapple', 'https://mapple.fun'],
  ['mapple-subs', 'https://sub.wyzie.io', 'api'],
  ['cinesrc', 'https://cinesrc.st'],
  ['unlimplay', 'https://unlimplay.com'],
  ['moanatv-api', 'https://stream.lfmx.app/api/v', 'api'],
  ['moanatv-scrapper', 'https://scrapper.rivestream.app', 'api'],
  ['vidbolt', 'https://vidbolt.pro', 'api'],
  ['bikiniflix', 'https://bikiniflix.xyz'],
  ['bikiniflix-media', 'https://media.bikiniflix.xyz', 'api'],
  ['movienerds', 'https://movienerds.site'],
  ['movienerds-api', 'https://api.movienerds.online', 'api'],
  ['vixsrc', 'https://vixsrc.to'],
  ['vidprime', 'https://vidprime.top'],
  ['vidfast', 'https://vidfast.vc'],
  ['vidfast-api', 'https://api.vidfast.vc/v1', 'api'],
  ['vidfast-worker', 'https://vidfast.yogeshkumarjamre1.workers.dev', 'api'],
  ['superembed', 'https://superembed.stream'],
  ['superembed-api', 'https://seapi.link', 'api'],
  ['hdhub4u', 'https://new19.hdhub4u.cl'],
  ['4khdhub', 'https://4khdhub.lol'],
  ['hubcloud', 'https://hubcloud.mov'],
  ['gamerxyt', 'https://gamerxyt.com'],
  ['poseidonhd', 'https://www.poseidonhd2.co'],
  ['lamovie', 'https://lamovie.org'],
  ['pelispanda', 'https://pelispanda.org'],
  ['hdplay4u', 'https://hdplay4u.tv'],
  ['moviemaster', 'https://demo.moviemaster.lat'],
  ['pelisplushd', 'https://pelisplushd1.ws'],
  ['repelis24', 'https://repelis24.pm'],
  ['entrepeliculas', 'https://entrepeliculasyseries.nz'],
  ['megadede', 'https://megadede.mobi'],
  ['embed69', 'https://embed69.org', 'api'],
  ['cinecalidad', 'https://cinecalidad.org'],
  ['pelis182', 'https://pelis182.net'],
  ['hackstore', 'https://hackstore.mx'],
  ['vimeus', 'https://vimeus.net'],
  ['cine24h', 'https://cine24h.online'],
  ['pelisforte', 'https://www2.pelisforte.se'],
  ['seriesflix', 'https://seriesflix.buzz'],
  ['pelisflix', 'https://pelisflix.biz'],
  ['netmirror', 'https://netmirror.ltd'],
  ['netmirror-film', 'https://netmirror.film'],
  ['netmirror-api', 'https://netmirror.ltd/api/embed-tmdb/550', 'api'],
  ['vestroiakr', 'https://vestroiakr.blogspot.com'],
  ['bajeczki24', 'https://bajeczki24.pl'],
  ['cdapl', 'https://www.cda.pl'],
  ['maxvod', 'https://maxvod.tv'],
  ['ghostflix', 'https://ghostflix.st'],
  ['cinemeta', 'https://v3-cinemeta.strem.io/meta/movie/tt0137523.json', 'api'],
  ['tmdb', 'https://api.themoviedb.org/3/movie/550', 'api'],
];

const AUDIT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Veredicto de un enlace: lo decide `src/sitehealth.js` (403/410/451, DNS, aparcado, incautado…). */
function verdictOf(row) {
  const clasificado = classifyProbe(row);
  row.state = clasificado.state;
  row.retirable = clasificado.retirable;
  return clasificado.verdict;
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
  // Un enlace bloqueado no condena a un proveedor que en esta misma pasada
  // sí entregó streams (su portal da 403 y su API/lector sirve): esos se
  // excluyen de la propuesta y se mencionan aparte.
  const aportantes = new Set(working.map((row) => row.name));
  const aporta = (row) => [...aportantes].some((name) => row.name === name || row.name.startsWith(`${name}-`));
  const resumen = summarizeProbes(results);
  const bad = results.filter((row) => row.verdict !== 'ok' && !/^ok,/.test(row.verdict));
  reportLines.push('', '## Enlaces', '', '| Enlace | URL | Estado | Tipo | Veredicto |', '|---|---|---:|---|---|');
  for (const row of results) {
    reportLines.push(`| ${row.name} | ${row.url} | ${row.status || row.error || '-'} | ${row.type} | ${row.verdict} |`);
  }
  reportLines.push('', `**Enlaces: ${results.length - bad.length}/${results.length} responden bien.**`);
  if (bad.length) reportLines.push(`Con problemas: ${bad.map((row) => `${row.name} (${row.verdict})`).join(', ')}`);
  console.log(`\nEnlaces: ${results.length - bad.length}/${results.length} responden bien.`);

  // Propuesta de retirada: los que no pueden entregar por culpa del sitio
  // (403 de WAF, 410, 451, DNS inexistente, dominio aparcado o incautado).
  const retirar = resumen.retirar.filter((row) => !aporta(row));
  const perdonados = resumen.retirar.filter((row) => aporta(row));
  reportLines.push('', '## Propuesta de retirada', '');
  if (!retirar.length) {
    reportLines.push('Ninguno: todos los enlaces responden.');
  } else {
    reportLines.push('| Proveedor | Motivo | URL |', '|---|---|---|');
    for (const row of retirar) reportLines.push(`| ${row.name} | ${row.verdict} | ${row.url} |`);
  }
  if (perdonados.length) {
    reportLines.push('', `Bloqueados pero aportando en esta pasada (no se proponen): ${perdonados.map((row) => `${row.name} (${row.verdict})`).join(', ')}`);
  }
  console.log(`\nPropuesta de retirada: ${retirar.length ? retirar.map((row) => `${row.name} (${row.verdict})`).join(', ') : 'ninguno'}`);
  if (perdonados.length) console.log(`Bloqueados pero aportando (no se proponen): ${perdonados.map((row) => `${row.name} (${row.verdict})`).join(', ')}`);
  if (resumen.revisar.length) console.log(`Para revisar: ${resumen.revisar.map((row) => `${row.name} (${row.verdict})`).join(', ')}`);

  // JSON para automatizar la poda (o al menos para que no se pierda en el log).
  const retiroFile = process.env.DOCTOR_RETIRE_FILE;
  if (retiroFile) {
    const fs = await import('node:fs');
    fs.writeFileSync(retiroFile, `${JSON.stringify({ generado: new Date().toISOString(), retirar: retirar.map((row) => ({ proveedor: row.name, url: row.url, motivo: row.verdict, estado: row.state, status: row.status })), revisar: resumen.revisar.map((row) => ({ proveedor: row.name, url: row.url, motivo: row.verdict, status: row.status })) }, null, 2)}\n`);
    console.log(`Propuesta escrita en ${retiroFile}`);
  }
}

// --- Diagnóstico de estructura: huellas del HTML crudo -----------------------
// La plantilla cambió: se vuelcan las etiquetas <li> de servidor completas,
// los base64 decodificados, los scripts externos y el buscador en español.
async function diagFetch(url) {
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        referer: `${new URL(url).origin}/`,
        accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
    });
    return { status: res.status, finalUrl: res.url, text: await res.text() };
  } catch (error) {
    return { status: 0, finalUrl: url, text: '', error: error?.name || 'error' };
  }
}

function diagCtx(text, needle, before = 200, after = 500, skip = 0) {
  const hay = text.toLowerCase();
  let at = hay.indexOf(needle);
  for (let i = 0; i < skip && at >= 0; i += 1) at = hay.indexOf(needle, at + needle.length);
  if (at < 0) return '(sin coincidencia)';
  return text.slice(Math.max(0, at - before), at + after).replace(/\s+/g, ' ').slice(0, 1400);
}

function diagSrcs(text) {
  const out = [];
  for (const m of text.matchAll(/<script[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const value = m[1] || m[2] || m[3] || '';
    if (value && !out.includes(value)) out.push(value.slice(0, 140).split('?')[0]);
    if (out.length >= 12) break;
  }
  return out;
}

try {
  const base = 'https://cuevana3m.pro';
  const home = await diagFetch(`${base}/`);
  const firstMovie = (home.text.match(/href\s*=\s*"([^"]*\/pelicula\/[^"]*)"/i) || [])[1] || '';
  const detailUrl = firstMovie ? new URL(firstMovie, base).href : `${base}/pelicula/misiones-cruzadas-2`;
  const detail = await diagFetch(detailUrl);
  const count = (text, needle) => text.toLowerCase().split(needle).length - 1;

  // Etiquetas <li> de servidor completas (todos los atributos, tal cual).
  const liTags = [];
  for (const m of detail.text.matchAll(/<li\b[^>]*>/gi)) {
    if (/data-server/i.test(m[0])) liTags.push(m[0].replace(/\s+/g, ' ').slice(0, 420));
    if (liTags.length >= 10) break;
  }
  const attrNames = [...new Set(liTags.flatMap((t) => [...t.matchAll(/([\w-]+)\s*=/g)].map((m) => m[1])))];

  // Base64 largos del HTML: decodificar y quedarse con host+ruta.
  const b64Urls = [];
  const b64raws = [];
  for (const m of detail.text.matchAll(/[A-Za-z0-9+/]{24,}={0,2}/g)) {
    try {
      const dec = Buffer.from(m[0], 'base64').toString('utf8');
      if (/^https?:\/\//.test(dec)) {
        b64raws.push(m[0]);
        b64Urls.push(dec.split('?')[0].slice(0, 110));
      }
    } catch { /* no era base64 útil */ }
    if (b64Urls.length >= 10) break;
  }

  // Reproductor del subdominio con el primer payload ?v= hallado.
  const serverOrigin = (detail.text.match(/data-server\s*=\s*"(https?:\/\/[^"]+)"/i) || [])[1] || '';
  let player = { status: 0, text: '', finalUrl: '' };
  if (serverOrigin && b64raws[0]) {
    player = await diagFetch(`${serverOrigin.replace(/\/$/, '')}/?v=${encodeURIComponent(b64raws[0])}`);
  }
  const playerSrcs = diagSrcs(player.text);
  const iframeSrcs = [];
  for (const m of player.text.matchAll(/<iframe[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    iframeSrcs.push((m[1] || m[2] || m[3] || '').slice(0, 140).split('?')[0]);
    if (iframeSrcs.length >= 4) break;
  }

  // Buscador en español: ¿devuelve la ficha de 1999?
  const searchEs = await diagFetch(`${base}/explorar?s=${encodeURIComponent('el club de la pelea')}`);
  const esHrefs = [];
  for (const m of searchEs.text.matchAll(/href\s*=\s*"(https?:\/\/[^"]*\/(?:pelicula|serie)\/[^"]*)"/gi)) {
    if (!esHrefs.includes(m[1])) esHrefs.push(m[1].split('?')[0]);
    if (esHrefs.length >= 6) break;
  }
  const esAlts = [];
  for (const m of searchEs.text.matchAll(/<img[^>]*\balt\s*=\s*"(pelicula[^"]*)"/gi)) {
    esAlts.push(m[1].slice(0, 80));
    if (esAlts.length >= 6) break;
  }

  const diagLines = [
    `liTags(${liTags.length}) attrs=[${attrNames.join(',')}] :: ${liTags.join(' || ')}`,
    `b64Urls(${b64Urls.length})=${JSON.stringify(b64Urls)}`,
    `player ${serverOrigin}/?v=... -> ${player.status} final=${player.finalUrl.split('?')[0]} len=${player.text.length} m3u8=${count(player.text, 'm3u8')} mp4=${count(player.text, '.mp4')} iframes=${JSON.stringify(iframeSrcs)} scripts=${JSON.stringify(playerSrcs)} ctx=${diagCtx(player.text, 'm3u8', 250, 250)}`,
    `searchES ${searchEs.status} len=${searchEs.text.length} peliculaBarra=${count(searchEs.text, '/pelicula/')} cards=${count(searchEs.text, '<div class="movie-item"')} hrefs=${JSON.stringify(esHrefs)} alts=${JSON.stringify(esAlts)}`,
    `searchSrcs=${JSON.stringify(diagSrcs((await diagFetch(`${base}/explorar?s=${encodeURIComponent('fight club')}`)).text))}`,
  ];
  for (const line of diagLines) console.log(`DIAG ${line}`);
  reportLines.push('', '## Diagnóstico Cuevana 5 (servidores)', '', ...diagLines.map((l) => `- ${l}`));
} catch (error) {
  console.log(`DIAG error: ${error?.message || error}`);
}

// Informe para la anotación del check run (CI); sin la variable no se escribe.
const reportFile = process.env.DOCTOR_REPORTE_FILE;
if (reportFile) {
  const fs = await import('node:fs');
  fs.writeFileSync(reportFile, `${reportLines.join('\n')}\n`);
  console.log(`\nInforme escrito en ${reportFile}`);
}
process.exit(0);
