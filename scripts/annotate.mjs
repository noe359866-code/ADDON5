// Emite el reporte como anotación del check run (::notice). Las anotaciones se
// leen con la API de GitHub, a diferencia de los logs de Actions.
const fs = await import('node:fs');
const file = process.env.REPORTE_FILE || 'reporte.md';
const reporte = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '(sin reporte)';
const encoded = encodeURIComponent(reporte);
console.log(`::notice title=Reporte de verificación::${encoded}`);
