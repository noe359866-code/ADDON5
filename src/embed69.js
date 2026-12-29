// Familia embed69 (EntrePeliculas, MegaDede; comparten helpers FlixLatam y
// PelisPedia) — portado de
// esencial-providers (flat/lib/flat-prelude.js: flatDeriveKey/flatDecryptLink/
// flatCollectEmbeds/flatResolveEmbed69Page y los flat entre/megadede/sololatino)
// y adaptado a las convenciones del repo (node:crypto, sin cheerio).
//
// Las tres páginas exponen el mismo payload `let dataLink = …;` con ítems
// {video_language: LAT|ESP|SUB, sortedEmbeds:[{link,servername}]}. Cada enlace
// viene cifrado con AES-256-CBC (token = base64(iv 16 bytes + ciphertext)) bajo
// una clave derivada del propio HTML: en el layout actual (embed69.org /f/)
// SHA-256(LINK_CHALLENGE + LINK_SALT); en el legado, un PoW SHA-256 acotado
// (dificultad ≤ 4, presupuesto de nonces) y clave
// SHA-256(challenge+nonce+salt). Algunos enlaces llegan además como JWT-like
// con {link} en el payload. Solo se resuelven Latino/Castellano y se descartan
// los enlaces de descarga; el directo sale de hostextract, nunca el embed.
import { createHash, createDecipheriv } from 'node:crypto';
import { fetchEmbed69Page } from './embed69-page.js';
import { extractHostStream } from './hostextract.js';
import { isDownloadEmbed } from './latino-common.js';
import { getTitleInfo, getTitleInfoByTmdb, normalizeName } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { normalizeLanguage } from './languages.js';
import { cappedTimeoutMs, heightLabel, leftMs, pathFormat, plain, providerDeadlineAt, publicUrl, formatOf, extractedProxyHeaders, streamDisplayName } from './provider-common.js';

const MAX_EXTRACTS = 8;
const MAX_STREAMS = 12;
const MAX_PER_LANGUAGE = 4;
/** Formatos que Stremio abre sin ayuda (el resto se descarta aquí). */
const PLAYABLE_FORMATS = new Set(['HLS', 'MP4', 'MKV', 'WEBM', 'M4V']);
/** Hosts de vídeo: su `/d/` es el reproductor, no una descarga. */
const VIDEO_HOST_RE = /(?:filemoon|dood|ds2play|streamtape|streamwish|hlswish|voe|uqload|vidhide|filelions|mixdrop|nupload|waaw|netu|streamhub|lulustream|ok\.ru|streamlare|wolfstream|vimeos|fastream|embed69|xupalace)/i;
const LANG_PRIORITY = { Latino: 0, Castellano: 1 };
const EMBED69_MAX_POW_DIFFICULTY = 4;
const EMBED69_POW_BUDGET = 250000;

function sha256(input) {
  return createHash('sha256').update(String(input), 'utf8').digest();
}

/**
 * Página de reproductor. Usa el transporte de `embed69-page.js` —cookies y
 * reto Anubis resuelto sin navegador— porque el HTML del desafío no es un
 * reproductor: con un fetch plano estos proveedores devolvían `[]` en cuanto el
 * CDN activaba el muro.
 */
async function getPage(url, scoped, referer) {
  if (leftMs(providerDeadlineAt(scoped, 10000)) <= 0) return null;
  const page = await fetchEmbed69Page(url, {
    referer,
    timeoutMs: cappedTimeoutMs(scoped.embed69TimeoutMs || 7000, providerDeadlineAt(scoped, 10000)),
    fetchImpl: scoped.fetchImpl,
    signal: scoped.signal,
    trace: scoped.trace,
  }).catch(() => null);
  if (!page) {
    if (Array.isArray(scoped.trace)) scoped.trace.push(`embed69: ${url} sin respuesta`);
    return null;
  }
  return page;
}

/** Base de Embed69 (misma variable que usa FlixLatam). */
export function embed69BaseOf(opts = {}) {
  return String(opts.embed69Base || process.env.EMBED69_BASE || 'https://embed69.org').replace(/\/+$/, '');
}

/**
 * Espejos del sitio: `opts.<optName>`, `<ENV>_HOSTS` (coma), `<ENV>_BASE` y el
 * de fábrica. Los dominios de esta familia se caen/incautan a menudo, así que
 * agotar la lista es más barato que quedarse sin proveedor.
 */
export function vidurlHosts(opts = {}, optName, envName, fallback) {
  const fromList = (value) => String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
  const candidates = [
    ...fromList(opts[`${optName}Hosts`] || process.env[`${envName.replace(/_BASE$/, '')}_HOSTS`]),
    ...fromList(opts[optName] || process.env[envName]),
    ...[fallback],
  ];
  const out = [];
  for (const raw of candidates) {
    const base = String(raw).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base) || out.includes(base)) continue;
    out.push(base);
  }
  return out;
}

/**
 * Clave AES del payload: layout actual sin PoW o legado con PoW acotado por
 * dificultad y por el deadline del proveedor. Null si no se puede derivar.
 */
export function deriveEmbed69Key(html, deadlineAt) {
  const text = String(html || '');
  const linkChallenge = text.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const linkSalt = text.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (linkChallenge !== undefined && linkSalt !== undefined) {
    return sha256(linkChallenge + linkSalt);
  }
  const challenge = text.match(/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const difficultyRaw = text.match(/POW_DIFFICULTY\s*=\s*(\d+)/)?.[1];
  const salt = text.match(/POW_SALT\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (challenge === undefined || difficultyRaw === undefined || salt === undefined) return null;
  const difficulty = parseInt(difficultyRaw, 10);
  if (difficulty > EMBED69_MAX_POW_DIFFICULTY) return null;
  const prefix = '0'.repeat(difficulty);
  for (let nonce = 0; nonce <= EMBED69_POW_BUDGET; nonce += 1) {
    if ((nonce & 8191) === 0 && deadlineAt && Date.now() >= deadlineAt) return null;
    if (sha256(challenge + String(nonce)).toString('hex').startsWith(prefix)) {
      return sha256(challenge + String(nonce) + salt);
    }
  }
  return null;
}

/** Token AES-CBC (base64 de iv+ciphertext) → URL https, o null. */
export function decryptEmbed69Token(token, key) {
  try {
    const value = String(token || '').trim();
    if (!value || !key) return null;
    if (/^https?:\/\//i.test(value)) return value;
    const raw = Buffer.from(value, 'base64');
    if (raw.length <= 16) return null;
    const decipher = createDecipheriv('aes-256-cbc', key, raw.subarray(0, 16));
    const plainText = Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]).toString('utf8');
    return /^https?:\/\//i.test(plainText) ? plainText : null;
  } catch {
    return null;
  }
}

/** Enlace del payload: directo, token AES o JWT-like {link}. */
export function decryptEmbed69Link(token, key) {
  const value = String(token || '').trim();
  if (!value) return null;
  if (value.includes('http')) return value;
  if (key) {
    const decrypted = decryptEmbed69Token(value, key);
    if (decrypted) return decrypted;
  }
  const parts = value.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return typeof payload?.link === 'string' ? payload.link : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Extrae el literal balanceado tras `dataLink =` (array u objeto JSON). */
export function extractEmbed69Payload(html) {
  const text = String(html || '');
  const marker = text.match(/let\s+dataLink\s*=\s*/);
  if (!marker || marker.index === undefined) return null;
  let start = marker.index + marker[0].length;
  while (start < text.length && /\s/.test(text[start])) start += 1;
  const open = text[start];
  if (open !== '[' && open !== '{') return null;
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1).replace(/\\\//g, '/'));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * `video_language` del payload → 'Latino'|'Castellano'|null. Acepta las
 * etiquetas que publican los sitios (`LAT`, `LATAM`, `CAST`, `ESP`, `SPA`,
 * `Español`, `Spanish`, `Dual`…) y descarta subtitulado y otros idiomas: antes
 * un `CAST` o un `Spanish` se perdían como si fueran desconocidos.
 */
export function embed69Language(raw) {
  const k = normalizeName(raw);
  if (!k) return null;
  const dual = /\bdual\b/.test(k);
  if (!dual && /\b(?:sub|subtitulad[oa]s?|vose|vosta)\b/.test(k)) return null;
  if (/\b(?:ingles|english|japones|japanese|coreano|portugues|frances|aleman|italiano|ruso|hindi|tamil)\b/.test(k)) return null;
  if (dual || /\b(?:latino|latam|lat|mex|mexicano)\b/.test(k) || k === 'es 419') return 'Latino';
  if (/\b(?:castellano|cast|esp|spa|espanol|spanish|es)\b/.test(k)) return 'Castellano';
  return null;
}

/**
 * Enlaces de descarga/almacenamiento que nunca son stream directo. La regla
 * mira el servidor y los hosts de almacenamiento, NO cualquier `/d/`: FileMoon
 * y otros hosts de vídeo usan `/d/<id>` como reproductor, y descartarlos
 * borraba servidores válidos.
 */
export function isEmbed69Download(url, servername) {
  return isDownloadEmbed(servername, url);
}

// Formato plano sin cifrar que embed69.org sirve desde 2026-12-07 (documentado
// por HnDK0/external-sources y Anonimo-00/MiPlugin): cuando la página no trae
// `dataLink`, la lista de servidores viene en claro como
// `<li data-url="…" data-lang="0|2" [data-download="1"]><span>Server</span></li>`.
// data-lang: "0" = Latino, "2" = Subtítulos; sin data-lang el idioma que declare
// el texto del item o, en su defecto, Latino (los espejos /vidurl/ conservan el
// formato cifrado, así que esto cubre la ruta /f/ de embed69.org).
const EMBED69_PLAIN_LANG = new Map([
  ['0', 'Latino'],
  ['lat', 'Latino'],
  ['latino', 'Latino'],
  ['spanish', 'Castellano'],
  ['castellano', 'Castellano'],
  ['espanol', 'Castellano'],
  ['español', 'Castellano'],
  ['2', 'Subtitulado'],
  ['sub', 'Subtitulado'],
  ['subtitulado', 'Subtitulado'],
]);

function embed69PlainLang(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (!key) return null;
  if (EMBED69_PLAIN_LANG.has(key)) return EMBED69_PLAIN_LANG.get(key);
  if (/\bsub\b|subtitul/.test(key)) return 'Subtitulado';
  if (/\b(latino|lat)\b/.test(key)) return 'Latino';
  if (/\b(castellano|espanol|español|spanish|cast)\b/.test(key)) return 'Castellano';
  return null;
}

/** Formato plano `<li data-url>`: [{url, lang, server}] sin repetir. */
export function collectEmbed69PlainEmbeds(html, baseUrl = '') {
  const text = String(html || '');
  if (!text.includes('data-url')) return [];
  const embeds = [];
  const seen = new Set();
  const itemRe = /<li\b[^>]*\bdata-url\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)(?:<\/li>|(?=<li\b))/gi;
  for (const match of text.matchAll(itemRe)) {
    const tag = match[0].slice(0, match[0].indexOf('>') + 1);
    if (/\bdata-download\s*=\s*(?:"1"|'1'|1\b)/i.test(tag)) continue;
    const langMatch = tag.match(/\bdata-lang\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rawUrl = String(match[1] ?? match[2] ?? '').replace(/&amp;/gi, '&').trim();
    if (!rawUrl) continue;
    const inner = match[3] || '';
    const span = inner.match(/<span\b[^>]*>([\s\S]*?)<\/span>/i);
    const label = plain(span ? span[1].replace(/<[^>]+>/g, ' ') : inner.replace(/<[^>]+>/g, ' ')) || 'Servidor';
    const lang = embed69PlainLang(langMatch?.[1] ?? langMatch?.[2])
      || embed69PlainLang(label)
      || embed69Language(label)
      || 'Latino';
    let url;
    try {
      url = new URL(rawUrl.replace(/\\\//g, '/'), baseUrl || undefined).href;
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(url) || lang === 'Subtitulado' || isEmbed69Download(url, label) || seen.has(url)) continue;
    seen.add(url);
    embeds.push({ url, lang, server: label });
  }
  return embeds;
}

/** Embeds utilizables del payload: [{url, lang, server}] sin repetir. */
export function collectEmbed69Embeds(items, key) {
  const tasks = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const lang = embed69Language(item?.video_language);
    if (!lang) continue;
    const embeds = Array.isArray(item?.sortedEmbeds) ? item.sortedEmbeds : [];
    for (const embed of embeds) {
      if (!embed || !embed.link) continue;
      const link = decryptEmbed69Link(embed.link, key);
      if (!link || !/^https?:\/\//i.test(link)) continue;
      if (isEmbed69Download(link, embed.servername) || seen.has(link)) continue;
      seen.add(link);
      tasks.push({ url: link, lang, server: plain(embed.servername) || 'Servidor' });
    }
  }
  return tasks;
}

/**
 * ¿El directo es un medio que Stremio abre? Antes solo pasaban `.m3u8/.mp4`:
 * un MKV o un HLS con token sin extensión se tiraban aunque la política de
 * entrega del repo los acepte. El formato se deduce con la misma evidencia que
 * usa el resto del pipeline (`formatOf`: extensión o query declarada).
 */
export function embed69LooksMedia(url) {
  const text = String(url || '');
  if (!text) return false;
  const format = formatOf(text) || pathFormat(text);
  if (PLAYABLE_FORMATS.has(format)) return true;
  return /(?:^|[?&](?:format|type|ext)=)hls\b|\/hls\//i.test(text);
}

/**
 * Reparte los extractos entre idiomas: primero uno de cada uno (Latino antes
 * que Castellano) y después el resto hasta `perLanguage`. Con un corte plano de
 * 6, una ficha con muchos servidores latinos dejaba el castellano sin probar.
 */
export function balanceEmbed69Tasks(tasks, { cap = MAX_EXTRACTS, perLanguage = MAX_PER_LANGUAGE } = {}) {
  const buckets = new Map();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const list = buckets.get(task.lang) || [];
    list.push(task);
    buckets.set(task.lang, list);
  }
  const languages = [...buckets.keys()].sort((a, b) => (LANG_PRIORITY[a] ?? 3) - (LANG_PRIORITY[b] ?? 3));
  const out = [];
  for (let index = 0; index < perLanguage; index += 1) {
    for (const lang of languages) {
      const list = buckets.get(lang);
      if (!list[index]) continue;
      out.push(list[index]);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

function directStream(brand, task, extracted, kind, season, episode) {
  const stream = {
    name: streamDisplayName([brand, task.lang, heightLabel(extracted.height), formatOf(extracted.url)]),
    title: [task.lang, extracted.label || task.server, kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '']
      .filter(Boolean)
      .join(' · '),
    url: extracted.url,
    behaviorHints: { notWebReady: true },
  };
  const proxyHeaders = extractedProxyHeaders(extracted);
  if (proxyHeaders) stream.behaviorHints.proxyHeaders = { request: proxyHeaders };
  const languageCode = normalizeLanguage(task.lang);
  if (languageCode) stream.audioLanguage = languageCode;
  return stream;
}

/** Referer del sitio dueño de la página (`/vidurl/` vive en el propio sitio). */
export function embed69RefererOf(opts = {}, pageUrl = '') {
  const explicit = String(opts.embed69Referer || process.env.EMBED69_REFERER || '').trim();
  if (explicit) return explicit;
  try {
    const origin = new URL(String(pageUrl)).origin;
    // embed69.org solo contesta a peticiones de su socio (sololatino.net):
    // patrón documentado en xuper-plugin/kino-plugin-embed69 y Kinora.
    if (/(^|\.)embed69\.(org|moe|com|net)$/i.test(new URL(origin).hostname)) {
      return 'https://sololatino.net/';
    }
    // El resto de espejos: el origen de la propia página.
    return `${origin}/`;
  } catch {
    return '';
  }
}

/** Página embed69 → directos Latino/Castellano ya extraídos. */
export async function resolveEmbed69Page(pageUrl, brand, kind, season, episode, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const page = await getPage(pageUrl, scoped, embed69RefererOf(opts, pageUrl));
  if (!page) return [];
  if (!page.ok) {
    if (Array.isArray(scoped.trace)) scoped.trace.push(`embed69: ${pageUrl} respondió ${page.status}`);
    return [];
  }
  const difficulty = parseInt((page.text.match(/POW_DIFFICULTY\s*=\s*(\d+)/) || [])[1], 10);
  if (!Number.isNaN(difficulty) && difficulty > EMBED69_MAX_POW_DIFFICULTY) return [];
  const key = deriveEmbed69Key(page.text, deadlineAt);
  const raw = extractEmbed69Payload(page.text);
  // Formato plano (embed69.org /f/ desde 2026-12-07): sin dataLink, la lista
  // de servidores viene en claro como <li data-url>. Si no hay payload cifrado
  // se intenta esta lectura antes de darse por vencido.
  let tasks;
  if (raw) {
    const items = Array.isArray(raw) ? raw : Object.values(raw);
    tasks = collectEmbed69Embeds(items, key);
  } else {
    tasks = collectEmbed69PlainEmbeds(page.text, pageUrl);
  }
  tasks = balanceEmbed69Tasks(
    tasks.sort((a, b) => (LANG_PRIORITY[a.lang] ?? 3) - (LANG_PRIORITY[b.lang] ?? 3)),
  );
  if (!tasks.length) {
    if (Array.isArray(scoped.trace)) scoped.trace.push(`embed69: ${brand} payload sin enlaces Latino/Castellano`);
    return [];
  }

  const extracted = await Promise.all(
    tasks.slice(0, MAX_EXTRACTS).map(async (task) => ({
      task,
      result: await extractHostStream(task.url, pageUrl, scoped),
    })),
  );

  const streams = [];
  const seen = new Set();
  for (const { task, result } of extracted) {
    if (!result?.url || seen.has(result.url) || streams.length >= MAX_STREAMS) continue;
    if (!publicUrl(result.url) || !embed69LooksMedia(result.url)) continue;
    seen.add(result.url);
    streams.push(directStream(brand, task, result, kind, season, episode));
  }
  return streams;
}

async function imdbIdFor(parsed, kind, scoped) {
  if (parsed.imdbId) return parsed.imdbId;
  if (parsed.tmdbId) {
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
    return info?.imdbId || '';
  }
  return '';
}

async function resolveVidurlSite(type, rawId, opts, cfg) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const scoped = { ...opts, deadlineAt };
  const raw = String(rawId ?? '').trim();

  // 1) URL de reproductor pegada tal cual (/vidurl/ o /f/): no se busca nada.
  const direct = parseEmbed69PageUrl(raw);
  if (direct) {
    const kind = direct.season != null ? 'series' : (type === 'series' ? 'series' : 'movie');
    if (kind === 'series' && (direct.season == null || direct.episode == null)) return [];
    return resolveEmbed69Page(direct.url, cfg.brand, kind, direct.season, direct.episode, scoped);
  }

  const parsed = parsePrefixedId(raw, type, cfg.prefix);
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];
  const imdbId = await imdbIdFor(parsed, kind, scoped);
  if (!imdbId) return [];

  const candidates = embed69PageCandidates(imdbId, kind, season, episode, opts, cfg);
  if (!candidates.length) return [];
  for (const candidate of candidates) {
    if (leftMs(deadlineAt) <= 0) break;
    const streams = await resolveEmbed69Page(candidate, cfg.brand, kind, season, episode, scoped);
    if (streams.length) return streams;
  }
  if (Array.isArray(scoped.trace)) {
    scoped.trace.push(`embed69: ${cfg.brand} sin enlaces en ${candidates.length} página(s)`);
  }
  return [];
}

/** URL de reproductor pegada a mano: `/vidurl/<imdb>` o `embed69.org/f/<imdb>`. */
export function parseEmbed69PageUrl(raw) {
  const value = String(raw || '').trim();
  const match = value.match(/^https?:\/\/[^/\s]+\/(?:vidurl|f)\/(tt\d{5,12})(?:-(\d+)x(\d+))?\/?/i);
  if (!match) return null;
  return {
    url: value,
    imdbId: match[1].toLowerCase(),
    season: match[2] != null ? Number(match[2]) : undefined,
    episode: match[3] != null ? Number(match[3]) : undefined,
  };
}

/**
 * Páginas candidatas para un IMDb: los espejos del sitio con `/vidurl/` y, al
 * final, el propio Embed69 (`/f/<imdb>[-SxEE]/`), que sirve el mismo reproductor
 * cuando el dominio del sitio está caído.
 */
export function embed69PageCandidates(imdbId, kind, season, episode, opts, cfg) {
  const id = String(imdbId || '').toLowerCase();
  if (!/^tt\d{5,12}$/.test(id)) return [];
  const suffixes = [id];
  if (kind === 'series' && season != null && episode != null) {
    const padded = String(episode).padStart(2, '0');
    suffixes.length = 0;
    suffixes.push(`${id}-${season}x${padded}`, `${id}-${season}x${Number(episode)}`);
  }
  const out = [];
  for (const host of vidurlHosts(opts, cfg.optName, cfg.envName, cfg.fallback)) {
    for (const suffix of suffixes) out.push(`${host}/vidurl/${suffix}/`);
  }
  for (const suffix of suffixes) out.push(`${embed69BaseOf(opts)}/f/${suffix}/`);
  return [...new Set(out)];
}

/** EntrePeliculas (entrepeliculasyseries.nz/vidurl/<imdb>). */
export async function resolveEntrePeliculas(type, rawId, opts = {}) {
  return resolveVidurlSite(type, rawId, opts, {
    prefix: 'entrepeliculas',
    brand: 'EntrePeliculas',
    optName: 'entreBase',
    envName: 'ENTREPELICULAS_BASE',
    fallback: 'https://entrepeliculasyseries.nz',
  });
}

/** MegaDede (megadede.mobi/vidurl/<imdb>). */
export async function resolveMegaDede(type, rawId, opts = {}) {
  return resolveVidurlSite(type, rawId, opts, {
    prefix: 'megadede',
    brand: 'MegaDede',
    optName: 'megadedeBase',
    envName: 'MEGADEDE_BASE',
    fallback: 'https://megadede.mobi',
  });
}
