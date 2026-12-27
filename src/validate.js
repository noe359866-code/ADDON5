// Validación previa a la entrega: cada stream directo se sondea con sus
// propias cabeceras de reproducción (proxyHeaders) antes de dárselo a
// Stremio, y se clasifica en tres niveles:
//
//  - 'ok' (verificado): responde 2xx y el contenido ES lo que promete —
//    playlist HLS/MPD válida con segmentos vivos, o cabecera de contenedor
//    real (MP4/MOV, MKV/WebM, AVI, TS, FLV…).
//  - 'blocked' (bloqueado): el origen nos cerró la puerta por quién somos,
//    no porque el archivo falte — 401/403/407/429, o ni siquiera hubo
//    respuesta (timeout/DNS/TLS). Es el caso típico de los CDN latinos y de
//    los blogs polacos: muro anti-datacenter que el dispositivo del usuario
//    final sí atraviesa. En modo estricto se reservan hasta
//    `STREAM_BLOCKED_PER_PROVIDER` (2 por defecto) por proveedor, detrás de
//    los verificados y con un aviso en el título; nacen de entregas REALES
//    (URL directa encontrada), solo falla la comprobación desde el servidor.
//  - 'inconclusive' (dudoso): respondió y no se puede confirmar el formato
//    (archivo sin magia reconocible, playlist sin segmentos…). Solo se
//    entregan directos verificados: el dudoso se descarta en modo estricto y
//    con STREAM_KEEP_UNVERIFIED=1 se conserva detrás de los verificados.
//  - 'dead' (descartado): prueba objetiva de que no sirve — 404/410, cero
//    bytes, página HTML o JSON de error disfrazada de medio, playlist sin
//    segmentos, o segmento del HLS caído. Descartar estos es lo que evita
//    el «stream malo» y el 410 en el cliente.
//  - 'redirect' (descartado): la sonda no sigue redirecciones
//    (redirect: 'manual'); un 3xx —o una respuesta marcada como
//    redirigida— descarta el stream aunque el destino final sirviera:
//    solo se entregan archivos compatibles servidos directamente, sin
//    pasar por intermediarios. STREAM_ALLOW_REDIRECTS=1 lo desactiva.
//
// Los `externalUrl` (embeds) nunca se sondean: no son medios directos.
//
// Presupuesto: el llamante (resolveStreams) impone un tope global; cada
// sonda lleva además su timeout por petición y las lentas se abandonan
// como 'inconclusive' sin retener la respuesta.
//
// Último recurso (defecto, `opts.fallback !== false`): si el modo estricto
// dejaría la lista VACÍA porque todos los candidatos son dudosos (típico de
// hosts que bloquean IPs de datacenter con 403/429 o que tardan más que el
// presupuesto pero sirven bien al dispositivo del usuario), se entregan esos
// dudosos en vez de nada. Un muerto objetivo (404/410, HTML, playlist sin
// segmentos, redirección) nunca entra por esta vía: sigue descartado.
// STREAM_STRICT_FALLBACK=0 desactiva el último recurso.
import { defaultHeaders, isPublicFetchUrl } from './http.js';
import { annotateHaloMeta, hlsInfo } from './presentation.js';
import { markUnverifiedStream, streamSourceOf } from './provider-common.js';

const TIER = { ok: 0, blocked: 1, external: 2, inconclusive: 3 };

// Estados en los que el origen nos bloquea a NOSOTROS (IP de datacenter, muro
// anti-bot, límite por IP): el archivo puede verse bien en el dispositivo del
// usuario. Un 5xx, un 404 o un 410 no entran aquí: eso es un fallo real.
const BLOCKED_STATUSES = new Set([401, 403, 407, 429]);

/** ¿El fallo de la sonda es «nos bloquearon» en vez de «no sirve»? */
function blockedStatus(status) {
  const code = Number(status) || 0;
  return code === 0 || BLOCKED_STATUSES.has(code);
}

function streamHeadersOf(stream) {
  const source = stream?.behaviorHints?.proxyHeaders?.request;
  const headers = {};
  if (source && typeof source === 'object') {
    for (const [key, value] of Object.entries(source)) {
      if (typeof value !== 'string' || !value) continue;
      const lower = key.toLowerCase();
      if (lower === 'host' || lower === 'content-length' || lower === 'connection' || lower === 'range') continue;
      headers[key] = value;
    }
  }
  return headers;
}

function extOf(url) {
  try {
    const { pathname } = new URL(String(url));
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i);
    return match ? match[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Categoría de un estado HTTP para el sondeo. */
function statusCategory(status) {
  if (status >= 200 && status < 300) return 'live';
  if (status === 404 || status === 410) return 'dead';
  return 'inconclusive';
}

/** ¿La respuesta viene de una redirección (3xx o fetch que ya siguió una)? */
function isRedirectResponse(head) {
  return !!head && (head.redirected === true || (head.status >= 300 && head.status < 400));
}

const MP4_BOXES = new Set(['ftyp', 'styp', 'moof', 'mdat', 'free', 'skip', 'wide', 'pnot']);

/** ¿La cabecera corresponde a un contenedor de vídeo conocido? */
export function containerOf(bytes) {
  if (!bytes || !bytes.length) return null;
  // Los fixtures y algunas sondas Range pueden leer solo el sync byte; no
  // deben confundirse con texto por ser buffers menores de cuatro bytes.
  if (bytes[0] === 0x47 && bytes.length < 4) return 'ts';
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3'
    || bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0) return 'aac';
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'mkv';
  if (bytes.length >= 8) {
    const box = bytes.subarray(4, 8).toString('ascii');
    if (MP4_BOXES.has(box)) return 'mp4';
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'AVI ') return 'avi';
  if (bytes[0] === 0x47 && (bytes.length < 189 || bytes[188] === 0x47)) return 'ts';
  if (bytes.subarray(0, 3).toString('ascii') === 'FLV') return 'flv';
  if (bytes.length >= 16 && bytes[0] === 0x30 && bytes[1] === 0x26 && bytes[2] === 0xb2 && bytes[3] === 0x75) return 'asf';
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0xba) return 'mpeg';
  return null;
}

const KNOWN_FILE_EXTS = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'wmv', 'flv', 'ogv', '3gp']);
// Una playlist puede nombrar segmentos `.png`, `.jpg` o una página de error
// aunque la URL principal termine en `.m3u8`. Estas extensiones nunca son un
// segmento de vídeo; el AAC sí se admite porque las pistas HLS lo usan.
const NON_MEDIA_SEGMENT = /\.(?:html?|php\d?|aspx?|jsp|cgi|json|xml|txt|css|js|jpe?g|png|gif|webp|svg|ico|pdf|zip|rar|7z|vtt|srt|ass|ssa|ttml)(?:$|[?#])/i;

function imageOrDocumentBytes(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.length >= 6 && /^GIF8[79]a/.test(buffer.subarray(0, 6).toString('ascii'))) return true;
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return true;
  if (buffer.length >= 2 && buffer.subarray(0, 2).toString('ascii') === 'BM') return true;
  const start = buffer.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '').replace(/^\s+/, '');
  return /^(?:<!doctype\b|<html[\s>]|<head[\s>]|<body[\s>]|<svg[\s>]|<script[\s>]|<(?!MPD[\s>])[a-z][^>]*>)/i.test(start)
    || /^(?:\{|\[)/.test(start);
}

function placeholderHead(head, segment = false) {
  if (!head) return false;
  const buffer = Buffer.isBuffer(head.bytes) ? head.bytes : Buffer.from(head.bytes || []);
  const type = String(head.contentType || '').toLowerCase();
  const magic = containerOf(buffer);
  const start = buffer.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '').replace(/^\s+/, '');
  const playlist = start.startsWith('#EXTM3U');
  if (imageOrDocumentBytes(buffer)) return true;
  const wrongType = type.startsWith('image/') || type.startsWith('text/') || type.includes('html') || type.includes('json');
  if (wrongType && !(segment ? magic : playlist || magic)) return true;
  return false;
}

/**
 * GET acotado para sondear: lee como máximo `capBytes` y cancela el cuerpo
 * al llegar (aunque el servidor ignore el Range y devuelva el archivo
 * entero, no se descarga más que la cabecera). Null en error de red o
 * timeout; nunca lanza.
 */
async function fetchHead(url, { headers = {}, fetchImpl, timeoutMs = 2000, capBytes = 65536, rangeBytes = null, signal = null, allowRedirects = false } = {}) {
  if (typeof fetchImpl !== 'function') return null;
  // Guarda SSRF: la URL del stream y, sobre todo, las URIs de segmentos que
  // vienen dentro de la playlist (contenido de terceros) no pueden apuntar
  // a la red interna: host bloqueado = sonda inconclusiva, sin fetch.
  if (!isPublicFetchUrl(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  const onOuterAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); return null; }
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    const res = await fetchImpl(String(url), {
      method: 'GET',
      // Sin seguir redirecciones: un 3xx debe verse como tal para
      // descartar el stream (STREAM_ALLOW_REDIRECTS=1 vuelve a seguirlas).
      redirect: allowRedirects ? 'follow' : 'manual',
      signal: controller.signal,
      headers: {
        ...defaultHeaders(),
        ...headers,
        ...(rangeBytes ? { Range: `bytes=0-${rangeBytes - 1}` } : {}),
      },
    });
    if (!res || typeof res.status !== 'number') return null;
    const header = (name) => (typeof res.headers?.get === 'function'
      ? (res.headers.get(name) || '')
      : String(res.headers?.[name] || ''));
    const contentType = header('content-type');
    // Tamaño real del archivo: un 206 trae el total en Content-Range y un 200
    // en Content-Length. Es el dato que la presentación muestra como «peso».
    const range = /bytes?\s+\d+-\d+\/(\d+)/i.exec(header('content-range') || '');
    const totalBytes = range ? Number(range[1]) : (res.status === 200 ? Number(header('content-length')) || 0 : 0);

    let bytes = Buffer.alloc(0);
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (total < capBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        total += value.byteLength;
      }
      try { await reader.cancel(); } catch { /* ya terminado */ }
      bytes = Buffer.concat(chunks).subarray(0, capBytes);
    } else if (typeof res.arrayBuffer === 'function') {
      bytes = Buffer.from(await res.arrayBuffer()).subarray(0, capBytes);
    } else if (typeof res.text === 'function') {
      bytes = Buffer.from(await res.text()).subarray(0, capBytes);
    }
    return { status: res.status, contentType, bytes, totalBytes, finalUrl: res.url || String(url), redirected: res.redirected === true };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener?.('abort', onOuterAbort);
  }
}

function firstUriAfter(lines, markerIndex) {
  for (let i = markerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line && !line.startsWith('#')) return line;
  }
  return null;
}

function segmentUriOf(playlistText) {
  const lines = String(playlistText).split(/\r?\n/);
  const extinf = lines.findIndex((l) => l.startsWith('#EXTINF'));
  if (extinf >= 0) {
    const uri = firstUriAfter(lines, extinf);
    if (uri) return uri;
  }
  return firstUriAfter(lines, -1);
}

async function probeSegment(segmentUri, baseUrl, headers, opts) {
  let segmentUrl;
  try {
    segmentUrl = new URL(segmentUri, baseUrl).href;
    if (NON_MEDIA_SEGMENT.test(new URL(segmentUrl).pathname)) return 'dead';
  } catch {
    return 'inconclusive';
  }
  const head = await fetchHead(segmentUrl, {
    headers,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs || 2000,
    capBytes: 4096,
    rangeBytes: 1024,
    signal: opts.signal,
    allowRedirects: opts.allowRedirects === true,
  });
  if (!head) return 'blocked';
  if (!opts.allowRedirects && isRedirectResponse(head)) return 'redirect';
  const category = statusCategory(head.status);
  if (category === 'dead') return 'dead';
  if (category !== 'live') return blockedStatus(head.status) ? 'blocked' : 'inconclusive';
  if (placeholderHead(head, true)) return 'dead';
  return head.bytes.length > 0 ? 'ok' : 'dead';
}

async function probeVariant(variantUrl, masterText, headers, opts) {
  const variant = await fetchHead(variantUrl, {
    headers,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs || 2000,
    capBytes: 262144,
    signal: opts.signal,
    allowRedirects: opts.allowRedirects === true,
  });
  if (!variant) return 'blocked';
  if (!opts.allowRedirects && isRedirectResponse(variant)) return 'redirect';
  const category = statusCategory(variant.status);
  if (category === 'dead') return 'dead';
  if (category !== 'live') return blockedStatus(variant.status) ? 'blocked' : 'inconclusive';
  if (placeholderHead(variant)) return 'dead';
  const variantText = variant.bytes.toString('utf8');
  if (!variantText.includes('#EXTM3U')) return 'inconclusive';
  const seg = segmentUriOf(variantText);
  if (!seg) return masterText.includes('#EXT-X-ENDLIST') && variantText.includes('#EXT-X-ENDLIST') ? 'dead' : 'inconclusive';
  return probeSegment(seg, variant.finalUrl, headers, opts);
}

async function probeHls(first, headers, opts) {
  const text = first.bytes.toString('utf8');
  if (!text.includes('#EXTM3U')) return 'inconclusive';
  const lines = text.split(/\r?\n/);

  const masterAt = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (masterAt >= 0) {
    // Se sondean hasta 3 variantes: la primera de una master con fuente
    // caída no condena el stream entero si otra variante vive. Orden de
    // veredicto: cualquier 'ok' salva; si ninguna, manda el más favorable
    // (dudoso > redirección > muerto) sin inventar certezas.
    const variantUris = [];
    for (let i = masterAt; i < lines.length && variantUris.length < 3; i += 1) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
      const uri = firstUriAfter(lines, i);
      if (uri && !variantUris.includes(uri)) variantUris.push(uri);
    }
    if (!variantUris.length) return 'inconclusive';
    const verdicts = [];
    for (const variantUri of variantUris) {
      let variantUrl;
      try {
        variantUrl = new URL(variantUri, first.finalUrl).href;
      } catch {
        verdicts.push('inconclusive');
        continue;
      }
      const verdict = await probeVariant(variantUrl, text, headers, opts);
      verdicts.push(verdict);
      if (verdict === 'ok') return 'ok';
    }
    if (verdicts.includes('inconclusive')) return 'inconclusive';
    if (verdicts.includes('blocked')) return 'blocked';
    if (verdicts.includes('redirect')) return 'redirect';
    return 'dead';
  }

  const seg = segmentUriOf(text);
  if (!seg) return text.includes('#EXT-X-ENDLIST') ? 'dead' : 'inconclusive';
  return probeSegment(seg, first.finalUrl, headers, opts);
}

/**
 * Sonda un stream directo en detalle. Devuelve 'ok' | 'inconclusive' |
 * 'dead' | 'redirect' | 'external' (los externalUrl no se sondean nunca).
 */
async function probeStreamDetailed(stream, opts = {}) {
  if (!stream?.url) return stream?.externalUrl ? 'external' : 'inconclusive';
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return 'inconclusive';
  const headers = streamHeadersOf(stream);
  const fetchOpts = { ...opts, fetchImpl };

  const first = await fetchHead(stream.url, {
    headers,
    fetchImpl,
    timeoutMs: opts.timeoutMs || 2000,
    capBytes: 65536,
    rangeBytes: 65536,
    signal: opts.signal,
    allowRedirects: opts.allowRedirects === true,
  });
  if (!first) return 'blocked';
  if (!opts.allowRedirects && isRedirectResponse(first)) return 'redirect';

  const category = statusCategory(first.status);
  if (category === 'dead') return 'dead';
  if (category !== 'live') return blockedStatus(first.status) ? 'blocked' : 'inconclusive';

  const { bytes } = first;
  if (!bytes || bytes.length === 0) return 'dead';

  const textStart = bytes.subarray(0, 2048).toString('utf8');
  const trimmed = textStart.replace(/^\s+/, '');
  const contentType = String(first.contentType || '').toLowerCase();
  if (placeholderHead(first)) return 'dead';

  const ext = extOf(stream.url);
  const looksHls = ext === 'm3u8' || contentType.includes('mpegurl') || trimmed.startsWith('#EXTM3U');

  // Datos que la presentación usa como peso y calidad: el archivo da su
  // tamaño exacto (Content-Range/Content-Length) y el master HLS su altura
  // real (RESOLUTION) y su bitrate declarado, del que se deduce el peso
  // aproximado por hora. Son metadatos no serializables (Symbol).
  if (looksHls) {
    const master = bytes.toString('utf8');
    const info = hlsInfo(master);
    const bandwidth = Math.max(
      0,
      ...[...master.matchAll(/#EXT-X-STREAM-INF:[^\r\n]*\bBANDWIDTH=(\d+)/gi)].map((match) => Number(match[1])),
    );
    annotateHaloMeta(stream, { height: info.height, bitrate: bandwidth });
  } else if (first.totalBytes > 0) {
    annotateHaloMeta(stream, { sizeBytes: first.totalBytes });
  }

  // Página de error (HTML) o payload JSON servidos con 200 sobre la URL del
  // medio: el enlace no es un medio reproducible. Una playlist HLS legítima
  // servida como text/html por algún CDN no se descarta por la cabecera:
  // manda el contenido (#EXTM3U) y la sonda de segmentos decide.
  if (!looksHls && (contentType.includes('text/html') || /^<!doctype|^<html[\s>]/i.test(trimmed))) return 'dead';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'dead';

  if (looksHls) return probeHls(first, headers, fetchOpts);

  const looksDash = ext === 'mpd' || contentType.includes('dash+xml') || /^<\?xml/.test(trimmed) || /<MPD[\s>]/.test(textStart);
  if (looksDash) {
    // El <MPD puede venir tras comentarios XML largos: se busca en todo lo
    // leído (64 KB), no solo en la ventana inicial de 2 KB.
    return bytes.toString('utf8').includes('<MPD') ? 'ok' : 'inconclusive';
  }

  if (containerOf(bytes)) return 'ok';
  if (KNOWN_FILE_EXTS.has(ext)) {
    // Extensión de archivo conocida sin magia al inicio: con content-type
    // de vídeo puede ser un MP4 fragmentado raro (dudoso); sin él, no es el
    // archivo que promete (muerto).
    return contentType.startsWith('video/') || contentType.includes('octet-stream') ? 'inconclusive' : 'dead';
  }
  // Vivo pero formato no reconocido en la cabecera: no se confirma, pero
  // tampoco se tira por sospecha.
  return 'inconclusive';
}

/** Sonda pública: la redirección se reporta como 'dead' (descartado). */
export async function probeStream(stream, opts = {}) {
  const verdict = await probeStreamDetailed(stream, opts);
  if (verdict === 'redirect') return 'dead';
  // El API público mantiene tres estados; 'blocked' es un matiz interno de
  // «no se pudo confirmar desde el servidor».
  return verdict === 'blocked' ? 'inconclusive' : verdict;
}

/** Cupo de rescatados por proveedor bloqueado (`STREAM_BLOCKED_PER_PROVIDER`). */
export function blockedPerProviderOf(opts = {}) {
  const raw = opts.blockedPerProvider ?? opts.streamBlockedPerProvider ?? process.env.STREAM_BLOCKED_PER_PROVIDER;
  if (raw === undefined || raw === null || raw === '') return 2;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 2;
  return Math.max(0, Math.min(Math.floor(n), 8));
}

/**
 * Valida la lista completa en paralelo (concurrency acotada y presupuesto
 * global `budgetMs`): descarta los 'dead' y los 'redirect', ordena
 * verificados → dudosos → externos preservando el orden original dentro
 * de cada nivel, y devuelve estadísticas. Lo que no termina a tiempo
 * queda 'inconclusive'. En modo estricto (defecto, `opts.strict !== false`)
 * los inconclusivos también se descartan: solo salen directos verificados
 * y externos. Con `strict: false` se conserva el comportamiento anterior
 * (dudosos detrás de los verificados).
 */
export async function validateStreams(streams, opts = {}) {
  const list = Array.isArray(streams) ? streams : [];
  const stats = { ok: 0, blocked: 0, inconclusive: 0, external: 0, discarded: 0, redirects: 0 };
  const strict = opts.strict !== false;
  const blockedCap = blockedPerProviderOf(opts);
  // Tope global: el rescate nunca inunda la lista (12 como mucho, y siempre
  // detrás de cualquier stream verificado).
  const blockedGlobalCap = Math.max(blockedCap, 12);
  const envFallback = process.env.STREAM_STRICT_FALLBACK;
  const fallback = opts.fallback !== undefined
    ? opts.fallback !== false
    : !(envFallback === '0' || envFallback === 'false');
  if (!list.length) return { streams: [], stats };

  const budgetMs = Number(opts.budgetMs) > 0 ? Number(opts.budgetMs) : 0;
  const budgetController = new AbortController();
  let budgetTimer;
  let budgetPromise = null;
  if (budgetMs > 0) {
    budgetPromise = new Promise((resolveBudget) => {
      budgetTimer = setTimeout(() => {
        budgetController.abort();
        resolveBudget('inconclusive');
      }, budgetMs);
      budgetTimer.unref?.();
    });
  }

  const probeOpts = { ...opts, signal: budgetController.signal };
  const verdicts = new Array(list.length).fill('inconclusive');
  verdicts.forEach((_, i) => {
    if (!list[i]?.url && list[i]?.externalUrl) verdicts[i] = 'external';
  });

  const timedProbe = async (stream) => {
    try {
      const probe = probeStreamDetailed(stream, probeOpts);
      return budgetPromise ? await Promise.race([probe, budgetPromise]) : await probe;
    } catch {
      return 'inconclusive';
    }
  };

  let next = 0;
  // 12 sondas a la vez: con 6 y un presupuesto corto la mitad de una lista
  // de ~30 candidatos quedaba sin sondear (→ dudosos → lista vacía).
  const concurrency = Math.max(1, Math.min(Number(opts.concurrency) || 12, list.length));
  const worker = async () => {
    while (next < list.length) {
      const i = next;
      next += 1;
      if (verdicts[i] === 'external') continue;
      verdicts[i] = await timedProbe(list[i]);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (budgetTimer) clearTimeout(budgetTimer);

  const kept = [];
  const inconclusive = [];
  const blocked = [];
  list.forEach((stream, i) => {
    const verdict = verdicts[i] || 'inconclusive';
    if (verdict === 'blocked') {
      // Nos bloquearon a nosotros: se cuenta y se decide luego el cupo.
      stats.blocked += 1;
      blocked.push({ stream, index: i });
      return;
    }
    if (verdict === 'dead') {
      stats.discarded += 1;
      return;
    }
    if (verdict === 'redirect') {
      stats.redirects += 1;
      stats.discarded += 1;
      return;
    }
    if (verdict === 'external') {
      stats.external += 1;
      kept.push({ stream, rank: TIER.external, index: i });
      return;
    }
    if (verdict === 'ok') {
      stats.ok += 1;
      kept.push({ stream, rank: TIER.ok, index: i });
      return;
    }
    // Dudoso: se cuenta siempre; solo se entrega sin modo estricto.
    stats.inconclusive += 1;
    if (strict) {
      stats.discarded += 1;
      inconclusive.push({ stream, index: i });
      return;
    }
    kept.push({ stream, rank: TIER.inconclusive, index: i });
  });
  if (blocked.length && blockedCap > 0) {
    // Prioridad 1: proveedores que no aportaron NADA verificado — si su único
    // material está bloqueado, sin rescate ese proveedor desaparece de la
    // lista (el caso latino/polaco: siempre). Prioridad 2: el resto, por orden.
    const verifiedSources = new Set(kept.map((entry) => streamSourceOf(entry.stream)));
    const ordered = [
      ...blocked.filter((entry) => !verifiedSources.has(streamSourceOf(entry.stream))),
      ...blocked.filter((entry) => verifiedSources.has(streamSourceOf(entry.stream))),
    ];
    const perSource = new Map();
    for (const entry of ordered) {
      if (kept.filter((keptEntry) => keptEntry.rank === TIER.blocked).length >= blockedGlobalCap) break;
      const source = streamSourceOf(entry.stream);
      const used = perSource.get(source) || 0;
      if (used >= blockedCap) continue;
      perSource.set(source, used + 1);
      markUnverifiedStream(entry.stream);
      kept.push({ stream: entry.stream, rank: TIER.blocked, index: entry.index });
      stats.rescued = (stats.rescued || 0) + 1;
    }
  }
  // Último recurso: en estricto, antes devolver los dudosos que nada. Solo
  // cuando no ha quedado un solo stream entregable (ni verificado ni
  // externo): si hay al menos uno, la lista sigue siendo solo verificada.
  const anyVerified = kept.some((entry) => entry.rank === TIER.ok || entry.rank === TIER.external);
  if (strict && fallback && !anyVerified && inconclusive.length) {
    for (const entry of inconclusive) kept.push({ stream: entry.stream, rank: TIER.inconclusive, index: entry.index });
    stats.fallback = inconclusive.length;
    stats.discarded = Math.max(0, stats.discarded - inconclusive.length);
  }
  kept.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
  return { streams: kept.map((entry) => entry.stream), stats };
}
