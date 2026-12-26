// Publica el primer fallo de node:test como anotaciones de GitHub sin volcar
// URLs con query, credenciales, JWT ni el segmento de configuración de Stremio.
// Los logs crudos de Actions no siempre se pueden descargar desde el sandbox.
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeTrace } from './trace-sanitize.mjs';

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
  // Escape de workflow commands; cada línea se publica por separado.
  return sanitizeTrace(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').slice(0, 500);
}

for (const line of lines.slice(start, start + 100)) {
  if (/^# (tests|pass|fail|duration_ms)\b/.test(line)) break;
  console.log(`::error::${sanitize(line)}`);
}
