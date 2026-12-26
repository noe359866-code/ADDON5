// Configuración de idiomas de audio (src/languages.js): normalización,
// detección por stream, afinidad de fuentes latinas, etiquetado del nombre
// y ordenación/filtro por STREAM_LANGUAGES / STREAM_ONLY_LANGUAGES.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLanguage, parseLanguageConfig, streamLanguageOf,
  annotateStreamLanguage, orderStreamsByLanguage, filterStreamsByLanguage,
  languageConfigOf, applyLanguageConfig, LANGUAGE_LABELS,
  userLanguageConfig, parseUserConfigSegment, parseProvidersValue,
} from '../src/languages.js';
import { EXTRA_PROVIDERS, resolveStreams } from '../src/resolve.js';
import { resolveUnlimplay, extractFinalizePlayerEntries } from '../src/unlimplay.js';
import { parseZoryvaExtract } from '../src/zoryva.js';

test('normalizeLanguage: códigos, nombres y variantes regionales', () => {
  const cases = [
    ['es', 'es'], ['Latino', 'es'], ['CASTELLANO', 'es'], ['español latino', 'es'],
    ['es-MX', 'es'], ['es_419', 'es'], ['Spanish', 'es'],
    ['en', 'en'], ['English', 'en'], ['inglés', 'en'], ['en-US', 'en'],
    ['hi', 'hi'], ['Hindi', 'hi'], ['hi-IN', 'hi'],
    ['ta', 'ta'], ['Tamil', 'ta'], ['te', 'te'], ['Telugu', 'te'],
    ['ml', 'ml'], ['Malayalam', 'ml'], ['kn', 'kn'], ['Kannada', 'kn'],
    ['bn', 'bn'], ['Bengali', 'bn'], ['pa', 'pa'], ['Punjabi', 'pa'],
    ['pl', 'pl'], ['Polish', 'pl'], ['polski', 'pl'], ['Polaco', 'pl'],
    ['klingon', ''], ['', ''], [null, ''], ['1080p', ''],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(normalizeLanguage(raw), expected, String(raw));
  }
});

test('parseLanguageConfig: lista con nombres, repetidos e inválidos', () => {
  assert.deepEqual(parseLanguageConfig('es,en'), ['es', 'en']);
  assert.deepEqual(parseLanguageConfig('latino, English, hindi'), ['es', 'en', 'hi']);
  assert.deepEqual(parseLanguageConfig('es,es,ta'), ['es', 'ta']);
  assert.deepEqual(parseLanguageConfig('klingon,x1'), []);
  assert.deepEqual(parseLanguageConfig(['hi', 'ta']), ['hi', 'ta']);
  assert.deepEqual(parseLanguageConfig(''), []);
  assert.deepEqual(parseLanguageConfig('polski, en'), ['pl', 'en']);
  assert.deepEqual(parseLanguageConfig('pl'), ['pl']);
  assert.deepEqual(parseLanguageConfig(undefined), []);
});

test('streamLanguageOf: campo declarado > palabra del nombre/título > afinidad', () => {
  assert.equal(streamLanguageOf({ name: 'Zoryva · MKV', audioLanguage: 'hi' }), 'hi');
  assert.equal(streamLanguageOf({ name: 'Cuevana3K · HLS', title: 'Latino · FileMoon' }), 'es');
  assert.equal(streamLanguageOf({ name: 'Cinejoy · HLS · Hindi' }), 'hi');
  assert.equal(streamLanguageOf({ name: 'Unlimplay · HLS' }), 'es', 'afinidad latina');
  assert.equal(streamLanguageOf({ name: 'HomeCine · MP4' }), 'es', 'afinidad latina');
  assert.equal(streamLanguageOf({ name: 'GnulaHD · HLS' }), 'es', 'afinidad latina');
  assert.equal(streamLanguageOf({ name: 'Kaizoku · HLS · 1080p' }), '', 'sin declarar');
  assert.equal(streamLanguageOf({ name: 'Mapple · MP4', audioLanguage: 'ta' }), 'ta');
});

test('annotateStreamLanguage: fija el código y añade la etiqueta una sola vez', () => {
  const latino = { name: 'Unlimplay · HLS', title: 'Película' };
  assert.equal(annotateStreamLanguage(latino), 'es');
  assert.equal(latino.audioLanguage, 'es');
  assert.equal(latino.name, 'Unlimplay · HLS · Latino');
  annotateStreamLanguage(latino);
  assert.equal(latino.name, 'Unlimplay · HLS · Latino', 'idempotente');

  const castellano = { name: 'PoseidonHD · Castellano · HLS', title: 'Castellano · VOE', audioLanguage: 'es' };
  assert.equal(annotateStreamLanguage(castellano), 'es');
  assert.equal(castellano.name, 'PoseidonHD · Castellano · HLS', 'no añade Latino si ya dice Castellano');

  const hindi = { name: 'Zoryva · HLS · 1080p', audioLanguage: 'hi' };
  annotateStreamLanguage(hindi);
  assert.equal(hindi.name, 'Zoryva · HLS · 1080p · Hindi');

  const unknown = { name: 'Kaizoku · HLS' };
  assert.equal(annotateStreamLanguage(unknown), '');
  assert.equal(unknown.name, 'Kaizoku · HLS');
  assert.equal(unknown.audioLanguage, undefined);
});

test('orderStreamsByLanguage: preferidos primero (en orden), luego desconocidos, luego el resto', () => {
  const streams = [
    { name: 'A · English', audioLanguage: 'en' },
    { name: 'B · HLS' },
    { name: 'C · Latino', audioLanguage: 'es' },
    { name: 'D · Hindi', audioLanguage: 'hi' },
    { name: 'E · MP4' },
  ];
  const ordered = orderStreamsByLanguage(streams, ['es', 'en']);
  assert.deepEqual(ordered.map((s) => s.name), [
    'C · Latino', 'A · English', 'B · HLS', 'E · MP4', 'D · Hindi',
  ]);
  // Sin preferencia no se toca el orden.
  assert.deepEqual(orderStreamsByLanguage(streams, []).map((s) => s.name), streams.map((s) => s.name));
  assert.equal(LANGUAGE_LABELS.es, 'Latino');
});

test('filterStreamsByLanguage: solo deja desconocidos y de la lista', () => {
  const streams = [
    { name: 'A · English', audioLanguage: 'en' },
    { name: 'B · HLS' },
    { name: 'C · Latino', audioLanguage: 'es' },
    { name: 'D · Hindi', audioLanguage: 'hi' },
  ];
  assert.deepEqual(filterStreamsByLanguage(streams, ['es']).map((s) => s.name), ['B · HLS', 'C · Latino']);
  assert.deepEqual(filterStreamsByLanguage(streams, []), streams);
});

test('languageConfigOf: opts mandan sobre el entorno', () => {
  const saved = process.env.STREAM_LANGUAGES;
  const savedOnly = process.env.STREAM_ONLY_LANGUAGES;
  try {
    process.env.STREAM_LANGUAGES = 'en,hi';
    process.env.STREAM_ONLY_LANGUAGES = 'en';
    assert.deepEqual(languageConfigOf({}), { preferred: ['en', 'hi'], only: ['en'] });
    assert.deepEqual(languageConfigOf({ languages: 'ta', onlyLanguages: ['es'] }), { preferred: ['ta'], only: ['es'] });
  } finally {
    if (saved === undefined) delete process.env.STREAM_LANGUAGES;
    else process.env.STREAM_LANGUAGES = saved;
    if (savedOnly === undefined) delete process.env.STREAM_ONLY_LANGUAGES;
    else process.env.STREAM_ONLY_LANGUAGES = savedOnly;
  }
});

// ——— Integración con el resolver (proveedores simulados) ———

test('resolveStreams etiqueta y ordena por idioma configurado', async () => {
  EXTRA_PROVIDERS.stubenglish = async () => [{ name: 'StubEnglish · HLS', title: 'Stub', url: 'https://cdn.example/en.m3u8', audioLanguage: 'en' }];
  EXTRA_PROVIDERS.stublatino = async () => [{ name: 'Unlimplay · HLS', title: 'Stub', url: 'https://cdn.example/es.m3u8' }];
  EXTRA_PROVIDERS.stubunknown = async () => [{ name: 'StubX · MP4', title: 'Stub', url: 'https://cdn.example/x.mp4' }];
  try {
    const providers = ['stubenglish', 'stublatino', 'stubunknown'];
    const base = { providers, validateMs: 0 };

    const plain = await resolveStreams('movie', 'tt0000001', base);
    assert.equal(plain[0].name, 'StubEnglish · HLS · English', 'etiqueta siempre que se conoce');
    assert.equal(plain[1].name, 'Unlimplay · HLS · Latino');

    const ordered = await resolveStreams('movie', 'tt0000001', { ...base, languages: ['es'] });
    // Preferido (es) → sin etiquetar → idioma conocido no preferido.
    assert.deepEqual(ordered.map((s) => s.name), [
      'Unlimplay · HLS · Latino', 'StubX · MP4', 'StubEnglish · HLS · English',
    ]);

    const only = await resolveStreams('movie', 'tt0000001', { ...base, onlyLanguages: ['es'] });
    assert.deepEqual(only.map((s) => s.name), ['Unlimplay · HLS · Latino', 'StubX · MP4']);
  } finally {
    delete EXTRA_PROVIDERS.stubenglish;
    delete EXTRA_PROVIDERS.stublatino;
    delete EXTRA_PROVIDERS.stubunknown;
  }
});

test('applyLanguageConfig deja traza de la ordenación y el filtro', () => {
  const trace = [];
  const out = applyLanguageConfig([
    { name: 'A · English', audioLanguage: 'en' },
    { name: 'B · Latino', audioLanguage: 'es' },
  ], { languages: 'es,en', onlyLanguages: 'es,en' }, trace);
  assert.deepEqual(out.map((s) => s.name), ['B · Latino', 'A · English']);
  assert.ok(trace.some((line) => line.includes('preferencia es,en')), trace.join(' | '));
});

// ——— Proveedores reales: Unlimplay por categorías y Zoryva por audioLabel ———

test('Unlimplay: la categoría de finalizePlayer fija el idioma de cada servidor', () => {
  const html = '<script>finalizePlayer({ latino: { voe: "https://voe.example/e/aaa" }, '
    + 'subtitulado: { filemoon: "https://filemoon.example/e/bbb" }, '
    + 'castellano: { streamwish: "https://wish.example/e/ccc" } });</script>';
  assert.deepEqual(extractFinalizePlayerEntries(html), [
    { url: 'https://voe.example/e/aaa', language: 'es' },
    { url: 'https://filemoon.example/e/bbb', language: 'en' },
    { url: 'https://wish.example/e/ccc', language: 'es' },
  ]);
});

test('Zoryva: audioLabel Hindi/Tamil se conserva como código', () => {
  const { entries } = parseZoryvaExtract({
    videos: [
      { url: 'https://cdn.zv.example/hi.mkv', type: 'mkv', audioLabel: 'Hindi' },
      { url: 'https://cdn.zv.example/ta.mp4', type: 'mp4', audioLanguage: 'ta' },
      { url: 'https://cdn.zv.example/x.mp4', type: 'mp4' },
    ],
  }, 'https://zoryva.me');
  assert.deepEqual(entries.map((e) => e.language), ['hi', 'ta', '']);
});

test('Unlimplay directo: subtitulado→English y latino→Latino tras el resolver', async () => {
  const html = '<script>const ULP_SESSION_TOKEN = "tok_ulplaysession0123456789abcdef";'
    + 'finalizePlayer({ latino: { voe: "https://voe.example/e/aaa" }, subtitulado: { filemoon: "https://filemoon.example/e/bbb" } });</script>';
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/f/embed/')) return new Response(html, { headers: { 'content-type': 'text/html' } });
    if (url.pathname === '/f.php') {
      const asked = JSON.parse(init.body).url;
      const stream = asked.includes('voe') ? 'https://cdn.ulp.example/latino.m3u8' : 'https://cdn.ulp.example/subt.m3u8';
      return new Response(JSON.stringify({ streams: [stream] }), { headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`ruta no simulada ${url.pathname}`);
  };
  const direct = await resolveUnlimplay('movie', 'tt0137523', { fetchImpl });
  const byUrl = Object.fromEntries(direct.map((s) => [s.url, s]));
  assert.equal(byUrl['https://cdn.ulp.example/latino.m3u8'].audioLanguage, 'es');
  assert.equal(byUrl['https://cdn.ulp.example/subt.m3u8'].audioLanguage, 'en');

  const ordered = applyLanguageConfig(direct, { languages: ['en'] });
  assert.equal(ordered[0].url, 'https://cdn.ulp.example/subt.m3u8');
  assert.match(ordered[0].name, /English/);
  assert.match(ordered[1].name, /Latino/);
});

// ——— Configuración por usuario (segmento {config} de la URL de Stremio) ———

test('userLanguageConfig: claves presentes aunque queden vacías; null si no es objeto', () => {
  assert.deepEqual(userLanguageConfig({ languages: 'es,en' }), { languages: ['es', 'en'] });
  assert.deepEqual(userLanguageConfig({ languages: 'auto' }), { languages: [] }, 'auto limpia la preferencia');
  assert.deepEqual(userLanguageConfig({ onlyLanguages: 'es' }), { onlyLanguages: ['es'] });
  assert.deepEqual(userLanguageConfig({}), {});
  assert.equal(userLanguageConfig(null), null);
  assert.equal(userLanguageConfig('es,en'), null);
  assert.equal(userLanguageConfig(['es']), null);
});

test('parseUserConfigSegment: acepta el JSON del segmento y rechaza basura', () => {
  const segment = encodeURIComponent(JSON.stringify({ languages: 'hi,ta', onlyLanguages: 'none' }));
  assert.deepEqual(parseUserConfigSegment(decodeURIComponent(segment)), { languages: ['hi', 'ta'], onlyLanguages: [] });
  assert.equal(parseUserConfigSegment('no-es-json'), null);
  assert.equal(parseUserConfigSegment(''), null);
  assert.equal(parseUserConfigSegment(undefined), null);
  assert.equal(parseUserConfigSegment('x'.repeat(5000)), null, 'segmento enorme se ignora');
});

test('config de usuario: providers se normaliza, deduplica y valida', () => {
  assert.deepEqual(parseProvidersValue('Movy, oneflow, movy, bad-name!, 4movie'), ['movy', 'oneflow', '4movie']);
  assert.deepEqual(parseProvidersValue(''), []);
  assert.deepEqual(parseProvidersValue(['a', 'b']), ['a', 'b']);
  const segment = JSON.stringify({ providers: 'bikiniflix,sevenmovies' });
  assert.deepEqual(parseUserConfigSegment(segment)?.providers, ['bikiniflix', 'sevenmovies']);
  assert.deepEqual(parseUserConfigSegment(JSON.stringify({ languages: 'es' })), { languages: ['es'] });
});
