// Contadores en memoria para `GET /api/metrics`.
//
// Sin dependencias externas: un snapshot JSON con lo básico para saber si el
// add-on está sano bajo carga (peticiones por clase de estado, resoluciones,
// aciertos de caché, límites aplicados, RSS). Si la instancia se reinicia, los
// contadores empiezan de cero: para series históricas haría falta un
// colector externo (Prometheus, etc.).

export function createMetrics() {
  const startedAt = Date.now();
  const counters = {
    requests: 0,
    ok2xx: 0,
    err4xx: 0,
    err5xx: 0,
    rateLimited: 0,
    streamRequests: 0,
    streamEmpty: 0,
    resolveErrors: 0,
    streamShed: 0,
    streamValidated: 0,
    streamDiscarded: 0,
    streamRedirected: 0,
    providerSlowDiscarded: 0,
  };

  // Descartados por pasarse del corte por proveedor, desglosados por nombre.
  const slowProviders = {};

  // Latencia del event loop (deriva de un temporizador de 1 s): si el proceso
  // se satura, este número crece antes de que las peticiones empiecen a
  // fallar. Sin ref: nunca retiene la salida del proceso.
  let lagMs = 0;
  let maxLagMs = 0;
  let expectedAt = Date.now() + 1000;
  const lagTimer = setInterval(() => {
    const now = Date.now();
    lagMs = Math.max(0, now - expectedAt);
    if (lagMs > maxLagMs) maxLagMs = lagMs;
    expectedAt = now + 1000;
  }, 1000);
  lagTimer.unref?.();

  function countResponse(status) {
    counters.requests += 1;
    if (status >= 500) counters.err5xx += 1;
    else if (status >= 400) counters.err4xx += 1;
    else counters.ok2xx += 1;
  }

  function snapshot(extra = {}) {
    const memory = process.memoryUsage();
    return {
      ok: true,
      version: extra.version || '',
      pid: process.pid,
      uptimeS: Math.round((Date.now() - startedAt) / 1000),
      processUptimeS: Math.round(process.uptime()),
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      counters: { ...counters },
      ...(Object.keys(slowProviders).length ? { slowProviders: { ...slowProviders } } : {}),
      eventLoop: { lagMs, maxLagMs },
      ...(extra.cache ? { cache: extra.cache } : {}),
      ...(extra.limiter ? { limiter: extra.limiter } : {}),
    };
  }

  return {
    countResponse,
    countRateLimited: () => { counters.rateLimited += 1; },
    countStream: (empty) => {
      counters.streamRequests += 1;
      if (empty) counters.streamEmpty += 1;
    },
    countResolveError: () => { counters.resolveErrors += 1; },
    countShed: () => { counters.streamShed += 1; },
    countProviderSlow: (name) => {
      counters.providerSlowDiscarded += 1;
      const key = String(name || 'desconocido');
      slowProviders[key] = (slowProviders[key] || 0) + 1;
    },
    countValidated: (stats) => {
      counters.streamValidated += Number(stats?.ok) || 0;
      counters.streamDiscarded += Number(stats?.discarded) || 0;
      counters.streamRedirected += Number(stats?.redirects) || 0;
    },
    snapshot,
  };
}
