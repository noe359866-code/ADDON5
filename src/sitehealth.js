// Salud de un sitio de proveedor: qué significa cada respuesta y cuándo el
// proveedor debe retirarse en vez de solo marcarse como «sin streams».
//
// Lo usan dos lados:
//   · `scripts/providers-doctor.mjs` para informar de cada enlace y proponer
//     retiradas (403 de muro, 410, DNS inexistente, dominio aparcado,
//     redirección a la página de incautación de la ACE…).
//   · `src/resolve.js` en caliente: un proveedor cuyo propio host responde
//     403/410/451 se «retira» durante un enfriamiento largo (6 h por defecto)
//     y deja de ocupar hueco en cada resolución. Antes solo se abría su
//     circuit breaker tras cinco fallos genéricos y a los 20 s volvía a
//     intentarlo, así que un dominio muerto costaba una petición por título.
//
// Criterio (el del proyecto): un proveedor que no puede entregar por culpa del
// sitio —no del título— se queda fuera, no se deja «condicional».

/** Estados HTTP que significan «el sitio no nos deja entrar», no «no tiene el título». */
export const HARD_BLOCK_STATUSES = new Set([403, 407, 429, 451, 1020, 520, 521, 522, 523, 524, 525, 526, 527]);

/**
 * Estados que significan «no me dejas entrar a TI» (IP de datacenter, límite
 * por IP, reto anti-bot). Con el rescate de bloqueados del pipeline un 403 del
 * propio host ya no condena al proveedor: solo cuenta si además no entrega.
 */
export const REFUSAL_STATUSES = new Set([403, 407, 429, 1020]);

/** ¿El estado es un rechazo por quién somos (y no un recurso que ya no está)? */
export function isRefusalStatus(status) {
  return REFUSAL_STATUSES.has(Number(status));
}

/**
 * Toques consecutivos sin entregar que hacen falta para retirar un proveedor
 * según el estado de su propio host. Un rechazo por IP es lo más frágil de
 * interpretar (mañana el CDN deja de bloquear), así que pide 3; un 52x de CDN
 * caído, 2; un 410/451 no se discute, 1.
 */
export function retireStrikesFor(status) {
  const code = Number(status);
  if (code === 410 || code === 451) return 1;
  if (isRefusalStatus(code)) return 3;
  if (code >= 520 && code <= 527) return 2;
  return 0;
}

/** Estados que dicen que el recurso ya no existe en ningún caso. */
export const GONE_STATUSES = new Set([410, 451]);

/** Muro de un WAF/CDN o dominio caído: el proveedor sobra hasta que cambie. */
export function isHardStatus(status) {
  const code = Number(status);
  return HARD_BLOCK_STATUSES.has(code) || GONE_STATUSES.has(code);
}

const PARKED = /domain (?:is |name is )?(?:for sale|available)|buy this domain|this domain (?:may be|is) for sale|sedoparking|afternic|hugedomains|parkingpage|dominio (?:en venta|aparcado)/i;
const CHALLENGE = /just a moment|cf-browser-verification|challenge-platform|attention required|cf_chl_/i;
// Páginas de incautación/alianza antipiratería: el dominio ya no es del sitio.
const SEIZED = /alliance4creativity|ace-?seizure|this (?:website|domain) (?:is|has been) (?:seized|taken)|página incautada/i;
// Un 403 con cuerpo vacío o esta firma es bloqueo de datacenter (Cloudflare/Akamai).
const DATACENTER_WALL = /you have been blocked|access denied|request blocked|error 1020|error code:?\s*1020/i;

/**
 * Clasifica un sondeo HTTP de un enlace de proveedor.
 *
 * @param {object} probe
 * @param {number} probe.status   código HTTP (0 si ni siquiera hubo respuesta)
 * @param {string} [probe.body]   primeros KB del cuerpo
 * @param {string} [probe.type]   content-type sin parámetros
 * @param {'site'|'api'} [probe.kind]
 * @param {string} [probe.host]   host pedido
 * @param {string} [probe.finalHost] host tras redirecciones
 * @param {string} [probe.error]  tipo de error de red (ENOTFOUND, timeout…)
 * @returns {{ state: string, verdict: string, motivo: string, retirable: boolean }}
 *   `state` es la clase (ok, redirige, reto, waf, muerto, aparcado, incautado,
 *   sin-dns, error, ruta) y `retirable` dice si el proveedor debe salir.
 */
export function classifyProbe(probe = {}) {
  const status = Number(probe.status) || 0;
  const body = String(probe.body || '');
  const type = String(probe.type || '');
  const kind = probe.kind === 'api' ? 'api' : 'site';
  const host = String(probe.host || '').toLowerCase();
  const finalHost = String(probe.finalHost || '').toLowerCase();

  if (!status) {
    const error = String(probe.error || '');
    if (/ENOTFOUND|EAI_AGAIN|ENODATA|ERR_NAME_NOT_RESOLVED/i.test(error)) {
      return { state: 'sin-dns', verdict: 'retirar: el dominio no resuelve', motivo: error || 'sin DNS', retirable: true };
    }
    if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|certificate|ERR_TLS|CERT_/i.test(error)) {
      return { state: 'muerto', verdict: 'retirar: no acepta conexiones', motivo: error, retirable: true };
    }
    return { state: 'error', verdict: 'sin respuesta (revisar)', motivo: error || 'timeout', retirable: false };
  }

  if (SEIZED.test(body)) {
    return { state: 'incautado', verdict: 'retirar: dominio incautado', motivo: 'página de incautación', retirable: true };
  }
  if (GONE_STATUSES.has(status)) {
    return { state: 'muerto', verdict: `retirar: ${status} (el recurso ya no existe)`, motivo: `HTTP ${status}`, retirable: true };
  }
  if (status === 401 && kind === 'api') {
    return { state: 'ok', verdict: 'API viva (pide token)', motivo: 'HTTP 401', retirable: false };
  }
  if (status === 404 && kind === 'api') {
    return { state: 'ok', verdict: 'API viva (sin ruta en la raíz)', motivo: 'HTTP 404', retirable: false };
  }
  if (status === 403 || status === 407 || status === 1020 || DATACENTER_WALL.test(body)) {
    // Con cuerpo vacío puede ser un bloqueo a datacenter y con reto, un WAF:
    // en los dos casos el add-on no puede resolver y el usuario acaba en 403.
    return { state: 'waf', verdict: `retirar: muro ${status} (WAF/bloqueo de datacenter)`, motivo: `HTTP ${status}`, retirable: true };
  }
  if (status === 429) {
    return { state: 'waf', verdict: 'muro 429 (limita el runner)', motivo: 'HTTP 429', retirable: false };
  }
  if (HARD_BLOCK_STATUSES.has(status)) {
    return { state: 'muerto', verdict: `retirar: error de CDN ${status}`, motivo: `HTTP ${status}`, retirable: true };
  }
  if (status >= 500) {
    return { state: 'error', verdict: `error ${status} (puede ser pasajero)`, motivo: `HTTP ${status}`, retirable: false };
  }
  if (status === 404) {
    return { state: 'ruta', verdict: 'roto 404 (el sitio responde, la ruta no)', motivo: 'HTTP 404', retirable: false };
  }
  if (status >= 400) {
    return { state: 'ruta', verdict: `roto ${status}`, motivo: `HTTP ${status}`, retirable: false };
  }
  if (PARKED.test(body)) {
    return { state: 'aparcado', verdict: 'retirar: dominio aparcado', motivo: 'aparcado', retirable: true };
  }
  if (CHALLENGE.test(body)) {
    return { state: 'reto', verdict: 'ok (reto anti-bot)', motivo: 'challenge', retirable: false };
  }
  if (finalHost && host && finalHost !== host) {
    // Cambiar de dominio es normal (espejos); salir de la marca, no.
    const mismaMarca = finalHost.split('.').slice(-2).join('.') === host.split('.').slice(-2).join('.');
    return mismaMarca
      ? { state: 'redirige', verdict: `ok, redirige a ${finalHost}`, motivo: `→ ${finalHost}`, retirable: false }
      : { state: 'redirige', verdict: `revisar: redirige fuera de la marca (${finalHost})`, motivo: `→ ${finalHost}`, retirable: false };
  }
  if (type === 'text/html' && !/<html|<!doctype html/i.test(body)) {
    return { state: 'error', verdict: 'ok, sin HTML (¿bloqueo silencioso?)', motivo: 'cuerpo sin HTML', retirable: false };
  }
  return { state: 'ok', verdict: 'ok', motivo: '', retirable: false };
}

/**
 * Resumen de una tanda de sondeos: quién se retira, quién hay que mirar y
 * cuántos están sanos. Ordenado para que el informe sea estable.
 */
export function summarizeProbes(rows = []) {
  const listos = [];
  const revisar = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const clasificado = row.verdict && typeof row.retirable === 'boolean' ? row : { ...row, ...classifyProbe(row) };
    if (clasificado.retirable) listos.push(clasificado);
    else if (clasificado.state !== 'ok' && clasificado.state !== 'redirige' && clasificado.state !== 'reto') revisar.push(clasificado);
  }
  const retirar = listos.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return {
    total: Array.isArray(rows) ? rows.length : 0,
    sanos: (Array.isArray(rows) ? rows.length : 0) - retirar.length - revisar.length,
    retirar,
    revisar,
  };
}
