// CineSrc (cinesrc.st) — extractor directo de su reproductor embebido.
// Protocolo vigente (sin navegador), reescrito tras el cambio de desafío:
//   1. POST /api/c/bootstrap con la cabecera x-cs-q (el título codificado)
//      → cookies de sesión x-cs-r/x-cs-p del reproductor;
//   2. retos CSP4 + stage2 (/api/c/issue y /api/c/stage2/issue): la semilla
//      y el sellado del token salen del servicio público enc-dec.app
//      (CINESRC_ENC_BASE), igual que el worker público de VidFast;
//   3. POST al embed como server action (`Next-Action` getProviderList,
//      que devuelve los servidores) y getStream con el token sellado;
//   4. la respuesta cifrada se abre en el mismo servicio (dec-cinesrc) y
//      de ahí salen las URLs directas.
// Si nada sale no se entrega nada: el resolver descarta cualquier
// externalUrl (embeds prohibidos). Los IDs IMDb pasan por Cinemeta.
import { guardedFetch } from './http.js';
import { createHash } from 'node:crypto';
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';
import { providerDeadlineAt, publicUrl, streamOf } from './provider-common.js';

const SITE_URL = /^https?:\/\/(?:www\.)?cinesrc\.st\/(?:embed\/)?(movie|tv)\/(\d{1,10})(?:[/?#]|$)/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.37';
// Versión de las cookies de sesión del reproductor (rota con los despliegues).
const CS_BOOTSTRAP_VERSION = '20261014-a';
const NON_VIDEO_RE = /\.(?:html?|json|txt|xml|jpg|jpeg|png|gif|webp|svg|ico)$/i;

export function cineSrcBase(opts = {}) {
  return String(opts.cineSrcBase || process.env.CINESRC_BASE || 'https://cinesrc.st').replace(/\/+$/, '');
}

/** URL del sitio (…/embed/movie/278) → { tmdbId, kind, season, episode }. */
export function parseCineSrcUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  if (!match) return null;
  const query = String(rawId).includes('?') ? String(rawId).slice(String(rawId).indexOf('?')) : '';
  const params = new URLSearchParams(query);
  // `?s=abc` produciría NaN y una URL rota («?s=NaN»): solo enteros.
  const posInt = (value) => {
    if (value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: posInt(params.get('s')),
    episode: posInt(params.get('e')),
  };
}

export function cinesrcUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/embed/tv/${tmdbId}?s=${season ?? 1}&e=${episode ?? 1}`
    : `${base}/embed/movie/${tmdbId}`;
}

// ——— Transporte POST acotado (el resto del repo corre en GET) ———

async function fetchCs(url, { method = 'GET', headers = {}, body = undefined, timeoutMs = 3000, fetchImpl, trace } = {}) {
  const res = await guardedFetch(url, { method, body, headers, timeoutMs, capBytes: 2097152, fetchImpl, trace });
  return res && { status: res.status, ok: res.ok, text: res.text, json: res.json, headers: res.headers };
}


function extractEntries(parsed) {
  if (!parsed || typeof parsed !== 'object') return [];
  const candidates = [];
  if (Array.isArray(parsed.url)) candidates.push(...parsed.url);
  if (Array.isArray(parsed.sources)) candidates.push(...parsed.sources);
  if (Array.isArray(parsed)) candidates.push(...parsed);
  if (typeof parsed.url === 'string') candidates.push(parsed);
  if (parsed.data && typeof parsed.data === 'object') candidates.push(...extractEntries(parsed.data));
  return candidates
    .map((entry) => (typeof entry === 'string' ? { url: entry } : entry))
    .filter((entry) => entry && typeof (entry.url || entry.file || entry.src) === 'string');
}

function sourceFormat(url, type) {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  if (path.endsWith('.mp4')) return 'MP4';
  if (path.endsWith('.m4v')) return 'M4V';
  if (path.endsWith('.mkv')) return 'MKV';
  if (path.endsWith('.webm')) return 'WEBM';
  if (path.endsWith('.mov')) return 'MOV';
  if (path.endsWith('.avi')) return 'AVI';
  const declared = String(type || '').trim().toLowerCase();
  if (declared === 'mp4' || declared === 'fmp4') return 'MP4';
  if (declared === 'mkv') return 'MKV';
  if (declared === 'webm') return 'WEBM';
  if (declared === 'mpd' || declared === 'dash') return 'DASH';
  return '';
}

function cinesrcQuality(entry) {
  const raw = entry?.quality || entry?.resolution || (entry?.height ? `${entry.height}p` : '');
  const match = String(raw).match(/(\d{3,4})\s*p/i);
  if (match) return `${match[1]}p`;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 100 ? `${Math.round(n)}p` : '';
}

// ——— Solucionadores de retos del handshake actual ———

const CSP4_K = [
  0x46C6C721, 0x4230C311, 0x18223A1D, 0x56389BA7,
  0xD4A87103, 0x07CB9E2F, 0x73085F9D, 0xD2396A1F,
  0x23AE5ADD, 0x4646C48F, 0x0F4E0903, 0x808F5F31,
  0x953D4E07, 0x7E238FFF, 0x634595DF, 0xCB5E4301,
];
const CSP4_PERMUTATIONS = [
  [3, 5, 1, 0, 2, 4],
  [2, 0, 4, 5, 3, 1],
  [1, 4, 5, 3, 0, 2],
  [2, 0, 1, 5, 4, 3],
  [4, 2, 1, 0, 3, 5],
  [5, 0, 2, 1, 3, 4],
  [4, 5, 1, 0, 3, 2],
  [4, 0, 3, 5, 1, 2],
];
const CSP4_SCHEDULES = [
  [0, 7, 6, 3, 2, 1, 5, 4, 0, 2, 4, 6, 5, 1, 7, 3],
  [5, 2, 1, 3, 0, 4, 6, 7, 4, 1, 0, 7, 3, 6, 5, 2],
  [4, 0, 2, 1, 5, 7, 6, 3, 2, 6, 0, 7, 4, 3, 5, 1],
  [5, 4, 7, 0, 2, 3, 1, 6, 5, 1, 4, 0, 7, 2, 3, 6],
  [4, 7, 0, 2, 1, 6, 5, 3, 6, 1, 3, 2, 0, 7, 4, 5],
  [0, 7, 2, 6, 3, 4, 5, 1, 6, 5, 0, 2, 7, 1, 4, 3],
  [0, 4, 5, 3, 1, 7, 2, 6, 3, 7, 5, 6, 1, 0, 2, 4],
  [7, 6, 0, 4, 2, 5, 1, 3, 7, 5, 3, 4, 2, 6, 0, 1],
];
const CSP4_PROFILES = { 0: [12, 15], 1: [16, 17] };

const u32 = (x) => x >>> 0;
function rotl32(x, n) {
  const v = x >>> 0;
  const shift = n & 31;
  return shift === 0 ? v : u32((v << shift) | (v >>> (32 - shift)));
}
const imul32 = (a, b) => Math.imul(a | 0, b | 0) >>> 0;

function parseCsp4Challenge(w) {
  const c = Buffer.from(String(w || ''), 'base64url');
  if (c.length !== 32) throw new Error('CSP4: longitud inválida');
  if (!(c[16] === 0x7d && c[17] === 0xbd && c[18] === 0xd2 && c[19] === 0x43) || c[20] !== 4
    || c.subarray(28, 32).toString('ascii') !== 'CSP4') {
    throw new Error('CSP4: marcador inválido');
  }
  const [mode, diff, variant, rnd, mB, sI, pI] = [c[21], c[22], c[23], c[24], c[25], c[26], c[27]];
  if (diff < 1 || diff > 30) throw new Error('CSP4: dificultad inválida');
  if (variant > 7 || sI > 7 || pI > 7) throw new Error('CSP4: selector inválido');
  const profile = CSP4_PROFILES[mode];
  if (!profile || profile[0] !== rnd || profile[1] !== mB) throw new Error('CSP4: perfil inválido');
  const words = [c.readUInt32LE(0), c.readUInt32LE(4), c.readUInt32LE(8), c.readUInt32LE(12)];
  return { bytes: c, words, mode, diff, variant, rnd, mB, sI, pI };
}

function buildCsp4Table(words, variant, sI, mB) {
  const size = 1 << mB;
  const table = new Uint32Array(size);
  let x = u32(words[variant & 3] ^ CSP4_K[sI] ^ imul32(CSP4_K[8 + sI], variant + 1));
  let y = u32(words[(variant + 1) & 3] ^ CSP4_K[15 - sI]);
  for (let i = 0; i < size; i += 1) {
    x = u32(words[(i + sI) & 3] + x + imul32(CSP4_K[(i + variant) & 15], i + 1));
    x = u32(x ^ (x << 13));
    x = u32(x ^ (x >>> 17));
    x = u32(x ^ (x << 5));
    y = rotl32(imul32(CSP4_K[(i + 9) & 15], i + 3) ^ y ^ x, i + variant + sI);
    table[i] = u32(imul32(CSP4_K[(i + 5) & 15], i ^ variant) ^ rotl32(words[(i + variant) & 3], i + sI) ^ x ^ y);
  }
  return table;
}

function mixCsp4(words, table, variant, rnd, mB, sI, pI, n) {
  const mask = (1 << mB) - 1;
  const lo = u32(n);
  const hi = u32(Math.floor(n / 4294967296));
  let a = u32(words[0] ^ CSP4_K[variant] ^ lo);
  let b = u32(rotl32(lo, variant + 7) ^ words[2]);
  let c = u32(words[1] ^ CSP4_K[8 + sI] ^ hi);
  let d = u32(rotl32(lo ^ hi, sI + 11) ^ words[3]);
  let e = u32(CSP4_K[sI + variant] ^ lo ^ hi);
  let f = u32(CSP4_K[15 - variant] ^ words[sI & 3]);
  const schedule = CSP4_SCHEDULES[sI];
  for (let r = 0; r < rnd; r += 1) {
    const i1 = u32(rotl32(b, r + 1) ^ imul32(CSP4_K[r & 15], f) ^ e ^ a) & mask;
    const v1 = table[i1];
    const i2 = u32(rotl32(e, variant + r + 3) ^ imul32(CSP4_K[(r + 7) & 15], d) ^ c ^ v1) & mask;
    const op = schedule[r];
    if (op === 0) {
      a = rotl32(u32(a + d + v1), 5);
      c = u32(imul32(c ^ f ^ a, 1187432225) + b);
    } else if (op === 1) {
      b = rotl32(c ^ e ^ b ^ v1, 11);
      d = u32(imul32(b ^ a, 1110491921) + d);
    } else if (op === 2) {
      c = rotl32(u32(c + b + v1), 17);
      a = u32(imul32(d ^ f ^ c, 404896285) ^ a);
    } else if (op === 3) {
      d = rotl32(a ^ d ^ v1, 23);
      b = u32(imul32(c ^ e ^ d, 1446550439) + b);
    } else if (op === 4) {
      a = u32(imul32(a ^ e ^ v1, -727158525) + rotl32(b, 7));
      d = u32(rotl32(u32(c + f + a), 13) ^ d);
    } else if (op === 5) {
      c = u32(imul32(u32(c + f + v1), 130784815) ^ rotl32(d, 9));
      b = u32(rotl32(a ^ e ^ c, 19) + b);
    } else if (op === 6) {
      b = u32(imul32(b ^ f ^ v1, 1929928605) + rotl32(a, 3));
      c = u32(rotl32(u32(d + e + b), 15) ^ c);
    } else {
      d = u32(imul32(u32(d + e + v1), -767989217) ^ rotl32(c, 21));
      a = u32(rotl32(b ^ f ^ d, 27) + a);
    }
    const v2 = table[i2];
    if (((f ^ r ^ v1) & 1) === 0) {
      f = rotl32(u32(v2 + f + a), r + 5);
      e = u32(imul32(CSP4_K[8 + op], v2 ^ e ^ f) + d);
    } else {
      e = rotl32(v2 ^ e ^ b, r + 9);
      f = u32(imul32(CSP4_K[(op + 11) & 15], u32(v2 + f + e)) ^ c);
    }
  }
  const v = [a, c, b, d, f, e];
  return CSP4_PERMUTATIONS[pI].map((idx) => v[idx]);
}

function csp4DiffOk(hash, bits) {
  const fullBytes = Math.floor(bits / 8);
  for (let i = 0; i < fullBytes; i += 1) if (hash[i] !== 0) return false;
  const rest = bits % 8;
  return rest === 0 || (hash[fullBytes] >> (8 - rest)) === 0;
}

export function solveCsp4Stage1(challenge, seedHex, deadlineAt = Infinity) {
  const seed = Buffer.from(String(seedHex || ''), 'hex');
  if (seed.length !== 32) throw new Error('CSP4: semilla inválida');
  const parsed = parseCsp4Challenge(challenge?.w);
  const table = buildCsp4Table(parsed.words, parsed.variant, parsed.sI, parsed.mB);
  const msg = Buffer.alloc(88);
  parsed.bytes.copy(msg, 24, 0, 16);
  const cfg = parsed.mB ^ 0x6B29;
  msg[48] = 4; msg[49] = parsed.mode; msg[50] = parsed.variant; msg[51] = parsed.sI;
  msg[52] = parsed.pI; msg[53] = parsed.rnd; msg[54] = cfg & 0xff; msg[55] = (cfg >> 8) & 0xff;
  seed.copy(msg, 56);
  let n = 0;
  for (;;) {
    const mixed = mixCsp4(parsed.words, table, parsed.variant, parsed.rnd, parsed.mB, parsed.sI, parsed.pI, n);
    mixed.forEach((word, i) => msg.writeUInt32LE(word >>> 0, i * 4));
    msg.writeBigUInt64LE(BigInt(n), 40);
    const digest = createHash('sha256').update(msg).digest();
    if (csp4DiffOk(digest, parsed.diff)) return `m4.${n.toString(16)}`;
    n += 1;
    if ((n & 2047) === 0 && Date.now() > deadlineAt) throw new Error('CineSrc: reto CSP4 fuera de presupuesto');
  }
}

export function solveCsp4Stage2(pack, deadlineAt = Infinity) {
  const rev = (v) => String(v || '').split('').reverse().join('');
  const target = rev(pack?.[0]);
  const salt = rev(pack?.[3]);
  const r = rev(pack?.[4]);
  const decode = (text) => Buffer.from(String(text), 'base64url').toString('utf8');
  const body = decode(r.split('.')[1] || '');
  const payloadText = decode(body.includes('.') ? body.slice(body.indexOf('.') + 1) : '');
  const difficulty = Number(JSON.parse(payloadText)?.d);
  if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 30) throw new Error('CineSrc: reto stage2 inválido');
  const width = Math.floor((difficulty + 3) / 4);
  const total = 1 << difficulty;
  for (let counter = 0; counter < total; counter += 1) {
    const key = counter.toString(16).padStart(width, '0');
    if (createHash('sha256').update(salt + key).digest('hex') === target) return key;
    if ((counter & 8191) === 8191 && Date.now() > deadlineAt) throw new Error('CineSrc: reto stage2 fuera de presupuesto');
  }
  throw new Error('CineSrc: reto stage2 sin solución');
}

// ——— Servicio público de sellado (enc-dec.app, sobreescribible) ———

function cineSrcEncBase(opts = {}) {
  return String(opts.cineSrcEncBase || process.env.CINESRC_ENC_BASE || 'https://enc-dec.app/api').replace(/\/+$/, '');
}

async function encCall(encBase, path, payload, request) {
  const res = await fetchCs(`${encBase}${path}`, {
    ...request,
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res?.ok || !res.json || res.json.status !== 200) {
    throw new Error(`CineSrc enc${path} HTTP ${res?.status ?? 'sin respuesta'}${res?.json?.error ? `: ${String(res.json.error).slice(0, 60)}` : ''}`);
  }
  return res.json.result;
}

function parseProvidersFlight(text) {
  const lines = String(text || '').split('\n').slice(0, 8);
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0 || colon > 3) continue;
    const payloadText = line.slice(colon + 1).trim().replace(/^"|"$/g, '');
    try {
      const parsed = JSON.parse(payloadText);
      if (Array.isArray(parsed)) {
        return parsed
          .map((entry) => (typeof entry === 'string' ? entry : entry?.id || entry?.name || ''))
          .filter(Boolean)
          .map(String);
      }
    } catch { /* línea siguiente */ }
  }
  return [];
}

async function tryCineSrcDirect(target, opts) {
  const base = cineSrcBase(opts);
  const encBase = cineSrcEncBase(opts);
  const timeoutMs = opts.cineSrcTimeoutMs || 3000;
  const deadlineAt = providerDeadlineAt(opts, 8500);
  const budgetMs = Math.max(0, Math.min(opts.cineSrcBudgetMs || 8500, deadlineAt - Date.now()));
  const startedAt = Date.now();
  const embedUrl = cinesrcUrl(base, target.tmdbId, target.kind, target.season, target.episode);
  const request = { timeoutMs, fetchImpl: opts.fetchImpl, trace: opts.trace };
  const baseHeaders = {
    'User-Agent': UA, Origin: base, Referer: `${base}/`, 'Content-Type': 'text/plain;charset=UTF-8',
  };
  const isSeries = target.kind === 'series';

  // 1) Bootstrap: cookies de sesión ligadas al título.
  const qFields = [
    isSeries ? 'tv' : 'movie', String(target.tmdbId),
    isSeries ? String(target.season ?? 1) : '$undefined',
    isSeries ? String(target.episode ?? 1) : '$undefined',
  ];
  const q = Buffer.from(JSON.stringify(qFields), 'utf8').toString('base64url').replace(/=+$/, '');
  const bootstrap = await fetchCs(`${base}/api/c/bootstrap`, {
    ...request, method: 'POST', headers: { ...baseHeaders, 'x-cs-q': q },
  });
  if (!bootstrap?.ok || !bootstrap.json?.r || !bootstrap.json?.p) {
    throw new Error(`CineSrc: bootstrap HTTP ${bootstrap?.status ?? 'sin respuesta'}`);
  }
  const cookies = {
    'x-cs-b': CS_BOOTSTRAP_VERSION, 'x-cs-q': q,
    'x-cs-r': String(bootstrap.json.r), 'x-cs-p': String(bootstrap.json.p),
  };
  const cookieHeaders = { ...baseHeaders, ...cookies };

  // 2) Retos: semilla del servicio de sellado + CSP4 en local.
  const issue1 = await fetchCs(`${base}/api/c/issue`, { ...request, headers: cookieHeaders });
  if (!issue1?.ok || !issue1.json?.w) throw new Error(`CineSrc: issue HTTP ${issue1?.status ?? 'sin respuesta'}`);
  const seedRes = await encCall(encBase, '/enc-cinesrc', {
    data: { url: embedUrl, user_agent: UA, challenge_data: issue1.json }, type: 'seed',
  }, request);
  const stage1 = {
    challenge: issue1.json,
    solution: solveCsp4Stage1(issue1.json, seedRes?.seed, deadlineAt),
  };
  const issue2 = await fetchCs(`${base}/api/c/stage2/issue`, { ...request, headers: cookieHeaders });
  if (!issue2?.ok || !Array.isArray(issue2.json?.pack)) {
    throw new Error(`CineSrc: stage2 issue HTTP ${issue2?.status ?? 'sin respuesta'}`);
  }
  const stage2 = {
    challenge: issue2.json,
    solution: solveCsp4Stage2(issue2.json.pack, deadlineAt),
  };

  // 3) Token sellado y acciones vigentes.
  const encRes = await encCall(encBase, '/enc-cinesrc', {
    data: {
      url: embedUrl, user_agent: UA,
      challenge_data: { stage1, stage2 }, state: seedRes?.state,
    },
    type: 'encrypt',
  }, request);
  const getProviderList = encRes?.headers?.getProviderList;
  const getStream = encRes?.headers?.getStream;
  if (!encRes?.token || !getProviderList || !getStream) throw new Error('CineSrc: sellado sin token/acciones');
  const token = `${encRes.token}::c3::${cookies['x-cs-r']}`;
  const state = encRes.state;

  // 4) Servidores del título según el propio sitio.
  const listRes = await fetchCs(embedUrl, {
    ...request, method: 'POST',
    headers: { ...baseHeaders, 'Next-Action': String(getProviderList) },
    body: '[]',
  });
  const providers = listRes?.ok ? parseProvidersFlight(listRes.text) : [];
  if (!providers.length) throw new Error('CineSrc: sin lista de proveedores');

  const headersPlayback = { 'User-Agent': UA, Referer: embedUrl };
  for (const providerId of providers.slice(0, 6)) {
    if (Date.now() - startedAt > budgetMs) throw new Error('CineSrc: presupuesto agotado');
    const payload = [
      String(target.tmdbId),
      isSeries ? 'show' : 'movie',
      isSeries ? String(target.season ?? 1) : '$undefined',
      isSeries ? String(target.episode ?? 1) : '$undefined',
      token,
      providerId,
    ];
    const res = await fetchCs(embedUrl, {
      ...request, method: 'POST',
      headers: { ...baseHeaders, 'Next-Action': String(getStream) },
      body: JSON.stringify(payload),
    });
    if (!res?.ok || !res.text) continue;
    let decrypted;
    try {
      decrypted = await encCall(encBase, '/dec-cinesrc', { text: res.text, state }, request);
    } catch { continue; }
    let parsed = decrypted;
    if (typeof decrypted === 'string') {
      try { parsed = JSON.parse(decrypted); } catch { continue; }
    }
    const streams = [];
    const seen = new Set();
    for (const entry of extractEntries(parsed)) {
      const rawUrl = String(entry.url || entry.file || entry.src).trim();
      const url = publicUrl(rawUrl, base);
      if (!url || NON_VIDEO_RE.test(url.pathname)) continue;
      const format = sourceFormat(url, entry.type);
      const quality = cinesrcQuality(entry);
      const providerLabel = String(entry.provider || entry.name || providerId).trim();
      const stream = streamOf({
        site: 'cinesrc', url: url.href, format, quality,
        provider: providerLabel, kind: target.kind, season: target.season, episode: target.episode,
        headers: headersPlayback,
        language: entry.language || entry.audioLanguage || entry.audio || entry.lang || '',
      });
      stream.name = ['CineSrc', format, quality].filter(Boolean).join(' · ');
      if (seen.has(stream.url)) continue;
      seen.add(stream.url);
      streams.push(stream);
      if (streams.length >= 8) break;
    }
    if (streams.length) {
      if (Array.isArray(opts.trace)) opts.trace.push(`cinesrc: ${streams.length} directos vía ${providerId}`);
      return streams;
    }
  }
  throw new Error('CineSrc sin fuentes directas');
}

export async function resolveCineSrc(type, rawId, opts = {}) {
  const site = parseCineSrcUrl(rawId);
  let tmdbId = site ? site.tmdbId : '';
  let kind = site ? site.kind : (type === 'series' ? 'series' : 'movie');
  let season = site ? site.season : undefined;
  let episode = site ? site.episode : undefined;

  if (!tmdbId) {
    const generic = parseGenericId(rawId, type);
    if (!generic) return [];
    kind = generic.kind;
    season = generic.season;
    episode = generic.episode;
    tmdbId = generic.tmdbId || '';
    if (!tmdbId && generic.imdbId) {
      const meta = await cinemetaMeta(kind, generic.imdbId, opts);
      tmdbId = meta ? meta.tmdbId : '';
    }
  }
  if (!tmdbId) return [];

  if (opts.cineSrcDirect !== false) {
    try {
      const direct = await tryCineSrcDirect({ tmdbId, kind, season, episode }, opts);
      if (direct?.length) return direct;
    } catch (error) {
      if (Array.isArray(opts.trace)) opts.trace.push(`cinesrc: sin directo (${error?.message || error})`);
    }
  }
  return [];
}
