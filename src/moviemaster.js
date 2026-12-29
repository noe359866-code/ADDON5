// MovieMaster — CMS español («Pelis Master» / MovieMasterCMS) con reproductor
// propio (`money-player`) y una API aparte que sirve las playlists.
//
// Cadena comprobada en vivo desde el runner (2026-12-26, sobre la demo
// `demo.moviemaster.lat`):
//   1. GET /api/suggest?q=<título> → {titles:[{title,url,year,type,poster}]}
//      (`url` es `/movie/<slug>` o `/series/<slug>`); no pide credenciales.
//   2. GET /movie/<slug> (o /series/<slug>/season/<s>/episode/<e>) → la fachada
//      del reproductor lleva `data-pass="/api/player-pass?t=<tipo>:<tmdb>:<nonce>"`.
//      Ese nonce es obligatorio: sin ficha, `/api/player-pass` responde 403.
//   3. GET /api/player-pass?t=… → {ok, pass:"v1.<payload>.<hmac>", ttl:600}.
//      El payload dice `{d:<host del sitio>, x, e, n, t:"movie:1003596"}`.
//   4. GET {papi}/embed/{movie|tv}/{tmdb}?lang=LAT&pass=… → HTML con
//      `window.PM_UI="…"` (la credencial de esa página) y `window.PM_EMBED`.
//      `papi` sale del JSON `#mp-config` de la ficha (`https://api-encrypted.<…>`).
//   5. GET {papi}/servers?tmdb=&type=[&season=&episode=]&ui=… →
//      {servers:[{id,site,host,name,lang,mode,type}], meta, pendiente}. Con
//      `pendiente:true` hay que volver a pedir la lista (la API sigue buscando).
//   6. GET {papi}/video?<mismos parámetros>&noiframe=1&embed=<id>&ui=…&r=1 →
//      {type:"hls"|"mp4"|"iframe", url}. Los `hls` son playlists reales, bien
//      en el propio API (`api-encrypted…/s/…`, `/p/…`, `mode:"directo"`) o en su
//      proxy (`px1|px2.moviemaster.lat/n/…`, `mode:"proxy"`).
//   7. Esa playlist responde 200 `application/vnd.apple.mpegurl` **sin cabeceras
//      ni cookies**: se comprobó con y sin `Referer` del sitio, así que los
//      streams salen limpios (sin `notWebReady`).
//
// Medido ese día: Matrix 13 servidores, Spider-Verse 7, Loki 5, Prison Break 4;
// audios LAT/ESP/ENG/SUB y resoluciones de 480p a 1080p. Algunos servidores
// devuelven 502 o no contestan: se prueban varios y solo se entrega lo que
// devuelve una playlist de verdad.
//
// La demo sirve para probar el protocolo; cualquier instalación del CMS
// responde igual con `MOVIEMASTER_BASE` apuntando a su dominio.
import { guardedFetch, USER_AGENT } from './http.js';
import { getTitleInfo, getTitleInfoByTmdb } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { scoreLamovieTitle } from './lamovie.js';
import { cappedTimeoutMs, heightLabel, hlsInfo, leftMs, providerDeadlineAt, publicUrl, streamDisplayName } from './provider-common.js';

const MAX_SERVERS = 5;
const MAX_STREAMS = 8;
// El add-on corta a los proveedores que pasan de 8,5 s (y `verify-streams` de
// 9 s), así que la cadena entera se presupuesta por debajo: los `/video` y las
// playlists se piden en paralelo y cada fetch se queda en 3,5 s.
const DEFAULT_DEADLINE_MS = 5500;
const FETCH_TIMEOUT_MS = 3000;
const VIDEO_TIMEOUT_MS = 2200;
const PLAYLIST_TIMEOUT_MS = 2500;
const MIN_SCORE = 45;
const LANG_ORDER = { LAT: 0, ESP: 1, ENG: 2, SUB: 3 };
const LANG_LABEL = { LAT: 'Latino', ESP: 'Castellano', ENG: 'English', SUB: 'Subtitulado' };
const LANG_CODE = { LAT: 'es', ESP: 'es', ENG: 'en', SUB: '' };

export function moviemasterBase(opts = {}) {
  return String(opts.moviemasterBase || process.env.MOVIEMASTER_BASE || 'https://demo.moviemaster.lat').replace(/\/+$/, '');
}

export function moviemasterSuggestUrl(base, query) {
  return `${String(base || '').replace(/\/+$/, '')}/api/suggest?q=${encodeURIComponent(String(query || ''))}`;
}

/** JSON `#mp-config` de la ficha: {api:"/api/play/", papi:"https://api-encrypted…"} */
export function parseMpConfig(html) {
  const match = String(html || '').match(/<script[^>]*id=["']mp-config["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    const cfg = JSON.parse(match[1]);
    return cfg && typeof cfg === 'object' ? cfg : null;
  } catch {
    return null;
  }
}

/** Host de la API (`papi`) a partir de la ficha. */
export function moviemasterApiBase(html, base) {
  const cfg = parseMpConfig(html);
  const papi = String(cfg?.papi || '').trim();
  if (/^https?:\/\//i.test(papi)) return papi.replace(/\/+$/, '');
  try {
    return `https://api-encrypted.${new URL(String(base)).host.replace(/^www\./, '')}`;
  } catch {
    return '';
  }
}

/** `data-pass` de la fachada (viene escapado como &quot;…&quot;). */
export function parsePassQuery(html) {
  const raw = String(html || '');
  const match =
    raw.match(/data-pass=&quot;([^&]+(?:&amp;[^&]+)*)&quot;/i) || raw.match(/data-pass="([^"]+)"/i);
  if (!match) return '';
  return match[1]
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;/g, "'")
    .trim();
}

/** De `/api/player-pass?t=movie:1003596:nonce` saca {type, tmdb}. */
export function parsePassToken(query) {
  const match = String(query || '').match(/[?&]t=([a-z]+):(\d{1,9}):/i);
  if (!match) return null;
  const type = match[1].toLowerCase();
  if (type !== 'movie' && type !== 'tv') return null;
  return { type, tmdb: match[2] };
}

/** Credencial de la página del reproductor (`window.PM_UI`). */
export function parsePmUi(html) {
  return (String(html || '').match(/window\.PM_UI\s*=\s*"([^"]+)"/) || [])[1] || '';
}

export function moviemasterServersQuery({ tmdb, type, season, episode }) {
  const params = new URLSearchParams({ tmdb: String(tmdb), type: String(type) });
  if (type === 'tv' && season != null && episode != null) {
    params.set('season', String(season));
    params.set('episode', String(episode));
  }
  return params.toString();
}

export function moviemasterLanguage(code) {
  const key = String(code || '').toUpperCase();
  if (!(key in LANG_LABEL)) return null;
  return { label: LANG_LABEL[key], code: LANG_CODE[key] || '', key };
}

/**
 * Servidores utilizables: primero los que declaran un audio que entendemos y,
 * dentro de cada idioma, los `directo` antes que los `proxy` (los dos sirven
 * playlists; el directo evita un salto). Los `iframe` no se usan.
 */
export function pickMoviemasterServers(servers, opts = {}) {
  const wanted = Array.isArray(opts.langs) && opts.langs.length ? new Set(opts.langs.map((l) => String(l).toUpperCase())) : null;
  const out = [];
  const seen = new Set();
  for (const server of Array.isArray(servers) ? servers : []) {
    const lang = moviemasterLanguage(server?.lang);
    const id = String(server?.id || '');
    if (!lang || !id || seen.has(id)) continue;
    if (wanted && !wanted.has(lang.key)) continue;
    if (String(server?.type || '').toLowerCase() === 'iframe') continue;
    seen.add(id);
    out.push({
      id,
      lang: lang.label,
      langCode: lang.code,
      langKey: lang.key,
      host: String(server?.host || server?.name || server?.site || ''),
      mode: String(server?.mode || ''),
      rank: (LANG_ORDER[lang.key] ?? 9) * 10 + (String(server?.mode || '') === 'proxy' ? 1 : 0),
    });
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, MAX_SERVERS);
}

/** Ficha del sitio que corresponde al título pedido. */
export function pickMoviemasterTitle(titles, kind, info) {
  const wantedType = kind === 'series' ? 'series' : 'movie';
  const names = Array.isArray(info?.names) ? info.names.filter(Boolean) : [];
  const primary = names[0] || '';
  const original = names[1] || primary;
  let best = null;
  for (const item of Array.isArray(titles) ? titles : []) {
    if (!item?.url) continue;
    if (String(item.type || '').toLowerCase() !== wantedType) continue;
    const withYear = item.year ? `${item.title} ${item.year}` : String(item.title || '');
    const score = Math.max(
      scoreLamovieTitle(withYear, primary, original, info?.year),
      scoreLamovieTitle(String(item.title || ''), primary, original, info?.year),
    );
    if (!best || score > best.score) best = { item, score };
  }
  return best && best.score >= MIN_SCORE ? best.item : null;
}

function directStream(server, playlist, { kind, season, episode }) {
  const info = hlsInfo(playlist.text || '');
  const host = server.host.replace(/^www\./, '');
  const stream = {
    name: streamDisplayName(['MovieMaster', server.lang, heightLabel(info.height), 'HLS']),
    title: [
      server.lang,
      host,
      kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    url: playlist.url,
    behaviorHints: {},
  };
  if (info.audios?.length) stream.title += ` · ${info.audios.join('/')}`;
  if (server.langCode) stream.audioLanguage = server.langCode;
  return stream;
}

async function fetchText(url, opts, headers = {}, timeoutMs = 0) {
  const res = await guardedFetch(url, {
    method: 'GET',
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/json,*/*', ...headers },
    timeoutMs: cappedTimeoutMs(timeoutMs || opts.moviemasterTimeoutMs || FETCH_TIMEOUT_MS, opts.deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return res && res.ok ? res : null;
}

async function fetchJson(url, opts, headers = {}, timeoutMs = 0) {
  const res = await fetchText(url, opts, { Accept: 'application/json', ...headers }, timeoutMs);
  if (!res) return null;
  return res.json && typeof res.json === 'object' ? res.json : null;
}

/**
 * Resuelve `moviemaster:<tmdb>` / `moviemaster:<imdb>[:temporada:episodio]`
 * (también un slug propio). Sin playlist verificada devuelve [].
 */
export async function resolveMoviemaster(type, rawId, opts = {}) {
  const base = moviemasterBase(opts);
  const deadlineAt = providerDeadlineAt(opts, DEFAULT_DEADLINE_MS);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'moviemaster');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  let item = null;
  let info = null;
  if (parsed.slug) {
    const slug = parsed.slug.replace(/^\/+/, '');
    item = { url: `/${slug}`, type: kind === 'series' ? 'series' : 'movie' };
  } else {
    info = parsed.imdbId
      ? await getTitleInfo(parsed.imdbId, kind, scoped)
      : parsed.tmdbId
        ? await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped)
        : null;
    const names = [...new Set((info?.names || []).filter(Boolean))];
    if (!names.length) return [];
    for (const name of names.slice(0, 2)) {
      if (leftMs(deadlineAt) <= 0) break;
      const suggest = await fetchJson(moviemasterSuggestUrl(base, name), scoped, { Referer: `${base}/` });
      const titles = Array.isArray(suggest?.titles) ? suggest.titles : [];
      item = pickMoviemasterTitle(titles, kind, info);
      if (item) break;
    }
  }
  if (!item?.url) return [];

  const pageUrl = new URL(String(item.url), `${base}/`).toString().replace(/\/+$/, '');
  // Si la ficha ya apunta a un episodio concreto no se duplica el segmento;
  // el episodio exacto lo manda la consulta a /servers con season/episode.
  const watchUrl =
    kind === 'series' && !/\/season\/\d+\/episode\/\d+$/i.test(pageUrl)
      ? `${pageUrl}/season/${Number(season)}/episode/${Number(episode)}`
      : pageUrl;
  const page = await fetchText(watchUrl, scoped, { Referer: `${base}/` });
  if (!page) return [];
  const passQuery = parsePassQuery(page.text);
  if (!passQuery) return [];
  const token = parsePassToken(passQuery);
  if (!token) return [];
  if (token.type !== (kind === 'series' ? 'tv' : 'movie')) return [];
  // El pass lleva el TMDB de la ficha abierta: si el buscador casó un
  // remake u homónimo, ese TMDB no es el del título pedido y no se sigue.
  if (info?.tmdbId && String(info.tmdbId) !== token.tmdb) return [];

  const passRes = await fetchJson(new URL(passQuery, `${base}/`).toString(), scoped, {
    Referer: watchUrl,
    'X-Requested-With': 'XMLHttpRequest',
  });
  const pass = String(passRes?.pass || '');
  if (!pass) return [];

  const api = moviemasterApiBase(page.text, base);
  if (!api) return [];
  const embedUrl = `${api}/embed/${token.type}/${token.tmdb}?lang=LAT&pass=${encodeURIComponent(pass)}`;
  const embed = await fetchText(embedUrl, scoped, { Referer: `${base}/` });
  if (!embed) return [];
  const ui = parsePmUi(embed.text);
  if (!ui) return [];

  const query = moviemasterServersQuery({ tmdb: token.tmdb, type: token.type, season, episode });
  let payload = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (leftMs(deadlineAt) <= 0) break;
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 800));
    payload = await fetchJson(`${api}/servers?${query}&ui=${encodeURIComponent(ui)}`, scoped, { Referer: `${base}/` });
    if (payload && !payload.pendiente) break;
  }
  const servers = pickMoviemasterServers(payload?.servers);
  if (!servers.length) return [];

  // En paralelo: pedir el `/video` de cada servidor cuesta ~0,5 s y en serie
  // se comía el presupuesto del add-on.
  const attempt = async (fn) => {
    if (leftMs(deadlineAt) <= 0) return null;
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  const videos = await Promise.all(
    servers.map((server) =>
      attempt(async () => {
        const video = await fetchJson(
          `${api}/video?${query}&noiframe=1&embed=${encodeURIComponent(server.id)}&ui=${encodeURIComponent(ui)}&r=1`,
          scoped,
          { Referer: `${base}/` },
          VIDEO_TIMEOUT_MS,
        );
        const url = String(video?.url || '');
        if (!url || String(video?.type || '').toLowerCase() === 'iframe' || !publicUrl(url)) return null;
        return { server, url };
      }),
    ),
  );
  const candidates = [];
  const seen = new Set();
  for (const candidate of videos) {
    if (!candidate || seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    candidates.push(candidate);
  }
  if (!candidates.length) return [];

  // Solo se entrega lo que responde una playlist con `#EXTM3U` de verdad.
  const checked = await Promise.all(
    candidates.map((candidate) =>
      attempt(async () => {
        const playlist = await fetchText(candidate.url, scoped, { Accept: '*/*' }, PLAYLIST_TIMEOUT_MS);
        if (!playlist || !/#EXTM3U/i.test(playlist.text)) return null;
        // Se entrega la URL FINAL de la playlist verificada: si el enlace
        // del /video redirige (proxy → almacenamiento), la sonda de
        // validación del pipeline descarta los 3xx con redirect manual y
        // el stream moriría pese a estar comprobado aquí.
        return directStream(candidate.server, { url: playlist.url || candidate.url, text: playlist.text }, { kind, season, episode });
      }),
    ),
  );
  return checked.filter(Boolean).slice(0, MAX_STREAMS);
}
