// Política de entrega común: la última aduana antes de que los streams
// lleguen a Stremio (la aplica src/resolve.js a TODO lo que devuelven los
// proveedores, primario incluido). Antes cada proveedor decidía por su cuenta
// tres cosas, y por eso la lista mezclaba criterios:
//
//  · Qué es un medio entregable: URL pública http(s), con evidencia de
//    formato (extensión/query/tipo declarado) y que no sea una página
//    (embed/player/watch) ni un archivo que no es vídeo.
//  · Qué no debe llegar nunca: los `externalUrl` (embeds de terceros), los
//    anuncios (vídeo promocional, banner, pre-roll…) y los enlaces a redes
//    de publicidad que algunos hosts devuelven como si fueran fuentes.
//  · `behaviorHints.notWebReady`: solo cuando el reproductor del navegador
//    de Stremio no puede con el stream (DASH o cabeceras nativas
//    obligatorias). Marcarlo de más ocultaba en Stremio Web HLS directos que
//    sí se reproducían; marcarlo de menos daba por reproducible lo que no lo
//    es. Los proveedores siguen mandando lo que saben; aquí se recalcula.
//
// DASH no se reproduce en el reproductor del navegador: se entrega al final
// de la lista (nunca delante de un HLS/MP4 equivalente) y solo desaparece con
// STREAM_DROP_DASH=1 / `{ dropDash: true }` para quien prefiera lista limpia.
import { mediaFormat, pathFormat, publicUrl } from './provider-common.js';

// Redes de publicidad (host): si el «medio» vive en una de ellas es un
// anuncio, no una fuente. Lista corta y estable, sin comodines amplios que
// puedan tumbar CDNs legítimos.
const AD_HOSTS = new RegExp(`^(?:.+\\.)?(?:${[
  'doubleclick\\.net',
  'googlesyndication\\.com',
  'googleadservices\\.com',
  'amazon-adsystem\\.com',
  'adnxs\\.com',
  'adsrvr\\.org',
  'taboola\\.com',
  'outbrain\\.com',
  'mgid\\.com',
  'revcontent\\.com',
  'popads\\.net',
  'propellerads\\.com',
  'propellerpops\\.com',
  'onclickads\\.net',
  'adsterra\\.com',
  'exoclick\\.com',
  'exosrv\\.com',
  'juicyads\\.com',
  'trafficjunky\\.net',
  'hilltopads\\.net',
  'zedo\\.com',
  'smartadserver\\.com',
  'serving-sys\\.com',
  'yieldmo\\.com',
  'adcolony\\.com',
  'vungle\\.com',
  'inmobi\\.com',
  'applovin\\.com',
  'criteo\\.com',
  'criteo\\.net',
  'pubmatic\\.com',
  'rubiconproject\\.com',
  'openx\\.net',
  'spotxchange\\.com',
  'teads\\.tv',
  'sekindo\\.com',
  'adform\\.net',
  'adroll\\.com',
  'adpushup\\.com',
  'bidswitch\\.net',
].join('|')})$`, 'i');

// Rutas de publicidad dentro de un host normal («/ads/», «/preroll/»…).
const AD_PATH = /\/(?:ads?|adv|adserver|adverts?|advertising|banner|banners|popunder|preroll|pre-roll|promo|promos|sponsor)\//i;

// Marca de anuncio en el nombre/título/filename que da el proveedor. Solo
// palabras inequívocas: «ad» suelto descartaría títulos legítimos («Ad
// Astra»), así que ese token se busca únicamente en la URL.
const AD_LABEL = /\b(?:advertisement|advertising|commercial|preroll|pre-roll|popunder|sponsor(?:ed)?|promo|publicidad|anuncio)\b/i;

// Avance o muestra dentro de la ruta del medio. «preview» se deja fuera a
// propósito: varios hosts lo usan para la película completa.
const TRAILER_PATH = /(?:^|[/_.-])(?:trailer|sample|teaser|advertisement|commercial|bumper)(?:$|[/_.-])/i;

// Documento, no medio: páginas de reproductor y archivos que no son vídeo.
const DOCUMENT_RE = /\.(?:html?|php\d?|aspx?|jsp|cgi|json|xml|txt|css|js|jpe?g|png|gif|webp|svg|ico|pdf|zip|rar|7z|mp3|aac|wav|flac|m4a)(?:$|[/?#])/i;
const PAGE_PATH = /\/(?:embed(?:tv)?|player|watch|play|download)\b/i;

// Cabeceras que jamás se reenvían al reproductor: rompen la petición (Host,
// Content-Length) o permiten inyección en la cabecera (CR/LF).
const DROP_HEADERS = /^(?:host|content-length|connection|range|transfer-encoding)$/i;

/** ¿El User-Agent es de navegador (el web puede usar el suyo)? */
export function isBrowserUserAgent(value) {
  const ua = String(value || '');
  return /Mozilla\/5\.0/.test(ua) && /(?:Chrome|Chromium|Firefox|Safari|Edg|OPR)\//i.test(ua);
}

/**
 * URL de un stream según la política: pública, o local solo si es la propia
 * base del add-on (desarrollo con PUBLIC_BASE_URL=http://localhost:7000,
 * donde el proxy de UniqueStream sirve playlists desde el propio host).
 */
function deliveryUrl(raw, opts = {}) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  const url = publicUrl(value);
  if (url) return url;
  const base = typeof opts.publicBase === 'string' ? publicUrl(opts.publicBase) : null;
  if (!base) {
    // publicUrl rechaza localhost: para la base propia se compara a mano.
    try {
      const local = new URL(value);
      const ownBase = new URL(String(opts.publicBase || ''));
      if (/^(?:localhost|127\.0\.0\.1)$/.test(local.hostname) && local.host === ownBase.host) return local;
    } catch { /* no es una URL */ }
    return null;
  }
  try {
    const local = new URL(value);
    if (local.host === base.host && /^(?:localhost|127\.0\.0\.1)$/.test(local.hostname)) return local;
  } catch { /* no es una URL */ }
  return null;
}

function textOf(value, max = 400) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

/** ¿El enlace apunta a publicidad (red de anuncios o ruta de anuncio)? */
export function isAdLikeUrl(value) {
  const url = publicUrl(value);
  if (!url) return false;
  if (AD_HOSTS.test(url.hostname)) return true;
  return AD_PATH.test(url.pathname);
}

/**
 * Cabeceras de reproducción saneadas: solo cadenas con valor, sin cabeceras
 * que rompan la petición ni saltos de línea.
 */
export function sanitizeRequestHeaders(source) {
  const headers = {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return headers;
  for (const [key, value] of Object.entries(source)) {
    const name = textOf(key, 64);
    if (!name || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || DROP_HEADERS.test(name)) continue;
    const raw = textOf(value, 400);
    if (!raw || /[\r\n]/.test(raw)) continue;
    headers[name] = raw;
  }
  return headers;
}

function dropDashOf(opts = {}) {
  const explicit = opts.dropDash ?? opts.streamDropDash;
  if (explicit !== undefined) return explicit === true || explicit === '1' || explicit === 'true';
  const env = process.env.STREAM_DROP_DASH;
  return env === '1' || env === 'true';
}

/**
 * Motivo por el que un stream no se entrega ('' si es entregable).
 * Orden de comprobación pensado para que el motivo reportado sea el real:
 * primero embeds, luego anuncios, luego URLs no entregables y al final DASH.
 */
export function rejectReason(stream, opts = {}) {
  if (!stream || typeof stream !== 'object') return 'invalid';
  if (stream.externalUrl) return 'embed';
  const raw = typeof stream.url === 'string' ? stream.url : '';
  if (!raw.trim()) return 'invalid';
  const url = deliveryUrl(raw, opts);
  if (!url) return 'unsafe';
  if (!/^https?:$/.test(url.protocol)) return 'unsafe';
  if (isAdLikeUrl(url.href)) return 'ad';
  if (AD_LABEL.test(textOf(stream.name, 200)) || AD_LABEL.test(textOf(stream.title, 300)) || AD_LABEL.test(textOf(stream.behaviorHints?.filename, 200))) {
    return 'ad';
  }
  // Un avance o una muestra no es la película, tenga el formato que tenga.
  if (TRAILER_PATH.test(url.pathname)) return 'trailer';
  const declared = stream.behaviorHints?.format || stream.format || '';
  const format = mediaFormat(url.href, declared)?.format || pathFormat(url.href);
  if (!format) {
    // Sin evidencia de formato solo se descarta lo que con certeza es una
    // página o un archivo que no es vídeo; el sondeo de la validación decide
    // el resto (no se tira por sospecha).
    if (DOCUMENT_RE.test(url.pathname) || PAGE_PATH.test(url.pathname)) return 'page';
  }
  if (format === 'DASH' && dropDashOf(opts)) return 'dash';
  return '';
}

/**
 * Normaliza un stream entregable: URL canónica, formato con evidencia,
 * `notWebReady` recalculado y behaviourHints saneados. Null si no es
 * entregable (usar `rejectReason` para conocer el motivo).
 */
export function normalizeStream(stream, opts = {}) {
  if (rejectReason(stream, opts)) return null;
  const url = deliveryUrl(stream.url, opts);
  const hintsIn = stream.behaviorHints && typeof stream.behaviorHints === 'object' ? stream.behaviorHints : {};
  const declared = hintsIn.format || stream.format || '';
  const format = mediaFormat(url.href, declared)?.format || pathFormat(url.href);
  const headers = sanitizeRequestHeaders(hintsIn.proxyHeaders?.request);

  // Solo DASH o cabeceras que el navegador no puede poner exigen cliente
  // nativo. Accept/Accept-Language y un User-Agent de navegador están al
  // alcance del reproductor web (el navegador pone los suyos); un UA de
  // reproductor/bot («okhttp/…», «ExoPlayer/…») sí es señal de que el CDN lo
  // comprueba y solo lo puede enviar Stremio nativo.
  const needsNativeHeaders = Object.keys(headers).some((name) => {
    if (/^accept(?:-language)?$/i.test(name)) return false;
    if (/^user-agent$/i.test(name)) return !isBrowserUserAgent(headers[name]);
    return true;
  });
  const notWebReady = format === 'DASH' || needsNativeHeaders;

  const behaviorHints = { ...hintsIn, notWebReady };
  if (Object.keys(headers).length) {
    const responseHeaders = hintsIn.proxyHeaders?.response;
    behaviorHints.proxyHeaders = {
      request: headers,
      response: responseHeaders && typeof responseHeaders === 'object' && !Array.isArray(responseHeaders) ? responseHeaders : {},
    };
  } else {
    delete behaviorHints.proxyHeaders;
  }

  let name = textOf(stream.name, 120);
  const title = textOf(stream.title, 400);
  // DASH se anuncia en el nombre si el proveedor no lo dijo: es el único
  // formato que el reproductor del navegador no abre y el usuario debe
  // saberlo antes de pulsar. El resto de nombres se respetan tal cual.
  if (format === 'DASH' && name && !/\bDASH\b/i.test(name)) name = `${name} · DASH`;
  if (!name) name = [format, textOf(opts.fallbackName, 60)].filter(Boolean).join(' · ') || 'Directo';

  const out = {
    name,
    title: title || name,
    url: url.href,
    behaviorHints,
  };
  // La marca de «el servidor no pudo comprobarlo» nace después de esta aduana
  // (en la validación), pero se conserva si ya venía: reescribir el objeto no
  // debe borrar el aviso de un stream rescatado.
  if (stream.unverified === true) out.unverified = true;
  if (Array.isArray(stream.subtitles)) {
    const subtitles = stream.subtitles
      .map((subtitle, index) => {
        const source = subtitle && typeof subtitle === 'object' ? subtitle : { url: subtitle };
        const subUrl = publicUrl(source.url);
        if (!subUrl) return null;
        const lang = textOf(source.lang || source.language, 16);
        // Se conservan las claves propias del proveedor (label, etc.): Stremio
        // usa id/url/lang e ignora el resto, pero perderlas quitaba el nombre
        // del idioma en el menú de subtítulos.
        return { ...source, id: textOf(source.id, 60) || `${lang || 'sub'}-${index}`, url: subUrl.href, lang: lang || 'und' };
      })
      .filter(Boolean)
      .slice(0, 20);
    if (subtitles.length) out.subtitles = subtitles;
  }
  const language = textOf(stream.audioLanguage, 16);
  if (language) out.audioLanguage = language;
  return out;
}

/**
 * Aplica la política a la lista completa: descarta lo no entregable, normaliza
 * el resto y deja DASH al final (nunca delante de un HLS/MP4 equivalente).
 * Devuelve la lista limpia y deja el resumen en `opts.trace` y `stats`.
 */
export function enforceDeliveryPolicy(streams, opts = {}, trace) {
  const list = Array.isArray(streams) ? streams : [];
  const stats = { total: list.length, kept: 0, embeds: 0, ads: 0, unsafe: 0, pages: 0, trailers: 0, dash: 0 };
  const counters = { embed: 'embeds', ad: 'ads', unsafe: 'unsafe', page: 'pages', trailer: 'trailers', dash: 'dash' };
  const kept = [];
  for (const stream of list) {
    const reason = rejectReason(stream, opts);
    if (reason) {
      if (counters[reason]) stats[counters[reason]] += 1;
      else stats.unsafe += 1;
      continue;
    }
    const normalized = normalizeStream(stream, opts);
    if (!normalized) { stats.unsafe += 1; continue; }
    kept.push(normalized);
  }
  // DASH detrás de lo reproducible, conservando el orden relativo (sort
  // estable de V8 sobre el índice original).
  kept.sort((a, b) => Number(/(?:^|·\s*)DASH\b/.test(a.name)) - Number(/(?:^|·\s*)DASH\b/.test(b.name)));
  stats.kept = kept.length;
  if (Array.isArray(trace)) {
    const dropped = [
      stats.embeds ? `${stats.embeds} embeds` : '',
      stats.ads ? `${stats.ads} anuncios` : '',
      stats.pages ? `${stats.pages} páginas` : '',
      stats.trailers ? `${stats.trailers} avances` : '',
      stats.unsafe ? `${stats.unsafe} no entregables` : '',
      stats.dash ? `${stats.dash} DASH` : '',
    ].filter(Boolean);
    if (dropped.length) trace.push(`entrega: descartados ${dropped.join(', ')}`);
    trace.push(`entrega: ${stats.kept} directos listos`);
  }
  return kept;
}
