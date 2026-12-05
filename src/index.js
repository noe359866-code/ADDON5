// Servidor del add-on de Stremio (solo recurso stream).
// Soporta el SDK de Stremio si está instalado y, si no, monta un servidor
// Express equivalente (manifest / configure / stream/... ), de modo que el
// add-on también se puede probar sin dependencias.
import express from 'express';
import manifest from '../manifest.json' with { type: 'json' };
import { resolveStreams } from './resolve.js';
import { fetchText } from './http.js';

const PORT = Number(process.env.PORT) || 7000;
const HOST = process.env.HOST || '0.0.0.0';
const FLIXLATAM_BASE = process.env.FLIXLATAM_BASE || 'https://flixlatam.com';
const GNULAHD_BASE = process.env.GNULAHD_BASE || 'https://ww3.gnulahd.nu';
const CONFIGURE_URL = process.env.CONFIGURE_URL || '';

const runtimeOpts = {
  flixlatamBase: FLIXLATAM_BASE,
  gnulahdBase: GNULAHD_BASE,
};

// --- Implementación con el SDK oficial --------------------------------------

async function runSdk() {
  let addonSdk;
  try {
    addonSdk = (await import('stremio-addon-sdk')).default;
  } catch {
    return false;
  }
  const builder = new addonSdk(addonSdk.createManifest ? addonSdk.createManifest(manifest) : manifest);
  builder.defineCatalogHandler(() => Promise.resolve({ metas: [] }));
  builder.defineStreamHandler(async (args) => {
    try {
      const streams = await resolveStreams(args.type, args.id, runtimeOpts);
      return { streams };
    } catch (err) {
      return { streams: [], error: String(err && err.message ? err.message : err) };
    }
  });
  addonSdk.serveHTTP(builder.getRouter(), { port: PORT });
  return true;
}

// --- Servidor equivalente sin dependencias ----------------------------------

function createApp() {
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

  app.get('/', (_req, res) => {
    res.json({ ok: true, addon: manifest.id, resources: manifest.resources });
  });

  app.get('/manifest.json', (_req, res) => {
    res.json(manifest);
  });

  if (CONFIGURE_URL) {
    app.get('/configure', (_req, res) => {
      res.redirect(302, CONFIGURE_URL);
    });
  } else {
    app.get('/configure', (_req, res) => {
      res.json({
        html: '<!doctype html><html lang="es"><head><meta charset="utf-8">'
          + '<meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<title>FlixLatam + GnulaHD + VideoApp</title>'
          + '<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;'
          + 'margin:0;padding:2rem}h1{font-size:1.3rem}p{color:#aaa;max-width:42rem}</style>'
          + '</head><body><h1>FlixLatam + GnulaHD + VideoApp (solo streams)</h1>'
          + '<p>Este add-on resuelve streams de flixlatam.com, gnulahd.nu y videoapp.zip. '
          + 'No incluye catálogos ni busca metadatos externos; para VideoApp debes pasar un enlace de reproductor o ID TMDb.</p>'
          + '<p>Instala con la URL: <code>' + `${'https://<host>'}<wbr>/manifest.json</code></p>`
          + '</body></html>',
        data: { configured: true },
      });
    });
  }

  app.get('/stream/:type/:id', async (req, res) => {
    try {
      const streams = await resolveStreams(req.params.type, req.params.id, runtimeOpts);
      res.json({ streams });
    } catch (err) {
      res.json({ streams: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get('/stream/:type/:id.json', async (req, res) => {
    try {
      const streams = await resolveStreams(req.params.type, req.params.id, runtimeOpts);
      res.json({ streams });
    } catch (err) {
      res.json({ streams: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/debug/:type/:id', async (req, res) => {
    const started = Date.now();
    const fetchLog = [];
    const fetchImpl = async (url, init) => {
      fetchLog.push(String(url));
      return globalThis.fetch(url, init);
    };
    const trace = [];
    const streams = await resolveStreams(req.params.type, req.params.id, {
      ...runtimeOpts,
      fetchImpl,
      trace,
    });
    res.json({
      id: req.params.id,
      type: req.params.type,
      elapsedMs: Date.now() - started,
      fetches: fetchLog,
      trace,
      streams,
    });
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

main().catch((err) => {
  console.error('[addon] no se pudo arrancar:', err);
  process.exit(1);
});
