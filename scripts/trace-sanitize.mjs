// Sanitiza trazas antes de publicarlas. No se usa para las peticiones: solo
// para logs, anotaciones y reportes que pueden salir del entorno de ejecución.
const SENSITIVE = '(?:token|access[_-]?token|tmdb[_-]?token|api[_-]?key|secret|signature|sig|authorization|cookie|key)';

function sanitizeLine(value) {
  let out = String(value).replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '');

  // Deja origen y ruta, pero nunca userinfo, query ni fragmento.
  out = out.replace(/https?:\/\/[^\s"'`<>\\]+/gi, (raw) => {
    try {
      const url = new URL(raw);
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      const pathname = url.pathname.replace(/(\/(?:token|sig|signature|key|sign)\/)[^/]+/gi, '$1[redacted]');
      return `${url.origin}${pathname}`;
    } catch {
      return '[URL sanitizada]';
    }
  });

  // También elimina queries de URLs relativas o de texto de aserción. Se corta
  // el resto de la línea para no dejar parámetros después de un espacio.
  out = out.replace(/\?.*$/g, '[query redactada]');
  out = out.replace(/%3F.*$/gi, '[query redactada]');

  // El segmento {config} de Stremio puede llevar claves en JSON codificado.
  out = out.replace(/%7B[^\s"'`<>\\\]]+/gi, '[config redactada]');
  out = out.replace(/\b[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT redactado]');

  // Valores literales y codificados de claves sensibles. Se elimina la
  // asignación completa para no dejar una cadena entre comillas a medias.
  const assignment = new RegExp(`${SENSITIVE}\\b\\s*["']?\\s*[:=]\\s*(?:"[^"]*"|'[^']*'|(?:Bearer\\s+)?[^\\s,;&}\\]\\)]+)`, 'gi');
  out = out.replace(assignment, '[valor sensible redactido]');
  const encodedAssignment = new RegExp(`${SENSITIVE}(?:%3D|=|%3A|:)[^\\s&;,}\\]]+`, 'gi');
  out = out.replace(encodedAssignment, '[valor sensible redactido]');

  // Si una variante con espacios no coincide con las reglas anteriores, no se
  // publica el resto de esa línea: es mejor perder detalle que filtrar un valor.
  const sensitiveAssignment = new RegExp(`${SENSITIVE}\\b\\s*["']?\\s*[:=]`, 'i');
  if (sensitiveAssignment.test(out)) out = out.replace(new RegExp(`${SENSITIVE}\\b.*$`, 'i'), '[detalle sensible redactido]');
  return out;
}

export function sanitizeTrace(value) {
  return String(value ?? '').split(/\r?\n/).map(sanitizeLine).join('\n');
}
