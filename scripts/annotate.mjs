// Emite el reporte como anotación del check run (::notice). Las anotaciones se
// leen con la API de GitHub, a diferencia de los logs de Actions.
//
// GitHub trunca cada valor en4096 caracteres codificados y encodeURIComponent
// infla el informe (: → %3A, / → %2F, | → %7C...): con14 filas un solo
// ::notice superaba el límite y se cortaba a media fila. Se divide el
// informe por líneas en varios ::notice de hasta ~3500 codificados.
import { sanitizeTrace } from './trace-sanitize.mjs';

const fs = await import('node:fs');
const file = process.env.REPORTE_FILE || 'reporte.md';
const reporte = sanitizeTrace(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '(sin reporte)');
const ascii = reporte
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[·—–→“”«»≥≤]/g, '-')
  .replace(/[^\x20-\x7E\n]/g, '');

const chunks = [];
let actual = '';
for (const linea of ascii.split('\n')) {
  const candidata = actual ? `${actual}\n${linea}` : linea;
  if (actual && encodeURIComponent(candidata).length > 3500) {
    chunks.push(actual);
    actual = linea;
  } else {
    actual = candidata;
  }
}
if (actual) chunks.push(actual);

chunks.forEach((chunk, i) => {
  const titulo = i === 0 ? 'Reporte de verificacion' : `Reporte ${i + 1}/${chunks.length}`;
  console.log(`::notice title=${titulo}::${encodeURIComponent(chunk)}`);
});
