// Límite de peticiones por IP con token bucket: memoria constante por cliente
// y reposición continua (sin ráfagas al cerrar la ventana).
//
// - `/stream` y `/debug` son caros (lanzan el pipeline contra proveedores),
//   pero los clientes reconsultan en cada título/episodio y algunos (Nuvio)
//   precargan y reintentan en ráfaga: presupuesto muy holgado (600/min) que
//   sigue acotando el abuso sin que un cliente normal lo toque. El coste
//   real lo acotan la caché, el deadline y los circuit breakers.
// - `/media/...` son segmentos HLS en tránsito: presupuesto generoso para no
//   cortar una reproducción en marcha.
// - El resto (web, manifiesto) usa un presupuesto amplio.
//
// La IP se toma del socket salvo que venga de un proxy de confianza (bucle
// interior o red privada, como el nginx de Beamup/Render); en ese caso se usa
// la primera X-Forwarded-For. Las IPv6 se agrupan por /64 para que un mismo
// cliente no multiplique sus cuotas.

const DEFAULTS = { stream: 600, web: 300, debug: 60, media: 600 };
const MAX_BUCKETS = 50_000;
const STALE_MS = 120_000;

function envInt(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// Expande una IPv6 (comprimida con «::» y/o con IPv4 final incrustada) a
// sus 8 hextetos numéricos; null si no es válida.
function expandIpv6(ip) {
  let text = String(ip).split('%')[0].toLowerCase();
  if (text.includes('.')) {
    const cut = text.lastIndexOf(':');
    const v4 = text.slice(cut + 1).split('.').map(Number);
    if (cut < 0 || v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${text.slice(0, cut + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const zeros = 8 - head.length - tail.length;
  const groups = [...head, ...Array(zeros).fill('0'), ...tail].map((part) => parseInt(part, 16));
  return groups.length === 8 && groups.every((n) => Number.isFinite(n) && n >= 0 && n <= 0xffff) ? groups : null;
}

function groupIp(ip) {
  if (!ip.includes(':')) return ip;
  const groups = expandIpv6(ip);
  // /64 de verdad: los CUATRO primeros hextetos (antes se cortaba en tres,
  // un /48, y las direcciones comprimidas con «::» se agrupaban mal).
  if (!groups) return ip;
  return `${groups.slice(0, 4).map((n) => n.toString(16)).join(':')}::/64`;
}

export function isTrustedProxyAddress(raw) {
  return raw === '127.0.0.1' || raw === '::1'
    || /^10\./.test(raw) || /^192\.168\./.test(raw)
    || /^172\.(?:1[6-9]|2\d|3[01])\./.test(raw)
    || /^f[cd]/.test(raw);
}

function isPrivateOrLocal(ip) {
  return isTrustedProxyAddress(ip)
    || /^169\.254\./.test(ip)
    || /^fe80:/i.test(ip)
    || ip === '::1'
    || ip === '::';
}

export function clientIp(req) {
  const raw = String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '').toLowerCase() || 'unknown';
  if (isTrustedProxyAddress(raw)) {
    const chain = String(req.get('x-forwarded-for') || '')
      .split(',')
      .map((part) => part.trim().replace(/^::ffff:/i, '').toLowerCase())
      .filter(Boolean);
    // Primera dirección pública de la cadena: si un proxy interno encabeza
    // la lista y tomáramos [0] sin más, todos los clientes compartirían el
    // cubo de esa IP interna y el 429 sería global.
    const forwarded = chain.find((ip) => !isPrivateOrLocal(ip)) || chain[0];
    if (forwarded) return groupIp(forwarded);
    const realIp = String(req.get('x-real-ip') || '').trim().replace(/^::ffff:/i, '').toLowerCase();
    if (realIp) return groupIp(realIp);
  }
  return groupIp(raw);
}

export function createRateLimiter(options = {}) {
  const limits = {
    stream: options.stream ?? envInt('RATE_LIMIT_STREAM_PER_MIN', DEFAULTS.stream),
    web: options.web ?? envInt('RATE_LIMIT_WEB_PER_MIN', DEFAULTS.web),
    debug: options.debug ?? envInt('RATE_LIMIT_DEBUG_PER_MIN', DEFAULTS.debug),
    media: options.media ?? envInt('RATE_LIMIT_MEDIA_PER_MIN', DEFAULTS.media),
  };
  const disabled = options.disabled ?? process.env.RATE_LIMIT_DISABLED === '1';
  const buckets = new Map();
  const stats = { checks: 0, limited: 0 };

  function prune(now, force) {
    if (!force && buckets.size < MAX_BUCKETS) return;
    for (const [key, bucket] of buckets) {
      if (bucket.tokens >= bucket.limit && now - bucket.at > STALE_MS) buckets.delete(key);
    }
    // Caso extremo: sigue desbordado → se vacía entero (se reconstruye solo).
    if (buckets.size > MAX_BUCKETS * 2) buckets.clear();
  }

  function take(category, ip) {
    const limit = limits[category] ?? limits.web;
    if (disabled) return { ok: true, limit };
    const now = Date.now();
    stats.checks += 1;
    const key = `${category}|${ip}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      prune(now, false);
      bucket = { tokens: limit, limit, at: now };
      buckets.set(key, bucket);
    }
    const refill = ((now - bucket.at) / 60_000) * bucket.limit;
    bucket.tokens = Math.min(bucket.limit, bucket.tokens + refill);
    bucket.at = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true, limit, remaining: Math.floor(bucket.tokens) };
    }
    stats.limited += 1;
    const retryAfterSec = Math.max(1, Math.ceil(((1 - bucket.tokens) / bucket.limit) * 60));
    return { ok: false, limit, remaining: 0, retryAfterSec };
  }

  const timer = setInterval(() => prune(Date.now(), true), 300_000);
  timer.unref?.();

  return {
    take,
    limits,
    stats: () => ({ ...stats, buckets: buckets.size, disabled }),
    dispose: () => clearInterval(timer),
  };
}

/**
 * Middleware por categoría; notifica a `onLimited` para las métricas.
 * No se anuncian cabeceras X-RateLimit-*: revelar el límite y el saldo en
 * cada respuesta describe la configuración interna y facilita sondear el
 * presupuesto ajeno. Solo la respuesta limitada lleva Retry-After, que es
 * lo que el cliente necesita para reintentar.
 *
 * Excepción `/stream`: al limitar se responde 200 con lista vacía (como la
 * saturación de caché), no un 429 JSON. Clientes como Nuvio muestran el
 * código HTTP crudo y el usuario ve «solo da 429» con el add-on entero
 * roto; la lista vacía es el idioma de Stremio para «sin streams ahora
 * mismo» y `no-store` evita que el cliente clave ese vacío. El límite
 * sigue protegiendo igual: el trabajo contra proveedores no se lanza.
 */
export function rateLimitMiddleware(limiter, category, onLimited) {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    const result = limiter.take(category, clientIp(req));
    if (result.ok) return next();
    onLimited?.();
    res.setHeader('Retry-After', String(result.retryAfterSec));
    if (category === 'stream') {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ streams: [] });
    }
    return res.status(429).json({ error: 'rate limited', retryAfter: result.retryAfterSec });
  };
}

/** Clasifica una ruta para elegir el presupuesto. */
export function categoryOf(path) {
  if (path.startsWith('/media/')) return 'media';
  if (path.startsWith('/stream/') || /^\/[^/]+\/stream\//.test(path)) return 'stream';
  if (path.startsWith('/debug/')) return 'debug';
  if (path === '/health' || path === '/api/metrics') return null;
  return 'web';
}
