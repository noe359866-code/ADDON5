// Publica el reporte de verificación como comentario en el PR abierto de la
// rama, para poder leerlo sin acceder a los logs de Actions (no descargables
// desde este sandbox).
const repo = process.env.GITHUB_REPOSITORY;
const branch = process.env.GITHUB_REF_NAME || process.env.GITHUB_HEAD_REF || '';
const file = process.env.REPORTE_FILE || 'reporte.md';
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

if (!repo || !branch || !token) {
  console.error('Faltan GITHUB_REPOSITORY / GITHUB_REF_NAME / GH_TOKEN; se omite el comentario');
  process.exit(0);
}

const summary = await import('node:fs').then((fs) => (
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '(sin reporte)'
));

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

try {
  const owner = repo.split('/')[0];
  const { pulls } = await gh('GET', `/repos/${repo}/pulls?head=${encodeURIComponent(owner + ':' + branch)}&state=open&per_page=5`);
  if (!pulls.length) {
    console.log(`No hay PR abierto para ${branch}; no se publica comentario.`);
    process.exit(0);
  }
  const number = pulls[0].number;
  await gh('POST', `/repos/${repo}/issues/${number}/comments`, {
    body: `### Verificación de streams en vivo\n\n${summary}\n\n<sub>Generado por \`.github/workflows/verify.yml\`.</sub>`,
  });
  console.log(`Reporte publicado en el PR #${number}`);
} catch (err) {
  console.error('No se pudo publicar el reporte:', String(err && err.message ? err.message : err));
  process.exit(0);
}
