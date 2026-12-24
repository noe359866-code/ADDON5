// Validación previa a la entrega: cada stream directo se sondea con sus
// propias cabeceras de reproducción (proxyHeaders) antes de dárselo a
// Stremio, y se clasifica en tres niveles:
//
//  - 'ok' (verificado): responde 2xx y el contenido ES lo que promete —
//    playlist HLS/MPD válida con segmentos vivos, o cabecera de contenedor
//    real (MP4/MOV, MKV/WebM, AVI, TS, FLV…).
//  - 'inconclusive' (dudoso): no se puede confirmar desde el servidor
//    (timeout, 401/403/429/5xx, formato no reconocido). Muchos hosts
//    bloquean IPs de datacenter pero sirven bien al dispositivo del
//    usuario: tirarlos sería peor que entregarlos. Quedan tras los
//    verificados.
//  - 'dead' (descartado): prueba objetiva de que no sirve — 404/410, cero
//    bytes, página HTML o JSON de error disfrazada de medio, playlist sin
//    segmentos, o segmento del HLS caído. Descartar estos es lo que evita
//    el «stream malo» y el 410 en el cliente.
//
// Los `externalUrl` (embeds) nunca se sondean: no son medios directos.
//
// Presupuesto: el llamante (resolveStreams) impone un tope global; cada
// sonda lleva además su timeout por petición y las lentas se abandonan
// como 'inconclusive' sin retener la respuesta.
import { USER_AGENT } from './http.js';

const TIER = { ok: 0, inconclusive: 1, external: 2 };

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

const MP4_BOXES = new Set(['ftyp', 'styp', 'moof', 'mdat', 'free', 'skip', 'wide', 'pnot']);

/** ¿La cabecera corresponde a un contenedor de vídeo conocido? */
export function containerOf(bytes) {
  if (!bytes || bytes.length < 4) return null;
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

/**
 * GET acotado para sondear: lee como máximo `capBytes` y cancela el cuerpo
 * al llegar (aunque el servidor ignore el Range y devuelva el archivo
 * entero, no se descarga más que la cabecera). Null en error de red o
 * timeout; nunca lanza.
 */
async function fetchHead(url, { headers = {}, fetchImpl, timeoutMs = 2000, capBytes = 65536, rangeBytes = null, signal = null } = {}) {
  if (typeof fetchImpl !== 'function') return null;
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
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        ...headers,
        ...(rangeBytes ? { Range: `bytes=0-${rangeBytes - 1}` } : {}),
      },
    });
    if (!res || typeof res.status !== 'number') return null;
    const contentType = typeof res.headers?.get === 'function'
      ? (res.headers.get('content-type') || '')
      : String(res.headers?.['content-type'] || '');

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
    return { status: res.status, contentType, bytes, finalUrl: res.url || String(url) };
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
  });
  if (!head) return 'inconclusive';
  const category = statusCategory(head.status);
  if (category === 'dead') return 'dead';
  if (category !== 'live') return 'inconclusive';
  return head.bytes.length > 0 ? 'ok' : 'dead';
}

async function probeHls(first, headers, opts) {
  const text = first.bytes.toString('utf8');
  if (!text.includes('#EXTM3U')) return 'inconclusive';
  const lines = text.split(/\r?\n/);

  const masterAt = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (masterAt >= 0) {
    const variantUri = firstUriAfter(lines, masterAt);
    if (!variantUri) return 'inconclusive';
    let variantUrl;
    try {
      variantUrl = new URL(variantUri, first.finalUrl).href;
    } catch {
      return 'inconclusive';
    }
    const variant = await fetchHead(variantUrl, {
      headers,
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.timeoutMs || 2000,
      capBytes: 262144,
      signal: opts.signal,
    });
    if (!variant) return 'inconclusive';
    const category = statusCategory(variant.status);
    if (category === 'dead') return 'dead';
    if (category !== 'live') return 'inconclusive';
    const variantText = variant.bytes.toString('utf8');
    if (!variantText.includes('#EXTM3U')) return 'inconclusive';
    const seg = segmentUriOf(variantText);
    if (!seg) return text.includes('#EXT-X-ENDLIST') && variantText.includes('#EXT-X-ENDLIST') ? 'dead' : 'inconclusive';
    return probeSegment(seg, variant.finalUrl, headers, opts);
  }

  const seg = segmentUriOf(text);
  if (!seg) return text.includes('#EXT-X-ENDLIST') ? 'dead' : 'inconclusive';
  return probeSegment(seg, first.finalUrl, headers, opts);
}

/**
 * Sonda un stream directo. Devuelve 'ok' | 'inconclusive' | 'dead' |
 * 'external' (los externalUrl no se sondean nunca).
 */
export async function probeStream(stream, opts = {}) {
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
  });
  if (!first) return 'inconclusive';

  const category = statusCategory(first.status);
  if (category === 'dead') return 'dead';
  if (category !== 'live') return 'inconclusive';

  const { bytes } = first;
  if (!bytes || bytes.length === 0) return 'dead';

  const textStart = bytes.subarray(0, 2048).toString('utf8');
  const trimmed = textStart.replace(/^\s+/, '');
  const contentType = String(first.contentType || '').toLowerCase();

  // Página de error (HTML) o payload JSON servidos con 200 sobre la URL del
  // medio: el enlace no es un medio reproducible.
  if (contentType.includes('text/html') || /^<!doctype|^<html[\s>]/i.test(trimmed)) return 'dead';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'dead';

  const ext = extOf(stream.url);
  const looksHls = ext === 'm3u8' || contentType.includes('mpegurl') || trimmed.startsWith('#EXTM3U');
  if (looksHls) return probeHls(first, headers, fetchOpts);

  const looksDash = ext === 'mpd' || contentType.includes('dash+xml') || /^<\?xml/.test(trimmed) || /<MPD[\s>]/.test(textStart);
  if (looksDash) {
    return textStart.includes('<MPD') ? 'ok' : 'inconclusive';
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

/**
 * Valida la lista completa en paralelo (concurrency acotada y presupuesto
 * global `budgetMs`): descarta los 'dead', ordena verificados → dudosos →
 * externos preservando el orden original dentro de cada nivel, y devuelve
 * estadísticas. Lo que no termina a tiempo queda 'inconclusive'.
 */
export async function validateStreams(streams, opts = {}) {
  const list = Array.isArray(streams) ? streams : [];
  const stats = { ok: 0, inconclusive: 0, external: 0, discarded: 0 };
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
      const probe = probeStream(stream, probeOpts);
      return budgetPromise ? await Promise.race([probe, budgetPromise]) : await probe;
    } catch {
      return 'inconclusive';
    }
  };

  let next = 0;
  const concurrency = Math.max(1, Math.min(Number(opts.concurrency) || 6, list.length));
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
  list.forEach((stream, i) => {
    const verdict = verdicts[i] || 'inconclusive';
    if (verdict === 'dead') {
      stats.discarded += 1;
      return;
    }
    if (verdict === 'ok') stats.ok += 1;
    else if (verdict === 'external') stats.external += 1;
    else stats.inconclusive += 1;
    kept.push({ stream, rank: TIER[verdict] ?? TIER.inconclusive, index: i });
  });
  kept.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
  return { streams: kept.map((entry) => entry.stream), stats };
}
