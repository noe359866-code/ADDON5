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
export function createStreamCache({
  ttlMs = 15 * 60_000,
  negativeTtlMs = 60_000,
  max = 500,
} = {}) {
  const store = new Map();
  const inflight = new Map();
  const stats = { hit: 0, miss: 0, coalesced: 0, stored: 0, evicted: 0 };

  function evict() {
    while (store.size > max) {
      const oldest = store.keys().next().value;
      store.delete(oldest);
      stats.evicted += 1;
    }
  }

  async function wrap(key, loader) {
    const hit = store.get(key);
    if (hit && hit.expires > Date.now()) {
      // Toque LRU: la entrada más usada pasa al final del Map.
      store.delete(key);
      store.set(key, hit);
      stats.hit += 1;
      return hit.value;
    }
    const pending = inflight.get(key);
    if (pending) {
      stats.coalesced += 1;
      return pending;
    }
    stats.miss += 1;
    const work = (async () => {
      const value = await loader();
      const ttl = Array.isArray(value) && value.length === 0 ? negativeTtlMs : ttlMs;
      store.set(key, { value, expires: Date.now() + ttl });
      evict();
      stats.stored += 1;
      return value;
    })();
    inflight.set(key, work);
    try {
      return await work;
    } finally {
      if (inflight.get(key) === work) inflight.delete(key);
    }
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
