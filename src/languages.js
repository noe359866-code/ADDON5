// Idiomas de audio: normalización, detección por stream y configuración.
//
// Cada sitio «habla» un idioma principal: Unlimplay y la familia Cuevana
// (Cuevana3K, HomeCine, Cuevana3) y GnulaHD son de español latino; lo
// demás suele ser inglés, y algunos catálogos (Zoryva, CineSrc) etiquetan
// el audio por servidor (Hindi, Tamil, Telugu…). Este módulo:
//   1. normaliza cualquier etiqueta («Latino», «es-MX», «Hindi»…) a código;
//   2. detecta el idioma de cada stream (campo audioLanguage si el
//      proveedor lo trae, si no el nombre/título, si no la afinidad de la
//      fuente: Unlimplay/Cuevana*/HomeCine/GnulaHD → es);
//   3. etiqueta el nombre («Unlimplay · HLS · Latino») y, si el operador
//      configura STREAM_LANGUAGES (p. ej. «es,en»), ordena primero los
//      idiomas preferidos; con STREAM_ONLY_LANGUAGES descarta los streams
//      cuyo idioma conocido no esté en la lista (los sin etiquetar pasan).
//
// Códigos aceptados en la configuración: es, en, hi, ta, te, ml, kn, bn,
// pa, mr, gu, ur, pt, fr, de, it, ja, ko, zh, ru, ar, tr, pl (y sus nombres
// en español o inglés: latino, english, hindi, tamil…).

export const LANGUAGE_LABELS = {
  es: 'Latino',
  en: 'English',
  hi: 'Hindi',
  ta: 'Tamil',
  te: 'Telugu',
  ml: 'Malayalam',
  kn: 'Kannada',
  bn: 'Bengali',
  pa: 'Punjabi',
  mr: 'Marathi',
  gu: 'Gujarati',
  ur: 'Urdu',
  pt: 'Português',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
  ja: '日本語',
  ko: '한국어',
  zh: '中文',
  ru: 'Русский',
  ar: 'العربية',
  tr: 'Türkçe',
  pl: 'Polski',
};

const LANGUAGE_NAMES = new Map(Object.entries({
  // Español (latino y castellano son el mismo código de audio doblado).
  es: ['es', 'spanish', 'español', 'espanol', 'latino', 'castellano', 'castilla', 'lat', 'spa', 'es-419', 'español latino', 'latino neutral'],
  en: ['en', 'english', 'inglés', 'ingles', 'eng', 'en-us', 'en-gb', 'original'],
  hi: ['hi', 'hindi', 'hin'],
  ta: ['ta', 'tamil', 'tam'],
  te: ['te', 'telugu', 'tel'],
  ml: ['ml', 'malayalam', 'mal'],
  kn: ['kn', 'kannada', 'kan'],
  bn: ['bn', 'bengali', 'bangla', 'ben'],
  pa: ['pa', 'punjabi', 'pan'],
  mr: ['mr', 'marathi', 'mar'],
  gu: ['gu', 'gujarati', 'guj'],
  ur: ['ur', 'urdu', 'urd'],
  pt: ['pt', 'portuguese', 'portugués', 'portugues', 'por'],
  fr: ['fr', 'french', 'francés', 'frances', 'fra', 'fre'],
  de: ['de', 'german', 'alemán', 'aleman', 'deu', 'ger'],
  it: ['it', 'italian', 'italiano', 'ita'],
  ja: ['ja', 'japanese', 'japonés', 'japones', 'jpn'],
  ko: ['ko', 'korean', 'coreano', 'kor'],
  zh: ['zh', 'chinese', 'chino', 'zho', 'chi'],
  ru: ['ru', 'russian', 'ruso', 'rus'],
  ar: ['ar', 'arabic', 'árabe', 'arabe', 'ara'],
  tr: ['tr', 'turkish', 'turco', 'tur'],
  pl: ['pl', 'polish', 'polaco', 'polski', 'polsku', 'pol'],
}).flatMap(([code, names]) => names.map((name) => [name, code])));

function fold(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Texto libre («Latino», «ENGLISH», «hi-IN») → código de idioma o ''. */
export function normalizeLanguage(raw) {
  const text = fold(raw);
  if (!text) return '';
  if (LANGUAGE_NAMES.has(text)) return LANGUAGE_NAMES.get(text);
  // Variantes regionales: «es-mx», «en_us», «hindi (original)»…
  const head = text.split(/[^a-z0-9]+/).filter(Boolean)[0] || '';
  if (LANGUAGE_NAMES.has(head)) return LANGUAGE_NAMES.get(head);
  const region = text.match(/^([a-z]{2})[-_][a-z0-9]+$/);
  if (region && LANGUAGE_NAMES.has(region[1])) return LANGUAGE_NAMES.get(region[1]);
  return '';
}

/** Config («es,en» / «latino, english» / ['hi','ta']) → códigos sin repetir. */
export function parseLanguageConfig(value) {
  const parts = Array.isArray(value)
    ? value.flatMap((item) => String(item ?? '').split(/[,\s;|]+/))
    : String(value ?? '').split(/[,\s;|]+/);
  const codes = [];
  for (const part of parts) {
    const code = normalizeLanguage(part);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

// ——— Idioma de los proveedores ———
//
// La configuración del usuario ya no elige proveedores uno a uno: elige un
// idioma («Latino (español)», inglés, polaco, cine indio…) y el servidor
// activa el conjunto de proveedores de ese idioma. En el enlace personal solo
// viaja el código de idioma; la lista de proveedores vive en el servidor y se
// anuncia únicamente en la web.
//
// `4movie` es el primario multiaudio de los IDs IMDb/TMDb: entra en los
// conjuntos que lo necesitan para que un `tt…`/`tmdb:…` siga resolviendo. En
// polaco no está: el usuario que pide polaco quiere solo los catálogos polacos.
export const PROVIDER_LANGUAGES = Object.freeze({
  es: Object.freeze([
    '4movie', 'cinesrc', 'gnulahd', 'cuevana', 'poseidonhd', 'lamovie',
    'pelispanda', 'entrepeliculas', 'megadede', 'cinecalidad', 'pelis182',
    'hackstore', 'vimeus', 'fanpelis', 'flixlatam', 'pelispedia',
    'pelisplushd', 'repelis24', 'moviemaster',
    // Latinos condicionales (opt-in): se activan al pedir latino.
    'pelisjuanita', 'cine24h', 'kimera',
  ]),
  en: Object.freeze([
    '4movie', 'cinesrc', 'cinemaos', 'svstream', 'cyneva', 'sevenmovies',
    'movy', 'oneflow', 'moviebox', 'netnaija', 'm2box', 'netmirror',
    'officialmoviebox', 'vidfast', 'hdhub4u', '4khdhub', 'uniquestream',
    'vidsrc', 'cinejoy', 'kaizoku', 'framextv', 'mapple', 'moanatv',
    'movienerds', 'vixsrc', 'candlestream', 'bikiniflix', 'hdplay4u',
  ]),
  pl: Object.freeze(['vestroiakr', 'bajeczki24', 'archiveorg', 'cdapl']),
  hi: Object.freeze(['4movie', 'hdplay4u', 'moanatv', 'hdhub4u', '4khdhub']),
});

const PROVIDER_LANGUAGE_CODES = Object.keys(PROVIDER_LANGUAGES);
// Valores del campo `providerLanguage` del manifiesto y de la web.
export const PROVIDER_LANGUAGE_OPTIONS = Object.freeze(['auto', ...PROVIDER_LANGUAGE_CODES]);
// Idiomas del subcontinente: todos pertenecen al conjunto «cine indio».
const INDIAN_LANGUAGES = new Set(['hi', 'ta', 'te', 'ml', 'kn', 'bn', 'pa', 'mr', 'gu', 'ur']);

/**
 * Valor de `providerLanguage` («auto», «latino», «english», «pl», «hindi»…) →
 * código de idioma de proveedores ('es', 'en', 'pl', 'hi') o '' (automático /
 * desconocido: se usa la lista del servidor como siempre).
 */
export function providerLanguageOf(raw) {
  const text = fold(raw);
  if (!text) return '';
  if (['auto', 'automatico', 'automatic', 'todos', 'all', 'any', 'cualquiera'].includes(text)) return '';
  if (['indian', 'india', 'indio', 'indiancinema', 'cine indio', 'cineindio', 'bollywood'].includes(text)) return 'hi';
  const code = normalizeLanguage(raw);
  if (!code) return '';
  if (INDIAN_LANGUAGES.has(code)) return 'hi';
  return PROVIDER_LANGUAGE_CODES.includes(code) ? code : '';
}

/** Conjunto de proveedores de un idioma de proveedores (copia vacía si no hay). */
export function providersForLanguage(code) {
  const key = providerLanguageOf(code) || String(code ?? '').trim().toLowerCase();
  const list = Object.hasOwn(PROVIDER_LANGUAGES, key) ? PROVIDER_LANGUAGES[key] : null;
  return list ? [...list] : [];
}

// Afinidad de las fuentes latinas: su audio es español doblado salvo que
// el servidor concreto diga otra cosa (Unlimplay «subtitulado» = inglés).
const LATINO_AFFINITY = /^(?:Unlimplay|Cuevana3K|HomeCine|GnulaHD|PoseidonHD|LaMovie|Pelispanda|EntrePeliculas|MegaDede|CineCalidad|FanPelis|FlixLatam)\b/i;

// Palabras que delatan el idioma en un nombre/título ya montado.
const LABEL_HINTS = [
  [/latino|castellano|español|espanol/i, 'es'],
  [/\benglish\b|inglés|ingles/i, 'en'],
  [/\bhindi\b/i, 'hi'],
  [/\btamil\b/i, 'ta'],
  [/\btelugu\b/i, 'te'],
  [/\bmalayalam\b/i, 'ml'],
  [/\bkannada\b/i, 'kn'],
  [/\bbengali\b|bangla/i, 'bn'],
  [/\bpunjabi\b/i, 'pa'],
  [/\bmarathi\b/i, 'mr'],
  [/\bgujarati\b/i, 'gu'],
  [/\burdu\b/i, 'ur'],
  [/\bportuguês|portugués|portugues\b/i, 'pt'],
  [/\bfrançais|francés|frances\b/i, 'fr'],
  [/\bdeutsch|alemán|aleman\b/i, 'de'],
  [/\bitaliano\b/i, 'it'],
];

/**
 * Idioma de audio de un stream: el campo `audioLanguage` si el proveedor
 * lo fijó; si no, la palabra del nombre/título («Latino», «Hindi»…); si no,
 * la afinidad de la fuente (latinoleída del nombre del proveedor).
 * Devuelve el código ('es', 'en', 'hi'…) o '' si no se sabe.
 */
export function streamLanguageOf(stream) {
  if (!stream || typeof stream !== 'object') return '';
  const declared = normalizeLanguage(stream.audioLanguage);
  if (declared) return declared;
  const text = `${stream.name || ''} ${stream.title || ''}`;
  for (const [pattern, code] of LABEL_HINTS) {
    if (pattern.test(text)) return code;
  }
  if (LATINO_AFFINITY.test(String(stream.name || ''))) return 'es';
  return '';
}

/**
 * Etiqueta el stream: fija `audioLanguage` y añade «· Latino» (su etiqueta)
 * al nombre si aún no lleva esa palabra. Idempotente. Devuelve el código.
 */
export function annotateStreamLanguage(stream) {
  const code = streamLanguageOf(stream);
  if (!code) return '';
  stream.audioLanguage = code;
  const label = LANGUAGE_LABELS[code] || code;
  const name = String(stream.name || '');
  // Palabra completa (para que «StubEnglish» no cuente como ya etiquetado).
  const labelPattern = new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  // En español la etiqueta genérica es «Latino»: si el nombre ya nombra la
  // variante real (Latino o Castellano) no se añade la otra.
  const alreadyVariant = code === 'es' && /\b(latino|castellano)\b/i.test(name);
  if (name && !alreadyVariant && !labelPattern.test(name)) {
    stream.name = `${name} · ${label}`;
  }
  return code;
}

/** Estable: preferidos (en el orden dado) → sin etiquetar → resto. */
export function orderStreamsByLanguage(streams, preferred) {
  const list = parseLanguageConfig(preferred);
  if (!list.length || !Array.isArray(streams) || streams.length < 2) return streams;
  const rank = (stream) => {
    const code = streamLanguageOf(stream);
    if (!code) return list.length; // desconocido: tras los preferidos
    const index = list.indexOf(code);
    return index >= 0 ? index : list.length + 1; // conocido no preferido: al final
  };
  return streams
    .map((stream, index) => ({ stream, index, rank: rank(stream) }))
    .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
    .map((entry) => entry.stream);
}

/** Descarta streams cuyo idioma conocido no esté en la lista; los demás pasan. */
export function filterStreamsByLanguage(streams, only) {
  const list = parseLanguageConfig(only);
  if (!list.length || !Array.isArray(streams)) return streams;
  return streams.filter((stream) => {
    const code = streamLanguageOf(stream);
    return !code || list.includes(code);
  });
}

/**
 * Config efectiva: opts manda sobre el entorno. `languages` = orden de
 * preferencia; `onlyLanguages` = filtro estricto.
 */
export function languageConfigOf(opts = {}) {
  const envPreferred = process.env.STREAM_LANGUAGES || '';
  const envOnly = process.env.STREAM_ONLY_LANGUAGES || '';
  return {
    preferred: parseLanguageConfig(opts.languages ?? opts.streamLanguages ?? envPreferred),
    only: parseLanguageConfig(opts.onlyLanguages ?? opts.streamOnlyLanguages ?? envOnly),
  };
}

/**
 * Aplica la configuración de idiomas a la lista ya deduplicada y sin
 * embeds: filtra (si toca), etiqueta los nombres y ordena (si toca).
 * Devuelve la lista resultante.
 */
export function applyLanguageConfig(streams, opts = {}, trace = null) {
  if (!Array.isArray(streams) || !streams.length) return streams;
  const { preferred, only } = languageConfigOf(opts);
  let out = streams;
  if (only.length) {
    const before = out.length;
    out = filterStreamsByLanguage(out, only);
    if (Array.isArray(trace) && out.length !== before) {
      trace.push(`idiomas: solo ${only.join(',')} (${before - out.length} descartados)`);
    }
  }
  for (const stream of out) annotateStreamLanguage(stream);
  if (preferred.length) {
    out = orderStreamsByLanguage(out, preferred);
    if (Array.isArray(trace)) trace.push(`idiomas: preferencia ${preferred.join(',')}`);
  }
  return out;
}

// ——— Configuración por usuario (Stremio) ———
//
// Cada usuario puede fijar SUS idiomas en su propia instalación: Stremio
// guarda el objeto de configuración en la URL del add-on como segmento
// `/{config}/manifest.json` y `/{config}/stream/…`, donde {config} es
// `encodeURIComponent(JSON.stringify(config))`. Esas claves mandan sobre
// las variables del servidor (STREAM_LANGUAGES); en la misma petición, el
// override ?lang= de la web manda sobre ambas.

/**
 * Objeto de configuración del usuario → { languages?, onlyLanguages? } con
 * códigos ya normalizados. Una clave presente vale aunque quede vacía
 * (‘auto’/‘none’ = sin preferencia, que limpia el defecto del servidor).
 * null si no es un objeto válido.
 */
/** Lista de proveedores de la config (string «a,b» o array) normalizada. */
export function parseProvidersValue(value) {
  const raw = Array.isArray(value) ? value.join(',') : String(value ?? '');
  const out = [];
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase();
    if (/^[a-z0-9]+$/.test(name) && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 64);
}

export function userLanguageConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const out = {};
  if (Object.hasOwn(config, 'languages')) out.languages = parseLanguageConfig(config.languages);
  if (Object.hasOwn(config, 'onlyLanguages')) out.onlyLanguages = parseLanguageConfig(config.onlyLanguages);
  // Idioma de proveedores: un código corto ('es', 'en', 'pl', 'hi' o 'auto').
  // La lista de proveedores de cada idioma vive en el servidor y no viaja en
  // el enlace personal (solo se muestra en la web).
  if (Object.hasOwn(config, 'providerLanguage')) {
    out.providerLanguage = providerLanguageOf(config.providerLanguage) || 'auto';
  }
  // Compatibilidad con enlaces guardados del selector antiguo de proveedores
  // uno a uno: se sigue aceptando, pero la web ya no lo genera.
  if (Object.hasOwn(config, 'providers')) out.providers = parseProvidersValue(config.providers);
  // Presentación (nombre/calidad/peso con halo): solo modos conocidos. La
  // normalización fina vive en presentation.js; aquí basta con no aceptar
  // cualquier cadena que llegue por la URL del add-on.
  if (Object.hasOwn(config, 'halo')) {
    const value = String(config.halo || '').trim().toLowerCase().slice(0, 16);
    const mode = { full: 'full', on: 'full', halo: 'full', bonito: 'full', full_name: 'full',
      compact: 'compact', simple: 'compact', limpio: 'compact',
      off: 'off', none: 'off', no: 'off', 0: 'off', false: 'off' }[value];
    if (mode) out.halo = mode;
  }
  // Rescate de bloqueados por IP: cuántos streams probar por proveedor cuando
  // la sonda del servidor recibe 403/timeout. 0 = no entregar ninguno.
  if (Object.hasOwn(config, 'blocked')) {
    const n = Number(String(config.blocked ?? '').trim());
    if (Number.isFinite(n) && n >= 0) out.blocked = Math.min(Math.floor(n), 8);
  }
  return out;
}

/** Segmento {config} de la URL → configuración de idiomas o null. */
export function parseUserConfigSegment(segment) {
  const raw = String(segment || '');
  if (!raw || raw.length > 4096) return null;
  try {
    return userLanguageConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}
