// Configuración por entorno, validada en el borde.
//
// En un despliegue gratuito nadie revisa los logs cada día: una variable
// mal escrita (`STREAM_DEADLINE_MS=abc`, un puerto fuera de rango, una base
// con credenciales) no debe tumbar el proceso ni dejar timeouts absurdos en
// silencio. Estos parsers acotan cada valor a su rango sano y caen al
// defecto válido si el valor no sirve; `index.js` los usa para todo el
// entorno numérico y de URLs del servidor.

import { isIP } from 'node:net';

export function envInt(value, fallback, { min = null, max = null } = {}) {
  // Vacío/blancos = «sin configurar»: Number('') es 0, y con min=1 eso
  // clampeaba un PORT vacío al puerto 1 (la app escuchando donde el proxy
  // del PaaS no mira: 504 sostenido). Mismo criterio que envIntOrUndefined.
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  let out = Math.trunc(n);
  if (min !== null) out = Math.max(min, out);
  if (max !== null) out = Math.min(max, out);
  return out;
}

// Como envInt pero «sin configurar» se expresa con undefined (el resolver ya
// pone su propio defecto): undefined, no-numérico o fuera de rango = undefined.
// El 0 explícito se conserva cuando min lo permite (STREAM_PROVIDER_MAX_MS=0
// desactiva el corte por proveedor).
export function envIntOrUndefined(value, { min = null, max = null } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  const out = Math.trunc(n);
  if (min !== null && out < min) return undefined;
  if (max !== null && out > max) return undefined;
  return out;
}

// Host de bind para el servidor: en un contenedor/PaaS solo tiene sentido
// escuchar en una IP literal no-loopback (0.0.0.0, ::, la IP del contenedor).
// Un HOST=localhost, un hostname que no resuelve dentro del contenedor o un
// valor raro harían que listen() fallara (EADDRNOTAVAIL, bucle de crash) o
// que el proxy no alcanzara el proceso (504): se cae al defecto 0.0.0.0.
export function bindHostOr(value, fallback = '0.0.0.0') {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return fallback;
  if (text === '0.0.0.0' || text === '::') return text;
  if (!isIP(text)) return fallback;
  const loopback = text === '::1' || text.startsWith('127.');
  return loopback ? fallback : text;
}

export function envBool(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'si', 'sí', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

// Base http(s) sin credenciales y sin barra final; cualquier otra cosa cae
// al defecto. (Las bases de proveedores se consumen concatenando rutas.)
export function httpBaseOr(value, fallback) {
  const text = String(value || '').trim();
  if (text) {
    try {
      const url = new URL(text);
      if (/^https?:$/.test(url.protocol) && !url.username && !url.password) {
        return url.href.replace(/\/+$/, '');
      }
    } catch { /* cae al defecto */ }
  }
  return fallback;
}

export function parseLogLevel(value) {
  const text = String(value || '').trim().toLowerCase();
  return ['error', 'warn', 'info', 'off'].includes(text) ? text : 'info';
}

// Ruta segura para logs: fuera query, fuera el segmento {config} de Stremio
// (allí van claves del usuario en JSON/base64: tmdbToken, selección de
// proveedores…) y fuera segmentos desmedidos. El log basta para correlacionar
// con X-Request-Id sin guardar secretos de instalación.
export function sanitizePathForLog(value, maxLen = 300) {
  const raw = String(value || '').split('?')[0];
  const segments = raw.split('/');
  const out = segments.map((segment, index) => {
    if (!segment) return segment;
    if (index === 1) {
      let decoded = '';
      try { decoded = decodeURIComponent(segment); } catch { decoded = segment; }
      // Tres formas del segmento {config}: JSON clásico («{…», también con
      // «%7b»), token cifrado del enlace personal (base64url de 20+ caracteres,
      // sin ningún «.» ni «:») y segmentos desmedidos.
      if (decoded.startsWith('{') || /%7b/i.test(segment) || /^[A-Za-z0-9_-]{20,}$/.test(segment) || segment.length > 80) return '[config]';
    }
    return segment.length > 120 ? '[long]' : segment;
  }).join('/');
  return out.slice(0, maxLen);
}
