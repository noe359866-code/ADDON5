// `node --check` sobre todos los módulos de src/: el equivalente barato de
// un paso de lint en CI (detecta errores de sintaxis antes de correr tests).
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const files = readdirSync('src').filter((name) => name.endsWith('.js')).sort();
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', join('src', file)], { stdio: 'inherit' });
  if (result.status !== 0) failed += 1;
}
if (failed) {
  console.error(`syntax: ${failed} archivo(s) con error`);
  process.exit(1);
}
console.log(`syntax ok (${files.length} archivos)`);
