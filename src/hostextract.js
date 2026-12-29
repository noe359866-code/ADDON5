// Extractores de hosts de vídeo (Fastream, FileMoon, DoodStream, StreamTape,
// Uqload, VOE y la familia JWPlayer empaquetado StreamWish/VidHide/Vimeos/
// EarnVids/GoodStream/Lacloud) portados de latam_scrapper (TMaldonado460): la misma lógica de
// desempaquetado P.A.C.K.E.R. y de decodificación VOE, adaptada a
// `fetchText` (topes de cuerpo, trace) y a la convención de opts del repo.
//
// Contrato: cada extractor devuelve { url, label, height?, referer } o null
// y nunca lanza. Los tests mockean `fetchImpl`, así que el desempaquetado y
// la decodificación quedan cubiertos sin red.
import { decodeEntities, fetchText, postForm, postJson, USER_AGENT } from './http.js';
import { formatOf, hlsInfo, publicUrl } from './provider-common.js';
import { parseAttrs } from './htmlscan.js';

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';

function b36(n) {
  let s = '';
  let x = n;
  while (x) {
    s = BASE36[x % 36] + s;
    x = Math.floor(x / 36);
  }
  return s || '0';
}

export function b64Decode(s) {
  const clean = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(clean, 'base64').toString('latin1');
}

/**
 * Desempaqueta un eval P.A.C.K.E.R. clásico (p,a,c,k,e,d) sin ejecutarlo.
 * Devuelve el JS desempaquetado o null si no hay bloque packed.
 */
export function unpackEval(packed) {
  const m = String(packed || '').match(
    /eval\(function\(p,a,c,k,e,d\)[\s\S]*?\}\('(.*?)',(\d+),(\d+),'([^']*)'\.split\('\|'\)/,
  );
  if (!m) return null;
  const [, raw, , cStr, wordsStr] = m;
  const count = parseInt(cStr, 10);
  const dict = wordsStr.split('|');
  let p = raw;
  for (let i = count - 1; i >= 0; i -= 1) {
    if (i < dict.length && dict[i]) {
      p = p.replace(new RegExp(`\\b${b36(i)}\\b`, 'g'), dict[i]);
    }
  }
  return p
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\')
    .replace(/\\x([0-9a-fA-F]{2})/g, (_s, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_s, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Las playlists master de estos CDN llevan token de un solo uso, pero las
 * variantes listadas dentro son reutilizables: se resuelve la de mayor
 * resolución y se devuelve esa URL. Si el master no se puede leer se
 * devuelve tal cual (el primer fetch del reproductor aún funcionaría).
 */
export async function resolveHlsMaster(masterUrl, referer, opts = {}) {
  const fallback = { url: String(masterUrl) };
  const res = await fetchText(String(masterUrl), {
    referer,
    headers: opts.headers || {},
    timeoutMs: opts.hlsMasterTimeoutMs || 5000,
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  });
  if (!res) return fallback;
  const variants = [];
  for (const m of res.text.matchAll(/RESOLUTION=(\d+)x(\d+)[^\n]*\n([^\n]+)/g)) {
    const url = m[3].trim();
    if (url && !url.startsWith('#')) variants.push({ height: parseInt(m[2], 10), url });
  }
  if (!variants.length) return fallback;
  const best = variants.reduce((a, b) => (a.height > b.height ? a : b));
  try {
    return { url: new URL(best.url, String(masterUrl)).href, height: best.height };
  } catch {
    return fallback;
  }
}

function pageTimeout(opts) {
  const timeout = opts.hostTimeoutMs || 6000;
  if (!Number.isFinite(opts.deadlineAt)) return timeout;
  return Math.max(1, Math.min(timeout, opts.deadlineAt - Date.now()));
}

async function getText(url, referer, opts, headers = {}) {
  return fetchText(url, {
    referer,
    headers,
    timeoutMs: pageTimeout(opts),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  });
}

/* -------------------------------- Fastream ------------------------------- */

export function isFastreamHost(host) {
  return String(host || '').includes('fastream');
}

async function extractFastream(url, referer, opts) {
  const ref = referer || url.origin;
  const embedUrl = url.href.replace('/e/', '/embed-').replace('/d/', '/embed-');
  const res = await getText(embedUrl, ref, opts);
  if (!res || /No such file/i.test(res.text)) return null;
  const unpacked = unpackEval(res.text);
  const match = unpacked && unpacked.match(/file:\s*["'](https:[^"']+)["']/);
  if (!match) return null;
  const { url: best, height } = await resolveHlsMaster(match[1], ref, opts);
  return { url: best, label: 'Fastream', height, referer: ref };
}

/* -------------------------------- FileMoon ------------------------------- */

export const FILEMOON_HOST_RE =
  /(^|\.)(filemoon\.(sx|art|com|org|net|info|xyz|top|cc|to)|1azayf9w\.xyz|222i8x\.lol|81u6xl9d\.xyz|8mhlloqo\.fun|96ar\.com|bf0skv\.org|boosteradx\.online|c1z39\.com|cinegrab\.com|f51rm\.com|furher\.in|kerapoxy\.cc|l1afav\.net|moonmov\.pro|smdfs40r\.skin|xcoic\.com|z1ekv717\.fun)$/;
// Los clones de FileMoon rotan dominios .lol (p. ej. el servidor Hyper de Cuevana3K).
export const FILEMOON_CLONE_RE = /\.lol$/;

export function isFileMoonHost(host) {
  return FILEMOON_HOST_RE.test(host) || FILEMOON_CLONE_RE.test(host);
}

async function extractFileMoon(url, referer, opts) {
  const host = url.hostname.toLowerCase();
  const isClone = FILEMOON_CLONE_RE.test(host) && !FILEMOON_HOST_RE.test(host);
  const pathId = url.pathname.replace(/\/+$/, '').replace(/^\/(e|d|v)\//, '');
  if (!pathId) return null;
  const ref = referer || `https://${host}/`;

  let html;
  if (isClone) {
    // Los clones embeben directamente en /v/{id} o /e/{id}.
    const embedPath = url.pathname.startsWith('/v/') ? `/v/${pathId}` : `/e/${pathId}`;
    const res = await getText(`https://${host}${embedPath}`, ref, opts);
    if (!res) return null;
    html = res.text;
  } else {
    let res = await getText(`https://${host}/d/${pathId}`, ref, opts);
    if (!res) {
      // Ruta nueva del reproductor: https://{host}/{id}/stream
      res = await getText(`https://${host}/${pathId}/stream`, ref, opts);
      const link = res && res.text.match(/<a\s+href="([^"]+)"/);
      if (link && /m3u8|\.mp4/.test(link[1])) {
        const streamUrl = link[1].replace(/&amp;/g, '&');
        return { url: streamUrl, label: 'FileMoon', referer: ref };
      }
      return null;
    }
    html = res.text;
  }

  if (/Page not found/i.test(html)) return null;

  // Iframes anidados (atrapadores de anuncios): el último manda.
  const iframes = [...html.matchAll(/iframe.*?src=["'](.*?)[\"']/g)];
  if (iframes.length) {
    const iframeUrl = new URL(iframes[iframes.length - 1][1], `https://${host}/`);
    const nested = await getText(iframeUrl.href, ref, opts);
    if (nested) html = nested.text;
  }

  const unpacked = unpackEval(html) || html;
  let match = unpacked.match(/file:\s*["']((?:https?:)?\/\/[^"']+\.m3u8[^"']*)["']/);
  if (!match) match = unpacked.match(/file:\s*["'](https?:\/\/[^"']+)["']/);
  if (!match) {
    // Clones estilo pixibay: var links={"hls2":"https://…m3u8?…",…}
    match = unpacked.match(/["']hls\d+["']\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/);
  }
  if (!match) return null;

  let raw = match[1].replace(/\\\//g, '/');
  if (raw.startsWith('//')) raw = `https:${raw}`;
  const { url: best, height } = await resolveHlsMaster(raw, ref, opts);
  return { url: best, label: 'FileMoon', height, referer: ref };
}

/* ------------------------------- DoodStream ------------------------------ */

const DOOD_HOSTS = new Set(['doodstream.com', 'myvidplay.com', 'playmogo.com']);
export const DOOD_DOMAIN_RE =
  /(^|\.)(dood|d0000?d|d0o0d|do0od|doood|doooood|doods?|ds2play|ds2video|dsvplay|vidply|all3do|do7go|doply|vide0|vvide0|d-s)\.(to|watch|so|cx|la|ws|sh|pm|wf|re|yt|li|work|pro|stream|com|co|net|club)$/;

export function isDoodStreamHost(host) {
  return DOOD_DOMAIN_RE.test(host) || host === 'dood.to';
}

async function extractDoodStream(url, referer, opts) {
  const videoId = url.pathname.replace(/\/+$/, '').split('/').pop();
  if (!videoId) return null;
  let host = url.hostname.toLowerCase();
  if (!DOOD_HOSTS.has(host)) host = 'playmogo.com';

  let webUrl = new URL(`https://${host}/d/${videoId}`);
  let res = await getText(webUrl.href, `https://${host}/`, opts);
  if (!res) return null;
  if (res.url !== webUrl.href) {
    const finalHost = new URL(res.url).hostname.toLowerCase();
    webUrl = new URL(`https://${finalHost}/d/${videoId}`);
    res = await getText(webUrl.href, `https://${finalHost}/`, opts);
    if (!res) return null;
  }

  let html = res.text;
  const iframeMatch = html.match(/<iframe\s+src="([^"]+)"/);
  if (iframeMatch) {
    const iframeUrl = new URL(iframeMatch[1], webUrl);
    const inner = await getText(iframeUrl.href, webUrl.href, opts);
    if (!inner) return null;
    html = inner.text;
  } else {
    const inner = await getText(webUrl.href.replace('/d/', '/e/'), webUrl.href, opts);
    if (!inner) return null;
    html = inner.text;
  }

  const match = html.match(
    /dsplayer\.hotkeys[^']+'([^']+).+?function\s*makePlay.+?return[^?]+([^"]+)/s,
  );
  if (!match) return null;

  const token = match[2];
  const passUrl = new URL(match[1], webUrl);
  const pass = await getText(passUrl.href, webUrl.href, opts);
  if (!pass) return null;

  const src = pass.text.includes('cloudflarestorage.') ? pass.text.trim() : pass.text + token + String(Date.now());
  if (!/^https?:/.test(src)) return null;
  return { url: src, label: 'DoodStream', referer: webUrl.href };
}

/* ------------------------------- Streamtape ------------------------------ */

export const STREAMTAPE_HOST_RE =
  /(^|\.)(streamtape|strtape|streamta|strcloud|strtpe|scloud|stape|shavetape|streamadblockplus|streamadblocker|tapewithadblock|adblocktape|antiadtape|tapeblocker|streamnoads|tapeadvertisement|tapeadsenjoyer|watchadsontape|tpead|advertape|gettapeads|advtpe)\.(com|cloud|net|pe|site|link|cc|online|fun|cash|to|xyz|org|wiki|club|me|art)$/;

export function isStreamtapeHost(host) {
  return STREAMTAPE_HOST_RE.test(host) || host === 'streamtape.com';
}

// El src de StreamTape viene como concatenación JS de literales con
// .substring(n) ocasionales: '//srv/' + 'ZZget_video…'.substring(2).
// Se interpreta literal a literal (equivalente a la intención del
// decodeSrc de referencia, pero válido para cualquier forma de comillas).
function decodeStreamtapeSrc(raw) {
  const text = String(raw || '');
  let out = '';
  const literalRe = /(["'])((?:(?!\1)[\s\S])*)\1((?:\s*\.substring\(\d+\))*)/g;
  let match;
  while ((match = literalRe.exec(text))) {
    let chunk = match[2];
    for (const sub of match[3].matchAll(/substring\((\d+)\)/g)) {
      chunk = chunk.slice(parseInt(sub[1], 10));
    }
    out += chunk;
  }
  return out;
}

async function extractStreamtape(url, referer, opts) {
  const videoId = url.pathname.replace(/\/+$/, '').split('/').pop();
  if (!videoId) return null;
  const host = url.hostname.toLowerCase();
  const webUrl = new URL(`https://${host}/e/${videoId}`);
  const ref = `https://${host}/`;

  // 503 aquí es Cloudflare protegiendo el host: sin reintento, el dispatcher
  // devuelve null y el llamante puede usar el embed externo.
  const res = await getText(webUrl.href, ref, opts);
  if (!res) return null;

  const matches = [...res.text.matchAll(/ById\('.+?=\s*(["']\/\/[^;<]+)/g)];
  const raw = matches.length ? matches[matches.length - 1][1] : undefined;
  if (!raw) return null;

  const decoded = decodeStreamtapeSrc(raw);
  if (!decoded) return null;
  let srcUrl = decoded + '&stream=1';
  if (srcUrl.startsWith('//')) srcUrl = `https:${srcUrl}`;
  const played = await getText(srcUrl, webUrl.href, opts);
  if (!played || !/\.(mp4|m3u8)(\?|$)/.test(played.url)) return null;
  return { url: played.url, label: 'Streamtape', referer: webUrl.href };
}

/* --------------------------------- Uqload -------------------------------- */

export function isUqloadHost(host) {
  return /(^|\.)uqload\./.test(host);
}

async function extractUqload(url, referer, opts) {
  void referer;
  const videoId = url.pathname.replace(/\/+$/, '').split('/').pop();
  if (!videoId) return null;
  const res = await getText(`https://uqload.vc/embed-${videoId}.html`, undefined, opts);
  if (!res || /File Not Found/i.test(res.text)) return null;
  const match = res.text.match(/sources:\s*\[\{\s*file:\s*['"]([^'"]+)['"]/);
  if (!match) return null;
  return { url: match[1], label: 'Uqload' };
}

/* ------------------------------ Vimeos guard ---------------------------- */
// El player actual de Vimeos puede responder primero con un formulario
// #playback. El POST devuelve XVSPlaybackGuard.create({ credential, url }).
// El CDN sólo acepta el master con X-XVS-Playback y un User-Agent de escritorio;
// el host del grant es parte de la credencial y no se reescribe.

const VIMEOS_HOST_RE = /(^|\.)vimeos\.(?:net|com|zip|xyz|site|org)$/i;

export function isVimeosHost(host) {
  return VIMEOS_HOST_RE.test(String(host || '').toLowerCase().replace(/^www\./, ''));
}

function vimeosMedia(raw, base) {
  const url = publicUrl(raw, base);
  if (!url || !isVimeosHost(url.hostname)) return null;
  const format = formatOf(url.href);
  return format ? { url: url.href, format } : null;
}

function validPlaybackCredential(value) {
  const credential = String(value || '').trim();
  return /^[A-Za-z0-9._~-]{16,256}$/.test(credential) ? credential : '';
}

/** Objeto JSON balanceado tras un marcador, sin evaluar JavaScript. */
function readBalancedJsonAfter(text, markerRe) {
  const marker = markerRe.exec(text);
  if (!marker) return null;
  const start = text.indexOf('{', marker.index + marker[0].length);
  if (start < 0) return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = start; i < text.length && i < start + 65536; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) {
      try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

function vimeosGrantFromPayload(payload, pageUrl) {
  const credential = validPlaybackCredential(payload?.credential);
  const media = vimeosMedia(payload?.url, pageUrl);
  return credential && media ? { ...media, credential } : null;
}

/**
 * Grant en sus dos formas actuales (dic-2026, latinuvio-V2/Anonimo-00/Pelicuals):
 * `XVSPlaybackGuard.create({credential,url})` en la respuesta al POST y
 * `CONFIG.pgRuntimeGrant = {credential,url}` en las páginas `?cf=`. Si el
 * objeto no es JSON limpio (CONFIG como literal JS), respaldo por regex a la
 * credencial hex64 + URL .m3u8 emparejados, como hace latinuvio.
 */
export function readVimeosGrant(html, pageUrl) {
  const text = String(html || '');
  const fromObject = vimeosGrantFromPayload(readBalancedJsonAfter(text, /XVSPlaybackGuard\s*\.\s*create\s*\(/i), pageUrl)
    || vimeosGrantFromPayload(readBalancedJsonAfter(text, /pgRuntimeGrant\b/i), pageUrl);
  if (fromObject) return fromObject;
  const credential = validPlaybackCredential(text.match(/"?credential"?\s*:\s*"([0-9a-f]{64})"/i)?.[1]);
  const media = credential ? vimeosMedia(text.match(/"?url"?\s*:\s*"(https?:[^"]+\.m3u8[^"]*)"/i)?.[1], pageUrl) : null;
  return credential && media ? { ...media, credential } : null;
}

/**
 * Forma alternativa `window.VIDAPI_CF_STREAM_RESPONSE = {data:{stream_urls:[…]}}`
 * (Anonimo-00, latinuvio): la URL sale de la lista y la credencial del
 * pgRuntimeGrant de la misma página.
 */
export function readVimeosStreamResponse(html, pageUrl) {
  const text = String(html || '');
  const payload = readBalancedJsonAfter(text, /VIDAPI_CF_STREAM_RESPONSE\b/i);
  const list = Array.isArray(payload?.data?.stream_urls) ? payload.data.stream_urls
    : Array.isArray(payload?.stream_urls) ? payload.stream_urls : null;
  if (!list) return null;
  for (const entry of list) {
    const media = vimeosMedia(entry, pageUrl);
    if (!media) continue;
    const credential = readVimeosGrant(text, pageUrl)?.credential
      || validPlaybackCredential(text.match(/"?credential"?\s*:\s*"([0-9a-f]{64})"/i)?.[1]);
    return { ...media, credential };
  }
  return null;
}

/** Formulario #playback → acción misma origin y body urlencoded completo. */
export function parseVimeosPlaybackForm(html, pageUrl) {
  const text = String(html || '');
  let page;
  try { page = new URL(pageUrl); } catch { return null; }
  for (const match of text.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    const attrs = parseAttrs(match[1]);
    if (attrs.id !== 'playback' || !/^post$/i.test(attrs.method || '')) continue;
    const action = publicUrl(decodeEntities(attrs.action || pageUrl), pageUrl);
    if (!action || action.origin !== page.origin) continue;
    const fields = [];
    for (const input of match[2].matchAll(/<input\b([^>]*)>/gi)) {
      const field = parseAttrs(input[1]);
      const name = String(field.name || '').trim();
      if (!name) continue;
      const type = String(field.type || 'hidden').toLowerCase();
      if (!['hidden', 'text'].includes(type)) continue;
      if (/(?:^|\s)disabled(?:\s|=|$)/i.test(input[1])) continue;
      fields.push([name, decodeEntities(field.value || '')]);
    }
    if (!fields.length) continue;
    return {
      action: action.href,
      origin: action.origin,
      fields: Object.fromEntries(fields),
      body: new URLSearchParams(fields).toString(),
    };
  }
  return null;
}

// El POST del gate va con las cookies que dejó el GET (Anonimo-00/Kinora usan
// sesión persistente): sin ellas el servidor puede devolver la página vacía.
function vimeosCookiePairs(headers) {
  let raw = [];
  try { raw = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : []; } catch { raw = []; }
  if (!raw.length) {
    const single = headers?.get?.('set-cookie');
    if (single) raw = [single];
  }
  const pairs = [];
  for (const entry of raw) {
    const pair = String(entry).split(';')[0].trim();
    if (/^[^=;\s]+=[^;]*$/.test(pair)) pairs.push(pair);
  }
  return pairs;
}

function mergeCookiePairs(base, extra) {
  const byName = new Map();
  for (const pair of [...base, ...extra]) byName.set(pair.split('=')[0], pair);
  return [...byName.values()];
}

function refererIsVimeos(referer) {
  try { return isVimeosHost(new URL(String(referer)).hostname); } catch { return false; }
}

async function vimeosGuardedResult(html, pageUrl, opts) {
  const grant = readVimeosGrant(html, pageUrl) || readVimeosStreamResponse(html, pageUrl);
  if (!grant) return null;
  // No se añade Referer/Origin al CDN: la referencia pública indica que
  // algunos shards los rechazan. El guard y el UA son los que exige el player.
  const headers = { 'User-Agent': opts.userAgent || USER_AGENT };
  if (grant.credential) headers['X-XVS-Playback'] = grant.credential;
  // El grant ya es el master/medio que el reproductor usa. No lo sustituimos
  // por una variante ni por otro host: la credencial y el shard pertenecen a
  // esa URL. La validación posterior sondea sus variantes con estas cabeceras.
  return {
    url: grant.url,
    format: grant.format,
    label: 'Vimeos',
    headers,
    referer: '',
  };
}

const VIMEOS_NESTED_EMBED_RE = /https?:\/\/(?:www\.)?vimeos\.(?:net|com|zip|xyz|site|org)\/embed-[A-Za-z0-9]+\.html[^"'<>\s]*/i;
const VIMEOS_MAX_ROUNDS = 3;
const VIMEOS_MAX_NESTED = 3;

/**
 * Resuelve el guard y devuelve también la última respuesta HTML. Así el
 * extractor legado puede reutilizarla si el POST entrega un player antiguo,
 * sin otro GET y sin ejecutar el packed JavaScript.
 */
async function resolveVimeosGuard(url, referer, opts, depth = 0, visited = new Set()) {
  // Un Referer vimeos.* en el GET del gate hace que el POST responda una
  // página vacía (latinuvio-V2): el gate se pide sin referer en ese caso.
  const gateReferer = refererIsVimeos(referer) ? undefined : referer;
  const initial = await getText(url.href, gateReferer, opts);
  if (!initial) return { result: null, response: null };
  visited.add(url.href);
  let response = initial;
  let cookies = vimeosCookiePairs(initial.headers);
  for (let attempt = 0; attempt <= VIMEOS_MAX_ROUNDS; attempt += 1) {
    const pageUrl = response.url || url.href;
    const result = await vimeosGuardedResult(response.text, pageUrl, opts);
    if (result) return { result, response };
    const form = parseVimeosPlaybackForm(response.text, pageUrl);
    if (!form) {
      // Player intermedio que embebe el reproductor real (Kinora): se sigue
      // el embed anidado, con tope de profundidad y sin ciclos.
      if (depth < VIMEOS_MAX_NESTED) {
        const nested = String(response.text).match(VIMEOS_NESTED_EMBED_RE)?.[0];
        if (nested && !visited.has(nested)) {
          const inner = await resolveVimeosGuard(new URL(nested), pageUrl, opts, depth + 1, visited); // eslint-disable-line no-await-in-loop
          if (inner.result) return inner;
        }
      }
      break;
    }
    if (attempt === VIMEOS_MAX_ROUNDS) break;
    const posted = await postForm(form.action, form.body, {
      referer: pageUrl,
      headers: {
        Origin: form.origin,
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        'User-Agent': opts.userAgent || USER_AGENT,
        ...(cookies.length ? { Cookie: cookies.join('; ') } : {}),
      },
      timeoutMs: pageTimeout(opts),
      fetchImpl: opts.fetchImpl,
      signal: opts.signal,
    }); // eslint-disable-line no-await-in-loop
    if (!posted) break;
    cookies = mergeCookiePairs(cookies, vimeosCookiePairs(posted.headers));
    response = posted;
  }
  return { result: null, response };
}

/* --------------------- StreamWish y familia JWPlayer --------------------- */
// StreamWish, VidHide, EarnVids, GoodStream, Lacloud y Vimeos comparten
// salida: reproductor JWPlayer con `file:` plano o empaquetado P.A.C.K.E.R.
// con `var links = {"hls4": "…", …}` (PeliApi streamwish.resolver, Master-HLS
// extractStreamWish/extractVidHide y esencial lib/resolvers). Se extrae el
// candidato con evidencia (links hls*, file:, const src) del cuerpo crudo o
// del desempaquetado —nunca ejecutando JS— y, si es un máster, se resuelve
// su mejor variante como en Fastream/FileMoon. Sin candidato se prueba la
// ruta /dl de DooPlay (hash de 32 hex impreso en la página).

const STREAMWISH_HOST_RE =
  /(streamwish|hlswish|embedwish|wishembed|wishfast|awish|sfastwish|streamhg|swishsrv|dhcplay|audinifer|dwish|strwish|hanerix|vibuxer|hglink|vidhide|filelions|luluvdo|morencius|minochinos|dintezuvio|dramiyos|vedonm|masukestin|earnvids|streamfort|vidnova|goodstream|gs\.one|lacloud|vimeos)/i;

export function isStreamWishHost(host) {
  return STREAMWISH_HOST_RE.test(String(host || ''));
}

const SW_AD_RE = /doubleclick|googlesyndication|adsystem|advert|popunder|\/ads?\//i;

function swCandidate(corpus) {
  if (!corpus) return null;
  const linksBlock = corpus.match(/\blinks\s*=\s*\{([^}]*)\}/i)?.[1] || corpus;
  for (const key of ['hls4', 'hls3', 'hls1', 'hls2']) {
    const m = linksBlock.match(new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`));
    if (m && !SW_AD_RE.test(m[1])) return m[1];
  }
  const file = corpus.match(/\bfile\s*:\s*["']([^"']+)["']/)?.[1];
  if (file && !SW_AD_RE.test(file)) return file;
  const src = corpus.match(/\bconst\s+src\s*=\s*["']([^"']+)["']/)?.[1];
  if (src && !SW_AD_RE.test(src)) return src;
  return null;
}

function swQuotedMedia(corpus) {
  if (!corpus) return null;
  for (const m of corpus.matchAll(/["']((?:https?:)?\/\/[^"'\\\s]+\.(?:m3u8|mp4)(?:\?[^"'\\\s]*)?)["']/gi)) {
    if (!SW_AD_RE.test(m[1])) return m[1];
  }
  return null;
}

// Espejos StreamWish conocidos (Kinora/liss-tv, dic-2026): el mismo /e/<id>
// vive en todos y varios siguen sirviendo el packer clásico mientras el host
// principal ya migró al shell JS de sunny. vibuxer/audinifer encabezan porque
// no redirigen: entregan el packer directamente.
const STREAMWISH_MIRRORS = [
  'vibuxer.com',
  'audinifer.com',
  'flaswish.com',
  'swishsrv.com',
  'streamwish.to',
  'streamwish.com',
  'streamwish.top',
  'strwish.com',
  'hglink.to',
  'hlswish.com',
  'swhoi.com',
  'embedwish.com',
  'hanerix.com',
  'streamwish.fun',
  'streamwish.site',
  'dwish.pro',
  'asnwish.com',
  'jodwish.com',
  'obeywish.com',
  'playerwish.com',
  'wishembed.pro',
  'swdyu.com',
];
const STREAMWISH_RACE_CAP = 6;

function streamwishMirrorUrls(url) {
  const given = url.hostname.toLowerCase();
  // hglink.to es solo un redirector a vibuxer.com: tratarlos como el mismo espejo.
  const givenKey = given === 'hglink.to' ? 'vibuxer.com' : given;
  const hosts = [given];
  for (const host of STREAMWISH_MIRRORS) {
    const key = host === 'hglink.to' ? 'vibuxer.com' : host;
    if (key === givenKey || hosts.includes(host)) continue;
    hosts.push(host);
  }
  return hosts.map((host) => {
    const mirror = new URL(url.href);
    mirror.hostname = host;
    return mirror;
  });
}

async function extractStreamWishLegacy(url, referer, opts, initial = null) {
  if (initial) return extractStreamWishLegacyOnce(url, referer, opts, initial);
  const mirrors = streamwishMirrorUrls(url);
  if (mirrors.length <= 1) return extractStreamWishLegacyOnce(url, referer, opts);
  // Carrera de espejos: misma id, espejos distintos. Gana el primero que
  // devuelva medio; los perdedores quedan acotados por el plazo del proveedor.
  const cap = opts.streamwishMirrorRaceCap ?? STREAMWISH_RACE_CAP;
  const attempts = mirrors.slice(0, Math.max(1, cap))
    .map((mirror) => extractStreamWishLegacyOnce(mirror, referer, opts).catch(() => null));
  const settled = await Promise.allSettled(attempts);
  for (const entry of settled) {
    if (entry.status === 'fulfilled' && entry.value?.url) return entry.value;
  }
  return null;
}

async function extractStreamWishLegacyOnce(url, referer, opts, initial = null) {
  // hglink.to es un redirector: el backend responde en vibuxer.com (esencial).
  const target = new URL(url.href.replace('hglink.to', 'vibuxer.com'));
  const ref = referer || target.origin;
  const res = initial || await getText(target.href, ref, opts);
  if (!res) return null;
  const baseForResolve = res.url || target.href;
  const unpacked = unpackEval(res.text);

  let raw = swCandidate(res.text) || swCandidate(unpacked);
  if (!raw) raw = swQuotedMedia(unpacked);
  if (!raw) {
    const fileCode = target.pathname.match(/\/(?:e|d)\/([\w-]+)/)?.[1] || '';
    const pageHash = res.text.match(/[0-9a-f]{32}/i)?.[0] || '';
    if (fileCode && pageHash) {
      const dl = await fetchText(
        `${target.origin}/dl?op=view&file_code=${encodeURIComponent(fileCode)}&hash=${pageHash}&embed=1&referer=&adb=1&hls4=1`,
        {
          referer: target.href,
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          timeoutMs: pageTimeout(opts),
          fetchImpl: opts.fetchImpl,
          trace: opts.trace,
        },
      );
      if (dl) raw = dl.text.match(/https?:\/\/[^\s"'<]+\.m3u8[^\s"'<]*/i)?.[0] || null;
    }
  }
  if (!raw) raw = swQuotedMedia(res.text);
  if (!raw || SW_AD_RE.test(raw)) return null;

  let media;
  try {
    media = new URL(raw.replace(/\\\//g, '/'), baseForResolve);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(media.protocol)) return null;
  let origin = target.origin;
  try { origin = new URL(baseForResolve).origin; } catch { /* se conserva el del embed */ }

  let best = media.href;
  let height;
  if (/\.m3u8(?:$|[?#])/i.test(media.href)) {
    const resolved = await resolveHlsMaster(media.href, `${origin}/`, opts);
    best = resolved.url;
    height = resolved.height;
  }
  return { url: best, label: hostLabelOf(url.href), height, referer: `${origin}/` };
}

async function extractStreamWish(url, referer, opts) {
  if (isVimeosHost(url.hostname) && opts.allowVimeosGuard) {
    const guarded = await resolveVimeosGuard(url, referer, opts);
    if (guarded.result) return guarded.result;
    // El player antiguo también puede venir después del POST. Reutilizamos la
    // respuesta en vez de pedir de nuevo el formulario que ya fue resuelto.
    if (guarded.response) return extractStreamWishLegacy(url, referer, opts, guarded.response);
    return null;
  }
  const legacy = await extractStreamWishLegacy(url, referer, opts);
  if (legacy?.url) return legacy;
  // La generación nueva (shell JS) ya no imprime `links`/`file:`: el medio
  // llega por `/api/stream?s=<slug>` del host que sirve el shell.
  return extractSunnyStreamWish(url, referer, opts);
}

/* ------------------------- Sunny (VidHigh/StreamWish) ------------------------ */
// Los embeds de nueva generación son shells JS: el bundle pide el medio a
// `/api/stream?s=<slug>&pv=<pv>` del origen que sirve la página, con
// `s` = último segmento del path de ESA URL y `pv` = su query `pv` si la
// trae. La respuesta trae `data.stream` ({hls,tiktok,tiktok_alt,direct,
// prefer}) y el orden de preferencia sale del propio bundle (`Cs`).

const VIDHIGH_HOSTS = ['vidhigh-player.com', 'vidhigh-stream.com', 'vidhigh-embed.com'];

export function isVidHighHost(host) {
  return /vidhigh/i.test(String(host || ''));
}

function sunnySources(data) {
  const stream = data?.stream;
  if (!stream || typeof stream !== 'object') return [];
  const order = stream.prefer === 'hls'
    ? ['hls', 'tiktok', 'tiktok_alt', 'direct']
    : ['tiktok', 'tiktok_alt', 'hls', 'direct'];
  return order
    .map((key) => stream[key])
    .filter((value) => typeof value === 'string' && /^https?:\/\//i.test(value));
}

function sunnySlug(url) {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).pop() || '';
  } catch {
    return '';
  }
}

function sunnyPv(url) {
  try {
    return new URL(url).searchParams.get('pv') || '';
  } catch {
    return '';
  }
}

/**
 * Lector web (r.jina.ai, el mismo que usa CinemaOS) para pedir la API desde
 * otra IP cuando la directa retiene la config sin `data.stream`. Es opt-in
 * explícito: solo se reintenta si hay una base configurada
 * (`sunnyReaderBase`, o `cinemaosReaderBase` no vacía); sin base no se
 * quema presupuesto. El doctor midió el 2026-12-29 que el lector por
 * defecto también sale retenido (+4 peticiones y seguir en cero), así que
 * activarlo por defecto solo añadía latencia. La clave de Jina, si la hay,
 * es la compartida `jinaApiKey` de las opciones del resolver.
 */
function sunnyReaderUrl(opts, apiUrl) {
  if (opts?.sunnyReaderBase === null) return '';
  const base = opts?.sunnyReaderBase || opts?.cinemaosReaderBase || '';
  try {
    const url = new URL(base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return '';
    return `${url.href.replace(/\/+$/, '')}/${apiUrl}`;
  } catch {
    return '';
  }
}

/** JSON directo o envuelto en el texto del lector (cabeceras + contenido). */
function parseSunnyJson(text) {
  const raw = String(text || '');
  try {
    return JSON.parse(raw);
  } catch { /* el lector antepone título/fuente al contenido */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function fetchSunnyJson(url, pageUrl, opts, timeoutMs, headers = {}) {
  const res = await fetchText(url, {
    referer: pageUrl,
    headers,
    timeoutMs: Math.min(pageTimeout(opts), timeoutMs),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  });
  return res?.text ? parseSunnyJson(res.text) : null;
}

async function extractSunnyApi(host, slug, pv, pageUrl, opts, label, state = null) {
  if (!host || !slug) return null;
  const api = `https://${host}/api/stream?s=${encodeURIComponent(slug)}${pv ? `&pv=${encodeURIComponent(pv)}` : ''}`;
  let parsed = await fetchSunnyJson(api, pageUrl, opts, 4000, { accept: 'application/json' });
  // Config del player sin `stream` (retención anti-bot): en los espejos
  // devuelve la misma forma, así que el llamante no debe insistir. Pero la
  // retención es por IP: un reintento por el lector web (otra salida) sí
  // puede traer el medio, igual que el renderizado de CinemaOS. Solo se
  // reintenta una vez y solo cuando la vía directa no trajo fuentes.
  if (state && parsed?.data && typeof parsed.data === 'object') state.sawConfig = true;
  let sources = sunnySources(parsed?.data);
  if (!sources.length) {
    const reader = sunnyReaderUrl(opts, api);
    if (reader) {
      if (Array.isArray(opts.trace)) opts.trace.push('sunny: API sin stream (retención); reintento por lector');
      const auth = opts.jinaApiKey ? { Authorization: `Bearer ${opts.jinaApiKey}` } : {};
      const viaReader = await fetchSunnyJson(reader, pageUrl, opts, 6000, { accept: 'text/plain, application/json', ...auth });
      const readerSources = sunnySources(viaReader?.data);
      if (readerSources.length) {
        parsed = viaReader;
        sources = readerSources;
      }
    }
  }
  if (!sources.length || SW_AD_RE.test(sources[0])) return null;
  let media;
  try {
    media = new URL(sources[0]);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(media.protocol)) return null;
  let best = media.href;
  let height;
  if (/\.m3u8(?:$|[?#])/i.test(media.href)) {
    const resolved = await resolveHlsMaster(media.href, `https://${host}/`, opts);
    best = resolved.url;
    height = resolved.height;
  }
  return { url: best, label, height, referer: `https://${host}/` };
}

/** VidHigh: la app corre en el origen del embed y pide ahí `/api/stream`. */
async function extractVidHigh(url, referer, opts) {
  const slug = sunnySlug(url.href);
  const pv = url.searchParams.get('pv') || '';
  const hosts = [...new Set([url.hostname, ...VIDHIGH_HOSTS])];
  for (const host of hosts) {
    const state = {};
    const found = await extractSunnyApi(host, slug, pv, url.href, opts, 'VidHigh', state);
    if (found?.url) return found;
    // El origen respondió la config sin medio: los espejos retienen igual
    // (verificado) y cada intento quema presupuesto; solo se insiste tras
    // un error de red/HTTP, no tras una retención limpia.
    if (state.sawConfig) break;
  }
  return null;
}

/**
 * StreamWish nueva generación: el embed redirige a un shell (`/tphd`) y el
 * bundle pide el medio a `/api/stream` del host final. hglink.to salta a
 * vibuxer por JS (sin redirect HTTP): se replica ese destino y el suyo.
 */
async function extractSunnyStreamWish(url, referer, opts) {
  const ref = referer || url.origin;
  const label = hostLabelOf(url.href);
  const attempts = [];
  const seen = new Set();
  const add = (pageUrl) => {
    const host = (() => { try { return new URL(pageUrl).hostname; } catch { return ''; } })();
    const slug = sunnySlug(pageUrl);
    const pv = sunnyPv(pageUrl);
    const key = `${host}|${slug}|${pv}`;
    if (!host || !slug || seen.has(key)) return;
    seen.add(key);
    attempts.push({ host, slug, pv, pageUrl });
  };
  if (url.hostname === 'hglink.to') {
    // hglink.to no tiene /api/stream: salta por JS a vibuxer, que redirige
    // al shell sunny. Se intenta el destino seguido; pedirle a vibuxer.com
    // su propio /api/stream es un 403 seguro cuando hubo redirección.
    const vibuxer = url.href.replace('hglink.to', 'vibuxer.com');
    const followedVibuxer = await getText(vibuxer, ref, opts).catch(() => null);
    let followedHost = '';
    try { followedHost = followedVibuxer?.url ? new URL(followedVibuxer.url).hostname : ''; } catch { followedHost = ''; }
    if (followedHost && followedHost !== 'vibuxer.com') add(followedVibuxer.url);
    else add(vibuxer);
  } else {
    add(url.href);
    const followed = await getText(url.href, ref, opts).catch(() => null);
    if (followed?.url && followed.url !== url.href) add(followed.url);
  }
  for (const attempt of attempts) {
    const found = await extractSunnyApi(attempt.host, attempt.slug, attempt.pv, attempt.pageUrl, opts, label);
    if (found?.url) return found;
  }
  return null;
}

/* ----------------------------------- VOE --------------------------------- */

const VOE_EXTRA_DOMAINS = new Set([
  '19turanosephantasia.com', '20demidistance9elongations.com', '30sensualizeexpression.com',
  '321naturelikefurfuroid.com', '35volitantplimsoles5.com', '449unceremoniousnasoseptal.com',
  '745mingiestblissfully.com', 'adrianmissionminute.com', 'alleneconomicmatter.com',
  'antecoxalbobbing1010.com', 'apinchcaseation.com', 'audaciousdefaulthouse.com',
  'availedsmallest.com', 'bigclatterhomesguideservice.com', 'boonlessbestselling244.com',
  'bradleyviewdoctor.com', 'brittneystandardwestern.com', 'brucevotewithin.com',
  'christopheruntilpoint.com', 'chromotypic.com', 'chuckle-tube.com',
  'cindyeyefinal.com', 'counterclockwisejacky.com', 'crownmakermacaronicism.com',
  'crystaltreatmenteast.com', 'cyamidpulverulence530.com', 'diananatureforeign.com',
  'donaldlineelse.com', 'edwardarriveoften.com', 'erikcoldperson.com',
  'figeterpiazine.com', 'fittingcentermondaysunday.com', 'fraudclatterflyingcar.com',
  'gamoneinterrupted.com', 'generatesnitrosate.com', 'goofy-banana.com',
  'graceaddresscommunity.com', 'greaseball6eventual20.com', 'guidon40hyporadius9.com',
  'heatherdiscussionwhen.com', 'housecardsummerbutton.com', 'jamessoundcost.com',
  'jamiesamewalk.com', 'jasminetesttry.com', 'jayservicestuff.com',
  'jennifercertaindevelopment.com', 'jilliandescribecompany.com', 'johnalwayssame.com',
  'jonathansociallike.com', 'josephseveralconcern.com', 'kathleenmemberhistory.com',
  'kellywhatcould.com', 'kennethofficialitem.com', 'kristiesoundsimply.com',
  'lancewhosedifficult.com', 'launchreliantcleaverriver.com', 'lauradaydo.com',
  'lisatrialidea.com', 'loriwithinfamily.com', 'lukecomparetwo.com',
  'lukesitturn.com', 'mariatheserepublican.com', 'matriculant401merited.com',
  'maxfinishseveral.com', 'metagnathtuggers.com', 'michaelapplysome.com',
  'mikaylaarealike.com', 'nathanfromsubject.com', 'nectareousoverelate.com',
  'nonesnanking.com', 'paulkitchendark.com', 'realfinanceblogcenter.com',
  'rebeccaneverbase.com', 'reputationsheriffkennethsand.com', 'richardsignfish.com',
  'roberteachfinal.com', 'robertordercharacter.com', 'robertplacespace.com',
  'sandratableother.com', 'sandrataxeight.com', 'scatch176duplicities.com',
  'sethniceletter.com', 'shannonpersonalcost.com', 'simpulumlamerop.com',
  'stevenimaginelittle.com', 'strawberriesporail.com', 'telyn610zoanthropy.com',
  'timberwoodanotia.com', 'toddpartneranimal.com', 'toxitabellaeatrebates306.com',
  'uptodatefinishconferenceroom.com', 'valeronevijao.com', 'walterprettytheir.com',
  'wolfdyslectic.com', 'yodelswartlike.com',
]);

export function isVoeHost(host) {
  return host.includes('voe') || host === 'smoki.cc' || VOE_EXTRA_DOMAINS.has(host);
}

function voeDecode(ct, lutsRaw) {
  const lut = String(lutsRaw)
    .slice(2, -2)
    .split("','")
    .map((i) => i.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  let txt = '';
  for (const ch of String(ct)) {
    let x = ch.charCodeAt(0);
    if (x > 64 && x < 91) x = ((x - 52) % 26) + 65;
    else if (x > 96 && x < 123) x = ((x - 84) % 26) + 97;
    txt += String.fromCharCode(x);
  }
  for (const entry of lut) {
    txt = txt.replace(new RegExp(entry, 'g'), '');
  }
  const first = b64Decode(txt);
  const second = [...first].map((c) => String.fromCharCode(c.charCodeAt(0) - 3)).join('');
  const third = b64Decode([...second].reverse().join(''));
  return JSON.parse(third);
}

async function extractVoe(url, referer, opts) {
  const ref = referer || url.origin;
  let webUrl = url;
  if (!webUrl.pathname.includes('/e/')) {
    webUrl = new URL(`/e${webUrl.pathname}`, webUrl.origin);
  }

  let res = await getText(webUrl.href, ref, opts);
  if (!res) return null;
  let html = res.text;
  while (html.includes('const currentUrl')) {
    const redirect = html.match(/window\.location\.href\s*=\s*'([^']+)/);
    if (!redirect) break;
    webUrl = new URL(redirect[1], webUrl);
    res = await getText(webUrl.href, ref, opts);
    if (!res) return null;
    html = res.text;
  }

  if (/An error occurred during encoding/i.test(html)) return null;

  const heightMatch = html.match(/<b>(\d{3,})p<\/b>/);
  const height = heightMatch ? parseInt(heightMatch[1], 10) : undefined;

  // Variante moderna ofuscada: json">["…"]</script> + script externo con la LUT.
  const modern = html.match(/json">\["([^"]+)"\]<\/script>\s*<script\s*src="([^"]+)/);
  if (modern) {
    const scriptUrl = new URL(modern[2], webUrl);
    const script = await getText(scriptUrl.href, ref, opts);
    const repl = script && script.text.match(/(\[(?:'\W{2}'[,\]]){1,9})/);
    if (repl) {
      try {
        const decoded = voeDecode(modern[1], repl[1]);
        const candidates = ['file', 'source', 'direct_access_url']
          .filter((k) => typeof decoded[k] === 'string' && decoded[k])
          .map((k) => decoded[k]);
        if (candidates.length) {
          candidates.sort((a, b) => {
            const da = parseInt(a.match(/\d+/)?.[0] ?? '0', 10);
            const db = parseInt(b.match(/\d+/)?.[0] ?? '0', 10);
            return db - da;
          });
          return { url: candidates[0], label: 'VOE', height, referer: ref };
        }
      } catch {
        // cae a las variantes legacy de abajo
      }
    }
  }

  const patterns = [
    /mp4["']:\s*["']([^"']+)["'],\s*["']video_height["']:\s*(\d+)/,
    /hls['"]:\s*['"]([^'"]+)/,
    /hls["']:\s*["']([^"']+)["'],\s*["']video_height["']:\s*(\d+)/,
  ];
  for (const pattern of patterns) {
    const m = html.match(pattern);
    if (m && m[1]) {
      return { url: m[1].replace(/\\\//g, '/'), label: 'VOE', height, referer: ref };
    }
  }
  return null;
}


/* -------------------------------- Nupload -------------------------------- */
// El .m3u8 se arma con una lista de números ofuscados (base64 → solo dígitos
// → charCode = valor − <desplazamiento>) más una sesión `sesz`, y el prefijo
// resultante (`https://sjN.ibra.lat/?s=…`) ya es la playlist del CDN.
//
// Dos generaciones del mismo truco, las dos soportadas:
//   vieja: `var cdn = [...]; cdn.forEach(...)` con desplazamiento fijo 4495353
//   nueva (2026-12): `var destino = ""; lista.forEach(...)` con el
//          desplazamiento escrito en el cuerpo del forEach (− 8424524, − 389760…)
//
// Trampa del CDN: cuando falta el `Referer` responde `200` con el mismo
// `content-type` que la playlist pero el cuerpo es «File deleted by DMCA
// request». Por eso solo se acepta si el cuerpo trae `#EXTM3U` (o si la URL
// apunta a un .m3u8/.mp4 real).
export function isNuploadHost(host) {
  return String(host || '').includes('nupload');
}

/** Playlist armada con la lista de números ofuscados; null si no se reconoce. */
export function decodeNuploadTarget(html) {
  const text = String(html || '');
  const loop = text.match(/var\s+([A-Za-z_$][\w$]*)\s*=\s*""\s*;\s*([A-Za-z_$][\w$]*)\.forEach/);
  if (!loop) return '';
  const arrayVar = loop[2];
  const arr = text.match(new RegExp(`(?:var\\s+)?${arrayVar}\\s*=\\s*\\[([\\s\\S]{0,40000}?)\\]`));
  if (!arr) return '';
  const values = arr[1].match(/"[^"]*"/g);
  if (!values || !values.length) return '';
  const offset = Number((text.match(/parseInt\(atob\(value\)\.replace\(\/\\D\/g,\s*''\)\)\s*-\s*(\d{5,9})/) || [])[1]) || 4495353;
  let prefix = '';
  for (const value of values) {
    const digits = b64Decode(value.slice(1, -1)).replace(/\D/g, '');
    if (!digits) return '';
    const code = parseInt(digits, 10) - offset;
    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return '';
    prefix += String.fromCharCode(code);
  }
  if (!/^https?:\/\//i.test(prefix)) return '';
  const session = (text.match(/sesz\s*=\s*"([^"]+)"/) || [])[1] || '';
  return session ? `${prefix}?s=${session}` : prefix;
}

async function extractNupload(url, referer, opts) {
  const ref = 'https://nupload.my/';
  const res = await getText(url.href, ref, opts);
  if (!res) return null;
  const target = decodeNuploadTarget(res.text);
  if (!target) return null;
  const landed = await getText(target, ref, opts);
  const finalUrl = landed && landed.url ? landed.url : target;
  if (!/^https?:\/\//i.test(finalUrl)) return null;
  const esPlaylist = !!landed && /#EXTM3U/i.test(String(landed.text || ''));
  if (!esPlaylist && !/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(finalUrl)) return null;
  const info = esPlaylist ? hlsInfo(String(landed.text)) : null;
  return {
    url: finalUrl,
    label: 'Nupload',
    referer: ref,
    ...(esPlaylist ? { format: 'HLS' } : {}),
    ...(info?.height ? { height: info.height } : {}),
  };
}

/* --------------------- Familia JWPlayer / embeds ------------------------- */
// Embed69 (EntrePeliculas, MegaDede, FlixLatam, PelisPedia) publica muchos
// reproductores distintos. Todos comparten el mismo esqueleto: una página con
// un `<script>` (a veces P.A.C.K.E.R.) que declara `sources:[{file:"…"}]`,
// `file:"…"` o `links = {"hls4":"…"}`. Un único lector de evidencias cubre ese
// patrón; cada host aporta su lista de rutas y su etiqueta.

const AD_MEDIA_RE = /doubleclick|googlesyndication|adsystem|advert|popunder|\/ads?\//i;
const MEDIA_RE = /\.(?:m3u8|mp4|mkv|webm|m4v)(?:$|[?#])|\/hls\//i;

/** Normaliza el literal de un medio (escapes de JS, `//cdn…`, `\u0026`). */
export function cleanMediaUrl(raw) {
  let value = String(raw || '')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/&amp;/g, '&')
    .trim();
  if (!value || AD_MEDIA_RE.test(value)) return '';
  if (/^(?:javascript|data|blob):/i.test(value)) return '';
  if (value.startsWith('//')) value = `https:${value}`;
  return value;
}

const MEDIA_PATTERNS = [
  /sources\s*:\s*\[\s*\{[^{}]{0,400}?(?:file|src)\s*:\s*["']([^"']+)["']/gi,
  /\{\s*(?:file|src)\s*:\s*["']([^"']+)["']/gi,
  /["']hls\d*["']\s*:\s*["']([^"']+)["']/gi,
  /<source[^>]{0,200}?src=["']([^"']+)["']/gi,
  /og:video:secure_url["'][^>]{0,120}?content=["']([^"']+)["']/gi,
  /["'](?:file|src)["']\s*:\s*["']([^"']+)["']/gi,
  // file:"…" pelado (config JWPlayer sin llaves, típico del packer de
  // Dropload/Supervideo/VidHide): la captura debe ser medio (MEDIA_RE) abajo.
  /\bfile\s*:\s*["']([^"']+)["']/gi,
];

/**
 * Primer medio con evidencia del HTML y de sus bloques empaquetados. Nunca
 * ejecuta JS; acepta rutas relativas y descarta anuncios por patrón.
 */
export function mediaFromHtml(html, baseUrl) {
  const text = String(html || '');
  if (!text) return null;
  const blocks = [text];
  for (const match of text.matchAll(/eval\(function\(p,a,c,k,e,d\)[\s\S]{0,200000}?<\/script>/gi)) {
    const unpacked = unpackEval(match[0]);
    if (unpacked) blocks.push(unpacked);
  }
  const whole = unpackEval(text);
  if (whole) blocks.push(whole);

  for (const block of blocks) {
    for (const pattern of MEDIA_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of block.matchAll(pattern)) {
        const media = cleanMediaUrl(match[1]);
        if (!media || !MEDIA_RE.test(media)) continue;
        try {
          const abs = new URL(media, baseUrl || undefined).href;
          if (!/^https?:/i.test(abs)) continue;
          return { url: abs };
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

/** Master HLS → mejor variante; el MP4/HLS directo se entrega tal cual. */
async function finalizeMedia(media, label, referer, opts) {
  let best = media.url;
  let height;
  if (/\.m3u8(?:$|[?#])/i.test(best)) {
    const resolved = await resolveHlsMaster(best, referer, opts);
    best = resolved.url;
    height = resolved.height;
  }
  return { url: best, label, height, referer };
}

function embedPathId(url) {
  const last = String(url.pathname || '').replace(/\/+$/, '').split('/').pop() || '';
  return last.replace(/^embed-/, '').replace(/\.html?$/i, '');
}

const PAGE_DEAD_RE = /could not be found|no longer available|file (?:was )?deleted|not found|we are sorry|file is not available/i;

/**
 * Recorre las rutas típicas de un player (`/e/`, `/v/`, `/d/`,
 * `/embed-<id>.html`…) y se queda con la primera que exponga un medio.
 */
async function extractEmbedPlayer(url, referer, opts, label, pathTemplates = ['/e/{id}', '/v/{id}']) {
  void referer;
  const id = embedPathId(url);
  if (!id) return null;
  const host = url.hostname.toLowerCase();
  // Referer del propio host: es lo que exigen estos CDN para servir el medio.
  const ref = `https://${host}/`;
  const pages = [];
  if (/\/(?:e|v|d|f)\/|embed-|\.html?$/i.test(url.pathname)) pages.push(url.href);
  for (const template of pathTemplates) pages.push(`https://${host}${template.replace('{id}', id)}`);

  for (const page of [...new Set(pages)]) {
    const res = await getText(page, ref, opts);
    if (!res || PAGE_DEAD_RE.test(res.text)) continue;
    const media = mediaFromHtml(res.text, res.url || page);
    if (!media) continue;
    return finalizeMedia(media, label, ref, opts);
  }
  return null;
}

/* --------------------------------- MixDrop ------------------------------- */

export const MIXDROP_HOST_RE =
  /(^|\.)(mixdrop\.(?:co|to|ag|ps|bf|top|ch|si|io|club|nl|sx|me|pm|ink|tube|link)|m1xdrop\.[a-z]+)$/i;

export function isMixdropHost(host) {
  return MIXDROP_HOST_RE.test(String(host || ''));
}

async function extractMixdrop(url, referer, opts) {
  const id = embedPathId(url);
  if (!id) return null;
  const host = url.hostname.toLowerCase();
  const ref = referer || `https://${host}/`;
  // `/f/` es la ficha pública: el reproductor vive en `/e/`.
  const res = await getText(`https://${host}/e/${id}`, ref, opts);
  if (!res || PAGE_DEAD_RE.test(res.text)) return null;
  const corpora = [res.text];
  const unpacked = unpackEval(res.text);
  if (unpacked) corpora.push(unpacked);
  for (const corpus of corpora) {
    // El nombre de la variable cambia a menudo: cualquier MDCore.<var> con medio.
    for (const match of corpus.matchAll(/MDCore\.(\w+)\s*=\s*["']([^"']+)["']/g)) {
      const value = cleanMediaUrl(match[2]);
      if (!value || !MEDIA_RE.test(value)) continue;
      try {
        return finalizeMedia({ url: new URL(value, `https://${host}/`).href }, 'MixDrop', ref, opts);
      } catch { /* siguiente evidencia */ }
    }
  }
  const media = mediaFromHtml(res.text, `https://${host}/`);
  return media ? finalizeMedia(media, 'MixDrop', ref, opts) : null;
}

/* ---------------------- VidHide, FileLions, LuluStream ------------------- */

export const VIDHIDE_HOST_RE =
  /(^|\.)(vidhide\.(?:com|pro|sbs|to|vip|xyz|top|site|cc|net|org|in|biz|fun|store)|minochinos\.com|dintezuvio\.com|dramiyos\.com|callistanise\.com|vedonm\.com|masukestin\.com|morencius\.com|vidhidepro\.[a-z]+)$/i;

export function isVidHideHost(host) {
  return VIDHIDE_HOST_RE.test(String(host || ''));
}

export const FILELIONS_HOST_RE =
  /(^|\.)(filelions\.(?:to|live|top|com|sbs|vip|xyz|lol|online|site|store|fun|me|cc|biz)|filelion\.[a-z]+)$/i;

export function isFileLionsHost(host) {
  return FILELIONS_HOST_RE.test(String(host || ''));
}

export const LULUSTREAM_HOST_RE =
  /(^|\.)(lulustream\.(?:com|to|net|org|tv|xyz|site)|luluvid\.com|luluvdo\.com)$/i;

export function isLuluStreamHost(host) {
  return LULUSTREAM_HOST_RE.test(String(host || ''));
}

// Espejos VidHide conocidos (Kinora, dic-2026): el mismo id vive en todos;
// si el host dado está caído o exige verificación, otro espejo puede servir
// el packer directamente.
const VIDHIDE_MIRRORS = [
  'vidhide.com',
  'vidhidepro.com',
  'vidhideplus.com',
  'vidhidefast.com',
  'vidhidehub.com',
  'vidhidepre.com',
  'vidhidevip.com',
  'filelions.top',
  'filelions.com',
  'filelions.online',
  'morencius.com',
  'callistanise.com',
  'dhtpre.com',
  'earnvids.xyz',
  'javplaya.com',
  'moflix-stream.click',
  'peytonepre.com',
  'ryderjet.com',
  'smoothpre.com',
  'niikaplayerr.com',
  'kinoger.be',
];
const VIDHIDE_RACE_CAP = 4;

async function extractVidHide(url, referer, opts) {
  const caps = opts.vidHideMirrorRaceCap ?? VIDHIDE_RACE_CAP;
  const mine = url.hostname.toLowerCase();
  const direct = await extractEmbedPlayer(url, referer, opts, 'VidHide', ['/e/{id}', '/v/{id}', '/d/{id}', '/f/{id}']);
  if (direct?.url) return direct;
  if (!(caps > 0)) return null;
  const mirrors = VIDHIDE_MIRRORS.filter((host) => host !== mine).slice(0, caps);
  // Los espejos FileLions comparten motor pero llevan su propia etiqueta en
  // el despachador; aquí se conservan como VidHide (misma familia de CDN).
  const attempts = mirrors.map((host) => {
    const mirror = new URL(url.href);
    mirror.hostname = host;
    return extractEmbedPlayer(mirror, referer, opts, 'VidHide', ['/e/{id}', '/v/{id}', '/d/{id}', '/f/{id}']).catch(() => null);
  });
  const settled = await Promise.allSettled(attempts);
  for (const entry of settled) {
    if (entry.status === 'fulfilled' && entry.value?.url) return entry.value;
  }
  return null;
}

async function extractFileLions(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'FileLions', ['/v/{id}', '/e/{id}', '/d/{id}']);
}

async function extractLuluStream(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'LuluStream', ['/v/{id}', '/d/{id}', '/e/{id}']);
}

/* --------------------------- Vidmoly, Vidoza, StreamHub ------------------ */

export const VIDMOLY_HOST_RE =
  /(^|\.)(vidmoly\.(?:to|me|net|biz|org|com|sx|sic|cc)|vmoly\.[a-z]+)$/i;

export function isVidmolyHost(host) {
  return VIDMOLY_HOST_RE.test(String(host || ''));
}

export const VIDOZA_HOST_RE =
  /(^|\.)(vidoza\.(?:net|co|com|org|to|sx|pw|tv)|vidoza\.[a-z]{2,4})$/i;

export function isVidozaHost(host) {
  return VIDOZA_HOST_RE.test(String(host || ''));
}

export const STREAMHUB_HOST_RE =
  /(^|\.)(streamhub\.(?:to|xyz|world|ink|io|com|fun|site|cc|tv|net|me|one)|streamhls\.[a-z]+)$/i;

export function isStreamHubHost(host) {
  return STREAMHUB_HOST_RE.test(String(host || ''));
}

async function extractVidmoly(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'Vidmoly', ['/embed-{id}.html', '/w/{id}', '/e/{id}']);
}

async function extractVidoza(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'Vidoza', ['/embed-{id}.html', '/e/{id}']);
}

async function extractStreamHub(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'StreamHub', ['/e/{id}', '/v/{id}']);
}

/* ------------------------- WolfStream, GoodStream, etc. ------------------ */

export const WOLFSTREAM_HOST_RE = /(^|\.)(wolfstream\.(?:tv|to|com|net|xyz|online|site)|wolfstream\.[a-z]{2,4})$/i;

export function isWolfStreamHost(host) {
  return WOLFSTREAM_HOST_RE.test(String(host || ''));
}

export const GOODSTREAM_HOST_RE =
  /(^|\.)(goodstream\.(?:one|to|com|net|xyz|site)|gs\.one|streamhide\.(?:com|to|eu|xyz|cc|sbs)|earnvids\.(?:com|pro|to|xyz)|lacloud\.(?:to|com|net)|streamvid\.(?:net|to|com)|vidhidepro\.com)$/i;

export function isGoodStreamHost(host) {
  return GOODSTREAM_HOST_RE.test(String(host || ''));
}

async function extractWolfStream(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'Wolfstream', ['/e/{id}', '/v/{id}', '/d/{id}']);
}

async function extractGoodStream(url, referer, opts) {
  return extractEmbedPlayer(url, referer, opts, 'GoodStream', ['/e/{id}', '/v/{id}', '/d/{id}']);
}

/* ------------------------------ Vidara / oafsuwb -------------------------- */
// Protocolo de liss-tv (vidara.extractor.ts) y Kinora (resolve_oafsuwb): el
// medio llega por POST /api/stream {"filecode", "device":"web"} y la respuesta
// trae streaming_url/url. Kinora además filtra por CDN 97bf1.com y .m3u8; el
// filtro genérico de formato del repo ya cubre el resto. En nuestro pipeline
// el directo de Vidara sale como HLS plano (sin segmentos disfrazados).

export const VIDARA_HOST_RE = /(^|\.)(vidara\.(?:to|com|net|org)|oafsuwb\.com|vjobaio\.[a-z]+)$/i;

export function isVidaraHost(host) {
  return VIDARA_HOST_RE.test(String(host || ''));
}

async function extractVidara(url, referer, opts) {
  const filecode = String(url.pathname || '').split('/').filter(Boolean).pop() || '';
  if (!filecode) return null;
  const payload = await postJson(`${url.origin}/api/stream`, { filecode, device: 'web' }, {
    referer: url.href,
    headers: { Origin: url.origin },
    timeoutMs: pageTimeout(opts),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  const candidate = payload && typeof payload === 'object'
    ? (payload.streaming_url ?? payload.url)
    : null;
  if (typeof candidate !== 'string' || !/^https?:\/\//i.test(candidate)) return null;
  return finalizeMedia({ url: candidate }, 'Vidara', `${url.origin}/`, opts);
}

/* --------------------------- Dropload / Supervideo ------------------------ */
// Gemelos de liss-tv (dropload.extractor.ts / supervideo.extractor.ts): la
// página trae el packer Dean-Edwards clásico y el medio se lee del código
// desempaquetado. dropcdn.io ata los tokens del manifiesto al User-Agent,
// así que se pide con el UA de escritorio del repo (mismo que usa el resto
// de extractores).

export const DROPLOAD_HOST_RE = /(^|\.)(dropload\.(?:io|com|to|net)|dr0pstream\.[a-z]+|dropcdn\.io)$/i;
export const SUPERVIDEO_HOST_RE = /(^|\.)(supervideo\.(?:to|com|net|io|cc|ws)|superplayer\.[a-z]+|supercdn\.ws)$/i;

export function isDroploadHost(host) {
  return DROPLOAD_HOST_RE.test(String(host || ''));
}

export function isSupervideoHost(host) {
  return SUPERVIDEO_HOST_RE.test(String(host || ''));
}

async function extractDropload(url, referer, opts) {
  return extractPackedCdn(url, referer, opts, 'Dropload');
}

async function extractSupervideo(url, referer, opts) {
  return extractPackedCdn(url, referer, opts, 'Supervideo');
}

async function extractPackedCdn(url, referer, opts, label) {
  const ref = referer || `${url.origin}/`;
  const res = await getText(url.href, ref, opts);
  if (!res || PAGE_DEAD_RE.test(res.text)) return null;
  const base = res.url || url.href;
  const unpacked = unpackEval(res.text);
  const corpora = unpacked ? [unpacked, res.text] : [res.text];
  for (const corpus of corpora) {
    const media = mediaFromHtml(corpus, base);
    if (!media) continue;
    return finalizeMedia(media, label, `${url.origin}/`, opts);
  }
  return null;
}

/* ----------------------------------- CDA --------------------------------- */
// cda.pl es el reproductor de facto del cine polaco y lo que embeben casi todos
// los agregadores (ekino-tv, fanfilmy…). El flujo es el de yt-dlp (CDAIE):
// la página `/video/<id>/vfilm` trae `player_data={...}` con el fichero ofuscado,
// y las demás calidades se piden por JSON-RPC (`videoGetLink`).

export const CDA_HOST_RE = /(^|\.)cda\.pl$/i;

export function isCdaHost(host) {
  return CDA_HOST_RE.test(String(host || ''));
}

/** Id del vídeo: `/video/<id>/…` o el embed `/<ancho>x<alto>/<id>`. */
export function cdaVideoId(url) {
  const path = String(url?.pathname || '');
  const direct = path.match(/\/video\/([0-9a-z]+)/i);
  if (direct) return direct[1];
  const embed = path.match(/\/\d+x\d+\/([0-9a-z]+)/i);
  return embed ? embed[1] : '';
}

function rot13(value) {
  return String(value || '').replace(/[a-z]/gi, (char) => {
    const code = char.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(base + ((code - base + 13) % 26));
  });
}

/**
 * `decrypt_file` del player: quita marcadores, desescapa la URL y desplaza cada
 * carácter imprimible 14 posiciones dentro del rango ASCII 33..126.
 */
export function decryptCdaFile(value) {
  let text = String(value || '');
  for (const marker of ['_XDDD', '_CDA', '_ADC', '_CXD', '_QWE', '_Q5', '_IKSDE']) {
    text = text.split(marker).join('');
  }
  try { text = decodeURIComponent(text); } catch { /* se queda tal cual */ }
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0);
    out += code >= 33 && code <= 126 ? String.fromCharCode(33 + ((code + 14) % 94)) : char;
  }
  out = out.replace('.cda.mp4', '').replace('.2cda.pl', '.cda.pl').replace('.3cda.pl', '.cda.pl');
  if (out.includes('/upstream')) return `https://${out.replace('/upstream', '.mp4/upstream')}`;
  return `https://${out}.mp4`;
}

/** Subcadena JSON equilibrada desde el primer `{` (respeta cadenas y escapes). */
function balancedJson(text) {
  let depth = 0;
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) inString = false;
      continue;
    }
    if (char === '"' || char === "'") { inString = true; quote = char; continue; }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(0, index + 1);
    }
  }
  return '';
}

/** `player_data={...}` del HTML (objeto JSON, con o sin comillas alrededor). */
export function cdaPlayerData(html) {
  const text = String(html || '');
  const index = text.indexOf('player_data');
  if (index < 0) return null;
  const brace = text.indexOf('{', index);
  if (brace < 0 || brace - index > 200) return null;
  const escaped = text.slice(brace).replace(/\\"/g, '"').replace(/\\'/g, "'");
  const raw = balancedJson(escaped);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** URL utilizable a partir de `video.file` (rot13, ofuscado o plano). */
export function cdaMediaUrl(file) {
  const value = String(file || '').trim();
  if (!value) return '';
  if (/^uggc/i.test(value)) {
    const decoded = rot13(value);
    return decoded.endsWith('adc.mp4') ? decoded.replace('adc.mp4', '.mp4') : decoded;
  }
  if (!/^https?:\/\//i.test(value)) return decryptCdaFile(value);
  return value;
}

async function extractCda(url, referer, opts) {
  const id = cdaVideoId(url);
  if (!id) return null;
  const ref = 'https://www.cda.pl/';
  const page = await getText(`https://www.cda.pl/video/${id}/vfilm`, ref, opts, { Cookie: 'cda.player=html5' });
  if (!page) return null;
  if (/dostępny dla użytkowników premium/i.test(page.text)) return null;
  if (/niedostępn[ey] w(?:&nbsp;|\s+)Twoim kraju/i.test(page.text)) return null;

  const data = cdaPlayerData(page.text);
  const video = data?.video || data?.video_data;
  if (!video || typeof video !== 'object') return null;

  const qualities = video.qualities && typeof video.qualities === 'object' ? video.qualities : {};
  const currentQuality = String(video.quality || '');
  const currentKey = Object.keys(qualities).find((key) => qualities[key] === currentQuality) || currentQuality;

  const candidates = [];
  const primary = cdaMediaUrl(video.file);
  if (primary) candidates.push({ url: primary, quality: currentKey });

  for (const [quality, token] of Object.entries(qualities)) {
    if (quality === currentKey || !token) continue;
    if (candidates.length >= 4) break;
    const body = JSON.stringify({
      jsonrpc: '2.0', method: 'videoGetLink', id: 2,
      params: [id, token, video.ts, video.hash2, {}],
    });
    const response = await postForm(`https://www.cda.pl/video/${id}`, body, {
      referer: `https://www.cda.pl/video/${id}`,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
      timeoutMs: pageTimeout(opts),
      fetchImpl: opts.fetchImpl,
      signal: opts.signal,
    }).catch(() => null);
    if (!response) continue;
    let parsed;
    try { parsed = JSON.parse(response.text || '{}'); } catch { continue; }
    const media = String(parsed?.result?.resp || '');
    if (parsed?.result?.status !== 'ok' || !/^https?:/i.test(media)) continue;
    candidates.push({ url: media, quality });
  }

  const usable = candidates
    .filter((item) => !/\.mpd(?:$|[?#])/i.test(item.url))
    .map((item) => ({ ...item, height: parseInt(String(item.quality).replace(/[^\d]/g, ''), 10) || 0 }))
    .sort((a, b) => b.height - a.height);
  if (!usable.length) return null;

  const best = usable[0];
  let mediaUrl = best.url;
  let height = best.height || undefined;
  if (/\.m3u8(?:$|[?#])/i.test(mediaUrl)) {
    const resolved = await resolveHlsMaster(mediaUrl, ref, opts);
    mediaUrl = resolved.url;
    height = resolved.height || height;
  }
  // El CDN de CDA sirve algunos ficheros como `<id>.mp4/upstream`: la extensión
  // queda en medio de la ruta y la detección por sufijo no la ve, así que la
  // aduana de entrega descartaba el medio. Aquí se declara el formato real.
  const format = /\.m3u8(?:$|[?#])/i.test(mediaUrl)
    ? 'HLS'
    : (/\.mp4(?:[/?#]|$)/i.test(mediaUrl) ? 'MP4' : '');
  return { url: mediaUrl, label: 'CDA', height, referer: ref, ...(format ? { format } : {}) };
}

/* ----------------------------------- Veev -------------------------------- */
// Veev (veev.to, poophq.com, doods.to) ofusca el nombre del fichero en la página
// y lo entrega cifrado por `/dl?op=player_api&cmd=gi`. Los tres pasos están
// portados de ResolveURL (`plugins/veev.py`).

export const VEEV_HOST_RE = /(^|\.)(veev\.(?:to|pro|com)|poophq\.com|doods\.to)$/i;

export function isVeevHost(host) {
  return VEEV_HOST_RE.test(String(host || ''));
}

/** Diccionario de sufijos: cada carácter > 255 se sustituye por su entrada. */
export function veevDecode(encoded) {
  const text = String(encoded || '');
  if (!text) return '';
  const out = [text[0]];
  const lut = new Map();
  let slot = 256;
  let current = text[0];
  for (const char of text.slice(1)) {
    const code = char.codePointAt(0);
    const decoded = code < 256 ? char : (lut.get(code) ?? current + current[0]);
    out.push(decoded);
    lut.set(slot, current + decoded[0]);
    slot += 1;
    current = decoded;
  }
  return out.join('');
}

function jsDigit(char) {
  return char && /[0-9]/.test(char) ? Number(char) : 0;
}

/** Cortes de la URL cifrada: `3abc2def1…` → [[…], […]] (los dígitos son longitudes). */
export function veevBuildArray(encoded) {
  const chars = String(encoded || '').split('');
  const groups = [];
  let count = jsDigit(chars.shift());
  while (count && chars.length) {
    const group = [];
    for (let index = 0; index < count; index += 1) group.unshift(jsDigit(chars.shift()));
    groups.push(group);
    count = jsDigit(chars.shift());
  }
  return groups;
}

export function veevDecodeUrl(encoded, groups) {
  let text = String(encoded || '');
  for (const group of Array.isArray(groups) ? groups : []) {
    if (Number(group) === 1) text = text.split('').reverse().join('');
    try {
      text = Buffer.from(text, 'hex').toString('utf8');
    } catch {
      return '';
    }
    text = text.split('dXRmOA==').join('');
  }
  return text;
}

async function extractVeev(url, referer, opts) {
  const page = await getText(url.href, referer || 'https://veev.to/', opts);
  if (!page) return null;
  const id = String(page.url || url.href).split('?')[0].split('/').filter(Boolean).pop() || '';
  if (!id) return null;

  const items = [...page.text.matchAll(/[.\s'](?:fc|_vvto\[[^\]]*)(?:['\]]*)?\s*[:=]\s*['"]([^'"]+)/g)]
    .map((match) => match[1])
    .reverse();
  for (const raw of items) {
    const ch = veevDecode(raw);
    if (!ch || ch === raw) continue;
    const query = new URLSearchParams({ op: 'player_api', cmd: 'gi', file_code: id, ch, ie: '1' });
    const api = await getText(`https://veev.to/dl?${query.toString()}`, page.url || url.href, opts);
    if (!api) continue;
    let parsed;
    try { parsed = JSON.parse(api.text || '{}'); } catch { continue; }
    const file = parsed?.file;
    if (!file || file.file_status !== 'OK') continue;
    const encodedSource = file.dv?.[0]?.s;
    if (!encodedSource) continue;
    const groups = veevBuildArray(ch);
    if (!groups.length) continue;
    const media = veevDecodeUrl(veevDecode(encodedSource), groups[0]);
    if (!/^https?:/i.test(media)) continue;
    return { url: media, label: 'Veev', referer: page.url || url.href };
  }
  return null;
}

/* ---------------------------------- OkRu --------------------------------- */

export const OKRU_HOST_RE = /(^|\.)(ok\.ru|odnoklassniki\.ru|okru\.link)$/i;

export function isOkRuHost(host) {
  return OKRU_HOST_RE.test(String(host || ''));
}

// Ok.ru nombra las variantes «mobile», «low», «sd», «hd», «full»… sin dígitos.
function okruRank(label, height) {
  if (height) return 400 + height;
  if (/full|4k|2160|uhd/.test(label)) return 900;
  if (/\bhd\b|1080/.test(label)) return 800;
  if (/\bsd\b|480|360/.test(label)) return 300;
  if (/low/.test(label)) return 100;
  return 500;
}

async function extractOkRu(url, referer, opts) {
  const host = url.hostname.toLowerCase();
  const ref = referer || 'https://ok.ru/';
  const res = await getText(url.href, ref, opts);
  if (!res) return null;
  if (/copyrightsRestricted|COPYRIGHTS_RESTRICTED|LIMITED_ACCESS/i.test(res.text)) return null;
  // Los metadatos llegan escapados dentro del HTML (`u0026`, `\"`).
  const text = res.text.replace(/\\u0026/gi, '&').replace(/\\\//g, '/').replace(/\\"/g, '"');
  const options = [];
  for (const match of text.matchAll(/\{"name":"([^"]{1,40})","url":"([^"]+)"/g)) {
    const label = match[1].toLowerCase();
    const media = cleanMediaUrl(match[2]);
    if (!media || !/\.(?:mp4|m3u8|mkv)(?:$|[?#])/i.test(media)) continue;
    const explicit = Number((label.match(/(\d{3,4})p?/) || [])[1]) || 0;
    options.push({ url: media, height: explicit, rank: okruRank(label, explicit), mobile: /mobile/i.test(label) });
  }
  const best = options.filter((item) => !item.mobile).sort((a, b) => b.rank - a.rank || b.height - a.height)[0];
  if (!best) return null;
  return { url: best.url, label: 'OkRu', referer: ref, ...(best.height ? { height: best.height } : {}) };
}

/* -------------------------------- StreamLare ----------------------------- */

export const STREAMLARE_HOST_RE = /(^|\.)(streamlare\.(?:com|to|net|org|xyz|site)|slmaxed\.[a-z]+)$/i;

export function isStreamLareHost(host) {
  return STREAMLARE_HOST_RE.test(String(host || ''));
}

async function extractStreamLare(url, referer, opts) {
  const id = embedPathId(url);
  if (!id) return null;
  const host = url.hostname.toLowerCase();
  const ref = referer || `https://${host}/`;
  // API propia del player: POST de formulario con el id del vídeo.
  const api = await postForm(`https://${host}/api/video/stream/get`, new URLSearchParams({ id }), {
    referer: ref,
    timeoutMs: pageTimeout(opts),
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    trace: opts.trace,
  }).catch(() => null);
  if (api) {
    try {
      const parsed = JSON.parse(api.text || '{}');
      const media = cleanMediaUrl(parsed?.result?.file || parsed?.file || parsed?.result?.url || '');
      if (media && MEDIA_RE.test(media)) return finalizeMedia({ url: media }, 'StreamLare', ref, opts);
    } catch { /* la API no devolvió JSON: se prueba la página */ }
  }
  return extractEmbedPlayer(url, referer, opts, 'StreamLare', ['/e/{id}', '/v/{id}']);
}

/* ------------------------------ Dispatcher ------------------------------- */

const HOST_EXTRACTORS = [
  { label: 'DoodStream', test: isDoodStreamHost, fn: extractDoodStream },
  { label: 'Streamtape', test: isStreamtapeHost, fn: extractStreamtape },
  { label: 'FileMoon', test: isFileMoonHost, fn: extractFileMoon },
  { label: 'Uqload', test: isUqloadHost, fn: extractUqload },
  { label: 'Fastream', test: isFastreamHost, fn: extractFastream },
  { label: 'VOE', test: isVoeHost, fn: extractVoe },
  // Los dedicados van antes de StreamWish: comparten el esqueleto JWPlayer,
  // pero cada host merece su etiqueta y sus rutas propias.
  { label: 'MixDrop', test: isMixdropHost, fn: extractMixdrop },
  { label: 'VidHide', test: isVidHideHost, fn: extractVidHide },
  { label: 'FileLions', test: isFileLionsHost, fn: extractFileLions },
  { label: 'LuluStream', test: isLuluStreamHost, fn: extractLuluStream },
  { label: 'Vidmoly', test: isVidmolyHost, fn: extractVidmoly },
  { label: 'Vidoza', test: isVidozaHost, fn: extractVidoza },
  { label: 'StreamHub', test: isStreamHubHost, fn: extractStreamHub },
  { label: 'Wolfstream', test: isWolfStreamHost, fn: extractWolfStream },
  { label: 'GoodStream', test: isGoodStreamHost, fn: extractGoodStream },
  { label: 'CDA', test: isCdaHost, fn: extractCda },
  { label: 'Veev', test: isVeevHost, fn: extractVeev },
  { label: 'OkRu', test: isOkRuHost, fn: extractOkRu },
  { label: 'StreamLare', test: isStreamLareHost, fn: extractStreamLare },
  { label: 'VidHigh', test: isVidHighHost, fn: extractVidHigh },
  { label: 'StreamWish', test: isStreamWishHost, fn: extractStreamWish },
  { label: 'Nupload', test: isNuploadHost, fn: extractNupload },
  { label: 'Vidara', test: isVidaraHost, fn: extractVidara },
  { label: 'Dropload', test: isDroploadHost, fn: extractDropload },
  { label: 'Supervideo', test: isSupervideoHost, fn: extractSupervideo },
];

const HOST_LABELS = [
  [/byse/i, 'Byse'],
  [/fastream/i, 'Fastream'],
  [/filemoon/i, 'FileMoon'],
  [/dood|playmogo|myvidplay/i, 'DoodStream'],
  [/streamtape|strtape|tape/i, 'Streamtape'],
  [/uqload/i, 'Uqload'],
  [/voe|smoki/i, 'VOE'],
  [/vimeos/i, 'Vimeos'],
  [/goodstream|gs\.one/i, 'GoodStream'],
  [/vidhide|minochinos|dintezuvio|dramiyos/i, 'VidHide'],
  [/vidhigh/i, 'VidHigh'],
  [/lacloud/i, 'Lacloud'],
  [/earnvids/i, 'EarnVids'],
  [/mixdrop|m1xdrop/i, 'MixDrop'],
  [/filelions|filelion/i, 'FileLions'],
  [/lulustream|luluvid/i, 'LuluStream'],
  [/vidmoly|vmoly/i, 'Vidmoly'],
  [/vidoza/i, 'Vidoza'],
  [/streamhub|streamhls/i, 'StreamHub'],
  [/wolfstream/i, 'Wolfstream'],
  [/ok\.ru|okru|odnoklassniki/i, 'OkRu'],
  [/(^|\.)cda\.pl$/i, 'CDA'],
  [/veev\.|poophq|doods\.to/i, 'Veev'],
  [/streamlare|slmaxed/i, 'StreamLare'],
  [/streamwish|hlswish|embedwish|wishembed|wishfast|awish|hglink|vibuxer/i, 'Streamwish'],
  [/nupload/i, 'Nupload'],
  [/vidara|oafsuwb|vjobaio/i, 'Vidara'],
  [/dropload|dr0pstream|dropcdn/i, 'Dropload'],
  [/supervideo|superplayer|supercdn/i, 'Supervideo'],
];

/** Etiqueta legible del host para nombrar el stream (o el hostname). */
export function hostLabelOf(rawUrl) {
  let host = '';
  try {
    host = new URL(String(rawUrl)).hostname.toLowerCase();
  } catch {
    return '';
  }
  for (const [re, label] of HOST_LABELS) {
    if (re.test(host)) return label;
  }
  return host.replace(/^www\./, '');
}

/**
 * Extrae la URL directa de un embed de host conocido. Devuelve
 * { url, label, height?, referer } o null si el host no se reconoce o la
 * extracción falla (el llamante decide el respaldo externo).
 */
export async function extractHostStream(rawUrl, referer, opts = {}) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  const entries = HOST_EXTRACTORS.filter((candidate) => candidate.test(host));
  if (!entries.length) return null;
  // Un host puede encajar en dos familias (VidHide y StreamWish comparten
  // motor): si el dedicado no saca medio, el siguiente todavía puede.
  for (const entry of entries) {
    try {
      const result = await entry.fn(url, referer, opts);
      if (result?.url) return result;
    } catch { /* siguiente extractor */ }
  }
  return null;
}
