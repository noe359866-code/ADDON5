// Servidor del add-on de Stremio (solo recurso stream).
// Soporta el SDK de Stremio si está instalado y, si no, monta un servidor
// Express equivalente (manifest / configure / stream/... ), de modo que el
// add-on también se puede probar sin dependencias.
import express from 'express';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import manifest from '../manifest.json' with { type: 'json' };
import { resolveStreams } from './resolve.js';
import { fetchText, USER_AGENT } from './http.js';
import { cleanUniquePlaylist, rewriteUniquePlaylist, uniqueProxyTarget, unwrapUniqueKey } from './uniquestream.js';

const PORT = Number(process.env.PORT) || 7000;
const HOST = process.env.HOST || '0.0.0.0';
const GNULAHD_BASE = process.env.GNULAHD_BASE || 'https://ww3.gnulahd.nu';
const GNULAHD_TIMEOUT_MS = Number(process.env.GNULAHD_TIMEOUT_MS) || 8000;
const FOURMOVIE_BASE = process.env.FOURMOVIE_BASE || 'https://4movie.in';
const FOURMOVIE_TIMEOUT_MS = Number(process.env.FOURMOVIE_TIMEOUT_MS) || 8000;
const CINEMAOS_TIMEOUT_MS = Number(process.env.CINEMAOS_TIMEOUT_MS) || 15000;
const CINEMAOS_READER_BASE = process.env.CINEMAOS_READER_BASE || '';
const JINA_API_KEY = process.env.JINA_API_KEY || '';
const CONFIGURE_URL = process.env.CONFIGURE_URL || '';
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '';
const SVSTREAM_TIMEOUT_MS = Number(process.env.SVSTREAM_TIMEOUT_MS) || 7000;
const CYNEVA_TIMEOUT_MS = Number(process.env.CYNEVA_TIMEOUT_MS) || 9000;
const UNIQUE_STREAM_TIMEOUT_MS = Number(process.env.UNIQUE_STREAM_TIMEOUT_MS) || 8000;
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const WEB_PAGE = fileURLToPath(new URL('../public/index.html', import.meta.url));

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
  publicBase: PUBLIC_BASE_URL,
};

// --- Interfaz web y compatibilidad con el SDK oficial -----------------------

function mountWeb(app) {
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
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
      const streams = await resolveStreams(args.type, args.id, runtimeOpts);
      return { streams };
    } catch (err) {
      return { streams: [], error: String(err && err.message ? err.message : err) };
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
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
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

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  // CORS: Stremio Web y algunos clientes consultan el add-on desde el navegador.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  mountWeb(app);

  app.get('/manifest.json', (_req, res) => {
    res.json(manifest);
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
          + '<p>Este add-on resuelve streams de 4movie.in, cinemaos.live, svstream.cc, cyneva.space y gnulahd.nu. '
          + '4movie admite IDs IMDb de Stremio; CinemaOS, SvStream y Cyneva aceptan enlaces y aliases con IDs TMDb. No incluye catálogo.</p>'
          + '<p>Instala con la URL: <code>' + `${'https://<host>'}<wbr>/manifest.json</code></p>`
          + '</body></html>',
        data: { configured: true },
      });
    });
  }

  app.get('/stream/:type/:id', async (req, res) => {
    try {
      const streams = await resolveStreams(req.params.type, req.params.id, { ...runtimeOpts, publicBase: requestOrigin(req) || runtimeOpts.publicBase });
      res.json({ streams });
    } catch (err) {
      res.json({ streams: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get('/stream/:type/:id.json', async (req, res) => {
    try {
      const streams = await resolveStreams(req.params.type, req.params.id, { ...runtimeOpts, publicBase: requestOrigin(req) || runtimeOpts.publicBase });
      res.json({ streams });
    } catch (err) {
      res.json({ streams: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/media/uniquestream/:id', (req, res) => serveUniqueHls(req, res, runtimeOpts));

  app.get('/debug/:type/:id', async (req, res) => {
    const started = Date.now();
    const fetchLog = [];
    const fetchImpl = async (url, init) => {
      fetchLog.push(String(url));
      return globalThis.fetch(url, init);
    };
    const trace = [];
    try {
      const streams = await resolveStreams(req.params.type, req.params.id, {
        ...runtimeOpts,
        publicBase: requestOrigin(req) || runtimeOpts.publicBase,
        fetchImpl,
        trace,
      });
      res.json({ id: req.params.id, type: req.params.type, elapsedMs: Date.now() - started, fetches: fetchLog, trace, streams });
    } catch (err) {
      res.status(500).json({ id: req.params.id, type: req.params.type, elapsedMs: Date.now() - started, fetches: fetchLog, trace, streams: [], error: String(err?.message || err) });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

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
  const app = createApp();
  const server = app.listen(PORT, HOST, () => {
    console.log(`[addon] sirviendo en http://${HOST}:${PORT} (modo express)`);
  });
  const banner = await fetchText(normalizeBanner(), { timeoutMs: 4000 }).catch(() => null);
  if (banner) console.log(`[addon] banner listo (${banner.status})`);
  server.on('error', (err) => {
    console.error('[addon] error de servidor:', err.message);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[addon] no se pudo arrancar:', err);
    process.exit(1);
  });
}
