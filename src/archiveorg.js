// Internet Archive: catálogo público de películas polacas con licencia declarada.
//
// Este proveedor no busca copias sin licencia ni entrega páginas de descarga.
// Lee `/metadata/<identifier>` y usa los archivos MP4/MKV que el propio
// metadato publica. Las URLs salen del host y directorio de almacenamiento que
// Archive devuelve (`d1`/`d2` + `dir`), no del redirect de `/download/`: el
// pipeline de validación rechaza redirecciones por defecto. Se limita a MP4/MKV,
// ambos con cabecera de contenedor reconocida por esa validación.
//
// Se acepta solo `mediatype=movies`, idioma polaco y una licencia Creative
// Commons o Public Domain explícita. En búsquedas por IMDb/TMDb se exige
// coincidencia exacta de título (sin acentos ni año) y, si el título pedido
// trae año, también el año del item. Los IDs propios son explícitos:
// `archiveorg:<identifier>` y `https://archive.org/details/<identifier>`.
import {
  cappedTimeoutMs, dedupeStreams, fetchJson, heightLabel, knownHeightLabel,
  mediaFormat, mediaIsTrailer, providerDeadlineAt, qualityOf, streamDisplayName, streamOf,
} from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName, withLocalizedTitleInfo } from './titleinfo.js';
import { normalizeLanguage } from './languages.js';

export const ARCHIVE_ORG_DEFAULT_BASE = 'https://archive.org';
const DEFAULT_TIMEOUT = 7000;
const MAX_SEARCH_TITLES = 2;
const MAX_CANDIDATES = 4;
const MAX_FILES = 3;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const VIDEO_RE = /\.(?:mp4|mkv)$/i;
const PAGE_FILE_PATH = /(?:^|\/)(?:download|embed|player|watch|play)(?:\/|$)/i;
const AUDIO_FORMAT = /(?:^|\b)(?:mp3|aac|wav|flac|vorbis)(?:\b|$)/i;
const YEAR_RE = /\b(?:18|19|20)\d{2}\b/;

export function archiveOrgBase(opts = {}) {
  return String(opts.archiveOrgBase || opts.archiveorgBase || process.env.ARCHIVE_ORG_BASE
    || process.env.ARCHIVEORG_BASE || ARCHIVE_ORG_DEFAULT_BASE).replace(/\/+$/, '');
}

function cleanIdentifier(value) {
  let id = String(value ?? '').trim();
  try { id = decodeURIComponent(id); } catch { /* el regex siguiente lo rechaza */ }
  return IDENTIFIER_RE.test(id) ? id : '';
}

function yearOf(value) {
  return String(value ?? '').match(YEAR_RE)?.[0] || '';
}

/** ID propio de un item, sin confundirlo con un IMDb/TMDb genérico. */
export function parseArchiveItemId(rawId) {
  const value = String(rawId ?? '').trim();
  const own = value.match(/^archiveorg:(.+)$/i);
  if (own) {
    const suffix = own[1];
    // Estos sufijos son IDs genéricos y los procesa parsePrefixedId después.
    if (/^(?:tt\d{6,12}|tmdb:\d+|\d+)(?::\d+:\d+)?$/i.test(suffix)) return null;
    const identifier = cleanIdentifier(suffix);
    return identifier ? { identifier } : null;
  }
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'archive.org') return null;
  const match = url.pathname.match(/^\/details\/([^/]+)\/?$/i);
  if (!match) return null;
  const identifier = cleanIdentifier(match[1]);
  return identifier ? { identifier } : null;
}

function stripTrailingYear(value) {
  const text = String(value ?? '');
  const match = text.match(/\s*(?:\(\s*(?:18|19|20)\d{2}\s*\)|\[\s*(?:18|19|20)\d{2}\s*\]|[-–—]\s*(?:18|19|20)\d{2}|\b(?:18|19|20)\d{2})\s*$/i);
  // Un título que sea solamente un año (por ejemplo, «1984») no se vacía.
  if (!match || !text.slice(0, match.index).trim()) return text;
  return text.slice(0, match.index);
}

function titleKey(value) {
  const withoutLanguageTags = String(value ?? '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .replace(/\[(?:pl|polish|polaco|polski)\]/gi, ' ')
    .replace(/\((?:pl|polish|polaco|polski)\)/gi, ' ');
  return normalizeName(stripTrailingYear(withoutLanguageTags));
}

/**
 * Comparación deliberadamente estricta para búsquedas genéricas. Los tags de
 * idioma y un año final entre paréntesis no impiden casar; los descriptores
 * adicionales del upload sí lo hacen. El año puede venir en `year`/`date` o
 * en el propio título, pero dos valores contradictorios siempre se rechazan.
 */
export function archiveTitleMatches(candidateTitle, candidateYear, wanted, requireYear = false) {
  const candidate = titleKey(candidateTitle);
  if (!candidate) return false;
  const names = Array.isArray(wanted?.titles) ? wanted.titles : [];
  if (!names.some((name) => titleKey(name) === candidate)) return false;
  const explicitYear = yearOf(candidateYear);
  const titleYears = [...new Set([...String(candidateTitle ?? '').matchAll(/\b(?:18|19|20)\d{2}\b/g)].map((match) => match[0]))];
  // Múltiples años en el título son ambiguos; no se elige uno por conveniencia.
  if (titleYears.length > 1 || explicitYear && titleYears[0] && explicitYear !== titleYears[0]) return false;
  const actualYear = explicitYear || titleYears[0] || '';
  const wantedYear = yearOf(wanted?.year);
  if (wantedYear && actualYear && wantedYear !== actualYear) return false;
  if (requireYear && !actualYear) return false;
  return !wantedYear || !actualYear || actualYear === wantedYear;
}

function polishLanguage(metadata) {
  const values = Array.isArray(metadata?.language) ? metadata.language : [metadata?.language];
  return values.some((value) => normalizeLanguage(value) === 'pl');
}

/** Solo licencias CC/PD explícitas; una etiqueta de derechos suelta no basta. */
export function archiveLicense(metadata) {
  const values = Array.isArray(metadata?.licenseurl) ? metadata.licenseurl : [metadata?.licenseurl];
  for (const value of values) {
    try {
      const url = new URL(String(value ?? ''));
      const host = url.hostname.toLowerCase().replace(/^www\./, '');
      if (!['http:', 'https:'].includes(url.protocol) || host !== 'creativecommons.org') continue;
      if (/^\/publicdomain\/(?:mark|zero)\/\d+\.\d+\/?$/i.test(url.pathname)
        || /^\/licenses\/[a-z0-9-]+\/\d+\.\d+(?:\/[a-z]{2})?\/?$/i.test(url.pathname)) return url.href;
    } catch { /* siguiente valor */ }
  }
  return '';
}

function encodePath(value) {
  return String(value).split('/').map((part) => encodeURIComponent(part)).join('/');
}

function safeFileName(value) {
  const name = String(value ?? '');
  if (!name || name.startsWith('/') || name.endsWith('/') || name.includes('\\') || /[\u0000-\u001f]/.test(name)) return '';
  const parts = name.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..') ? name : '';
}

// Archive puede devolver hosts de almacenamiento en metadatos de terceros;
// solo se aceptan hosts archive.org y directorios simples, nunca URLs libres.
function storageLocation(data) {
  const candidates = [];
  if (data?.d1 && data?.dir) candidates.push({ server: data.d1, dir: data.dir });
  if (data?.d2 && data?.dir) candidates.push({ server: data.d2, dir: data.dir });
  if (data?.server && data?.dir) candidates.push({ server: data.server, dir: data.dir });
  const alternate = Array.isArray(data?.alternate_locations?.workable) ? data.alternate_locations.workable : [];
  for (const entry of alternate) {
    if (entry?.server && entry?.dir) candidates.push({ server: entry.server, dir: entry.dir });
  }
  for (const candidate of candidates) {
    let host;
    try { host = new URL(`https://${String(candidate.server)}`); } catch { continue; }
    const hostname = host.hostname.toLowerCase();
    if (host.port || !(hostname === 'archive.org' || hostname.endsWith('.archive.org'))) continue;
    const dir = String(candidate.dir || '');
    if (!/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+\/?$/.test(dir) || dir.includes('..') || PAGE_FILE_PATH.test(dir)) continue;
    return `https://${host.host}${dir.replace(/\/$/, '')}`;
  }
  return '';
}

function fileRank(file, extension) {
  const format = String(file.format || '').toLowerCase();
  if (extension === 'mp4') {
    if (/h\.264\s+ia/.test(format)) return 0;
    if (/h\.264|mpeg4/.test(format)) return 1;
    return 2;
  }
  return 3; // MKV: se prioriza después de los MP4.
}

/**
 * Convierte un metadata de Archive en streams directos. No se infiere licencia,
 * idioma ni contenido de un nombre de archivo: todo viene del metadata del item.
 */
export function archiveItemStreams(data, opts = {}) {
  const metadata = data?.metadata;
  const identifier = cleanIdentifier(metadata?.identifier);
  if (!identifier || metadata.mediatype !== 'movies' || !polishLanguage(metadata) || !archiveLicense(metadata)) return [];
  const storage = storageLocation(data);
  if (!storage || !Array.isArray(data?.files)) return [];
  const candidates = [];
  for (const file of data.files) {
    const name = safeFileName(file?.name);
    if (!name || !VIDEO_RE.test(name) || mediaIsTrailer(name) || PAGE_FILE_PATH.test(name)) continue;
    if (AUDIO_FORMAT.test(String(file?.format || ''))) continue;
    if (file?.private === true || file?.private === 'true' || file?.dark === true || file?.dark === 'true'
      || !(Number(file?.size) > 0)) continue;
    const extension = name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() || '';
    const url = `${storage}/${encodePath(name)}`;
    const media = mediaFormat(url, file?.format || '');
    if (!media) continue;
    candidates.push({ file, name, extension, url, media, rank: fileRank(file, extension) });
  }
  candidates.sort((a, b) => a.rank - b.rank
    || (Number(b.file.height) || 0) - (Number(a.file.height) || 0)
    || a.name.localeCompare(b.name));
  const streams = [];
  for (const candidate of candidates.slice(0, MAX_FILES)) {
    const quality = knownHeightLabel(candidate.file.height) || heightLabel(candidate.file.height)
      || qualityOf(candidate.name);
    const stream = streamOf({
      site: 'archiveorg', url: candidate.url, format: candidate.media.format,
      quality, title: String(metadata.title || identifier), kind: 'movie', language: 'pl',
    });
    stream.name = streamDisplayName(['Archive.org', candidate.media.format, quality]);
    stream.title = String(metadata.title || identifier);
    stream.audioLanguage = 'pl';
    stream.behaviorHints.format = candidate.media.format;
    stream.behaviorHints.filename = candidate.name;
    stream.behaviorHints.videoSize = Number(candidate.file.size);
    streams.push(stream);
  }
  return dedupeStreams(streams);
}

async function metadataFor(identifier, opts, deadlineAt) {
  const url = `${archiveOrgBase(opts)}/metadata/${encodeURIComponent(identifier)}`;
  const data = await fetchJson(url, {
    timeoutMs: cappedTimeoutMs(Math.min(DEFAULT_TIMEOUT, Math.max(400, deadlineAt - Date.now())), deadlineAt),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  });
  if (!data || cleanIdentifier(data?.metadata?.identifier) !== identifier) return null;
  return data;
}

/** Búsqueda pública de Archive; los resultados se vuelven a validar en metadata. */
export async function searchArchiveTitle(title, opts = {}, deadlineAt = providerDeadlineAt(opts, DEFAULT_TIMEOUT)) {
  const params = new URLSearchParams();
  params.set('q', `title:(${JSON.stringify(String(title))}) AND mediatype:movies AND language:(pol OR polish) AND licenseurl:*`);
  for (const field of ['identifier', 'title', 'year', 'language', 'licenseurl']) params.append('fl[]', field);
  params.set('rows', '20');
  params.set('page', '1');
  params.set('output', 'json');
  const data = await fetchJson(`${archiveOrgBase(opts)}/advancedsearch.php?${params}`, {
    timeoutMs: cappedTimeoutMs(Math.min(DEFAULT_TIMEOUT, Math.max(400, deadlineAt - Date.now())), deadlineAt),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  });
  return Array.isArray(data?.response?.docs) ? data.response.docs : [];
}

async function wantedTitles(rawId, kind, opts) {
  const parsed = parsePrefixedId(rawId, kind, 'archiveorg');
  if (!parsed) return null;
  if (parsed.imdbId) {
    const info = await getTitleInfo(parsed.imdbId, kind, opts);
    return info ? { titles: info.names.filter(Boolean), year: info.year, info } : null;
  }
  if (parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, opts);
    return info ? { titles: info.names.filter(Boolean), year: info.year, info } : null;
  }
  return null;
}

/** Resuelve un item propio o busca una película polaca por IMDb/TMDb. */
export async function resolveArchiveOrg(type, rawId, opts = {}) {
  const kind = type === 'series' ? 'series' : 'movie';
  // No hay mapping fiable de episodios en Archive: no se devuelve una película
  // completa como si fuera el episodio solicitado. El sufijo se rechaza incluso
  // si el cliente etichetó el ID como película.
  if (kind !== 'movie' || /:\d{1,4}:\d{1,4}$/.test(String(rawId ?? ''))) return [];
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_TIMEOUT);
  const trace = opts.trace;
  const direct = parseArchiveItemId(rawId);
  if (direct) {
    const data = await metadataFor(direct.identifier, opts, deadlineAt);
    if (!data) {
      if (Array.isArray(trace)) trace.push(`archiveorg: metadatos no disponibles para ${direct.identifier}`);
      return [];
    }
    return archiveItemStreams(data, opts);
  }

  let wanted = await wantedTitles(rawId, kind, opts);
  if (!wanted?.titles?.length) return [];
  const seen = new Set();
  const collectCandidates = async (wantedRef) => {
    const found = [];
    for (const title of wantedRef.titles.slice(0, MAX_SEARCH_TITLES)) {
      const docs = await searchArchiveTitle(title, opts, deadlineAt);
      for (const doc of docs) {
        const identifier = cleanIdentifier(doc?.identifier);
        if (!identifier || seen.has(identifier)) continue;
        // El año puede faltar en el resultado de búsqueda; metadata lo exige
        // antes de aceptar. Si ambos lo traen y difieren, se descarta ya.
        if (!archiveTitleMatches(doc?.title, doc?.year, wantedRef, false)) continue;
        seen.add(identifier);
        found.push(identifier);
        if (found.length >= MAX_CANDIDATES) break;
      }
      if (found.length >= MAX_CANDIDATES || Date.now() >= deadlineAt) break;
    }
    return found;
  };
  let candidates = await collectCandidates(wanted);
  // Los títulos de Archive de cine polaco van en polaco y Cinemeta puede
  // traer solo el internacional: sin candidato exacto se reintenta la
  // búsqueda con el título polaco de TMDB/Nuvio (titleLanguage pl-PL).
  if (!candidates.length && wanted.info && Date.now() < deadlineAt) {
    const localized = await withLocalizedTitleInfo(wanted.info, kind, {
      ...opts,
      deadlineAt,
      titleLanguage: 'pl-PL',
    }).catch(() => null);
    if (localized && localized !== wanted.info) {
      wanted = {
        titles: localized.names,
        year: localized.year || wanted.year,
        info: localized,
      };
      candidates = await collectCandidates(wanted);
    }
  }
  for (const identifier of candidates) {
    if (Date.now() >= deadlineAt) break;
    const data = await metadataFor(identifier, opts, deadlineAt);
    if (!data) continue;
    const metadata = data.metadata;
    if (!archiveTitleMatches(metadata?.title, metadata?.year || metadata?.date, wanted, true)) continue;
    const streams = archiveItemStreams(data, opts);
    if (streams.length) return streams;
  }
  if (Array.isArray(trace)) trace.push('archiveorg: sin item polaco con licencia y título/año exactos');
  return [];
}
