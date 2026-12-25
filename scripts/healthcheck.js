// Healthcheck para contenedores/Paas: pega a /ready (200 en servicio, 503 en
// drenaje) y sale con código ≠ 0 si no responde ok a tiempo. Configurable
// con HEALTHCHECK_HOST / HEALTHCHECK_PATH / HEALTHCHECK_TIMEOUT_MS.
const port = process.env.PORT || 7000;
const host = process.env.HEALTHCHECK_HOST || '127.0.0.1';
const path = process.env.HEALTHCHECK_PATH || '/ready';
const timeoutMs = Number(process.env.HEALTHCHECK_TIMEOUT_MS) || 4000;

try {
  const res = await fetch(`http://${host}:${port}${path}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  process.exit(res.ok ? 0 : 1);
} catch {
  process.exit(1);
}
