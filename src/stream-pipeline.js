// Etapa final, común a todos los proveedores.
//
// El resolver se concentra en orquestar llamadas y presupuestos; este módulo
// aplica la política de salida en un único orden: deduplicar → filtrar entrega →
// etiquetar/filtrar idiomas → sonda de validación. Así ningún adaptador puede
// salirse de esos contratos por su cuenta.
import { enforceDeliveryPolicy } from './delivery.js';
import { applyLanguageConfig } from './languages.js';
import { applyHalo } from './presentation.js';
import { validateStreams } from './validate.js';
import { UNVERIFIED_NOTE, isUnverifiedStream } from './provider-common.js';

function dedupe(streams) {
  const seen = new Set();
  return (Array.isArray(streams) ? streams : []).filter((stream) => {
    const key = stream?.url || stream?.externalUrl;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Entrega estricta de directos: solo verificados (contenedor confirmado) y sin
// redirecciones. Las opciones de opts mandan sobre las variables de entorno.
function keepUnverifiedOf(opts) {
  const value = opts.keepUnverified ?? opts.streamKeepUnverified;
  if (value !== undefined) return !!value;
  const env = process.env.STREAM_KEEP_UNVERIFIED;
  return env === '1' || env === 'true';
}

function allowRedirectsOf(opts) {
  const value = opts.allowRedirects ?? opts.streamAllowRedirects;
  if (value !== undefined) return !!value;
  const env = process.env.STREAM_ALLOW_REDIRECTS;
  return env === '1' || env === 'true';
}

function validateBudgetOf(opts) {
  if (opts.validate === false || opts.streamValidate === false) return 0;
  const value = Number(opts.validateMs ?? opts.streamValidateMs ?? process.env.STREAM_VALIDATE_MS);
  return Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), 10000) : 3000;
}

/**
 * Normaliza el resultado de una resolución.
 *
 * `context` recibe el reloj y el estado de la orquestación para no duplicar la
 * lógica de deadlines en cada proveedor. `truncated` se serializa como marca
 * no enumerable: la caché puede acortar el TTL sin exponerla al cliente.
 */
export async function finalizeStreamPipeline(streams, opts = {}, context = {}) {
  const startedAt = Number.isFinite(context.startedAt) ? context.startedAt : Date.now();
  const deadlineMs = Number.isFinite(context.deadlineMs) ? context.deadlineMs : 9000;
  let out = dedupe(streams);

  // Aduana única de entrega: fuera embeds, anuncios, páginas y URLs no públicas;
  // notWebReady se recalcula y DASH queda al final de la lista.
  out = enforceDeliveryPolicy(out, opts, opts.trace);
  out = applyLanguageConfig(out, opts, opts.trace);

  const validateMs = validateBudgetOf(opts);
  if (validateMs > 0 && out.length) {
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs <= deadlineMs + 4000) {
      const keepUnverified = keepUnverifiedOf(opts);
      const { streams: validated, stats } = await validateStreams(out, {
        fetchImpl: opts.fetchImpl,
        trace: opts.trace,
        budgetMs: validateMs,
        timeoutMs: opts.probeTimeoutMs,
        concurrency: opts.validateConcurrency,
        strict: !keepUnverified,
        allowRedirects: allowRedirectsOf(opts),
        // Rescate de los que solo fallan desde esta IP (403/timeout): cupo por
        // proveedor configurable, activo también en modo estricto.
        blockedPerProvider: opts.blockedPerProvider ?? opts.streamBlockedPerProvider,
      });
      if (Array.isArray(opts.trace)) {
        const parts = [`${stats.ok} verificados`, `${stats.external} externos`, `${stats.discarded} descartados`];
        if (stats.blocked) parts.push(`${stats.blocked} bloqueados al servidor`);
        if (stats.rescued) parts.push(`${stats.rescued} rescatados por bloqueo (se entregan detrás)`);
        if (stats.inconclusive) parts.push(keepUnverified ? `${stats.inconclusive} dudosos detrás` : `${stats.inconclusive} no verificados descartados`);
        if (stats.fallback) parts.push(`${stats.fallback} dudosos entregados por último recurso`);
        if (stats.redirects) parts.push(`${stats.redirects} por redirección`);
        opts.trace.push(`validación: ${parts.join(', ')}`);
      }
      if (typeof opts.metrics?.countValidated === 'function') opts.metrics.countValidated(stats);
      out = validated;
    } else if (Array.isArray(opts.trace)) {
      opts.trace.push('validación: omitida por presupuesto (respuesta ya lenta)');
    }
  }

  // Presentación: nombre, calidad y peso con halo. Corre después de la
  // validación porque es la sonda la que mide la altura real del HLS y el
  // tamaño exacto del archivo, y antes de la caché para que el resultado
  // guardado ya salga listo para el cliente.
  out = applyHalo(out, opts, opts.trace);
  // Con el halo apagado nadie pinta la advertencia: se añade como línea del
  // título para que el rescatado nunca se confunda con un stream verificado.
  for (const stream of out) {
    if (!isUnverifiedStream(stream)) continue;
    if (typeof stream.title === 'string' && stream.title.includes('⚠️')) continue;
    stream.title = stream.title ? `${stream.title}\n${UNVERIFIED_NOTE}` : UNVERIFIED_NOTE;
  }

  if (context.truncated) {
    Object.defineProperty(out, 'truncated', { value: true, enumerable: false });
  }
  return out;
}
