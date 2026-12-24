// Servidor del add-on de Stremio (solo recurso stream).
// Soporta el SDK de Stremio si está instalado y, si no, monta un servidor
// Express equivalente (manifest / configure / stream/... ), de modo que el
// add-on también se puede probar sin dependencias.
//
// Capa de producción:
// - límite de peticiones por IP y categoría (token bucket) con Retry-After;
// - caché TTL + LRU de resultados con coalescción de peticiones iguales;
// - métricas en /api/metrics (opcional, con token) y /health mínimo;
// - cabeceras de seguridad, compresión gzip y acceso en JSON estructurado;
// - apagado ordenado y keep-alive afinado detrás del proxy de Beamup/Render.
import compression from 'compression';
import express from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import manifest from '../manifest.json' with { type: 'json' };
import { resolveStreams } from './resolve.js';
import { fetchText, USER_AGENT } from './http.js';
import { cleanUniquePlaylist, rewriteUniquePlaylist, uniqueProxyTarget, unwrapUniqueKey } from './uniquestream.js';
import { createStreamCache } from './cache.js';
import { categoryOf, createRateLimiter, rateLimitMiddleware } from './rate-limit.js';
import { createMetrics } from './metrics.js';

const PORT = Number(process.env.PORT) || 7000;
const HOST = process.env.HOST || '0.0.0.0';
const GNULAHD_BASE = process.env.GNULAHD_BASE || 'https://ww3.gnulahd.nu';
const GNULAHD_TIMEOUT_MS = Number(process.env.GNULAHD_TIMEOUT_MS) || 8000;
const FOURMOVIE_BASE = process.env.FOURMOVIE_BASE || 'https://4movie.in';
const FOURMOVIE_TIMEOUT_MS = Number(process.env.FOURMOVIE_TIMEOUT_MS) || 8000;
const CINEMAOS_TIMEOUT_MS = Number(process.env.CINEMAOS_TIMEOUT_MS) || 15000;
const CINEMAOS_READER_BASE = process.env.CINEMAOS_READER_BASE || '';
const JINA_API_KEY = process.env.JINA_API_KEY || '';
// Deadline global de /stream (ver resolve.js); sin variable manda el defecto.
const STREAM_DEADLINE_MS = Number(process.env.STREAM_DEADLINE_MS) || undefined;
const CONFIGURE_URL = process.env.CONFIGURE_URL || '';
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '';
const SVSTREAM_TIMEOUT_MS = Number(process.env.SVSTREAM_TIMEOUT_MS) || 7000;
const CYNEVA_TIMEOUT_MS = Number(process.env.CYNEVA_TIMEOUT_MS) || 9000;
const UNIQUE_STREAM_TIMEOUT_MS = Number(process.env.UNIQUE_STREAM_TIMEOUT_MS) || 8000;
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const WEB_PAGE = fileURLToPath(new URL('../public/index.html', import.meta.url));
const NOT_FOUND_PAGE = fileURLToPath(new URL('../public/404.html', import.meta.url));
// Páginas legales: ruta limpia → archivo en public/ (también vale el .html).
const POLICY_FILES = {
  '/politicas': 'politicas.html',
  '/privacidad': 'privacidad.html',
  '/terminos': 'terminos.html',
  '/cookies': 'cookies.html',
  '/dmca': 'dmca.html',
};
const MAX_ID_LENGTH = 4096;
// Proveedores adicionales en paralelo al primario del ID. STREAM_PROVIDERS
// vacío ('') desactiva el fan-out; los nombres desconocidos se ignoran.
const DEFAULT_PROVIDERS = (process.env.STREAM_PROVIDERS ?? 'sevenmovies,dramahq,movy,cinesrc,oneflow,mp4hydra,tungtube,moviebox')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);

const runtimeOpts = {
  gnulahdBase: GNULAHD_BASE,
  gnulahdTimeoutMs: GNULAHD_TIMEOUT_MS,
  fourmovieBase: FOURMOVIE_BASE,
  fourmovieTimeoutMs: FOURMOVIE_TIMEOUT_MS,
  cinemaosTimeoutMs: CINEMAOS_TIMEOUT_MS,
  cinemaosReaderBase: CINEMAOS_READER_BASE,
  jinaApiKey: JINA_API_KEY,
  svstreamTimeoutMs: SVSTREAM_TIMEOUT_MS,
  cynevaTimeoutMs: CYNEVA_TIMEOUT_MS,
  uniqueStreamTimeoutMs: UNIQUE_STREAM_TIMEOUT_MS,
  deadlineMs: STREAM_DEADLINE_MS,
  publicBase: PUBLIC_BASE_URL,
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  // Sin scripts inline (la UI carga /app.js); estilos inline permitidos porque
  // los diálogos del configurador los usan. frames: solo HTTPS de terceros.
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https:; frame-src https:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
  // Sin includeSubDomains: baby-beamup.club es un dominio compartido.
  'Strict-Transport-Security': 'max-age=15552000',
};

function tokenMatches(expected, provided) {
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(provided));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

// --- Interfaz web y compatibilidad con el SDK oficial -----------------------

function mountWeb(app) {
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
  // Políticas con URL limpia (/privacidad) además del .html estático.
  for (const [route, file] of Object.entries(POLICY_FILES)) {
    app.get(route, (_req, res) => res.sendFile(join(PUBLIC_DIR, file)));
  }
  // Sitemap dinámico: el origen público se resuelve por petición, como en
  // el manifiesto, para no fijar ningún dominio en el repositorio.
  app.get('/sitemap.xml', (req, res) => {
    const origin = requestOrigin(req);
    if (!origin) return res.status(404).json({ error: 'not found' });
    const urls = ['', ...Object.keys(POLICY_FILES)]
      .map((path) => `  <url><loc>${origin}${path}</loc></url>`)
      .join('\n');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  });
  app.get('/', (req, res) => {
    if (req.accepts(['html', 'json']) === 'json') return res.json({ ok: true, addon: manifest.id, resources: manifest.resources });
    return res.sendFile(WEB_PAGE);
  });
  app.get('/configure', (req, res, next) => {
    if (CONFIGURE_URL) return res.redirect(302, CONFIGURE_URL);
    if ((req.get('accept') || '').toLowerCase().includes('text/html')) return res.sendFile(WEB_PAGE);
    return next();
  });
}

async function runSdk() {
  let addonSdk;
  try {
    addonSdk = (await import('stremio-addon-sdk')).default;
  } catch {
    return false;
  }
  const builder = new addonSdk(addonSdk.createManifest ? addonSdk.createManifest(manifest) : manifest);
  builder.defineStreamHandler(async (args) => {
    try {
      const streams = await resolveStreams(args.type, args.id, { ...runtimeOpts, providers: DEFAULT_PROVIDERS });
      return { streams };
    } catch (err) {
      // El detalle del error se queda en el log del servidor: devolverlo al
      // cliente filtra rutas internas y mensajes de los proveedores.
      console.error('[addon] error de resolución:', String(err && err.message ? err.message : err));
      return { streams: [] };
    }
  });
  const router = builder.getRouter();
  if (typeof router !== 'function') {
    addonSdk.serveHTTP(router, { port: PORT });
    return true;
  }
  const app = express();
  mountWeb(app);
  app.use(router);
  await new Promise((resolve, reject) => {
    const server = app.listen(PORT, HOST, resolve);
    server.on('error', reject);
  });
  return true;
}

// --- Servidor equivalente sin dependencias ----------------------------------

function requestOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL.replace(/\/+$/, '');
  // Candidatos a host público, en orden: proxies delante suelen mandar el
  // dominio real en X-Forwarded-Host y dejar Host como nombre interno de la
  // app (sin puntos), que produce URLs rotas. Se prefiere siempre el que
  // parezca un dominio (contiene punto).
  const candidates = [
    req.get('x-forwarded-host'),
    req.get('x-original-host'),
    req.get('host'),
  ].flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  const host = candidates.find((value) => value.includes('.')) || candidates[0] || '';
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  if (!host || !/^https?$/.test(proto)) return '';
  try { const url = new URL(`${proto}://${host}`); return url.username || url.password ? '' : url.origin; } catch { return ''; }
}

export async function serveUniqueHls(req, res, opts = {}) {
  const mediaId = String(req.params?.id || '').toLowerCase();
  const target = uniqueProxyTarget(req.query?.u, mediaId);
  if (!target) return res.status(400).json({ error: 'invalid UniqueStream media' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const headers = { 'User-Agent': USER_AGENT, Referer: 'https://anime.uniquestream.net/', Origin: 'https://anime.uniquestream.net', 'x-am-media-id': mediaId, 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'cross-site' };
  if (/^bytes=\d*-\d*$/.test(String(req.get('range') || ''))) headers.Range = req.get('range');
  if (req.get('if-range')) headers['If-Range'] = String(req.get('if-range')).slice(0, 300);
  headers.Accept = /\.m3u8?$/i.test(target.pathname) ? 'application/vnd.apple.mpegurl' : '*/*';
  try {
    const response = await (opts.fetchImpl || globalThis.fetch)(target.href, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', redirect: 'follow', signal: controller.signal, headers });
    if (!response || !response.ok && !(response.status >= 200 && response.status < 300)) return res.status(response?.status || 502).end();
    const type = response.headers?.get?.('content-type') || '';
    if (target.pathname.endsWith('/key.bin')) {
      if (req.method === 'HEAD') return res.status(response.status).end();
      const raw = Buffer.from(await response.arrayBuffer());
      const key = unwrapUniqueKey(raw, mediaId);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', key.length);
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.status(response.status).end(key);
    }
    if (/\.m3u8?$/i.test(target.pathname)) {
      if (req.method === 'HEAD') return res.status(response.status).end();
      const body = await response.text();
      if (!cleanUniquePlaylist(body)) return res.status(502).end();
      const text = rewriteUniquePlaylist(body, target.href, mediaId, opts.publicBase || requestOrigin(req));
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(response.status).send(text);
    }
    if (type) res.setHeader('Content-Type', /\/seg-[^/]+\.png$/i.test(target.pathname) && /^image\/png/i.test(type) ? 'video/mp2t' : type);
    for (const header of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const value = response.headers?.get?.(header);
      if (value) res.setHeader(header, value);
    }
    if (req.method === 'HEAD') return res.status(response.status).end();
    res.status(response.status);
    if (response.body?.pipe) { response.body.pipe(res); return; }
    if (response.body?.getReader) { Readable.fromWeb(response.body).pipe(res); return; }
    return res.end();
  } catch {
    if (!res.headersSent) res.status(502).end();
  } finally { clearTimeout(timer); }
}

export function createApp(options = {}) {
  const app = express();
  const resolve = options.resolve || resolveStreams;
  const providerList = Array.isArray(options.providers) ? options.providers : DEFAULT_PROVIDERS;
  const metrics = createMetrics();
  const limiter = createRateLimiter(options.rateLimits || {});
  const streamCache = options.cache === false ? null : createStreamCache(options.cache || {});
  const metricsToken = String(options.metricsToken ?? process.env.METRICS_TOKEN ?? '').trim();
  // /debug expone fetches y trace del pipeline (endpoints internos de cada
  // proveedor): queda desactivado salvo DEBUG_TOKEN, igual que /api/metrics.
  const debugToken = String(options.debugToken ?? process.env.DEBUG_TOKEN ?? '').trim();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  // Cabeceras de seguridad en todas las respuestas (JSON, HTML y estáticos).
  app.use((req, res, next) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    next();
  });

  // Compresión para JSON/HTML/CSS/JS; nunca para segmentos HLS ni peticiones
  // con Range (el proxy de media debe pasar bytes sin tocar). Umbral bajo:
  // el manifiesto ronda1 KB y comprimirlo a mitad también cuenta.
  app.use(compression({
    threshold: 256,
    filter: (req, res) => !req.path.startsWith('/media/') && !req.headers.range && compression.filter(req, res),
  }));

  // CORS: Stremio Web y algunos clientes consultan el add-on desde el navegador.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // Acceso en JSON estructurado + contadores. Se silencian estáticos, media y
  // el health para no inundar los logs con segmentos HLS. Sin IP del cliente:
  // el log basta con ruta/estado/duración y no guarda quién vio qué.
  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      metrics.countResponse(res.statusCode);
      if (process.env.ACCESS_LOG === '0') return;
      const path = req.path;
      const quiet = res.statusCode < 400 && (
        path === '/health'
        || path.startsWith('/assets/')
        || path.startsWith('/media/')
        || path === '/styles.css'
        || path === '/app.js'
        || path === '/favicon.svg'
      );
      if (quiet) return;
      console.log(JSON.stringify({
        t: new Date().toISOString(),
        msg: 'http',
        method: req.method,
        path,
        status: res.statusCode,
        ms: Date.now() - startedAt,
      }));
    });
    next();
  });

  // Límite por IP y categoría: /stream y /debug son caros, /media corre con
  // presupuesto amplio para no cortar una reproducción.
  const limiters = {
    stream: rateLimitMiddleware(limiter, 'stream', metrics.countRateLimited),
    web: rateLimitMiddleware(limiter, 'web', metrics.countRateLimited),
    debug: rateLimitMiddleware(limiter, 'debug', metrics.countRateLimited),
    media: rateLimitMiddleware(limiter, 'media', metrics.countRateLimited),
  };
  app.use((req, res, next) => {
    const category = categoryOf(req.path);
    if (!category) return next();
    return limiters[category](req, res, next);
  });

  mountWeb(app);

  // El manifiesto se sirve con logo/fondo propios y absolutos según el host
  // que lo pida: el manifiesto estático no conoce su dominio de despliegue.
  app.get('/manifest.json', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
    const origin = requestOrigin(req);
    res.json(origin
      ? { ...manifest, logo: `${origin}/assets/logo.png`, background: `${origin}/assets/hero.jpg` }
      : { ...manifest, logo: '/assets/logo.png', background: '/assets/hero.jpg' });
  });

  if (!CONFIGURE_URL) {
    app.get('/configure', (_req, res) => {
      res.json({
        html: '<!doctype html><html lang="es"><head><meta charset="utf-8">'
          + '<meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<title>' + manifest.name + '</title>'
          + '<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;'
          + 'margin:0;padding:2rem}h1{font-size:1.3rem}p{color:#aaa;max-width:42rem}</style>'
          + '</head><body><h1>' + manifest.name + '</h1>'
          + '<p>Este add-on resuelve streams y entrega HLS, MP4 y archivos compatibles con Stremio. No incluye catálogo.</p>'
          + '<p>Instala con la URL: <code>' + `${'https://<host>'}<wbr>/manifest.json</code></p>`
          + '</body></html>',
        data: { configured: true },
      });
    });
  }

  const handleStream = async (req, res) => {
    const type = String(req.params.type || '');
    const id = String(req.params.id || '');
    if (type.length + id.length > MAX_ID_LENGTH) {
      metrics.countStream(true);
      res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120');
      return res.json({ streams: [] });
    }
    const publicBase = requestOrigin(req) || runtimeOpts.publicBase;
    try {
      const opts = { ...runtimeOpts, publicBase, providers: providerList };
      const key = `${type}|${id}|${publicBase}`;
      const streams = streamCache
        ? await streamCache.wrap(key, () => resolve(type, id, opts))
        : await resolve(type, id, opts);
      metrics.countStream(!streams?.length);
      // Corto para el cliente, un poco mayor para el borde: el resultado ya
      // viene cacheado15 min en memoria, el borde no debe multiplicarlo.
      res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120');
      return res.json({ streams });
    } catch (err) {
      metrics.countResolveError();
      // Igual que en el SDK: el mensaje de error no sale al cliente (puede
      // contener URLs internas); queda solo en el log del servidor.
      console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'stream resolve error', error: String(err && err.message ? err.message : err) }));
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ streams: [] });
    }
  };

  app.get('/stream/:type/:id', handleStream);
  app.get('/stream/:type/:id.json', handleStream);

  // Solo { ok }: versión y uptime delataban despliegues/reinicios a
  // cualquier visitante (la versión ya va en el manifiesto público).
  app.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // Métricas: desactivadas (404) salvo que exista METRICS_TOKEN; el acceso es
  // por cabecera Bearer o ?token= con comparación a tiempo constante.
  app.get('/api/metrics', (req, res) => {
    if (!metricsToken) return res.status(404).json({ error: 'metrics disabled' });
    const provided = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '') || String(req.query.token || '');
    if (!tokenMatches(metricsToken, provided)) return res.status(401).json({ error: 'unauthorized' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(metrics.snapshot({
      version: manifest.version,
      cache: streamCache?.snapshot(),
      limiter: limiter.stats(),
    }));
  });

  app.get('/media/uniquestream/:id', (req, res) => serveUniqueHls(req, res, runtimeOpts));

  app.get('/debug/:type/:id', async (req, res) => {
    // Sin DEBUG_TOKEN la ruta no existe (404, como /api/metrics sin token):
    // antes cualquier visitante podía listar cada endpoint interno que el
    // pipeline consulta, con estados y rutas, y raspar streams sin pasar por
    // la caché. Con token, mismo acceso Bearer o ?token= que las métricas.
    if (!debugToken) return res.status(404).json({ error: 'not found' });
    const providedDebug = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '') || String(req.query.token || '');
    if (!tokenMatches(debugToken, providedDebug)) return res.status(401).json({ error: 'unauthorized' });
    const started = Date.now();
    const fetchLog = [];
    const fetchImpl = async (url, init) => {
      fetchLog.push(String(url));
      return globalThis.fetch(url, init);
    };
    const trace = [];
    try {
      // Sin caché: /debug existe para ver el pipeline real en cada consulta.
      const streams = await resolve(req.params.type, req.params.id, {
        ...runtimeOpts,
        publicBase: requestOrigin(req) || runtimeOpts.publicBase,
        providers: providerList,
        fetchImpl,
        trace,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ id: req.params.id, type: req.params.type, elapsedMs: Date.now() - started, fetches: fetchLog, trace, streams });
    } catch (err) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(500).json({ id: req.params.id, type: req.params.type, elapsedMs: Date.now() - started, fetches: fetchLog, trace, streams: [], error: String(err?.message || err) });
    }
  });

  // 404 amable en HTML para navegadores; JSON para clientes/API (sin
  // Accept: text/html explícito, como hacía el resto de la API).
  app.use((req, res) => {
    if ((req.get('accept') || '').toLowerCase().includes('text/html')) {
      return res.status(404).sendFile(NOT_FOUND_PAGE);
    }
    return res.status(404).json({ error: 'not found' });
  });

  app.locals.limiter = limiter;
  app.locals.streamCache = streamCache;
  app.locals.metrics = metrics;

  return app;
}

function normalizeBanner() {
  const banner = String(process.env.BANNER_URL || '').trim();
  return banner || manifest.background || manifest.logo;
}

async function main() {
  const sdk = await runSdk();
  if (sdk) {
    console.log(`[addon] sirviendo con stremio-addon-sdk en http://${HOST}:${PORT}`);
    return;
  }
  // Beamup no tiene panel de variables de entorno: si no hay DEBUG_TOKEN
  // fijo (Render, local o `dokku config:set`), se genera uno efímero por
  // arranque y se imprime una sola vez en el log del servidor. Así el
  // operator puede diagnosticar /debug en Beamup copiando el token del log
  // (`dokku logs <app>` o el panel), sin configurar nada; rota en cada
  // reinicio/despliegue. Con DEBUG_TOKEN definido no se imprime nada. El
  // log con ese token no se debe compartir: quien lo tenga puede usar
  // /debug hasta el próximo arranque.
  let debugToken = String(process.env.DEBUG_TOKEN || '').trim();
  if (!debugToken) {
    debugToken = randomBytes(24).toString('hex');
    console.log(`[addon] token temporal de /debug (vale solo hasta el próximo reinicio): ${debugToken}`);
  }
  const app = createApp({ debugToken });
  const server = app.listen(PORT, HOST, () => {
    console.log(`[addon] sirviendo en http://${HOST}:${PORT} (modo express)`);
  });
  // Detrás del proxy de Beamup/Render el keep-alive corto corta conexiones
  // vivas:65 s mantiene por encima del timeout por defecto de nginx (60 s).
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const banner = await fetchText(normalizeBanner(), { timeoutMs: 4000 }).catch(() => null);
  if (banner) console.log(`[addon] banner listo (${banner.status})`);
  server.on('error', (err) => {
    console.error('[addon] error de servidor:', err.message);
  });

  // Apagado ordenado: terminar las respuestas en vuelo y salir; si algo se
  // atasca, se fuerza la salida a los10 s (los deploys no deben colgarse).
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ t: new Date().toISOString(), msg: 'shutdown', signal }));
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    const force = setTimeout(() => {
      server.closeAllConnections?.();
      process.exit(0);
    }, 10_000);
    force.unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'unhandledRejection', error: String(reason) }));
  });
  process.on('uncaughtException', (err) => {
    console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'uncaughtException', error: String(err && err.stack || err) }));
    process.exit(1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[addon] no se pudo arrancar:', err);
    process.exit(1);
  });
}
