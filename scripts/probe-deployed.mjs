// Sonda temporal del add-on desplegado. No imprime URLs con query: los
// proveedores y los enlaces de media pueden llevar tokens o firmas.
import fs from 'node:fs';

const base = String(process.env.DEPLOYED_BASE_URL || '').replace(/\/+$/, '');
if (!/^https?:\/\//i.test(base)) throw new Error('DEPLOYED_BASE_URL debe ser una URL HTTP(S)');
const token = String(process.env.DEBUG_TOKEN || '').trim();
const headers = token ? { Authorization: `Bearer ${token}` } : {};
const cases = [
  { type: 'movie', id: 'tt0137523' },
  { type: 'series', id: 'tt0944947:1:1' },
];

// Deja solo origen + ruta de cualquier URL del reporte. Nada de query strings,
// firmas, tokens ni cookies puede terminar en Actions o en una anotación.
function redact(value) {
  return String(value || '').replace(/https?:\/\/[^\s'")\]]+/gi, (raw) => {
    try {
      const url = new URL(raw);
      return `${url.origin}${url.pathname}`;
    } catch {
      return '[URL redactada]';
    }
  });
}

function short(value, max = 260) {
  const text = redact(value).replace(/[\r\n]+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

async function request(path) {
  const started = Date.now();
  const row = { path, status: 0, ms: 0, headers: {}, body: null, error: '' };
  try {
    const response = await fetch(`${base}${path}`, {
      headers,
      signal: AbortSignal.timeout(45000),
    });
    row.status = response.status;
    row.ms = Date.now() - started;
    for (const name of ['cache-control', 'retry-after', 'x-request-id', 'server', 'content-type']) {
      const value = response.headers.get(name);
      if (value) row.headers[name] = value;
    }
    row.body = await response.json();
  } catch (error) {
    row.ms = Date.now() - started;
    row.error = short(error?.message || error, 180);
  }
  return row;
}

function streamSummary(body) {
  if (!body || !Array.isArray(body.streams)) return '';
  return `${body.streams.length} streams (${body.streams.filter((s) => s?.url).length} con URL)`;
}

function fetchSummary(fetches) {
  if (!Array.isArray(fetches)) return '';
  const counts = new Map();
  for (const value of fetches) {
    try {
      const url = new URL(String(value));
      const key = `${url.origin}${url.pathname}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    } catch {
      counts.set('[URL no parseable]', (counts.get('[URL no parseable]') || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([path, count]) => `${count}× ${short(path, 180)}`)
    .join('\n');
}

const lines = [
  '# Sonda del add-on desplegado',
  '',
  `Base: \`${base}\` · ${new Date().toISOString()} · debug=${token ? 'con token' : 'sin token'}`,
  '',
];

const health = await request('/health');
lines.push('## Salud', '', `\`/health\`: HTTP ${health.status || 'error'} en ${health.ms} ms${health.error ? `; ${health.error}` : ''}.`, '');

for (const item of cases) {
  const label = `${item.type}/${item.id}`;
  lines.push(`## ${label}`, '');
  const stream = await request(`/stream/${item.type}/${item.id}.json`);
  lines.push(
    '### `/stream/....json`',
    '',
    `HTTP ${stream.status || 'error'} en ${stream.ms} ms; ${streamSummary(stream.body) || 'sin lista de streams'}${stream.error ? `; ${stream.error}` : ''}.`,
    `Cabeceras: ${Object.entries(stream.headers).map(([key, value]) => `${key}=${short(value, 100)}`).join('; ') || 'ninguna relevada'}.`,
    '',
  );

  // /debug no usa la caché y permite ver si el vacío viene del resolvedor,
  // de la entrega/validación o del rate limit de /stream.
  const debug = await request(`/debug/${item.type}/${item.id}`);
  lines.push(
    '### `/debug`',
    '',
    `HTTP ${debug.status || 'error'} en ${debug.ms} ms; ${streamSummary(debug.body) || 'sin lista de streams'}${debug.error ? `; ${debug.error}` : ''}.`,
    `elapsedMs=${debug.body?.elapsedMs ?? 'n/d'}.`,
    '',
  );
  if (Array.isArray(debug.body?.trace) && debug.body.trace.length) {
    lines.push('Traza:', '');
    for (const entry of debug.body.trace.slice(0, 36)) lines.push(`- ${short(entry)}`);
    lines.push('');
  } else {
    lines.push('Traza: no disponible (404/401 o sin entradas).', '');
  }
  const fetches = fetchSummary(debug.body?.fetches);
  if (fetches) lines.push('Endpoints consultados (query omitida):', '', '```text', fetches, '```', '');
}

const report = `${lines.join('\n').replace(/[\r\n]{3,}/g, '\n\n').trim()}\n`;
fs.writeFileSync(process.env.REPORTE_FILE || 'reporte-despliegue.md', report);
console.log(report);
