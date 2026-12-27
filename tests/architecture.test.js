// Contratos de la arquitectura compartida: registro, activación y salida.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PROVIDER_REGISTRY, EXTRA_PROVIDERS, PRIMARY_PROVIDER_IDS,
  CONDITIONAL_PROVIDERS, DEFAULT_PROVIDER_IDS, providerRegistryIssues,
} from '../src/provider-registry.js';
import {
  EXTRA_PROVIDERS as RESOLVER_EXTRA_PROVIDERS,
  CONDITIONAL_PROVIDERS as RESOLVER_CONDITIONAL_PROVIDERS,
  DEFAULT_PROVIDER_IDS as RESOLVER_DEFAULT_PROVIDER_IDS,
} from '../src/resolve.js';
import { finalizeStreamPipeline } from '../src/stream-pipeline.js';

test('el resolver consume el mismo registro que el doctor y la web', () => {
  assert.equal(EXTRA_PROVIDERS, PROVIDER_REGISTRY);
  assert.equal(RESOLVER_EXTRA_PROVIDERS, PROVIDER_REGISTRY);
  assert.equal(RESOLVER_CONDITIONAL_PROVIDERS, CONDITIONAL_PROVIDERS);
  assert.equal(RESOLVER_DEFAULT_PROVIDER_IDS, DEFAULT_PROVIDER_IDS);
  assert.ok(Array.isArray(PRIMARY_PROVIDER_IDS));
  assert.deepEqual(providerRegistryIssues(), []);
});

test('ningún proveedor condicional se activa implicitamente por defecto', () => {
  for (const name of CONDITIONAL_PROVIDERS) {
    assert.equal(typeof PROVIDER_REGISTRY[name], 'function', `${name} debe tener adaptador`);
    assert.equal(DEFAULT_PROVIDER_IDS.includes(name), false, `${name} no debe estar en defaults`);
  }
});

test('el manifiesto conserva los prefijos de los proveedores condicionales', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const name of CONDITIONAL_PROVIDERS) {
    assert.ok(manifest.idPrefixes.includes(`${name}:`), `falta ${name}: en idPrefixes`);
  }
});

test('el pipeline central deduplica, filtra embeds, etiqueta idioma y marca truncados', async () => {
  const direct = {
    name: 'Stub', title: 'Stub', url: 'https://cdn.example/movie.mp4', audioLanguage: 'pl',
  };
  const out = await finalizeStreamPipeline([
    direct,
    { ...direct },
    { name: 'Embed', externalUrl: 'https://embed.example/movie' },
  ], { validateMs: 0, languages: ['pl'] }, { truncated: true });

  assert.equal(out.length, 1);
  assert.equal(out[0].url, direct.url);
  assert.equal(out[0].audioLanguage, 'pl');
  assert.match(out[0].name, /Polski/);
  assert.equal(out.truncated, true);
  assert.equal(Object.keys(out).includes('truncated'), false);
  assert.equal(JSON.stringify(out).includes('truncated'), false);
});
