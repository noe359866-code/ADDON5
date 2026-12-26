// Publica el primer fallo de node:test como anotaciones de GitHub sin volcar
// URLs con query, credenciales, JWT ni el segmento de configuración de Stremio.
// Los logs crudos de Actions no siempre se pueden descargar desde el sandbox.
import fs from 'node:fs';
import path from 'node:path';

const file = process.env.TEST_LOG || path.join(process.env.RUNNER_TEMP || '/tmp', 'tests.log');
if (!fs.existsSync(file)) {
  console.log('::error::No se encontró el log de pruebas; no hay detalle que publicar.');
  process.exit(0);
}

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
let start = lines.findIndex((line) => /^not ok\b/.test(line));
if (start < 0) start = lines.findIndex((line) => /^✖ failing tests:/.test(line));
if (start < 0) start = lines.findIndex((line) => /^✖\s/.test(line));
if (start < 0) {
  console.log('::error::La suite falló sin un fallo de test identificable en el log.');
  process.exit(0);
}

function sanitize(value) {
  let out = String(value).replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '');

  // Conserva solo origen y ruta de cualquier URL absoluta. En particular,
  // desaparecen firma, expiración, token y demás parámetros de la query.
  out = out.replace(/https?:\/\/[^\s"'`<>\\]+/gi, (raw) => {
    try {
      const url = new URL(raw);
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return `${url.origin}${url.pathname}`;
    } catch {
      return '[URL sanitizada]';
    }
  });

  // También cubre URLs relativas y texto de assertion con params sueltos.
  out = out.replace(/\?.*$/g, '[query redactada]');
  out = out.replace(/%7B[^\s"'`<>\\\]]+/gi, '[config redactada]');
  out = out.replace(/\b[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT redactado]');

  // Redacta valores, no solo la palabra clave: una aserción puede incluir
  // token=..., "signature": "...", Authorization: Bearer ... o cookie=... .
  const sensitive = '(?:token|access[_-]?token|api[_-]?key|secret|signature|sig|authorization|cookie|key)';
  const assignment = new RegExp(`${sensitive}\\b\\s*["']?\\s*[:=]\\s*(?:"[^"]*"|'[^']*'|(?:Bearer\\s+)?[^\\s,;&}\\]\\)]+)`, 'gi');
  out = out.replace(assignment, '[valor sensible redactido]');

  // Escape de workflow commands; cada línea se publica por separado.
  return out.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').slice(0, 500);
}

for (const line of lines.slice(start, start + 100)) {
  if (/^# (tests|pass|fail|duration_ms)\b/.test(line)) break;
  console.log(`::error::${sanitize(line)}`);
}
