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
    // Rescatados por bloqueo de IP del servidor (403/429/timeout al sondear):
    // se entregan detrás de los verificados. Es el número que explica por qué
    // un catálogo latino/polaco aparece ahora y antes no.
    streamRescued: 0,
    streamBlocked: 0,
    providerSlowDiscarded: 0,
    providerRetired: 0,
  };

  // Descartados por pasarse del corte por proveedor, desglosados por nombre.
  const slowProviders = {};

  // Proveedores retirados por salud del sitio (403 de WAF, 410, dominio
  // muerto), con el motivo: es lo que dice qué hay que quitar del catálogo.
  const retiredProviders = {};

  // Rendimiento por proveedor (calls/streams/empty/errors/slow): distingue el
  // proveedor que ya no devuelve nada del que responde rápido con [] porque
  // no tiene el título, y del que se pasa del presupuesto siempre.
  const providerYield = {};

  // Latencia de la resolución de streams (del cacheo/resolver completo) en
  // cubos fijos: sin histogramas complicados, los umbrales útiles aquí son
  // el deadline habitual (9 s) y el corte por proveedor (8,5 s).
  const resolveLatency = { le1s: 0, le3s: 0, le9s: 0, gt9s: 0 };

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
      resolveLatency: { ...resolveLatency },
      runtime: { node: process.version, env: process.env.NODE_ENV || 'development' },
      ...(Object.keys(slowProviders).length ? { slowProviders: { ...slowProviders } } : {}),
      ...(Object.keys(providerYield).length ? { providerYield: structuredClone(providerYield) } : {}),
      ...(Object.keys(retiredProviders).length ? { retiredProviders: structuredClone(retiredProviders) } : {}),
      eventLoop: { lagMs, maxLagMs },
      ...(extra.cache ? { cache: extra.cache } : {}),
      ...(extra.limiter ? { limiter: extra.limiter } : {}),
      ...(extra.providersOut ? { providersOut: extra.providersOut } : {}),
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
    countProviderRetired: (name, motivo = '') => {
      counters.providerRetired += 1;
      const key = String(name || 'desconocido');
      const entry = retiredProviders[key] || (retiredProviders[key] = { veces: 0, motivo: '' });
      entry.veces += 1;
      entry.motivo = String(motivo || entry.motivo || '');
    },
    countProvider: (name, info = {}) => {
      const key = String(name || 'desconocido');
      const entry = providerYield[key] || (providerYield[key] = { calls: 0, streams: 0, empty: 0, errors: 0 });
      entry.calls += 1;
      if (info.error) entry.errors += 1;
      const streams = Number(info.streams);
      if (Number.isFinite(streams) && streams > 0) entry.streams += streams;
      else if (!info.error) entry.empty += 1;
    },
    countResolveDuration: (ms) => {
      const n = Number(ms);
      if (!Number.isFinite(n) || n < 0) return;
      if (n < 1000) resolveLatency.le1s += 1;
      else if (n < 3000) resolveLatency.le3s += 1;
      else if (n < 9000) resolveLatency.le9s += 1;
      else resolveLatency.gt9s += 1;
    },
    countValidated: (stats) => {
      counters.streamValidated += Number(stats?.ok) || 0;
      counters.streamDiscarded += Number(stats?.discarded) || 0;
      counters.streamRedirected += Number(stats?.redirects) || 0;
      counters.streamRescued += Number(stats?.rescued) || 0;
      counters.streamBlocked += Number(stats?.blocked) || 0;
    },
    snapshot,
  };
}
