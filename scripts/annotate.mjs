// Emite el reporte como anotación del check run (::notice). Las anotaciones se
// leen con la API de GitHub, a diferencia de los logs de Actions.
//
// GitHub trunca el valor en4096 caracteres codificados: encodeURIComponent
// convierte cada no-ASCII (·, acentos) en %XX de3 bytes, así que un reporte
// de ~3100 caracteres reales superaba el límite y se cortaba a media fila.
// Se reduce a ASCII antes de codificar y el límite vuelve a ser4096 reales.
const fs = await import('node:fs');
const file = process.env.REPORTE_FILE || 'reporte.md';
const reporte = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '(sin reporte)';
const ascii = reporte
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[·—–→“”«»≥≤]/g, '-')
  .replace(/[^\x20-\x7E\n]/g, '');
const encoded = encodeURIComponent(ascii);
if (encoded.length > 4096) {
  console.log(`::warning title=Reporte excede4096::${encoded.length} caracteres codificados`);
}
console.log(`::notice title=Reporte de verificación::${encoded}`);
