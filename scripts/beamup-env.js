#!/usr/bin/env node
/**
 * Variables del add-on para Beamup sin panel.
 *
 * Beamup no tiene sección de variables de entorno, pero la app corre sobre
 * Dokku y `dokku config:set` sí funciona: el workflow «Desplegar en Beamup» ya
 * lo usaba para `DEBUG_TOKEN`. Este script reúne las variables de una sola vez
 * —desde secretos del repositorio o desde un blob `ADDON_ENV` con líneas
 * `CLAVE=valor`— y las entrega listas para ese comando:
 *
 *   node scripts/beamup-env.js                 # resumen legible (valores ocultos)
 *   node scripts/beamup-env.js --lines          # una «CLAVE=valor» por línea
 *   BEAMUP_URL=https://abc123-addon5.baby-beamup.club \
 *     node scripts/beamup-env.js --apply        # aplica por SSH (dokku config:set)
 *   node scripts/beamup-env.js --file .env.beamup --lines
 *
 * Prioridad: `ADDON_ENV` (o --file) pisa a los secretos individuales, y ambos
 * pisan lo que ya esté en el entorno del proceso. Nunca imprime valores: en el
 * log de un workflow solo aparecen los nombres.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Variables que lee el add-on (ver «Configuración» en README). Las que se
// pueden aportar como secreto individual del repositorio.
export const KNOWN_ENV = [
  'DEBUG_TOKEN',
  // Clave de los enlaces personales cifrados (segmento {config}). Sin ella se
  // reutiliza HLS_PROXY_SECRET/DEBUG_TOKEN o una clave efímera que caduca al
  // reiniciar: fijarla una vez mantiene los enlaces entre despliegues.
  'CONFIG_SECRET',
  'METRICS_TOKEN',
  'TMDB_TOKEN',
  'TMDB_API_KEY',
  'MOANATV_PASS',
  'VIMEUS_VIEW_KEY',
  'STREAM_PROVIDERS',
  'STREAM_LANGUAGES',
  'STREAM_ONLY_LANGUAGES',
  'STREAM_DEADLINE_MS',
  'STREAM_PROVIDER_MAX_MS',
  'STREAM_VALIDATE_MS',
  'STREAM_KEEP_UNVERIFIED',
  'STREAM_ALLOW_REDIRECTS',
  'STREAM_STRICT_FALLBACK',
  'STREAM_DROP_DASH',
  'DISCORD_PROMO',
  'DISCORD_INVITE_URL',
  'PUBLIC_BASE_URL',
  'BANNER_URL',
  'LOG_LEVEL',
  'RATE_LIMIT_STREAM_PER_MIN',
  'RATE_LIMIT_WEB_PER_MIN',
];

const NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Línea utilizable como variable: nombre válido y valor de una sola línea. */
function accept(name, value) {
  const key = String(name || '').trim();
  const raw = String(value ?? '').trim();
  if (!NAME_RE.test(key)) return { error: `nombre no válido: ${key || '(vacío)'}` };
  if (!raw) return { error: 'sin valor' };
  if (/[\r\n]/.test(raw)) return { error: 'valor con salto de línea' };
  return { key, value: raw };
}

/**
 * Analiza un blob `CLAVE=valor` (comentarios con `#`, líneas vacías fuera).
 * Devuelve las entradas válidas y las líneas ignoradas con su motivo.
 */
export function parseEnvBlob(text) {
  const entries = [];
  const skipped = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#')) continue;
    const cut = clean.indexOf('=');
    if (cut <= 0) {
      skipped.push({ key: clean.slice(0, 40), reason: 'sin «=»' });
      continue;
    }
    const result = accept(clean.slice(0, cut), clean.slice(cut + 1).replace(/^["']|["']$/g, ''));
    if (result.error) skipped.push({ key: clean.slice(0, cut).trim(), reason: result.error });
    else entries.push(result);
  }
  return { entries, skipped };
}

/**
 * Reúne las variables a fijar: primero las conocidas del entorno, después las
 * del blob (`ADDON_ENV` o --file), que manda si repite clave.
 */
export function collectEnv(env = process.env, { blobFile = '' } = {}) {
  const byKey = new Map();
  const skipped = [];
  for (const key of KNOWN_ENV) {
    const raw = env[key];
    if (raw === undefined || String(raw).trim() === '') continue;
    const result = accept(key, raw);
    if (result.error) skipped.push({ key, reason: result.error });
    else byKey.set(key, { ...result, source: 'secreto' });
  }
  let blobText = env.ADDON_ENV || '';
  if (blobFile) {
    try { blobText = readFileSync(blobFile, 'utf8'); } catch { skipped.push({ key: blobFile, reason: 'no se pudo leer el archivo' }); }
  }
  if (blobText) {
    const parsed = parseEnvBlob(blobText);
    skipped.push(...parsed.skipped);
    for (const entry of parsed.entries) byKey.set(entry.key, { ...entry, source: blobFile || 'ADDON_ENV' });
  }
  return { entries: [...byKey.values()], skipped };
}

/** `valor` listo para una línea `CLAVE=valor` (sin comillas: se pasa como argv). */
export function pairOf(entry) {
  return `${entry.key}=${entry.value}`;
}

function appFromUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  try {
    const host = new URL(url.startsWith('http') ? url : `https://${url}`).hostname;
    return host.split('.')[0] || '';
  } catch { return ''; }
}

function main() {
  const argv = process.argv.slice(2);
  const lines = argv.includes('--lines');
  const apply = argv.includes('--apply');
  const fileIndex = argv.indexOf('--file');
  const blobFile = fileIndex >= 0 ? String(argv[fileIndex + 1] || '') : '';
  const { entries, skipped } = collectEnv(process.env, { blobFile });

  if (lines) {
    for (const entry of entries) console.log(pairOf(entry));
    return 0;
  }

  const names = entries.map((entry) => `${entry.key} (${entry.source})`);
  console.log(`Variables del add-on a fijar en Beamup: ${entries.length}`);
  for (const name of names) console.log(`  · ${name}`);
  for (const item of skipped) console.log(`  ! ignorada ${item.key}: ${item.reason}`);
  if (!entries.length) {
    console.log('\nNada que fijar: define secretos del repo (TMDB_TOKEN, MOANATV_PASS…)\n'
      + 'o un único secreto ADDON_ENV con líneas CLAVE=valor.');
    return 0;
  }
  if (!apply) {
    console.log('\nPara aplicarlas:');
    console.log(`  ssh dokku@a.baby-beamup.club config:set --no-restart <app> ${entries.map((entry) => `${entry.key}=…`).join(' ')}`);
    console.log('o vuelve a lanzar el workflow «Desplegar en Beamup» (las aplica solo).');
    return 0;
  }
  const host = String(process.env.BEAMUP_HOST || 'a.baby-beamup.club').trim();
  const app = String(process.env.BEAMUP_APP || '').trim() || appFromUrl(process.env.BEAMUP_URL);
  if (!app) {
    console.error('Falta BEAMUP_APP o BEAMUP_URL (el nombre de la app es el primer segmento del subdominio).');
    return 2;
  }
  const keyPath = String(process.env.BEAMUP_SSH_KEY || `${process.env.HOME || ''}/.ssh/beamup_ci`).trim();
  const args = ['-i', keyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20', `dokku@${host}`, 'config:set', '--no-restart', app, ...entries.map(pairOf)];
  try {
    execFileSync('ssh', args, { stdio: 'inherit' });
    console.log(`\n${entries.length} variable(s) fijadas en ${app}. Se aplican en el próximo despliegue.`);
    return 0;
  } catch (error) {
    console.error(`\nNo se pudo aplicar por SSH: ${error?.message || error}`);
    console.error('Comprueba la clave (BEAMUP_SSH_KEY) y que la app exista ya en Beamup.');
    return 1;
  }
}

// Solo ejecuta si se llama como script (las funciones se importan en pruebas).
if (process.argv[1] && process.argv[1].endsWith('beamup-env.js')) process.exit(main());
