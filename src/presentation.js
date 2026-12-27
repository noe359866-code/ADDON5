// Presentación de los streams: nombre, calidad, peso y halo.
//
// Los adaptadores entregan lo que saben (a veces solo «4movie · HLS»); aquí,
// como última etapa del pipeline, la lista se vuelve a componer con la
// información que el usuario necesita para elegir:
//
//   · calidad  — la altura real del vídeo (1080p, 720p, 4K…). Sale de la
//     sonda (RESOLUTION del master HLS), del nombre/título del proveedor o de
//     un `height` explícito; nunca se inventa a partir de un año.
//   · peso     — el tamaño del archivo cuando se conoce de verdad (la sonda
//     lee Content-Range/Content-Length del archivo) o, en HLS, el peso
//     aproximado por hora calculado con el BANDWIDTH declarado por el master.
//   · nombre   — el título del contenido y el proveedor, sin perder el
//     episodio (S01E02) ni el idioma que ya etiquetó languages.js.
//   · halo     — un adorno ligero (✦ + emoji por dato) para que la fila se
//     lea de un vistazo en Stremio, con el peso y la calidad delante.
//
// Tres modos, configurables por usuario (manifest `halo`), por servidor
// (STREAM_HALO) o por opción (`{ halo }`):
//
//   full     (defecto del servidor)  «✦ 4movie · 1080p · 1.4 GB»
//   compact  sin adornos             «4movie · 1080p · 1.4 GB»
//   off      deja nombre y título del proveedor tal cual
//
// Los datos que descubre la sonda viajan en una propiedad Symbol (nunca se
// serializa a JSON): así no ensucian la respuesta de Stremio ni la caché y
// siguen disponibles para esta etapa, que corre justo después.
import { UNVERIFIED_CHIP, hlsInfo, isUnverifiedStream, knownHeightLabel, qualityOf } from './provider-common.js';
import { LANGUAGE_LABELS, normalizeLanguage } from './languages.js';

/** Metadatos de sonda/entrega que no deben salir en el JSON del add-on. */
export const HALO_META = Symbol.for('raptor.halo.meta');

export const HALO_MODES = ['full', 'compact', 'off'];

// Glifo del halo: una estrella de cuatro puntas, discreta en cualquier tema.
const HALO_GLYPH = '✦';

const FORMAT_WORDS = new Set(['HLS', 'DASH', 'MP4', 'M4V', 'MKV', 'WEBM', 'MOV', 'AVI', 'MPEG', 'M2TS', 'MTS', 'TS', 'OGV', 'WMV', 'FLV', 'F4V']);
const QUALITY_WORD = /^(?:4k|uhd|fhd|hd|sd|\d{3,4}p)$/i;
const SIZE_WORD = /^\d+(?:[.,]\d+)?\s*(?:tb|gb|mb|kb|b)(?:\s*\/\s*h)?$/i;
const SIZE_FIND = /(\d+(?:[.,]\d+)?)\s*(tb|gb|mb|kb|b)\b(?:\s*\/\s*h)?/i;
const EPISODE_WORD = /^(?:s\d{1,2}\s*e\d{1,3}|t\d{1,2}\s*e\d{1,3}|ep\.?\s*\d{1,3}|\d{1,2}x\d{1,3})$/i;

const SIZE_UNITS = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

const LANGUAGE_WORDS = new Map(
  Object.entries({
    es: ['latino', 'castellano', 'español', 'espanol', 'spanish', 'es'],
    en: ['english', 'inglés', 'ingles', 'en'],
    hi: ['hindi'], ta: ['tamil'], te: ['telugu'], ml: ['malayalam'], kn: ['kannada'],
    bn: ['bengali', 'bangla'], pa: ['punjabi'], mr: ['marathi'], gu: ['gujarati'],
    ur: ['urdu'], pt: ['português', 'portugues', 'portuguese', 'dublado'], fr: ['français', 'frances', 'french'],
    de: ['deutsch', 'aleman', 'german'], it: ['italiano', 'italian'], ja: ['日本語', 'japones'],
    ko: ['한국어', 'coreano'], zh: ['中文', 'chino'], ru: ['русский', 'ruso'], ar: ['العربية', 'arabe'],
    tr: ['türkçe', 'turco'], pl: ['polski', 'polaco'],
  }).flatMap(([code, words]) => words.map((word) => [word.toLowerCase(), code])),
);

function fold(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Modo de halo válido a partir de cualquier entrada; '' si no se reconoce. */
export function normalizeHaloMode(value) {
  const text = fold(value);
  if (!text || text === 'auto' || text === 'default') return '';
  if (['off', 'no', 'none', 'false', '0', 'plain', 'apagado'].includes(text)) return 'off';
  if (['compact', 'simple', 'plain-name', 'limpio'].includes(text)) return 'compact';
  if (['full', 'on', 'yes', 'true', '1', 'halo', 'bonito', 'pretty'].includes(text)) return 'full';
  return '';
}

/**
 * Modo efectivo: la opción del usuario manda sobre el entorno del servidor.
 * Sin ninguno de los dos, el add-on no toca los nombres (los adaptadores y
 * sus pruebas siguen viendo lo que ellos construyeron); el servidor HTTP fija
 * `halo: 'full'` por defecto, así que las instalaciones reales sí lo traen.
 */
export function haloModeOf(opts = {}) {
  const explicit = normalizeHaloMode(opts.halo ?? opts.streamHalo);
  if (explicit) return explicit;
  const env = normalizeHaloMode(process.env.STREAM_HALO);
  if (env) return env;
  return '';
}

/** Bytes → «1.4 GB» / «812 MB» / «640 KB». Vacío si no es un tamaño válido. */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const decimals = size >= 100 ? 0 : 1;
  const text = size.toFixed(decimals).replace(/\.0+$/, '');
  return `${text} ${units[index]}`;
}

/** «1.4 GB», «700mb», «1,4 GB/h»… → bytes (o null). */
export function parseSize(text) {
  const match = String(text ?? '').match(SIZE_FIND);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.'));
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(amount) || amount <= 0 || !SIZE_UNITS[unit]) return null;
  return Math.round(amount * SIZE_UNITS[unit]);
}

/** Peso por hora a partir de un bitrate en bits/s («≈2.6 GB/h»). */
export function formatHourlyRate(bitsPerSecond) {
  const bps = Number(bitsPerSecond);
  if (!Number.isFinite(bps) || bps <= 0) return '';
  const bytesPerHour = (bps * 3600) / 8;
  const text = formatBytes(bytesPerHour);
  return text ? `≈${text}/h` : '';
}

function setHaloMeta(stream, meta) {
  Object.defineProperty(stream, HALO_META, {
    value: meta, enumerable: false, configurable: true, writable: true,
  });
}

export function haloMetaOf(stream) {
  return stream && typeof stream === 'object' ? stream?.[HALO_META] || null : null;
}

/** Añade metadatos no serializables al stream (tamaño exacto, altura, bitrate). */
export function annotateHaloMeta(stream, patch) {
  if (!stream || typeof stream !== 'object' || !patch || typeof patch !== 'object') return null;
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    const number = Number(value);
    if (key === 'presented') {
      if (typeof value === 'string' && value) clean.presented = value;
      continue;
    }
    if (Number.isFinite(number) && number > 0) clean[key] = Math.round(number);
  }
  const current = stream[HALO_META] || {};
  const merged = { ...current, ...clean };
  Object.defineProperty(stream, HALO_META, { value: merged, enumerable: false, configurable: true, writable: true });
  // `videoSize` es la clave oficial de Stremio para el tamaño del archivo:
  // si la sonda lo conoce y el proveedor no lo dijo, se publica (creando
  // behaviorHints si el adaptador no lo había puesto).
  if (clean.sizeBytes) {
    if (!stream.behaviorHints || typeof stream.behaviorHints !== 'object' || Array.isArray(stream.behaviorHints)) {
      stream.behaviorHints = {};
    }
    if (!(Number(stream.behaviorHints.videoSize) > 0)) stream.behaviorHints.videoSize = clean.sizeBytes;
  }
  return merged;
}

/**
 * Calidad real del stream: la que midió la sonda (RESOLUTION del HLS) manda;
 * después, lo que el proveedor puso en nombre/título. Sin evidencia, ''.
 */
export function streamQuality(stream) {
  const meta = haloMetaOf(stream) || {};
  const fromProbe = knownHeightLabel(meta.height);
  if (fromProbe) return fromProbe;
  const declared = knownHeightLabel(stream?.height ?? stream?.quality ?? '');
  if (declared) return declared;
  const text = [stream?.name, stream?.title, stream?.behaviorHints?.filename].filter(Boolean).join(' ');
  return qualityOf(text);
}

/**
 * Peso del stream: { text, bytes, exact }. Exacto si viene del archivo
 * (videoSize/Content-Range o texto «1.4 GB»); si no, el ritmo por hora que se
 * deduce del bitrate del HLS.
 */
export function streamWeight(stream) {
  const hints = stream?.behaviorHints && typeof stream.behaviorHints === 'object' ? stream.behaviorHints : {};
  const meta = haloMetaOf(stream) || {};
  const declared = [hints.videoSize, stream?.videoSize, stream?.size, meta.sizeBytes, stream?.bytes]
    .map((value) => Number(value))
    .find((value) => Number.isFinite(value) && value > 0);
  const text = [stream?.name, stream?.title, hints.filename].filter(Boolean).join(' ');
  const bytes = declared || parseSize(text) || 0;
  if (bytes > 0) return { text: formatBytes(bytes), bytes, exact: true };
  const rate = formatHourlyRate(meta.bitrate || stream?.bitrate || 0);
  if (rate) return { text: rate, bytes: 0, exact: false };
  return { text: '', bytes: 0, exact: false };
}

function languageLabelOf(code) {
  const normalized = normalizeLanguage(code);
  return normalized ? LANGUAGE_LABELS[normalized] || '' : '';
}

function languageFromText(text) {
  for (const token of String(text || '').split(/[^A-Za-zÀ-ÿ0-9]+/)) {
    const code = LANGUAGE_WORDS.get(fold(token));
    if (code) return languageLabelOf(code);
  }
  return '';
}

function episodeFromText(text) {
  for (const token of String(text || '').split(/[·|,\n]+/)) {
    const clean = token.trim().replace(/^[^\w]+/, '');
    if (EPISODE_WORD.test(clean)) return clean.toUpperCase().replace(/\s+/g, '');
  }
  return '';
}

function basePartsOf(stream, meta) {
  const name = String(stream?.name || '').trim();
  const title = String(stream?.title || '').trim();
  const tokens = name.split('·').map((token) => token.trim()).filter(Boolean);
  let provider = '';
  const leftovers = [];
  const extras = [];
  for (const token of tokens) {
    const bare = token.replace(new RegExp(`^${HALO_GLYPH}\\s*`), '').trim();
    if (!bare) continue;
    const metadata = QUALITY_WORD.test(bare) || SIZE_WORD.test(bare) || FORMAT_WORDS.has(bare.toUpperCase())
      || Boolean(languageFromText(bare)) || Boolean(episodeFromText(bare));
    if (!provider && !metadata) {
      provider = bare;
      continue;
    }
    // Tokens con significado propio que no son calidad/peso/formato/idioma
    // («Peak», «Mikasa», el nombre del servidor del proveedor) no se pierden:
    // acompañan al proveedor en el nombre.
    if (!metadata && extras.length < 2 && !extras.some((extra) => fold(extra) === fold(bare))) extras.push(bare);
    leftovers.push(bare);
  }
  const known = new Set([...tokens, ...name.split(/\s+/), ...leftovers].map((token) => fold(token)).filter(Boolean));
  const bodyLines = title.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).filter((line) => {
    const words = line.split('·').map((word) => word.trim()).filter(Boolean);
    if (!words.length) return false;
    return !words.every((word) => {
      const bare = word.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '').trim();
      return !bare || known.has(fold(bare)) || known.has(fold(word)) || QUALITY_WORD.test(bare) || SIZE_WORD.test(bare)
        || FORMAT_WORDS.has(bare.toUpperCase()) || Boolean(languageFromText(bare)) || Boolean(episodeFromText(bare));
    });
  });
  const body = bodyLines.join(' · ');
  const quality = meta.quality || streamQuality(stream);
  const weight = meta.weight ?? streamWeight(stream);
  const language = languageLabelOf(stream?.audioLanguage) || languageFromText(`${name} ${title}`) || '';
  const format = leftovers.map((token) => token.toUpperCase()).find((token) => FORMAT_WORDS.has(token)) || '';
  const episode = episodeFromText(`${name} ${title}`);
  const subtitles = Array.isArray(stream?.subtitles) ? stream.subtitles.length : 0;
  return { provider, extras, body, quality, weight, language, format, episode, subtitles };
}

function joinChips(parts) {
  return parts.filter(Boolean).join(' · ');
}

/**
 * Compone nombre y título «bonitos» de un stream. No modifica el original.
 * Devuelve { name, title } (vacíos si no hay nada que mejorar).
 */
export function haloLabels(stream, mode = 'full') {
  const meta = haloMetaOf(stream) || {};
  const base = meta.base && typeof meta.base === 'object' ? meta.base : basePartsOf(stream, meta);
  const provider = base.provider || '';
  const quality = meta.quality || base.quality || '';
  const weight = meta.weight ?? base.weight ?? { text: '' };
  const language = base.language || '';
  const format = base.format || '';
  const episode = base.episode || '';
  const subtitles = base.subtitles || 0;
  const body = base.body || '';

  // Un nombre de servidor que ya dice la calidad («Mikasa 4K») no necesita
  // además la pastilla «4K»: se queda el nombre y se evita el duplicado.
  const containsChip = (extra, chip) => {
    const a = fold(extra);
    const b = fold(chip);
    if (!b) return false;
    if (a === b) return true;
    return new RegExp(`(?:^|[^a-z0-9])${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'i').test(a);
  };
  const declared = Array.isArray(base.extras) ? base.extras : [];
  let chips = [quality, weight?.text].filter(Boolean);
  // El dato que ya dice un nombre de servidor se queda en el nombre y sale
  // de las pastillas (no se repite); luego los extras que solo repetían una
  // pastilla se descartan.
  const covered = chips.filter((chip) => declared.some((extra) => containsChip(extra, chip) && fold(extra) !== fold(chip)));
  chips = chips.filter((chip) => !covered.includes(chip));
  const extraChips = declared.filter((extra) => !chips.some((chip) => fold(extra) === fold(chip)));
  // DASH no lo abre el reproductor del navegador: se avisa en el nombre.
  if (format === 'DASH' && !chips.includes('DASH')) chips.push('DASH');

  const head = [provider, ...extraChips, ...chips].filter(Boolean).join(' · ');
  if (!head) return { name: '', title: '' };

  const glyphName = mode === 'compact' ? head : `${HALO_GLYPH} ${head}`;

  const detail = [];
  // Stream rescatado por bloqueo de IP: la advertencia va PRIMERO en la
  // descripción (el título se corta a 5 pastillas) y sin adornos en compacto.
  if (isUnverifiedStream(stream)) detail.push(mode === 'compact' ? 'sin verificar' : UNVERIFIED_CHIP);
  if (quality) detail.push(mode === 'compact' ? quality : `🎞️ ${quality}`);
  if (weight?.text) detail.push(mode === 'compact' ? weight.text : `💾 ${weight.text}`);
  if (language) detail.push(mode === 'compact' ? language : `🌐 ${language}`);
  if (subtitles) detail.push(mode === 'compact' ? `${subtitles} subtítulos` : `💬 ${subtitles} subtítulos`);
  if (format) detail.push(mode === 'compact' ? format : `📼 ${format}`);

  const firstLine = body || provider;
  const episodeTag = episode ? (mode === 'compact' ? episode : `📺 ${episode}`) : '';
  const titleHead = joinChips([firstLine, episodeTag]);
  const title = mode === 'compact'
    ? joinChips([titleHead, joinChips(detail)])
    : joinChips([titleHead ? `🎬 ${titleHead}` : '', joinChips(detail.slice(0, 5))]);
  // El título largo se corta con mesura: Stremio muestra 3 líneas y una
  // descripción kilométrica tapa los botones.
  return { name: glyphName, title: title.replace(/\n+/g, '\n').slice(0, 240) };
}

/**
 * Aplica el halo a la lista final. Con `off` (o sin modo) no toca nada.
 * Idempotente: guarda la base original y reconstruye desde ella, así una
 * segunda pasada (o un cambio de modo) no duplica adornos.
 */
export function applyHalo(streams, opts = {}, trace = null) {
  const mode = haloModeOf(opts);
  const list = Array.isArray(streams) ? streams : [];
  if (!mode || mode === 'off' || !list.length) return list;
  let changed = 0;
  let withWeight = 0;
  for (const stream of list) {
    if (!stream || typeof stream !== 'object' || !stream.url) continue;
    const current = haloMetaOf(stream) || {};
    if (current.presented === mode) continue;
    const meta = { ...current };
    if (!meta.base) {
      meta.quality = streamQuality(stream);
      meta.weight = streamWeight(stream);
      meta.base = basePartsOf(stream, meta);
    }
    setHaloMeta(stream, meta);
    const labels = haloLabels(stream, mode);
    if (!labels.name) continue;
    if (labels.name !== stream.name) changed += 1;
    stream.name = labels.name;
    stream.title = labels.title || labels.name;
    if (meta.weight?.text) withWeight += 1;
    setHaloMeta(stream, { ...meta, presented: mode });
  }
  if (Array.isArray(trace) && changed) {
    const extras = [`${changed} con halo`];
    if (withWeight) extras.push(`${withWeight} con peso`);
    trace.push(`presentación: ${extras.join(', ')}`);
  }
  return list;
}

/** ¿El stream tiene ya calidad y peso? (para diagnósticos y pruebas) */
export function describedStream(stream) {
  return { quality: streamQuality(stream), weight: streamWeight(stream) };
}

// `hlsInfo` se reexporta para que la sonda y las pruebas compartan el mismo
// parser del master HLS sin importar dos módulos distintos.
export { hlsInfo };
