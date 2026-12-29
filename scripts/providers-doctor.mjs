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

// --- Diagnóstico Embed69 v2: cadena payload->clave->tasks y PelisPedia .mov --
// Temporal: se retira cuando la familia Embed69 resuelva en el Doctor.
const diagLines = [];
const diagPush = (line) => { diagLines.push(line); console.log(line); };

async function diagFetch(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        referer: `${new URL(url).origin}/`,
        accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    return { status: res.status, finalUrl: res.url, text: await res.text() };
  } catch (error) {
    return { status: 0, finalUrl: url, text: '', error: error?.name || 'error' };
  } finally {
    clearTimeout(timer);
  }
}

function diagHostOf(url) {
  try { return new URL(url).hostname; } catch { return '?'; }
}

try {
  const e69 = await import('../src/embed69.js');
  const e69page = await import('../src/embed69-page.js');
  const peli = await import('../src/pelispedia.js');

  const walkChain = async (label, pageUrl) => {
    const page = await e69page.fetchEmbed69Page(pageUrl, { timeoutMs: 12000 }).catch(() => null);
    if (!page) { diagPush(`DIAG2 ${label}: transporte sin respuesta`); return; }
    const text = page.text || '';
    const has = (re) => re.test(text);
    diagPush(`DIAG2 ${label}: ok=${page.ok} status=${page.status} len=${text.length} LINK=${has(/LINK_CHALLENGE\s*=/)}${has(/LINK_SALT\s*=/)} POW=${has(/POW_CHALLENGE\s*=/)}${has(/POW_DIFFICULTY\s*=/)}${has(/POW_SALT\s*=/)} dataLinkLet=${has(/let\s+dataLink\s*=/)}`);
    const key = e69.deriveEmbed69Key(text, Date.now() + 8000);
    diagPush(`DIAG2 ${label}: key=${key ? `ok(${key.length}B)` : 'NULL'}`);
    const raw = e69.extractEmbed69Payload(text);
    if (!raw) { diagPush(`DIAG2 ${label}: payload=NULL`); return; }
    const items = Array.isArray(raw) ? raw : Object.values(raw);
    const langs = {};
    let embedsTotal = 0;
    const servers = [];
    let sampleLinkClass = '';
    let sampleDecrypted = 'sin muestra';
    for (const item of items) {
      const lang = String(item?.video_language ?? '?');
      langs[lang] = (langs[lang] || 0) + 1;
      const embeds = Array.isArray(item?.sortedEmbeds) ? item.sortedEmbeds : [];
      embedsTotal += embeds.length;
      for (const embed of embeds) {
        if (embed?.servername) servers.push(String(embed.servername));
        if (!sampleLinkClass && embed?.link) {
          const v = String(embed.link);
          sampleLinkClass = v.includes('http') ? 'http-directo' : (v.split('.').length === 3 ? 'jwt-3partes' : `b64 len=${v.length}`);
          const dec = e69.decryptEmbed69Link(v, key);
          sampleDecrypted = dec ? `host=${diagHostOf(dec)}` : `NULL (b64decLen=${(() => { try { return Buffer.from(v, 'base64').length; } catch { return '?'; } })()})`;
        }
      }
    }
    diagPush(`DIAG2 ${label}: items=${items.length} langs=${JSON.stringify(langs)} embeds=${embedsTotal} muestra=${sampleLinkClass} descifrado=${sampleDecrypted}`);
    diagPush(`DIAG2 ${label}: servers=${JSON.stringify([...new Set(servers)].slice(0, 10))}`);
    const tasks = e69.collectEmbed69Embeds(items, key);
    diagPush(`DIAG2 ${label}: tasks=${tasks.length} hosts=${JSON.stringify([...new Set(tasks.map((t) => diagHostOf(t.url)))].slice(0, 8))} langsTasks=${JSON.stringify(tasks.reduce((a, t) => { a[t.lang] = (a[t.lang] || 0) + 1; return a; }, {}))}`);
    const trace = [];
    const streams = await e69.resolveEmbed69Page(pageUrl, label, 'movie', undefined, undefined, { trace, embed69TimeoutMs: 9000 }).catch((e) => { trace.push(`throw:${e?.message || e}`); return []; });
    diagPush(`DIAG2 ${label}: resolveEmbed69Page streams=${streams.length} trace=${JSON.stringify(trace.slice(0, 4))}`);
  };

  await walkChain('entrepeliculas', 'https://entrepeliculasyseries.nz/vidurl/tt0137523/');
  await walkChain('embed69f', 'https://embed69.org/f/tt0137523/');

  // PelisPedia .mov: buscadores alternativos y estructura de ficha nueva.
  const peliLinks = (text, base) => [...new Set([...text.matchAll(/href\s*=\s*"([^"]*\/(?:pelicula|serie)\/[^"]*)"/gi)].map((m) => { try { return new URL(m[1], base).href.split('?')[0]; } catch { return null; } }).filter(Boolean))];
  const searchUrls = [
    'https://pelispedia.mov/search?q=fight+club',
    'https://pelispedia.mov/explorar?s=fight+club',
    'https://pelispedia.mov/?s=fight+club',
  ];
  let homeDetailUrl = '';
  for (const url of searchUrls) {
    const r = await diagFetch(url);
    const links = peliLinks(r.text, url);
    const fight = links.filter((l) => /fight|club/i.test(l));
    diagPush(`DIAG2 peli-search ${new URL(url).pathname} -> ${r.status} final=${diagHostOf(r.finalUrl)}${new URL(r.finalUrl).pathname} len=${r.text.length} links=${links.length} fightLinks=${JSON.stringify(fight.slice(0, 3))}`);
    const cards = peli.parsePelisPediaSearch(r.text, 'https://pelispedia.mov', 'movie');
    diagPush(`DIAG2 peli-search ${new URL(url).pathname} parseCards=${cards.length} top=${JSON.stringify(cards.slice(0, 2).map((c) => String(c.title || c.url || '').slice(0, 40)))}`);
    if (!homeDetailUrl && links.length) homeDetailUrl = links.find((l) => l.includes('/pelicula/')) || links[0];
  }
  for (const path of ['/wp-sitemap.xml', '/sitemap.xml']) {
    const r = await diagFetch(`https://pelispedia.mov${path}`);
    const locs = [...r.text.matchAll(/<loc>([^<]+)<\/loc>/gi)].map((m) => m[1]);
    const peliculas = locs.filter((l) => l.includes('/pelicula/'));
    diagPush(`DIAG2 peli-sitemap ${path} -> ${r.status} len=${r.text.length} locs=${locs.length} peliculas=${peliculas.length} muestra=${JSON.stringify(peliculas.slice(0, 2).map((l) => l.split('/').pop()))}`);
  }
  if (homeDetailUrl) {
    const r = await diagFetch(homeDetailUrl);
    const lower = r.text.toLowerCase();
    const count = (n) => lower.split(n).length - 1;
    let options = -1;
    try { options = peli.parsePelisPediaOptions(r.text, 'https://pelispedia.mov').length; } catch { options = -2; }
    diagPush(`DIAG2 peli-detail ${homeDetailUrl.split('/').slice(-2).join('/')} -> ${r.status} len=${r.text.length} embed69=${count('embed69')} xupalace=${count('xupalace')} vidurl=${count('vidurl')} options=${options}`);
  }
} catch (error) {
  diagPush(`DIAG2 error: ${error?.message || error}`);
}

// Informe para la anotación del check run (CI); sin la variable no se escribe.
const reportFile = process.env.DOCTOR_REPORTE_FILE;
if (reportFile) {
  const fs = await import('node:fs');
  if (diagLines.length) reportLines.push('', 'Diagnostico Embed69 (temporal):', ...diagLines);
  fs.writeFileSync(reportFile, `${reportLines.join('\n')}\n`);
  console.log(`\nInforme escrito en ${reportFile}`);
}
process.exit(0);
