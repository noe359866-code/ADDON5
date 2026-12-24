// Límite de peticiones por IP con token bucket: memoria constante por cliente
// y reposición continua (sin ráfagas al cerrar la ventana).
//
// - `/stream` y `/debug` son caros (lanzan el pipeline contra proveedores),
//   pero Stremio reconsulta en cada título/episodio y un cliente que prueba
//   repetidamente no debe quedarse sin streams: presupuesto holgado (120/min)
//   que sigue acotando el abuso.
// - `/media/...` son segmentos HLS en tránsito: presupuesto generoso para no
//   cortar una reproducción en marcha.
// - El resto (web, manifiesto) usa un presupuesto amplio.
//
// La IP se toma del socket salvo que venga de un proxy de confianza (bucle
// interior o red privada, como el nginx de Beamup/Render); en ese caso se usa
// la primera X-Forwarded-For. Las IPv6 se agrupan por /64 para que un mismo
// cliente no multiplique sus cuotas.

const DEFAULTS = { stream: 120, web: 300, debug: 60, media: 600 };
const MAX_BUCKETS = 50_000;
const STALE_MS = 120_000;

function envInt(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function groupIp(ip) {
  if (!ip.includes(':')) return ip;
  return `${ip.split(':').slice(0, 3).join(':')}::/64`;
}

function isTrustedProxyAddress(raw) {
  return raw === '127.0.0.1' || raw === '::1'
    || /^10\./.test(raw) || /^192\.168\./.test(raw)
    || /^172\.(?:1[6-9]|2\d|3[01])\./.test(raw)
    || /^f[cd]/.test(raw);
}

export function clientIp(req) {
  const raw = String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '').toLowerCase() || 'unknown';
  if (isTrustedProxyAddress(raw)) {
    const forwarded = String(req.get('x-forwarded-for') || '').split(',')[0].trim().replace(/^::ffff:/i, '');
    if (forwarded) return groupIp(forwarded);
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
 * presupuesto ajeno. Solo el 429 lleva Retry-After, que es lo que el
 * cliente necesita para reintentar.
 */
export function rateLimitMiddleware(limiter, category, onLimited) {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    const result = limiter.take(category, clientIp(req));
    if (result.ok) return next();
    onLimited?.();
    res.setHeader('Retry-After', String(result.retryAfterSec));
    return res.status(429).json({ error: 'rate limited', retryAfter: result.retryAfterSec });
  };
}

/** Clasifica una ruta para elegir el presupuesto. */
export function categoryOf(path) {
  if (path.startsWith('/media/')) return 'media';
  if (path.startsWith('/stream/')) return 'stream';
  if (path.startsWith('/debug/')) return 'debug';
  if (path === '/health' || path === '/api/metrics') return null;
  return 'web';
}
