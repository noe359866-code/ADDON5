// Servidor del add-on de Stremio (solo recurso stream): un único servidor
// Express (manifest / configure / stream/... ) con la web pública en la raíz.
// Antes existía una segunda vía con el SDK oficial que nunca se instalaba
// (no está en package.json) y que, de activarse, servía otro comportamiento
// sin límite de peticiones, caché ni cabeceras de seguridad: eliminada.
//
// Capa de producción:
// - límite de peticiones por IP y categoría (token bucket) con Retry-After;
// - caché TTL + LRU de resultados con coalescción de peticiones iguales;
// - métricas en /api/metrics (opcional, con token) y /health mínimo;
// - cabeceras de seguridad, compresión gzip y acceso en JSON estructurado;
// - apagado ordenado y keep-alive afinado detrás del proxy de Beamup/Render.
import compression from 'compression';
import express from 'express';
import cluster from 'node:cluster';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { normalizeHaloMode } from './presentation.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import manifest from '../manifest.json' with { type: 'json' };
import { providerConfigHints, providerRetirements, resolveStreams, parseTarget, PRIMARY_PROVIDER_IDS, CONDITIONAL_PROVIDERS, DEFAULT_PROVIDER_IDS, PROVIDER_ALIASES } from './resolve.js';
import { fetchGuarded, fetchText, readBytesCapped, readTextCapped, USER_AGENT } from './http.js';
import { cleanUniquePlaylist, rewriteUniquePlaylist, uniqueProxyTarget, unwrapUniqueKey } from './uniquestream.js';
import { serveKaizokuHls } from './kaizoku-hls.js';
import { serveKimeraHls } from './kimera-hls.js';
import { createStreamCache, CacheShedError } from './cache.js';
import { categoryOf, createRateLimiter, isTrustedProxyAddress, rateLimitMiddleware } from './rate-limit.js';
import { createMetrics } from './metrics.js';
import { parseLanguageConfig, parseProvidersValue, parseUserConfigSegment, providerLanguageOf, providersForLanguage, PROVIDER_LANGUAGE_OPTIONS } from './languages.js';
import { configSecretIsEphemeral, configSecretOf, openConfigSegment, sealConfigToken } from './config-token.js';
import { bindHostOr, envInt, envIntOrUndefined, httpBaseOr, parseLogLevel, sanitizePathForLog } from './config.js';

const PORT = envInt(process.env.PORT, 7000, { min: 1, max: 65535 });
// Bind seguro en PaaS: un HOST loopback/hostname inalcanzable dejaría el
// proceso vivo pero inalcanzable tras el proxy (504 sostenido); ver config.js.
const HOST = bindHostOr(process.env.HOST, '0.0.0.0');
const GNULAHD_BASE = httpBaseOr(process.env.GNULAHD_BASE, 'https://ww3.gnulahd.nu');
const GNULAHD_TIMEOUT_MS = envInt(process.env.GNULAHD_TIMEOUT_MS, 8000, { min: 1, max: 60000 });
const FOURMOVIE_BASE = httpBaseOr(process.env.FOURMOVIE_BASE, 'https://4movie.in');
const FOURMOVIE_TIMEOUT_MS = envInt(process.env.FOURMOVIE_TIMEOUT_MS, 8000, { min: 1, max: 60000 });
const CINEMAOS_TIMEOUT_MS = envInt(process.env.CINEMAOS_TIMEOUT_MS, 15000, { min: 1, max: 60000 });
const CINEMAOS_READER_BASE = process.env.CINEMAOS_READER_BASE || '';
const JINA_API_KEY = process.env.JINA_API_KEY || '';
// Deadline global de /stream (ver resolve.js); sin variable manda el defecto.
const STREAM_DEADLINE_MS = envIntOrUndefined(process.env.STREAM_DEADLINE_MS, { min: 1, max: 120000 });
// Corte por proveedor (ver resolve.js): 0 lo desactiva, por eso se conserva
// el 0 explícito en vez del patrón `|| undefined` de arriba.
const STREAM_PROVIDER_MAX_MS = envIntOrUndefined(process.env.STREAM_PROVIDER_MAX_MS, { min: 0, max: 120000 });
const STREAM_PROVIDER_BUDGET_MS = envIntOrUndefined(process.env.STREAM_PROVIDER_BUDGET_MS, { min: 1, max: 30000 });
const STREAM_PRIMARY_CAP_MS = envIntOrUndefined(process.env.STREAM_PRIMARY_CAP_MS, { min: 1, max: 30000 });
// Circuit breakers de proveedores extra (ver resolve.js).
const PROVIDER_BREAKER_THRESHOLD = envIntOrUndefined(process.env.PROVIDER_BREAKER_THRESHOLD, { min: 1, max: 1000 });
const PROVIDER_BREAKER_COOLDOWN_MS = envIntOrUndefined(process.env.PROVIDER_BREAKER_COOLDOWN_MS, { min: 0, max: 600000 });
// Caché de streams: resoluciones simultáneas máximas y ventana SWR (ver cache.js).
const CACHE_MAX_CONCURRENT = envIntOrUndefined(process.env.CACHE_MAX_CONCURRENT, { min: 1, max: 10000 });
const CACHE_STALE_MS = envIntOrUndefined(process.env.CACHE_STALE_MS, { min: 0, max: 3600000 });
// Observabilidad: nivel de log de acceso (error|warn|info|off) y umbral de
// petición lenta que se avisa aunque el acceso normal esté silenciado.
const LOG_LEVEL = parseLogLevel(process.env.LOG_LEVEL);
const SLOW_REQUEST_MS = envInt(process.env.SLOW_REQUEST_MS, 5000, { min: 0, max: 600000 });
// Timeouts del socket HTTP y del apagado (ver main()); todos configurables
// por si el proxy del PaaS corta antes o acepta conexiones más largas.
const SERVER_KEEP_ALIVE_TIMEOUT_MS = envInt(process.env.SERVER_KEEP_ALIVE_TIMEOUT_MS, 65_000, { min: 1000, max: 300000 });
const SERVER_HEADERS_TIMEOUT_MS = envInt(process.env.SERVER_HEADERS_TIMEOUT_MS, 66_000, { min: 1000, max: 300000 });
const SERVER_REQUEST_TIMEOUT_MS = envInt(process.env.SERVER_REQUEST_TIMEOUT_MS, 120_000, { min: 1000, max: 600000 });
const SHUTDOWN_TIMEOUT_MS = envInt(process.env.SHUTDOWN_TIMEOUT_MS, 10_000, { min: 1000, max: 60000 });
const SERVER_MAX_CONNECTIONS = envIntOrUndefined(process.env.SERVER_MAX_CONNECTIONS, { min: 1, max: 100000 });
const CONFIGURE_URL = process.env.CONFIGURE_URL || '';
// Idiomas de audio (ver src/languages.js): STREAM_LANGUAGES ordena primero
// los preferidos («es,en», «latino,english,hindi,tamil»…); con
// STREAM_ONLY_LANGUAGES se descartan los de idioma conocido ajeno.
const STREAM_LANGUAGES = parseLanguageConfig(process.env.STREAM_LANGUAGES || '');
const STREAM_ONLY_LANGUAGES = parseLanguageConfig(process.env.STREAM_ONLY_LANGUAGES || '');
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '';
const SVSTREAM_TIMEOUT_MS = envInt(process.env.SVSTREAM_TIMEOUT_MS, 7000, { min: 1, max: 60000 });
const CYNEVA_TIMEOUT_MS = envInt(process.env.CYNEVA_TIMEOUT_MS, 9000, { min: 1, max: 60000 });
const UNIQUE_STREAM_TIMEOUT_MS = envInt(process.env.UNIQUE_STREAM_TIMEOUT_MS, 8000, { min: 1, max: 60000 });
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const HLS_VENDOR_FILE = fileURLToPath(new URL('../node_modules/hls.js/dist/hls.min.js', import.meta.url));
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
// `cinemaos` no va en la lista por defecto: su extractor (reproductor +
// lector renderizado, 15 s de presupuesto) no cabe en el corte por proveedor
// (8,5 s por defecto), y un proveedor cortado marca la respuesta como parcial
// y le baja el TTL de caché a 60 s para TODOS los títulos. Quien lo quiera
// activa `providers=cinemaos` (y un STREAM_PROVIDER_MAX_MS holgado).
const DEFAULT_PROVIDERS = (process.env.STREAM_PROVIDERS ?? DEFAULT_PROVIDER_IDS.join(','))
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
  providerMaxMs: STREAM_PROVIDER_MAX_MS,
  providerBudgetMs: STREAM_PROVIDER_BUDGET_MS,
  primaryCapMs: STREAM_PRIMARY_CAP_MS,
  breakerThreshold: PROVIDER_BREAKER_THRESHOLD,
  breakerCooldownMs: PROVIDER_BREAKER_COOLDOWN_MS,
  publicBase: PUBLIC_BASE_URL,
  // Etiquetas bonitas (nombre + calidad + peso con halo). El servidor las
  // trae puestas: STREAM_HALO=compact|off las apaga o las deja sobrias, y la
  // configuración de cada usuario (manifest `halo`) manda sobre esta base.
  halo: normalizeHaloMode(process.env.STREAM_HALO) || 'full',
};

// Enlace de soporte (Discord de la comunidad) como PRIMER resultado de /stream
// cuando hay streams que entregar: en Stremio aparece como una fila más de la
// lista, así que solo se añade si el resolver encontró algo (una lista vacía
// sigue siendo «sin streams»). Se apaga con DISCORD_PROMO=0 o la opción
// discordPromo:false de createApp; la invitación se cambia con
// DISCORD_INVITE_URL/discordInviteUrl.
const DEFAULT_DISCORD_INVITE = 'https://discord.gg/4kaAgKnCku';
const DISCORD_PROMO_OFF = new Set(['0', 'false', 'off', 'no']);

export function discordPromoStream(options = {}) {
  // Apagado solo si se pide explícitamente (opción u variable de entorno);
  // ausente = encendido.
  const explicit = [options.discordPromo, process.env.DISCORD_PROMO]
    .filter((value) => value !== undefined && value !== null && value !== '');
  const disabled = explicit.some((value) => value === false || DISCORD_PROMO_OFF.has(String(value).trim().toLowerCase()));
  if (disabled) return null;
  const raw = String(options.discordInviteUrl || process.env.DISCORD_INVITE_URL || DEFAULT_DISCORD_INVITE).trim();
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  return {
    name: 'Soporte',
    title: `Únete a nuestro grupo de Discord\n${url.hostname}${url.pathname}`,
    externalUrl: url.href,
  };
}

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

// X-Request-Id entrante solo si es un identificador simple y corto: el del
// cliente/proxy se respeta para correlacionar trazas de punta a punta, pero
// jamás se refleja en logs una cadena arbitraria del cliente.
function safeRequestId(value) {
  const text = String(value || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(text) ? text : '';
}

function tokenMatches(expected, provided) {
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(provided));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

// --- Interfaz web -------------------------------------------------------------

function mountWeb(app, { configSecret = '' } = {}) {
  // Reproductor HLS de la web: se sirve desde node_modules para no versionar
  // 612K de código de terceros en public/. Si falta (instalación parcial),
  // la web lo detecta (sin window.Hls) y cae a HLS nativo o al enlace directo.
  app.get('/vendor/hls.min.js', (_req, res) => {
    if (!existsSync(HLS_VENDOR_FILE)) return res.status(404).end();
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.sendFile(HLS_VENDOR_FILE);
  });
  app.use(express.static(PUBLIC_DIR, {
    index: false,
    maxAge: '1h',
    setHeaders: (res, path) => {
      // Imágenes/fuentes cambian raramente: un día de caché en el navegador
      // ahorra peticiones al origen sin atrapar despliegues (sin immutable;
      // el ETag sigue permitiendo revalidar al vencer).
      if (path.includes('/assets/')) res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  }));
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
  // Enlace personal: la web pide aquí el segmento cifrado de su configuración
  // (idiomas, idioma de proveedores, halo…). El token es opaco y lo abre solo
  // el servidor; la lista de proveedores de cada idioma vive aquí y nunca viaja
  // en claro en la URL.
  app.post('/api/config-token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let token;
    try {
      token = sealConfigToken(req.body?.config ?? {}, configSecret);
    } catch {
      return res.status(400).json({ error: 'invalid config' });
    }
    return res.json({ token });
  });
  // Mapa idioma → proveedores que activa cada idioma (solo lectura): la web lo
  // usa para decir qué fuentes entran con el idioma elegido. La lista vive en
  // el servidor: no viaja en el enlace personal ni en el manifiesto.
  app.get('/api/provider-languages', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    const languages = Object.fromEntries(PROVIDER_LANGUAGE_OPTIONS
      .filter((code) => code !== 'auto')
      .map((code) => [code, providersForLanguage(code)]));
    return res.json({ languages });
  });
  // Abrir un token del enlace personal (la web lo necesita al cargar
  // /{token}/configure para rellenar el formulario). Mismo nivel de confianza
  // que la propia URL: quien tiene el token ya lo puede usar.
  app.post('/api/config-open', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const config = openConfigSegment(req.body?.token, configSecret);
    if (!config) return res.status(404).json({ error: 'unknown config' });
    return res.json({ config });
  });
  app.get('/configure', (req, res, next) => {
    if (CONFIGURE_URL) return res.redirect(302, CONFIGURE_URL);
    if ((req.get('accept') || '').toLowerCase().includes('text/html')) return res.sendFile(WEB_PAGE);
    return next();
  });
  // Página de configuración personalizada (Stremio): la misma web detecta
  // el segmento {config} de la URL y abre el diálogo de instalación con los
  // idiomas de ese usuario ya elegidos.
  app.get('/:config/configure', (req, res) => {
    if (CONFIGURE_URL) return res.redirect(302, CONFIGURE_URL);
    return res.sendFile(WEB_PAGE);
  });
}

// Etiqueta DNS interna de una app de Beamup: `<hash12>-<proyecto>` (sha256
// del usuario truncado + nombre del proyecto, ver scripts/beamup-deploy.js).
// A la app le llega esa etiqueta como Host, sin dominio; el dominio público
// bajo el que Beamup la sirve es siempre baby-beamup.club.
const BEAMUP_APP_LABEL = /^[a-f0-9]{12}-[a-z0-9][a-z0-9-]*$/i;

export function requestOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL.replace(/\/+$/, '');
  // X-Forwarded-Host/Proto solo se honran si el socket viene de un proxy de
  // confianza (bucle interior o red privada, como el nginx de Beamup): en
  // conexión directa esas cabeceras las dicta el cliente, y aceptarlas
  // permitiría envenenar el manifiesto (logo/fondo de otro dominio) y las
  // URL del proxy de UniqueStream con un Host falso. Sin proxy de
  // confianza manda la cabecera Host de la propia conexión.
  const socketIp = String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '').toLowerCase();
  const viaTrustedProxy = socketIp ? isTrustedProxyAddress(socketIp) : false;
  // Candidatos a host público, en orden: proxies delante suelen mandar el
  // dominio real en X-Forwarded-Host y dejar Host como nombre interno de la
  // app (sin puntos), que produce URLs rotas. Se prefiere siempre el que
  // parezca un dominio (contiene punto).
  const candidates = [
    ...(viaTrustedProxy ? [req.get('x-forwarded-host'), req.get('x-original-host')] : []),
    req.get('host'),
  ].flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  const host = candidates.find((value) => value.includes('.')) || candidates[0] || '';
  const forwardedProto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  // Sin proxy de confianza manda el HOST de la conexión (nunca
  // X-Forwarded-Host), pero el esquema sí puede subir a https cuando el
  // proxy real terminó TLS y lo avisa con X-Forwarded-Proto: subir el
  // esquema no cambia la identidad del host, y sin ello un proxy externo
  // (socket de IP pública, p. ej. el borde de Beamup) publicaba logos
  // http:// inservibles y rompía la verificación del despliegue.
  const protoRaw = viaTrustedProxy
    ? (forwardedProto || req.protocol || 'http')
    : (forwardedProto === 'https' ? 'https' : (req.protocol || 'http'));
  const proto = String(protoRaw).split(',')[0].trim().toLowerCase();
  if (!host || !/^https?$/.test(proto)) return '';
  try {
    const url = new URL(`${proto}://${host}`);
    if (url.username || url.password) return '';
    // Sin variables: en Beamup la app solo recibe su etiqueta interna
    // (`<hash12>-<proyecto>`); el dominio público se reconstruye aquí
    // (logo, fondo, sitemap y enlaces) sin fijar PUBLIC_BASE_URL.
    if (!url.hostname.includes('.') && BEAMUP_APP_LABEL.test(url.hostname)) {
      return `https://${url.hostname.toLowerCase()}.baby-beamup.club`;
    }
    return url.origin;
  } catch { return ''; }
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
    const response = await fetchGuarded(target.href, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', signal: controller.signal, headers }, { fetchImpl: opts.fetchImpl || globalThis.fetch });
    if (!response || !response.ok && !(response.status >= 200 && response.status < 300)) return res.status(response?.status || 502).end();
    const type = response.headers?.get?.('content-type') || '';
    if (target.pathname.endsWith('/key.bin')) {
      if (req.method === 'HEAD') return res.status(response.status).end();
      const raw = await readBytesCapped(response, 65536);
      if (!raw) return res.status(502).end();
      const key = unwrapUniqueKey(raw, mediaId);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', key.length);
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.status(response.status).end(key);
    }
    if (/\.m3u8?$/i.test(target.pathname)) {
      if (req.method === 'HEAD') return res.status(response.status).end();
      const body = await readTextCapped(response);
      if (body === null) return res.status(502).end();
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
  const cacheOptions = {
    ...(CACHE_MAX_CONCURRENT ? { maxConcurrent: CACHE_MAX_CONCURRENT } : {}),
    ...(CACHE_STALE_MS ? { staleMs: CACHE_STALE_MS } : {}),
    ...(options.cache || {}),
  };
  const streamCache = options.cache === false ? null : createStreamCache(cacheOptions);
  const metricsToken = String(options.metricsToken ?? process.env.METRICS_TOKEN ?? '').trim();
  // /debug expone fetches y trace del pipeline (endpoints internos de cada
  // proveedor): queda desactivado salvo DEBUG_TOKEN, igual que /api/metrics.
  const debugToken = String(options.debugToken ?? process.env.DEBUG_TOKEN ?? '').trim();
  // El proxy HLS firma sus destinos con un secreto compartido. En clúster se
  // reutiliza DEBUG_TOKEN (el primario ya lo propaga a todos los workers);
  // HLS_PROXY_SECRET permite separarlo si el operador lo desea.
  const hlsProxySecret = String(options.hlsProxySecret || process.env.HLS_PROXY_SECRET || debugToken || '').trim();
  // Secreto de los enlaces personales (segmento {config} cifrado, ver
  // config-token.js). En producción conviene CONFIG_SECRET; sin él se reutiliza
  // el secreto del proxy HLS y, en último caso, uno efímero del proceso.
  const configSecret = configSecretOf(options);
  const promoStream = discordPromoStream(options);
  // Drenaje para despliegues: main() lo activa al recibir SIGTERM/SIGINT y
  // /ready empieza a responder 503 mientras las respuestas en vuelo
  // terminan (el balanceador deja de mandar tráfico nuevo a este proceso).
  let draining = false;

  app.disable('x-powered-by');
  // La API no recibe cuerpos con significado (todo son GET): el límite es
  // solo un cortafuegos anti-basura, no un presupuesto funcional.
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // Acceso en JSON estructurado + contadores. Se silencian estáticos, media y
  // el health para no inundar los logs con segmentos HLS. Sin IP del cliente:
  // el log basta con ruta/estado/duración y no guarda quién vio qué.
  app.use((req, res, next) => {
    const startedAt = Date.now();
    // ID por petición: el mismo valor va en la cabecera de respuesta y en la
    // línea de log, para correlacionar una queja de usuario con su traza.
    const requestId = safeRequestId(req.get('x-request-id')) || randomUUID();
    req.id = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      metrics.countResponse(res.statusCode);
      const ms = Date.now() - startedAt;
      const safePath = sanitizePathForLog(req.path);
      // Petición lenta: aviso propio (aunque el acceso normal no se loguee),
      // sin el ruido de los segmentos de media.
      if (SLOW_REQUEST_MS > 0 && ms >= SLOW_REQUEST_MS && LOG_LEVEL !== 'off' && LOG_LEVEL !== 'error'
        && !safePath.startsWith('/media/')) {
        console.warn(JSON.stringify({
          t: new Date().toISOString(), msg: 'slow http', id: requestId,
          method: req.method, path: safePath, status: res.statusCode, ms,
        }));
      }
      if (process.env.ACCESS_LOG === '0' || LOG_LEVEL === 'error' || LOG_LEVEL === 'off') return;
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
        id: requestId,
        method: req.method,
        // Saneada: sin query, sin el segmento {config} (claves del usuario)
        // y acotada a 300 caracteres (ver sanitizePathForLog en config.js).
        path: safePath,
        status: res.statusCode,
        ms,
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

  mountWeb(app, { configSecret });

  // El manifiesto se sirve con logo/fondo propios y absolutos según el host
  // que lo pida: el manifiesto estático no conoce su dominio de despliegue.
  const manifestHandler = (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
    const origin = requestOrigin(req);
    const served = { ...manifest };
    // Como el SDK oficial: con configuración de usuario válida en la URL
    // (token cifrado del enlace personal o segmento JSON clásico), el
    // manifiesto servido ya no anuncia el botón de configurar.
    if (openConfigSegment(req.params.config, configSecret)) {
      served.behaviorHints = { ...(manifest.behaviorHints || {}) };
      delete served.behaviorHints.configurable;
      delete served.behaviorHints.configurationRequired;
    }
    res.json(origin
      ? { ...served, logo: `${origin}/assets/logo.png`, background: `${origin}/assets/hero.jpg` }
      : { ...served, logo: '/assets/logo.png', background: '/assets/hero.jpg' });
  };
  app.get('/manifest.json', manifestHandler);
  app.get('/:config/manifest.json', manifestHandler);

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
    // Red de seguridad: la ruta .json ya entrega el id sin sufijo, pero si
    // algún cliente/proxy lo deja pegado («tt0137523.json») ningún parser lo
    // acepta y la lista sale vacía sin tocar la red. Se quita antes de todo.
    const id = String(req.params.id || '').replace(/\.json$/i, '');
    if (type.length + id.length > MAX_ID_LENGTH) {
      metrics.countStream(true);
      res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120');
      return res.json({ streams: [] });
    }
    const publicBase = requestOrigin(req) || runtimeOpts.publicBase;
    // Override por petición (panel web): ?lang=es,en ordena primero esos
    // idiomas; ?only_lang=es descarta los de idioma conocido ajeno. Sin
    // override manda la configuración del servidor (STREAM_LANGUAGES).
    const queryLanguages = parseLanguageConfig(req.query?.lang || '');
    const queryOnlyLanguages = parseLanguageConfig(req.query?.only_lang || '');
    // Configuración personal del usuario (segmento {config} de SU URL de
    // instalación): manda sobre las variables del servidor; el override
    // ?lang= de la web sigue mandando sobre ambas.
    const userConfig = openConfigSegment(req.params.config, configSecret);
    try {
      const opts = {
        ...runtimeOpts, publicBase, providers: providerList, metrics, hlsProxySecret,
        ...(typeof options.fetchImpl === 'function' ? { fetchImpl: options.fetchImpl } : {}),
      };
      if (userConfig && Object.hasOwn(userConfig, 'languages')) opts.languages = userConfig.languages;
      if (userConfig && Object.hasOwn(userConfig, 'onlyLanguages')) opts.onlyLanguages = userConfig.onlyLanguages;
      // Presentación: la config del usuario (manifest) manda sobre el defecto
      // del servidor y sobre ?halo= de la web.
      const queryHalo = normalizeHaloMode(req.query?.halo || '');
      if (userConfig && userConfig.halo) opts.halo = userConfig.halo;
      // Cupo de rescate por proveedor bloqueado (manifest/`config` del usuario).
      if (userConfig && Number.isFinite(userConfig.blocked)) opts.blockedPerProvider = userConfig.blocked;
      if (queryHalo) opts.halo = queryHalo;
      // Selector de proveedores: la config del usuario manda sobre el
      // servidor; ?providers= de la web manda sobre ambas. La selección se
      // valida contra el universo (extras activos, condicionales opt-in y
      // primarios) y es estricta: también descarta el primario si no se pidió. Sin
      // selección válida manda la lista del servidor (extras + primario).
      const queryProviders = parseProvidersValue(req.query?.providers || '');
      // Idioma de proveedores del enlace personal: activa el conjunto de
      // proveedores de ese idioma (la lista vive en languages.js y no viaja en
      // la URL). Los enlaces antiguos con `providers` explícitos siguen mandando.
      const queryProviderLanguage = providerLanguageOf(req.query?.provider_language || '');
      const configProviderLanguage = providerLanguageOf(userConfig?.providerLanguage || '');
      const wantedRaw = queryProviders.length ? queryProviders
        : queryProviderLanguage ? providersForLanguage(queryProviderLanguage)
          : (userConfig && Object.hasOwn(userConfig, 'providers') && userConfig.providers.length
            ? userConfig.providers
            : providersForLanguage(configProviderLanguage));
      // Nombres legados de configuraciones guardadas (cuevana3k → cuevana).
      const wantedProviders = Array.isArray(wantedRaw)
        ? wantedRaw.map((name) => PROVIDER_ALIASES[name] || name)
        : wantedRaw;
      if (Array.isArray(wantedProviders) && wantedProviders.length) {
        const availableProviders = [...providerList, ...CONDITIONAL_PROVIDERS.filter((name) => !providerList.includes(name))];
        const universe = [...availableProviders, ...PRIMARY_PROVIDER_IDS];
        const validWanted = wantedProviders.filter((name) => universe.includes(name));
        const invalidWanted = wantedProviders.filter((name) => !universe.includes(name));
        if (validWanted.length) {
          opts.providers = availableProviders.filter((name) => validWanted.includes(name));
          opts.strictProviders = validWanted;
          // Las URLs antiguas pueden mezclar extras válidos con proveedores
          // retirados. No dejemos que esa configuración rota omita el primario
          // compatible con el ID: lo restauramos sin reactivar los nombres
          // retirados ni cambiar las selecciones limpias y estrictas.
          if (invalidWanted.length) {
            let primarySite = '';
            try { primarySite = parseTarget(type, id).site || ''; } catch { /* ID no reconocible */ }
            if (PRIMARY_PROVIDER_IDS.includes(primarySite) && !opts.strictProviders.includes(primarySite)) {
              opts.strictProviders.push(primarySite);
            }
          }
        }
      }
      if (queryLanguages.length) opts.languages = queryLanguages;
      if (queryOnlyLanguages.length) opts.onlyLanguages = queryOnlyLanguages;
      // Polaco a la carta: `?lang=pl` o la config del usuario con `pl` activa
      // los catálogos polacos opt-in (si el usuario no eligió proveedores).
      if (!(Array.isArray(opts.strictProviders) && opts.strictProviders.length)) {
        const polish = polishCatalogsFor(opts.languages || []);
        if (polish.length) {
          const base = Array.isArray(opts.providers) ? opts.providers : providerList;
          opts.providers = [...new Set([...base, ...polish])];
          if (Array.isArray(opts.trace)) opts.trace.push(`idioma: polaco pedido, se activan ${polish.join(', ')}`);
        }
      }
      const key = `${type}|${id}|${publicBase}|${String(req.params.config || '')}|${queryLanguages.join(',')}|${queryOnlyLanguages.join(',')}|h:${opts.halo || ''}|b:${opts.blockedPerProvider ?? ''}|p:${(opts.providers || []).join(',')}|strict:${(opts.strictProviders || []).join(',')}`;
      const resolveStartedAt = Date.now();
      const resolved = streamCache
        ? await streamCache.wrap(key, () => resolve(type, id, opts))
        : await resolve(type, id, opts);
      metrics.countResolveDuration?.(Date.now() - resolveStartedAt);
      const streams = Array.isArray(resolved) ? resolved : [];
      metrics.countStream(!streams.length);
      // Corto para el cliente, un poco mayor para el borde: el resultado ya
      // viene cacheado15 min en memoria, el borde no debe multiplicarlo.
      res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120');
      // El enlace de soporte (Discord) encabeza la lista cuando hay streams
      // (fuera de la caché: se antepone aquí, en cada respuesta). Sin streams
      // no se rellena: en Stremio una lista con solo el enlace sería una fila
      // que no reproduce nada y el título parecería tener fuente.
      const withPromo = promoStream && streams.length && !streams.some((stream) => stream?.externalUrl === promoStream.externalUrl)
        ? [promoStream, ...streams]
        : streams;
      return res.json({ streams: withPromo });
    } catch (err) {
      if (err instanceof CacheShedError) {
        // Saturación: se responde vacío y sin cachear antes que encolar más
        // trabajo contra los proveedores; Stremio reintenta al siguiente
        // título y la ráfaga no tumba el proceso.
        metrics.countShed();
        metrics.countStream(true);
        console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'stream shed', id: req.id || '', path: sanitizePathForLog(req.path || '') }));
      } else {
        metrics.countResolveError();
        // Igual que en el SDK: el mensaje de error no sale al cliente (puede
        // contener URLs internas); queda solo en el log del servidor.
        console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'stream resolve error', id: req.id || '', error: String(err && err.message ? err.message : err) }));
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ streams: [] });
    }
  };

  // La ruta .json DEBE registrarse primero. Con el orden inverso Express
  // casa /:id antes y captura «4movie:550.json» entero: el id no lo acepta
  // ningún proveedor y /stream respondía siempre {"streams":[]} — es la URL
  // que usan la web (public/app.js) y Stremio, así que nada resolvía.
  app.get('/stream/:type/:id.json', handleStream);
  app.get('/stream/:type/:id', handleStream);
  app.get('/:config/stream/:type/:id.json', handleStream);
  app.get('/:config/stream/:type/:id', handleStream);

  // Solo { ok }: versión y uptime delataban despliegues/reinicios a
  // cualquier visitante (la versión ya va en el manifiesto público).
  app.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // Readiness para balanceadores/probes: 200 mientras el proceso acepta
  // tráfico; 503 durante el drenaje del apagado (SIGTERM) para que dejen de
  // llegar peticiones nuevas mientras terminan las que están en vuelo.
  app.get('/ready', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (draining) return res.status(503).json({ ok: false });
    return res.json({ ok: true });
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
      providersOut: providerRetirements(),
    }));
  });

  app.get('/media/uniquestream/:id', (req, res) => serveUniqueHls(req, res, runtimeOpts));
  const serveKaizoku = (req, res) => serveKaizokuHls(req, res, {
    ...runtimeOpts,
    publicBase: requestOrigin(req) || runtimeOpts.publicBase,
    hlsProxySecret,
    fetchImpl: typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch,
  });
  app.get('/media/kaizoku/:token/*', serveKaizoku);
  app.get('/media/kaizoku/:token', serveKaizoku);
  const serveKimera = (req, res) => serveKimeraHls(req, res, {
    ...runtimeOpts,
    publicBase: requestOrigin(req) || runtimeOpts.publicBase,
    hlsProxySecret,
    fetchImpl: typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch,
  });
  app.get('/media/kimera/:token/*', serveKimera);
  app.get('/media/kimera/:token', serveKimera);

  app.get('/debug/:type/:id', async (req, res) => {
    // Sin DEBUG_TOKEN la ruta no existe (404, como /api/metrics sin token):
    // antes cualquier visitante podía listar cada endpoint interno que el
    // pipeline consulta, con estados y rutas, y raspar streams sin pasar por
    // la caché. Con token, mismo acceso Bearer o ?token= que las métricas.
    if (!debugToken) return res.status(404).json({ error: 'not found' });
    const providedDebug = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '') || String(req.query.token || '');
    if (!tokenMatches(debugToken, providedDebug)) return res.status(401).json({ error: 'unauthorized' });
    // Igual que en /stream: un «.json» pegado al id no es un slug válido y
    // mandaba la consulta a GnulaHD sin sentido («tt0137523.json»).
    const debugId = String(req.params.id || '').replace(/\.json$/i, '');
    const started = Date.now();
    const fetchLog = [];
    const baseFetch = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
    const fetchImpl = async (url, init) => {
      fetchLog.push(String(url));
      return baseFetch(url, init);
    };
    const trace = [];
    try {
      // Sin caché: /debug existe para ver el pipeline real en cada consulta.
      const streams = await resolve(req.params.type, debugId, {
        ...runtimeOpts,
        publicBase: requestOrigin(req) || runtimeOpts.publicBase,
        providers: providerList,
        hlsProxySecret,
        fetchImpl,
        trace,
        metrics,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ id: debugId, type: req.params.type, elapsedMs: Date.now() - started, fetches: fetchLog, trace, streams });
    } catch (err) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(500).json({ id: debugId, type: req.params.type, elapsedMs: Date.now() - started, fetches: fetchLog, trace, streams: [], error: String(err?.message || err) });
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

  // Errores que llegan antes del handler (p. ej. un «%» malformado en un
  // parámetro, que Express convierte en URIError al decodificarlo, o un JSON
  // inválido en el cuerpo): sin esto responde el handler por defecto con
  // HTML y la pila/rutas del servidor. Aquí: JSON limpio y detalle solo al log.
  app.use((err, req, res, _next) => {
    const rawStatus = Number.isInteger(err?.status) ? err.status : err?.statusCode;
    const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'unhandled error', id: req?.id || '', status, error: String(err?.message || err) }));
    if (res.headersSent) return;
    res.setHeader('Cache-Control', 'no-store');
    const message = status === 400 ? 'bad request' : status === 404 ? 'not found' : status < 500 ? 'error' : 'internal error';
    return res.status(status).json({ error: message });
  });

  app.locals.markDraining = () => { draining = true; };
  app.locals.isDraining = () => draining;
  app.locals.limiter = limiter;
  app.locals.streamCache = streamCache;
  app.locals.metrics = metrics;

  return app;
}

function normalizeBanner() {
  const banner = String(process.env.BANNER_URL || '').trim();
  return banner || manifest.background || manifest.logo;
}

// Beamup no tiene panel de variables de entorno: si no hay DEBUG_TOKEN
// fijo (Render, local o `dokku config:set`), se genera uno efímero por
// arranque y se imprime una sola vez en el log del servidor. Así el
// operator puede diagnosticar /debug en Beamup copiando el token del log
// (`dokku logs <app>` o el panel), sin configurar nada; rota en cada
// reinicio/despliegue. Con DEBUG_TOKEN definido no se imprime nada. El
// log con ese token no se debe compartir: quien lo tenga puede usar
// /debug hasta el próximo arranque. En modo clúster lo genera el primario
// (una sola impresión) y lo pasa a los workers por env: si cada worker
// generara el suyo, /debug fallaría de forma intermitente al caer en
// workers alternos.
function ensureDebugToken() {
  const fromEnv = String(process.env.DEBUG_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  const token = randomBytes(24).toString('hex');
  console.log(`[addon] token temporal de /debug (vale solo hasta el próximo reinicio): ${token}`);
  return token;
}

// Nº de workers del clúster: WEB_CONCURRENCY (patrón habitual de PaaS). Sin
// la variable se sirve con un solo proceso: en un contenedor pequeño el
// nº de CPUs del host no dice nada del presupuesto real, y lanzar decenas
// de workers contra 256 MB sería peor que no lanzar ninguno.
// Catálogos que solo existen en polaco (Blogspot, bajeczki24, Archive.org de
// dominio público). Están en CONDITIONAL_PROVIDERS (opt-in) porque su coste es
// una petición por título y no aportan nada a quien no ve cine polaco. Pero un
// usuario que pide POLACO no debería tener que adivinar que hay que marcarlos a
// mano: si su configuración de idiomas pide `pl` y no eligió proveedores, se
// suman solos. `STREAM_POLISH_ON_DEMAND=0` lo desactiva.
export const POLISH_CATALOGS = ['vestroiakr', 'bajeczki24', 'archiveorg', 'cdapl'];

export function polishCatalogsFor(languages = [], env = process.env) {
  const off = /^(?:0|false|no)$/i.test(String(env.STREAM_POLISH_ON_DEMAND ?? ''));
  if (off) return [];
  return parseLanguageConfig(languages).includes('pl') ? [...POLISH_CATALOGS] : [];
}

export function webConcurrency(env = process.env) {
  const n = Number(env.WEB_CONCURRENCY);
  return Number.isFinite(n) && n > 1 ? Math.min(Math.floor(n), 16) : 1;
}

async function main() {
  const debugToken = ensureDebugToken();
  if (configSecretIsEphemeral()) {
    // Sin CONFIG_SECRET (ni HLS_PROXY_SECRET) la clave es efímera: los enlaces
    // personales cifrados dejan de abrir al reiniciar. Se avisa una vez.
    console.warn('[addon] CONFIG_SECRET no definido: los enlaces personales cifrados caducan al reiniciar el proceso');
  }
  const app = createApp({ debugToken });
  const server = app.listen(PORT, HOST, () => {
    console.log(`[addon] sirviendo en http://${HOST}:${PORT}`);
  });
  const configHints = providerConfigHints();
  console.log(JSON.stringify({
    t: new Date().toISOString(), msg: 'startup', port: PORT, host: HOST,
    node: process.version, env: process.env.NODE_ENV || 'development',
    providers: DEFAULT_PROVIDERS.length, logLevel: LOG_LEVEL,
    // Proveedores que devolverán [] hasta que se configure su variable: así
    // un «ese proveedor no da streams» tiene explicación en el propio log.
    ...(configHints.length ? { configHints } : {}),
  }));
  for (const hint of configHints) {
    // Aviso, no instrucción: el add-on sirve streams igual sin esta variable.
    console.log(`[addon] ${hint.provider}: sin ${hint.env} ese sitio no aporta (${hint.note}); ${hint.how}`);
  }
  // Detrás del proxy de Beamup/Render el keep-alive corto corta conexiones
  // vivas:65 s mantiene por encima del timeout por defecto de nginx (60 s).
  server.keepAliveTimeout = SERVER_KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
  // Cortafuegos anti-goteo: una petición completa no puede tardar más de
  // 2 min (de sobra sobre el cap del primario,30 s, y el proxy de media,
  //15 s); detrás de nginx manda su propio timeout, aquí se es estricto en
  // conexiones directas.
  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
  if (SERVER_MAX_CONNECTIONS) server.maxConnections = SERVER_MAX_CONNECTIONS;

  // normalizeBanner puede devolver la ruta relativa del manifiesto
  // («/assets/hero.jpg»): fetch exige URL absoluta y solo haría ruido.
  const bannerUrl = normalizeBanner();
  if (/^https?:\/\//i.test(bannerUrl)) {
    const banner = await fetchText(bannerUrl, { timeoutMs: 4000 }).catch(() => null);
    if (banner) console.log(`[addon] banner listo (${banner.status})`);
  }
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
    app.locals.markDraining?.();
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    const force = setTimeout(() => {
      server.closeAllConnections?.();
      process.exit(0);
    }, SHUTDOWN_TIMEOUT_MS);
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

// Modo clúster (WEB_CONCURRENCY>1): el primario reparte el socket entre
// workers y los repone si mueren, con tope de reinicios por ventana para no
// fundir el contenedor en un bucle si el fallo es del código. Cada worker
// tiene su propia caché/límites/métricas (un proceso = una memoria); el
// token de /debug se comparte (ver ensureDebugToken).
function runPrimary(count) {
  const debugToken = ensureDebugToken();
  console.log(`[addon] modo clúster: ${count} workers (WEB_CONCURRENCY)`);
  const restartTimes = [];
  let shuttingDown = false;

  function forkWorker() {
    const worker = cluster.fork({ ...process.env, DEBUG_TOKEN: debugToken });
    worker.on('exit', (code, signal) => {
      console.log(JSON.stringify({
        t: new Date().toISOString(),
        msg: 'worker exit',
        pid: worker.process.pid,
        code,
        signal,
      }));
      if (shuttingDown) return;
      const now = Date.now();
      while (restartTimes.length && now - restartTimes[0] > 60_000) restartTimes.shift();
      if (restartTimes.length >= 5) {
        console.error(JSON.stringify({ t: new Date().toISOString(), msg: 'worker restart budget exhausted' }));
        if (!Object.keys(cluster.workers || {}).length) process.exit(1);
        return;
      }
      restartTimes.push(now);
      setTimeout(forkWorker, 250);
    });
    return worker;
  }

  for (let i = 0; i < count; i += 1) forkWorker();

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ t: new Date().toISOString(), msg: 'shutdown', signal, cluster: true }));
    for (const worker of Object.values(cluster.workers || {})) worker.kill(signal);
    const force = setTimeout(() => process.exit(0), 12_000);
    force.unref();
    const check = setInterval(() => {
      if (!Object.keys(cluster.workers || {}).length) {
        clearInterval(check);
        process.exit(0);
      }
    }, 200);
    check.unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const workers = webConcurrency();
  if (workers > 1 && cluster.isPrimary && !process.env.NODE_TEST_CONTEXT) {
    runPrimary(workers);
  } else {
    main().catch((err) => {
      console.error('[addon] no se pudo arrancar:', err);
      process.exit(1);
    });
  }
}
