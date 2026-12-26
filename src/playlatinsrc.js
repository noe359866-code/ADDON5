// PlayLatinSRC (playlatinsrc.co) — catálogo latino indexado por IMDb/TMDb, con
// dos pasos: ficha con token y API de resolución.
//
// Cadena comprobada en vivo desde el runner (2026-12-26):
//   1. GET /custom/movie/<tt…>?lang=latino          → HTML con
//      `<div … data-resolve-token="…">` (104 caracteres, base64 sin cifrar).
//   2. POST /api/resolve {type,id,season,episode,mode:"custom",token} →
//      {ok, imdb_id, title, sources:[{name,url,version,rank,embed,kind}]}.
//      Los sources son embeds externos: dropload.io (dr0pstream.com),
//      supervideo.tv (superplayer.ws), doodstream.com y mixdrop (mxdrop.to),
//      cada uno con `version` latino/castellano y un `rank` de preferencia.
//   3. El embed trae el medio empaquetado (`eval(function(p,a,c,k,e,d)…`), y al
//      desenvolverlo sale el `master.m3u8` firmado del CDN
//      (`r1.dropcdn.io`, `srv2.supercdn.ws`) o el `wurl` de mixdrop.
//   4. Ese master responde 200 `application/vnd.apple.mpegurl` con una variante
//      `RESOLUTION=` —el .m3u8 se resuelve a la variante más alta.
//
// Dos detalles que costaron encontrar y que la implementación conserva:
//   · El CDN exige el `Referer` del **hoster**, no el de playlatinsrc.co
//     (con el del sitio, mxcontent.net responde 403). Por eso cada stream sale
//     con `Referer: <origen del hoster>/` y `notWebReady`.
//   · El id que se pide puede no ser el que sirve la API: `/custom/movie/603`
//     (The Matrix) devuelve `imdb_id: tt0085862` (otra película). Se exige que
//     `imdb_id` coincida con el pedido y, en series, que la API devuelva la
//     misma temporada/episodio; si no, no se entrega nada.
//
// Series: `/custom/serial/<tt…>/<temporada>/<episodio>?lang=latino` y su API
// devuelve `title` con el nombre del capítulo (S02E03 de Friends → «El de
// cuando muere Heckles»), sin `version` en los sources: ese caso también se
// acepta como latino.
//
// `?lang=castellano` no cambia el resultado; el idioma real lo dice `version`.
import { guardedFetch, USER_AGENT } from './http.js';
import { extractHostStream, resolveHlsMaster, unpackEval } from './hostextract.js';
import { getTitleInfoByTmdb } from './titleinfo.js';
import { parsePrefixedId } from './genericids.js';
import { cappedTimeoutMs, formatOf, heightLabel, leftMs, providerDeadlineAt, publicUrl, streamDisplayName } from './provider-common.js';

const MAX_SOURCES = 6;
const MAX_STREAMS = 8;
const LANG_ORDER = { latino: 0, '': 0, castellano: 1 };

export function playlatinsrcBase(opts = {}) {
  return String(opts.playlatinsrcBase || process.env.PLAYLATINSRC_BASE || 'https://playlatinsrc.co').replace(/\/+$/, '');
}

/** Ficha con el token de resolución (película o episodio). */
export function playlatinsrcPageUrl(base, { kind, id, season, episode }) {
  const root = `${String(base || '').replace(/\/+$/, '')}/custom`;
  if (kind === 'series') {
    return `${root}/serial/${encodeURIComponent(id)}/${Number(season)}/${Number(episode)}?lang=latino`;
  }
  return `${root}/movie/${encodeURIComponent(id)}?lang=latino`;
}

/** Token que la ficha incrusta en `data-resolve-token`. */
export function playlatinsrcToken(html) {
  const match = String(html || '').match(/data-resolve-token="([^"]+)"/i);
  if (!match) return '';
  return match[1]
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

/** Cuerpo del POST /api/resolve (la API espera los números como texto). */
export function playlatinsrcResolveBody({ kind, id, season, episode, token }) {
  return {
    type: kind === 'series' ? 'tv' : 'movie',
    id: String(id),
    season: String(kind === 'series' ? season : 1),
    episode: String(kind === 'series' ? episode : 1),
    mode: 'custom',
    token: String(token || ''),
  };
}

/** «latino» | «castellano» → etiqueta; sin versión se asume latino. */
export function playlatinsrcLanguage(version) {
  const value = String(version || '').toLowerCase();
  if (value === 'castellano') return 'Castellano';
  if (value === 'latino' || value === '') return 'Latino';
  return '';
}

/** Sources utilizables, latino primero y luego por `rank` del sitio. */
export function playlatinsrcSources(payload, kind = 'movie', season, episode) {
  const out = [];
  const seen = new Set();
  for (const source of Array.isArray(payload?.sources) ? payload.sources : []) {
    let url = String(source?.url || '').trim();
    if (url.startsWith('//')) url = `https:${url}`;
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    const lang = playlatinsrcLanguage(source?.version);
    if (!lang) continue;
    const srcSeason = source?.season;
    const srcEpisode = source?.episode;
    if (kind === 'series' && srcSeason != null && srcEpisode != null) {
      if (Number(srcSeason) !== Number(season) || Number(srcEpisode) !== Number(episode)) continue;
    }
    seen.add(url);
    out.push({
      url,
      lang,
      name: String(source?.name || ''),
      rank: Number(source?.rank) || 99,
    });
  }
  return out
    .sort((a, b) => (LANG_ORDER[String(a.lang).toLowerCase()] ?? 9) - (LANG_ORDER[String(b.lang).toLowerCase()] ?? 9) || a.rank - b.rank)
    .slice(0, MAX_SOURCES);
}

/**
 * Medio directo dentro de un embed: primero desenvuelve el packer y busca el
 * .m3u8 (HLS del CDN) o el MP4 de mixdrop (`wurl` / mxcontent.net).
 */
export function playlatinsrcMedia(html) {
  const raw = String(html || '');
  const blob = `${unpackEval(raw) || ''}\n${raw}`;
  const hls = blob.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/i);
  if (hls) return { url: hls[0], format: 'HLS' };
  const wurl =
    blob.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i) || blob.match(/wurl\s*[:=]\s*["']([^"']+\.mp4[^"']*)["']/i);
  const candidate = wurl ? wurl[1] : (blob.match(/https?:\/\/[^"'\s<>\\]*mxcontent\.net\/[^"'\s<>\\]+\.mp4[^"'\s<>\\]*/i) || [])[0];
  if (!candidate) return null;
  const url = candidate.startsWith('//') ? `https:${candidate}` : candidate;
  if (!/^https?:\/\//i.test(url)) return null;
  return { url, format: /\.m3u8/i.test(url) ? 'HLS' : 'MP4' };
}

function originOf(url) {
  try {
    const parsed = new URL(String(url));
    return `${parsed.protocol}//${parsed.host}/`;
  } catch {
    return '';
  }
}

function hosterLabel(url) {
  try {
    return new URL(String(url)).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

async function getPage(url, opts, headers = {}) {
  const res = await guardedFetch(url, {
    method: 'GET',
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*', ...headers },
    timeoutMs: cappedTimeoutMs(opts.playlatinsrcTimeoutMs || 6000, opts.deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  return res && res.ok ? res : null;
}

/** POST /api/resolve con el token de la ficha. */
async function resolveApi(base, body, pageUrl, opts) {
  const res = await guardedFetch(`${base}/api/resolve`, {
    method: 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: base,
      Referer: pageUrl,
    },
    body: JSON.stringify(body),
    timeoutMs: cappedTimeoutMs(opts.playlatinsrcTimeoutMs || 6000, opts.deadlineAt),
    fetchImpl: opts.fetchImpl,
    trace: opts.trace,
  });
  if (!res || !res.ok) return null;
  return res.json && typeof res.json === 'object' ? res.json : null;
}

function directStream(source, media, { height, kind, season, episode }) {
  const hoster = hosterLabel(source.url) || source.name;
  const headers = { Referer: originOf(source.url) };
  return {
    name: streamDisplayName(['PlayLatinSRC', source.lang, heightLabel(height), formatOf(media.url) || media.format]),
    title: [
      source.lang,
      hoster,
      kind === 'series' && season != null && episode != null ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    url: media.url,
    behaviorHints: { notWebReady: true, proxyHeaders: { request: headers } },
    audioLanguage: 'es',
  };
}

/**
 * Resuelve `playlatinsrc:<imdb>` / `playlatinsrc:<imdb>:<temporada>:<episodio>`
 * (también acepta un TMDb numérico, convertido a IMDb). Sin medio directo
 * verificado devuelve [].
 */
export async function resolvePlaylatinsrc(type, rawId, opts = {}) {
  const base = playlatinsrcBase(opts);
  const deadlineAt = providerDeadlineAt(opts, 14000);
  const scoped = { ...opts, deadlineAt };
  const parsed = parsePrefixedId(String(rawId ?? '').trim(), type, 'playlatinsrc');
  if (!parsed) return [];
  const { kind, season, episode } = parsed;
  if (kind === 'series' && (season == null || episode == null)) return [];

  let id = parsed.imdbId || '';
  if (!id && parsed.tmdbId) {
    // La API solo está indexada por IMDb: el TMDb se traduce con external_ids.
    const info = await getTitleInfoByTmdb(parsed.tmdbId, kind, scoped);
    id = info?.imdbId || '';
  }
  if (!/^tt\d{6,12}$/i.test(id)) return [];
  id = id.toLowerCase();

  const pageUrl = playlatinsrcPageUrl(base, { kind, id, season, episode });
  const page = await getPage(pageUrl, scoped, { Referer: `${base}/` });
  if (!page || leftMs(deadlineAt) <= 0) return [];
  const token = playlatinsrcToken(page.text);
  if (!token) return [];

  const payload = await resolveApi(base, playlatinsrcResolveBody({ kind, id, season, episode, token }), pageUrl, scoped);
  if (!payload || payload.ok === false) return [];
  // Guarda contra la asociación equivocada de la API (tt0085862 para 603).
  const servedId = String(payload.imdb_id || '').toLowerCase();
  if (servedId && servedId !== id) return [];
  if (kind === 'series' && payload.season != null && payload.episode != null) {
    if (Number(payload.season) !== Number(season) || Number(payload.episode) !== Number(episode)) return [];
  }

  const sources = playlatinsrcSources(payload, kind, season, episode);
  if (!sources.length) return [];

  const streams = [];
  const seen = new Set();
  for (const source of sources) {
    if (leftMs(deadlineAt) <= 0) break;
    if (streams.length >= MAX_STREAMS) break;
    const embed = await getPage(source.url, scoped, { Referer: pageUrl, Origin: base });
    if (!embed) continue;
    const referer = originOf(embed.url || source.url);
    let media = playlatinsrcMedia(embed.text);
    let height;
    if (!media) {
      // El packer no estaba: los hosts que ya conoce hostextract (dood, voe…).
      const extracted = await extractHostStream(source.url, pageUrl, scoped);
      if (extracted?.url) media = { url: extracted.url, format: extracted.label || '' };
      if (extracted?.height) height = extracted.height;
    }
    if (!media?.url || !publicUrl(media.url) || seen.has(media.url)) continue;
    seen.add(media.url);
    if (media.format === 'HLS' && !height) {
      const master = await resolveHlsMaster(media.url, referer, scoped);
      if (master?.url) media = { ...media, url: master.url };
      if (master?.height) height = master.height;
    }
    streams.push(directStream(source, media, { height, kind, season, episode }));
  }
  return streams;
}
