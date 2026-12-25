// Caché en memoria de resultados de stream: TTL, política LRU y coalesción
// de peticiones en vuelo para el mismo título.
//
// Miles de clientes de Stremio suelen pedir el mismo título a la vez (un
// episodio de estreno, una película popular). Sin coalesción, cada petición
// dispara el pipeline completo contra los proveedores; con ella, una sola
// resolución sirve a todas las que llegan mientras está en curso.
//
// Los resultados vacíos se guardan con TTL corto: durante una caída de un
// proveedor el add-on sigue respondiendo rápido sin martillear el origen.
// Igual los parciales por deadline (array marcado `truncated` por el
// resolver): son la foto de «lo que llegó a tiempo», no el resultado
// completo, y guardarlos 15 min ocultaría los streams del proveedor lento
// (a menudo el primario) durante todo ese tiempo.
//
// Dos capas de protección para millones de peticiones:
// - stale-while-revalidate: un resultado completo recién caducado se sirve
//   al instante mientras se refresca en segundo plano (una sola vez, gracias
//   a la coalesción), en vez de hacer esperar hasta 9 s a cada cliente que
//   llega justo tras el vencimiento. Si el refresco falla o vuelve vacío, se
//   conserva el stale hasta agotar la ventana.
// - anti-saturación: hay un tope de resoluciones simultáneas de títulos
//   distintos. Por encima, se sirve el stale si existe y en último caso se
//   lanza CacheShedError para que la ruta responda rápido y sin cachear,
//   antes que encolar trabajo contra los proveedores hasta desplomarse.
export class CacheShedError extends Error {
  constructor() {
    super('stream cache saturated');
    this.code = 'CACHE_SHED';
  }
}

export function createStreamCache({
  ttlMs = 15 * 60_000,
  negativeTtlMs = 60_000,
  partialTtlMs = 60_000,
  staleMs = 5 * 60_000,
  maxConcurrent = 64,
  max = 500,
} = {}) {
  const store = new Map();
  const inflight = new Map();
  const stats = { hit: 0, miss: 0, coalesced: 0, stored: 0, evicted: 0, stale: 0, shed: 0 };

  function evict() {
    while (store.size > max) {
      const oldest = store.keys().next().value;
      store.delete(oldest);
      stats.evicted += 1;
    }
  }

  function touch(key, entry) {
    // Toque LRU: la entrada más usada pasa al final del Map.
    store.delete(key);
    store.set(key, entry);
  }

  // Solo un resultado completo y no vacío sirve de stale: un negativo o un
  // parcial por deadline no merece revalidarse en segundo plano.
  const isServable = (value) => Array.isArray(value) && value.length > 0 && !value.truncated;

  async function wrap(key, loader) {
    const now = Date.now();
    const hit = store.get(key);
    if (hit && hit.expires > now) {
      touch(key, hit);
      stats.hit += 1;
      return hit.value;
    }
    const servable = hit && isServable(hit.value) ? hit : null;
    const withinStale = servable && staleMs > 0 && now - hit.expires <= staleMs;
    const pending = inflight.get(key);
    if (pending) {
      // Con stale disponible nadie espera al refresco en curso.
      if (withinStale) {
        touch(key, hit);
        stats.stale += 1;
        return hit.value;
      }
      stats.coalesced += 1;
      return pending;
    }
    // Anti-saturación: títulos distintos resolviendo a la vez tienen tope.
    if (inflight.size >= maxConcurrent) {
      stats.shed += 1;
      if (servable) {
        touch(key, servable);
        stats.stale += 1;
        return servable.value;
      }
      throw new CacheShedError();
    }
    const background = Boolean(withinStale);
    stats.miss += 1;
    const work = (async () => {
      const value = await loader();
      if (background && Array.isArray(value) && value.length === 0) {
        // Refresco vacío (proveedor caído): se conserva el stale bueno y se
        // le da un respiro de negativeTtlMs antes de reintentar: sin esto,
        // cada petición siguiente disparaba un refresco completo durante
        // toda la caída. El stale sigue sirviéndose mientras tanto.
        servable.expires = Math.max(servable.expires, Date.now() + negativeTtlMs);
        return servable.value;
      }
      const ttl = Array.isArray(value) && value.length === 0
        ? negativeTtlMs
        : Array.isArray(value) && value.truncated
          ? partialTtlMs
          : ttlMs;
      store.set(key, { value, expires: Date.now() + ttl });
      evict();
      stats.stored += 1;
      return value;
    })();
    inflight.set(key, work);
    const cleanup = () => { if (inflight.get(key) === work) inflight.delete(key); };
    work.then(cleanup, cleanup);
    if (background) {
      // SWR: el stale sale ya y el refresco sigue en segundo plano; su
      // fallo no debe tumbar a nadie (cleanup ya consumió el rechazo).
      work.catch(() => {});
      touch(key, servable);
      stats.stale += 1;
      return servable.value;
    }
    return work;
  }

  function snapshot() {
    return { size: store.size, max, inflight: inflight.size, ...stats };
  }

  function clear() {
    store.clear();
    inflight.clear();
  }

  return { wrap, snapshot, clear };
}
