#!/usr/bin/env node
// Doctor de proveedores: resuelve UN título contra cada proveedor por
// separado y muestra cuántos streams aporta, cuánto tarda y, si devuelve [],
// por qué (variable sin configurar, presupuesto agotado, vacío por diseño…).
//
//   npm run doctor                      → tt0137523 (película)
//   npm run doctor -- tt0944947:1:1     → episodio
//   npm run doctor -- tt0137523 movy    → solo ese proveedor
//
// Nota (familia Embed69, 2026-12-28): el API sunny de VidHigh/StreamWish
// retiene data.stream a IPs de datacenter, así que entrepeliculas/megadede/
// flixlatam/pelispedia pueden dar 0 aquí aun con la cadena correcta hasta
// la extracción; ver docs/auditoria-embed69.md §6.
// La cadena llega hasta /api/stream (pelispedia: búsqueda en /search?s=,
// identidad por slug/año y año de ficha desde <title>/enlace /year/);
// el 0 esperado aquí es la retención del API, no un
// fallo de la cadena. Los espejos VidHigh solo se insisten tras error.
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

// --- Diagnóstico v37 (temporal): candle api param + vidstuck chunks + movigato frame src ---
const diagLines = [];
if (rawId === 'tt0137523') {
  try {
    const { fetchText } = await import('../src/http.js');
    const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };
    const mask = (t) => String(t || '').replace(/=/g, ' EQUALS ').replace(/\?/g, ' QMARK ').replace(/\s+/g, ' ');
    const get = async (url, headers = UA, timeoutMs = 20000) => {
      try { const r = await fetchText(url, { timeoutMs, headers }); return { status: r?.status ?? 0, text: r?.text || '', err: '' }; }
      catch (e) { return { status: 0, text: '', err: String(e?.message || e).slice(0, 100) }; }
    };
    const scriptUrls = (html, base) => [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)]
      .map((m) => { try { return new URL(m[1], base).href; } catch { return ''; } }).filter(Boolean);
    // Candle: llamadores de getStreamPickerStreamsUrl + sonda larga
    const candleHtml = (await get('https://candlestream.xyz/watch/movie/550')).text;
    let csBody = '';
    for (const src of scriptUrls(candleHtml, 'https://candlestream.xyz/watch/movie/550').slice(0, 6)) {
      const b = (await get(src)).text;
      if (b.includes('getStreamPickerStreamsUrl')) { csBody = b; break; }
    }
    const allCtx = (label, text, needle, before = 260, after = 260, max = 3) => {
      let from = 0; let n = 0;
      while (n < max) {
        const i = text.indexOf(needle, from);
        if (i < 0) break;
        diagLines.push(`DIAG37 ${label} ctx[${needle}#${n}]=${mask(text.slice(Math.max(0, i - before), i + after))}`.slice(0, 900));
        from = i + needle.length; n++;
      }
      if (!n) diagLines.push(`DIAG37 ${label} sin:${needle}`);
    };
    if (csBody) {
      allCtx('candle', csBody, 'getStreamPickerStreamsUrl(', 300, 200, 3);
      allCtx('candle', csBody, 'candle-proxy', 240, 300, 2);
    }
    const slow = await get('https://candlestream.xyz/api/candle-source?type=movie&id=550&server=candle&noAutoFallback=1', { ...UA, Accept: 'application/json,*/*', Referer: 'https://candlestream.xyz/player/v2/550' }, 60000);
    diagLines.push(`DIAG37 candleSrcLenta status=${slow.status} len=${slow.text.length}${slow.err ? ' err=' + slow.err : ''} body=${mask(slow.text.slice(0, 800))}`.slice(0, 1150));
    // Vidstuck: TODOS los chunks referenciados en el HTML (incl. payload RSC)
    const vsHtml = (await get('https://vidstuck.cc/embed/movie/550')).text;
    const chunkRefs = [...new Set([...vsHtml.matchAll(/((?:https?:\/\/[^"'\\]+)?\/_next\/static\/[^"'\\]+\.js)/gi)].map((m) => m[1]))];
    const absChunks = chunkRefs.map((u) => { try { return new URL(u.replace(/\\u0026/g, '&'), 'https://vidstuck.cc/embed/movie/550').href; } catch { return ''; } }).filter(Boolean);
    diagLines.push(`DIAG37 vidstuck chunkRefs=${absChunks.length}`.slice(0, 200));
    let vsJoined = vsHtml;
    const fetched = new Set(scriptUrls(vsHtml, 'https://vidstuck.cc/embed/movie/550'));
    let extra = 0;
    for (const u of absChunks) {
      if (fetched.has(u) || extra >= 14) continue;
      const b = (await get(u)).text;
      if (b) { vsJoined += '\n' + b; extra++; }
    }
    diagLines.push(`DIAG37 vidstuck extraChunks=${extra} totalLen=${vsJoined.length}`.slice(0, 240));
    const urlStrings = [...new Set([...vsJoined.matchAll(/https?:\/\/[^"'\s\\]+/gi)].map((m) => mask(m[0]).slice(0, 110)))]
      .filter((u) => !/nextjs\.org|w3\.org|schema\.org/i.test(u)).slice(0, 16);
    diagLines.push(`DIAG37 vidstuck urls=${JSON.stringify(urlStrings)}`.slice(0, 1400));
    const apiStrings = [...new Set([...vsJoined.matchAll(/["']\/(?:api|streams?|sources?|playlist|hls)[^"']*["']/gi)].map((m) => m[0]))].slice(0, 14);
    diagLines.push(`DIAG37 vidstuck apiStrings=${JSON.stringify(apiStrings)}`.slice(0, 900));
    allCtx('vidstuck', vsJoined, 'embed/movie', 180, 260, 2);
    // Movigato: endpoints api(`...`) únicos + dónde se fija el iframe
    const mgHtml = (await get('https://movigato.lol/watch/movie/550')).text;
    let mgBodies = '';
    for (const src of scriptUrls(mgHtml, 'https://movigato.lol/watch/movie/550').slice(0, 4)) {
      mgBodies += (await get(src)).text + '\n';
    }
    const mgApis = [...new Set([...mgBodies.matchAll(/api\(\s*[`'"]([^`'"]+) [`'"]/gi)].map((m) => m[1]))].slice(0, 20);
    const mgApis2 = [...new Set([...mgBodies.matchAll(/\/api\/[a-z0-9/_${}.-]+/gi)].map((m) => m[0]))].slice(0, 20);
    diagLines.push(`DIAG37 movigato apiCalls=${JSON.stringify(mgApis)} paths=${JSON.stringify(mgApis2)}`.slice(0, 1200));
    allCtx('movigato', mgBodies, '.src=', 240, 300, 3);
    allCtx('movigato', mgBodies, 'servers', 200, 300, 2);
  } catch (err) {
    diagLines.push(`DIAG37 error ${String(err?.message || err).slice(0, 140)}`);
  }
}
if (diagLines.length) reportLines.push('', 'Diagnostico sitios nuevos v37 (temporal):', ...diagLines);

// Informe para la anotación del check run (CI); sin la variable no se escribe.
const reportFile = process.env.DOCTOR_REPORTE_FILE;
if (reportFile) {
  const fs = await import('node:fs');
  fs.writeFileSync(reportFile, `${reportLines.join('\n')}\n`);
  console.log(`\nInforme escrito en ${reportFile}`);
}
process.exit(0);
