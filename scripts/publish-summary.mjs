// Publica el reporte de verificación como resumen del check run, para poder
// leerlo con la API de GitHub (los logs de Actions no son descargables aquí).
const repo = process.env.GITHUB_REPOSITORY;
const runId = process.env.GITHUB_RUN_ID;
const job = process.env.SUMMARY_JOB || 'Resolución real';
const file = process.env.REPORTE_FILE || 'reporte.md';
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

if (!repo || !runId || !token) {
  console.error('Faltan GITHUB_REPOSITORY / GITHUB_RUN_ID / GH_TOKEN');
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
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return JSON.parse(text);
}

try {
  const { check_runs } = await gh('GET', `/repos/${repo}/actions/runs/${runId}/check-runs`);
  const target = check_runs.find((r) => r.name === job) || check_runs[check_runs.length - 1];
  if (!target) throw new Error('no se encontró el check run');
  await gh('PATCH', `/repos/${repo}/check-runs/${target.id}`, {
    output: {
      title: 'Verificación de streams reales',
      summary: summary.slice(0, 60000),
    },
  });
  console.log(`Resumen publicado en el check run ${target.id} (${target.name})`);
} catch (err) {
  console.error('No se pudo publicar el resumen:', String(err && err.message ? err.message : err));
  process.exit(0);
}
