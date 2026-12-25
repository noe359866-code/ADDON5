// KissBae (kissbae.com, dramas asiáticos) — extractor directo.
// Protocolo (el mismo que usan add-ons públicos):
//   - El sitio indexa por slug `<nombre>-<tmdbId>` y la página
//     /watch/<slug>?ep=<n> lista servidores (embedUrl) en su HTML.
//   - VidBolt (su backend principal) es TMDB-keyed: la página
//     vidbolt.pro/embed/movie|tv/<tmdb>… publica un token de un solo uso
//     (__vbTok) que se cambia en /api/resolve por fuentes firmadas
//     (con la playlist master, de la que salen los subtítulos).
//   - Otros embeds según la página: Vidozen (estado window.VZ con la
//     master firmada y subs), VidZen (token → /api/sources por servidor),
//     VidLy (/api/sources cifrado v1.*) y VidLux (/api/extract/<server>,
//     a veces cifrado AES-256-GCM).
// KissBae solo indexa la temporada 1: temporada > 1 no entrega nada.
// Sin fuentes directas no entrega nada (embeds prohibidos).
import { fetchGuarded, readTextTruncated } from './http.js';
import { createDecipheriv, createHash } from 'node:crypto';
import { parseGenericId } from './genericids.js';
import { mediaFormat, publicUrl, streamOf } from './provider-common.js';

const SITE_URL = /^https?:\/\/(?:www\.)?kissbae\.com\/(?:movie|watch|tv)\/([a-z0-9][a-z0-9-]*)/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const VIDBOLT_SEC_CH_UA = '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"';
// Subconjuntos por presupuesto de tiempo (las referencias prueban todos).
const VIDZEN_SERVERS = ['proxima', 'earth', 'hyperion', 'mercury'];
const VIDLUX_SERVERS = ['nebula', 'astra', 'spider', 'dragon'];
const EMBED_HTML_HEADERS = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };

export function kissbaeBase(opts = {}) {
  return String(opts.kissbaeBase || process.env.KISSBAE_BASE || 'https://kissbae.com').replace(/\/+$/, '');
}

export function vidboltBase(opts = {}) {
  return String(opts.vidboltBase || process.env.KISSBAE_VIDBOLT_BASE || 'https://vidbolt.pro').replace(/\/+$/, '');
}

/** URL de KissBae → { slug, tmdbId? } o null. */
export function parseKissbaeUrl(rawId) {
  const text = String(rawId ?? '').trim();
  const match = text.match(SITE_URL);
  if (!match) return null;
  const slug = match[1].split(/[/?#]/)[0];
  const suffix = /-(\d{1,10})$/.exec(slug);
  const ep = /[?&]ep=(\d{1,4})/.exec(text)?.[1];
  return { slug, tmdbId: suffix ? suffix[1] : '', episode: ep ? Number(ep) : undefined };
}

function kissFormat(url, declared) {
  // Formato solo con evidencia: extensión/tipo/query reales (mediaFormat).
  // Sin evidencia NO se afirma HLS: etiquetar HLS un MP4 sin extensión lo
  // dejaba mal formado (nombre mentiroso y reproductor web equivocado).
  const known = mediaFormat(url.href, declared);
  if (known) return known.format;
  const type = String(declared || '').trim().toLowerCase();
  if (type === 'mp4' || type === 'mkv' || type === 'webm') return type.toUpperCase();
  if (type === 'dash' || type === 'mpd') return 'DASH';
  if (/hls|m3u8|mpegurl|playlist/.test(type)) return 'HLS';
  const path = url.pathname.toLowerCase();
  if (/\.(?:m3u8|m3u)(?:$|[?&#])/.test(`${path} ${url.search}`.toLowerCase())) return 'HLS';
  if (path.includes('/hls/') || path.includes('playlist')) return 'HLS';
  return '';
}

function qualityLabel(value) {
  const match = String(value || '').match(/(\d{3,4})\s*p/i);
  return match ? `${match[1]}p` : '';
}

function heightOf(label) {
  const match = /^(\d+)p$/i.exec(String(label || ''));
  return match ? Number(match[1]) : 0;
}

function embedOrigin(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin;
  } catch { return ''; }
}

function isHost(url, host) {
  let hostname = '';
  try { hostname = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return hostname === host || hostname.endsWith(`.${host}`);
}

function hlsAttributes(line) {
  const attrs = {};
  for (const match of String(line).matchAll(/([A-Z0-9-]+)="([^"]*)"/g)) attrs[match[1]] = match[2];
  return attrs;
}

async function fetchKiss(url, { headers = {}, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchGuarded(String(url), { headers: { 'User-Agent': UA, ...headers }, signal: controller.signal }, { fetchImpl: doFetch });
    if (!res || typeof res.status !== 'number') return null;
    let text = '';
    text = await readTextTruncated(res, 8388608);
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    let cookies = '';
    try {
      const setCookie = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      cookies = (Array.isArray(setCookie) ? setCookie : [])
        .map((line) => String(line).split(';')[0].trim()).filter(Boolean).join('; ');
    } catch { cookies = ''; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text, json: payload, cookies };
  } catch (error) {
    if (Array.isArray(trace)) trace.push(`fetch ${error?.message || error} ${url}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function cleanSubtitles(list, base) {
  const out = [];
  const seen = new Set();
  for (const sub of list || []) {
    if (!sub) continue;
    const raw = typeof sub === 'string' ? sub : (sub.url || sub.file || sub.src || '');
    const url = publicUrl(String(raw), base);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    const language = String((typeof sub === 'object' && (sub.language || sub.lang || sub.label)) || 'Subtítulos').trim() || 'Subtítulos';
    out.push({ url: url.href, language });
    if (out.length >= 8) break;
  }
  return out;
}

// Descifrado de VidLy: payload «v1.<base64url>» con clave fija por nonce.
export function decryptVidly(payload) {
  const text = String(payload ?? '').trim();
  if (!text.startsWith('v1.')) throw new Error('vidly: bad prefix');
  const raw = Buffer.from(text.slice(3), 'base64url');
  if (raw.length < 13) throw new Error('vidly: payload too short');
  const nonce = raw.subarray(0, 12);
  const data = Buffer.from(raw.subarray(12));
  const key = Buffer.from('vY7#qL2!mZ9@wK4$', 'utf8');
  const state = new Array(4);
  for (let n = 0; n < 4; n += 1) {
    let s = (0x811c9dc5 ^ Math.imul(0x9e3779b9, n)) >>> 0;
    for (const byte of key) s = Math.imul((s ^ byte) >>> 0, 0x1000193) >>> 0;
    for (const byte of nonce) s = Math.imul((s ^ byte) >>> 0, 0x1000193) >>> 0;
    state[n] = s;
  }
  let stream = 0;
  for (let i = 0; i < data.length; i += 1) {
    if (i % 4 === 0) {
      let e = (state[0] + state[1]) >>> 0;
      state[0] = (state[1] ^ (state[1] >>> 9)) >>> 0;
      state[1] = (state[2] + (state[2] << 3)) >>> 0;
      state[3] = (state[3] + 1) >>> 0;
      e = (e + state[3]) >>> 0;
      state[2] = (((state[2] << 21) | (state[2] >>> 11)) + e) >>> 0;
      stream = e;
    }
    data[i] ^= (stream >>> ((i & 3) * 8)) & 0xff;
  }
  return data;
}

// Descifrado de VidLux: AES-256-GCM, clave SHA-256 de la frase fija.
export function decryptVidlux(dataB64) {
  const raw = Buffer.from(String(dataB64 ?? ''), 'base64');
  if (raw.length < 28) throw new Error('vidlux: payload too short');
  const key = createHash('sha256').update('vidlux-stream-encryption-2026-secure-key').digest();
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([
    decipher.update(raw.subarray(12, raw.length - 16)),
    decipher.final(),
  ]);
}

// Subtítulos de VidBolt: rendiciones de la master → playlist de un segmento → VTT.
async function vidboltSubtitles(sourceUrl, master, origin, request) {
  if (!master || !sourceUrl) return [];
  const tracks = [];
  for (const line of String(master).split(/\r?\n/)) {
    if (!line.startsWith('#EXT-X-MEDIA:') || !line.includes('TYPE=SUBTITLES')) continue;
    const attrs = hlsAttributes(line);
    const uri = String(attrs.URI || '').trim();
    if (!uri) continue;
    let playlist;
    try { playlist = new URL(uri, sourceUrl).href; } catch { continue; }
    tracks.push({ playlist, label: attrs.LANGUAGE || attrs.NAME || 'Subtítulos' });
    if (tracks.length >= 8) break;
  }
  if (!tracks.length) return [];
  const settled = await Promise.allSettled(tracks.map(async (track) => {
    const res = await fetchKiss(track.playlist, {
      ...request, headers: { Referer: `${origin}/`, Accept: '*/*' },
    });
    if (!res?.ok) return null;
    const segment = res.text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!segment) return null;
    let vtt;
    try { vtt = new URL(segment, res.text ? track.playlist : sourceUrl).href; } catch { return null; }
    return { url: vtt, language: track.label };
  }));
  const subs = [];
  const seen = new Set();
  for (const item of settled) {
    const sub = item.status === 'fulfilled' ? item.value : null;
    if (sub?.url && !seen.has(sub.url)) { seen.add(sub.url); subs.push(sub); }
  }
  return subs.slice(0, 8);
}

// Resuelve un embed de VidBolt (página → token → /api/resolve).
async function resolveVidboltEmbed(embedUrl, request) {
  const origin = embedOrigin(embedUrl);
  if (!origin) return [];
  const parts = /\/embed\/(movie|tv)\/([^?]+)/i.exec(embedUrl);
  if (!parts) return [];
  const kind = parts[1].toLowerCase();
  const ids = parts[2].split('/').filter(Boolean);
  const id = ids[0];
  if (!id) return [];

  const page = await fetchKiss(embedUrl, {
    ...request,
    headers: { ...EMBED_HTML_HEADERS, Referer: `${origin}/`, 'Sec-Fetch-Dest': 'document' },
  });
  const token = /__vbTok\s*=\s*"([^"]+)"/.exec(page?.text || '')?.[1];
  if (!token) return [];

  const query = kind === 'tv'
    ? `type=tv&id=${encodeURIComponent(id)}&season=${encodeURIComponent(ids[1] || 1)}&episode=${encodeURIComponent(ids[2] || 1)}&hevc=0`
    : `type=movie&id=${encodeURIComponent(id)}&hevc=0`;
  const res = await fetchKiss(`${origin}/api/resolve?${query}`, {
    ...request,
    headers: {
      Accept: 'application/json, text/plain, */*', Origin: origin, Referer: embedUrl,
      ...(page.cookies ? { Cookie: page.cookies } : {}),
      'x-vb-token': token, 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin', 'Sec-Ch-Ua': VIDBOLT_SEC_CH_UA,
    },
  });
  const payload = res?.json;
  const sources = Array.isArray(payload?.stream?.sources) ? payload.stream.sources : [];
  if (!sources.length) return [];
  const serverName = String(payload.stream.server || payload.server || 'VidBolt');
  const entries = [];
  await Promise.allSettled(sources.slice(0, 4).map(async (source) => {
    const url = publicUrl(String(source?.url || ''), origin);
    if (!url) return;
    const subs = await vidboltSubtitles(url.href, source.master || '', origin, request).catch(() => []);
    entries.push({
      url: url.href, format: kissFormat(url, source.kind || source.type),
      quality: qualityLabel(source.quality), serverName,
      headers: { Referer: `${origin}/` }, subtitles: subs,
      language: source.language || source.audioLanguage || '',
    });
  }));
  return entries;
}

// Vidozen: la master firmada y sus subtítulos van en el estado window.VZ.
async function resolveVidozenEmbed(embedUrl, request) {
  const origin = embedOrigin(embedUrl);
  const res = await fetchKiss(embedUrl, { ...request, headers: EMBED_HTML_HEADERS });
  const match = /window\.VZ\s*=\s*(\{.*?\});\s*<\/script>/s.exec(res?.text || '');
  if (!match) return [];
  let state;
  try { state = JSON.parse(match[1]); } catch { return []; }
  const url = publicUrl(String(state?.src || ''), origin);
  if (!url) return [];
  return [{
    url: url.href, format: kissFormat(url, state.type), quality: '',
    serverName: 'Vidozen', headers: {},
    subtitles: cleanSubtitles(state.subs, origin), language: '',
  }];
}

// VidZen: token de página → /api/sources por servidor (subconjunto).
async function resolveVidzenEmbed(embedUrl, target, request) {
  const origin = embedOrigin(embedUrl);
  const res = await fetchKiss(embedUrl, {
    ...request, headers: { ...EMBED_HTML_HEADERS, Referer: `${kissbaeBase(request.opts)}/` },
  });
  const token = /apiToken[^A-Za-z0-9_.-]*([A-Za-z0-9_.-]+)/.exec(res?.text || '')?.[1];
  if (!token || !target.tmdbId) return [];
  const kind = target.kind === 'series' ? 'tv' : 'movie';
  const entries = [];
  const subs = [];
  await Promise.allSettled(VIDZEN_SERVERS.map(async (server) => {
    const params = new URLSearchParams({
      type: kind, id: String(target.tmdbId), server, token,
      ...(kind === 'tv' ? { season: String(target.season ?? 1), episode: String(target.episode ?? 1) } : {}),
    });
    const got = await fetchKiss(`${origin}/api/sources?${params}`, {
      ...request, headers: { Accept: 'application/json', Referer: embedUrl },
    });
    const payload = got?.json;
    if (!Array.isArray(payload?.sources)) return;
    for (const sub of cleanSubtitles(payload.subtitles, origin)) {
      if (!subs.some((s) => s.url === sub.url)) subs.push(sub);
    }
    for (const source of payload.sources.slice(0, 3)) {
      const raw = String(source?.rawUrl || source?.url || '').trim();
      const url = publicUrl(raw, origin);
      if (!url) continue;
      const serverName = ['VidZen', String(source.server || server), String(source.dub || source.label || '')]
        .filter(Boolean).join(' ');
      entries.push({
        url: url.href, format: kissFormat(url, source.type),
        quality: qualityLabel(source.quality), serverName, headers: {}, subtitles: [],
        language: source.dub || source.language || '',
      });
    }
  }));
  for (const entry of entries) entry.subtitles = subs;
  return entries;
}

// VidLy: token de página → /api/sources cifrado (v1.*).
async function resolveVidlyEmbed(embedUrl, target, request) {
  const origin = embedOrigin(embedUrl);
  const res = await fetchKiss(embedUrl, {
    ...request, headers: { ...EMBED_HTML_HEADERS, Referer: `${kissbaeBase(request.opts)}/` },
  });
  const token = /\btoken\b["\\:\s]+([A-Za-z0-9_.-]+)/.exec(res?.text || '')?.[1];
  if (!token || !target.tmdbId) return [];
  const kind = target.kind === 'series' ? 'tv' : 'movie';
  const params = new URLSearchParams({
    kind, provider: '', t: token, tmdb: String(target.tmdbId),
    ...(kind === 'tv' ? { s: String(target.season ?? 1), e: String(target.episode ?? 1) } : {}),
  });
  const got = await fetchKiss(`${origin}/api/sources?${params}`, {
    ...request, headers: { Accept: '*/*', Referer: embedUrl },
  });
  if (!got?.ok) return [];
  let payload;
  try { payload = JSON.parse(decryptVidly(got.text).toString('utf8')); } catch { return []; }
  const subs = cleanSubtitles(payload.subtitles, origin);
  const providerId = String(payload.provider?.id || '').trim();
  const entries = [];
  for (const source of Array.isArray(payload.streams) ? payload.streams.slice(0, 4) : []) {
    const url = publicUrl(String(source?.url || ''), origin);
    if (!url) continue;
    entries.push({
      url: url.href, format: kissFormat(url, source.type), quality: qualityLabel(source.quality),
      serverName: ['VidLy', providerId].filter(Boolean).join(' '), headers: {}, subtitles: subs,
      language: source.language || '',
    });
  }
  return entries;
}

// VidLux: token (si lo hay) → /api/extract/<server>, a veces cifrado.
async function resolveVidluxEmbed(embedUrl, target, request) {
  const origin = embedOrigin(embedUrl);
  const res = await fetchKiss(embedUrl, {
    ...request, headers: { ...EMBED_HTML_HEADERS, Referer: `${kissbaeBase(request.opts)}/` },
  });
  const token = /requestToken[^A-Za-z0-9_.-]*([A-Za-z0-9_.-]+)/.exec(res?.text || '')?.[1] || '';
  if (!target.tmdbId) return [];
  const kind = target.kind === 'series' ? 'tv' : 'movie';
  const entries = [];
  await Promise.allSettled(VIDLUX_SERVERS.map(async (server) => {
    const params = new URLSearchParams({
      id: String(target.tmdbId), type: kind,
      ...(kind === 'tv' ? { season: String(target.season ?? 1), episode: String(target.episode ?? 1) } : {}),
      ...(token ? { _t: token } : {}),
    });
    const got = await fetchKiss(`${origin}/api/extract/${server}?${params}`, {
      ...request, headers: { Accept: 'application/json', Referer: embedUrl },
    });
    let payload = got?.json;
    if (!payload) return;
    if (payload.encrypted && payload.data) {
      try { payload = JSON.parse(decryptVidlux(payload.data).toString('utf8')); } catch { return; }
    }
    const subs = cleanSubtitles(payload.captions, origin);
    const label = String(payload.server || server);
    for (const source of Array.isArray(payload.streams) ? payload.streams.slice(0, 3) : []) {
      const url = publicUrl(String(source?.file || ''), origin);
      if (!url) continue;
      entries.push({
        url: url.href, format: kissFormat(url, source.type), quality: qualityLabel(source.quality),
        serverName: `VidLux ${label}`.trim(), headers: {}, subtitles: subs, language: '',
      });
    }
  }));
  return entries;
}

async function embedEntries(embedUrl, target, request) {
  if (isHost(embedUrl, 'vidozen.xyz')) return resolveVidozenEmbed(embedUrl, request);
  if (isHost(embedUrl, 'vidbolt.pro')) return resolveVidboltEmbed(embedUrl, request);
  if (/vidbolt/i.test(new URL(embedUrl).hostname)) return resolveVidboltEmbed(embedUrl, request);
  if (isHost(embedUrl, 'vidzen.fun')) return resolveVidzenEmbed(embedUrl, target, request);
  if (isHost(embedUrl, 'vidly.pro')) return resolveVidlyEmbed(embedUrl, target, request);
  if (isHost(embedUrl, 'vidlux.xyz')) return resolveVidluxEmbed(embedUrl, target, request);
  return [];
}

async function tryKissbaeDirect(target, opts) {
  const site = kissbaeBase(opts);
  const timeoutMs = opts.kissbaeTimeoutMs || 3000;
  const budgetMs = opts.kissbaeBudgetMs || 6500;
  const startedAt = Date.now();
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace, opts };
  const entries = [];

  // 1) VidBolt directo por TMDB (el backend principal de KissBae).
  if (target.tmdbId) {
    const vb = vidboltBase(opts);
    const embedUrl = target.kind === 'series'
      ? `${vb}/embed/tv/${target.tmdbId}/${target.season ?? 1}/${target.episode ?? 1}?autoPlay=true`
      : `${vb}/embed/movie/${target.tmdbId}?autoPlay=true`;
    entries.push(...await resolveVidboltEmbed(embedUrl, request).catch(() => []));
  }

  // 2) Página watch del slug: servidores del propio sitio.
  if (!entries.length && target.slug && Date.now() - startedAt <= budgetMs) {
    const watchUrl = `${site}/watch/${encodeURIComponent(target.slug)}`
      + (target.kind === 'series' ? `?ep=${target.episode ?? 1}` : '');
    const res = await fetchKiss(watchUrl, { ...request, headers: EMBED_HTML_HEADERS });
    const payload = String(res?.text || '')
      .replaceAll('\\"', '"').replaceAll('\\u0026', '&').replaceAll('\\/', '/');
    let blocked = false;
    if (target.kind === 'series') {
      const initial = /"initialEpisodeNumber"\s*:\s*(\d+)/.exec(payload)?.[1];
      if (initial && Number(initial) !== Number(target.episode ?? 1)) blocked = true;
    }
    if (!blocked) {
      const embeds = [];
      const seen = new Set();
      for (const match of payload.matchAll(/"embedUrl"\s*:\s*"([^"]+)"/g)) {
        const url = match[1].trim();
        if (url && !seen.has(url)) { seen.add(url); embeds.push(url); }
      }
      const settled = await Promise.allSettled(
        embeds.slice(0, 4).map((embedUrl) => embedEntries(embedUrl, target, request)),
      );
      for (const item of settled) {
        if (item.status === 'fulfilled') entries.push(...item.value);
      }
    }
  }

  if (!entries.length) throw new Error('KissBae sin fuentes directas');
  const streams = [];
  const seenUrls = new Set();
  entries.sort((a, b) => heightOf(b.quality) - heightOf(a.quality));
  for (const entry of entries) {
    if (seenUrls.has(entry.url)) continue;
    seenUrls.add(entry.url);
    const effectiveFormat = entry.format || '';
    const stream = streamOf({
      site: 'kissbae', url: entry.url, format: effectiveFormat,
      quality: entry.quality || '', provider: entry.serverName, kind: target.kind,
      season: target.season, episode: target.episode,
      headers: entry.headers || {}, language: entry.language || '',
    });
    stream.name = ['KissBae', entry.serverName, effectiveFormat, entry.quality]
      .filter(Boolean).join(' · ');
    if (entry.subtitles?.length && !stream.subtitles?.length) stream.subtitles = entry.subtitles;
    streams.push(stream);
    if (streams.length >= 10) break;
  }
  if (!streams.length) throw new Error('KissBae sin fuentes directas');
  if (Array.isArray(opts.trace)) opts.trace.push(`kissbae: ${streams.length} directos`);
  return streams;
}

/** Extractor directo de KissBae; sin directo no entrega nada (sin embeds). */
export async function resolveKissbae(type, rawId, opts = {}) {
  let tmdbId = '';
  let slug = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseKissbaeUrl(rawId);
  if (site) {
    slug = site.slug;
    tmdbId = site.tmdbId;
    if (type === 'series') { kind = 'series'; season = 1; episode = site.episode ?? 1; }
  } else {
    const generic = parseGenericId(rawId, type);
    if (!generic?.tmdbId) return [];
    tmdbId = generic.tmdbId;
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
  }
  if (!tmdbId && !slug) return [];
  // KissBae solo indexa la primera temporada.
  if (kind === 'series' && season != null && Number(season) > 1) return [];

  if (opts.kissbaeDirect !== false) {
    try {
      const direct = await tryKissbaeDirect({ tmdbId, slug, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`kissbae: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
