// CandleStream (candlestream.xyz): sitio inglés por TMDb. Su servidor
// propio «Candle» (/api/candle-source) resuelve las fuentes en el servidor
// del sitio y desde IPs de datacenter no responde a tiempo (verificado
// 2026-12-29: ni con la cabecera x-candlestream-client ni con 60 s de
// margen); la vía HDHub del mismo sitio sí entrega ficheros directos:
//   GET /api/hdhub-streams?type=movie&id=<tmdb>&imdbId=<tt…>
//     → { ok, data: { streams: [{ name, description, url, quality, size,
//         subtitles }] } }
// La lista mezcla señuelos (donación/Discord): solo se entregan URLs de
// medio directos (formatOf) y nunca páginas. Los ficheros HDHub suelen ser
// duales (p. ej. «Hindi.2.0-English.5.1»): con varios idiomas detectados no
// se declara audioLanguage (queda und y pasa cualquier filtro).
import { cappedTimeoutMs, fetchJson, formatOf, knownHeightLabel, leftMs, mediaIsTrailer, providerDeadlineAt, publicUrl, streamDisplayName, streamOf, subtitleList } from './provider-common.js';
import { parsePrefixedId } from './genericids.js';
import { cinemetaMeta } from './tmdbmap.js';

export const CANDLESTREAM_BASE = 'https://candlestream.xyz';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const JUNK_RE = /donation|discord|join[^.]{0,24}server|no streams found|support (?:us|the project)/i;
const LANG_TOKENS = [
  [/hindi/i, 'hi'], [/english/i, 'en'], [/spanish|español|castellano/i, 'es'],
  [/french|français/i, 'fr'], [/portuguese|português/i, 'pt'], [/german|deutsch/i, 'de'],
  [/italian|italiano/i, 'it'], [/japanese/i, 'ja'], [/korean/i, 'ko'],
  [/chinese/i, 'zh'], [/russian/i, 'ru'], [/arabic/i, 'ar'],
  [/tamil/i, 'ta'], [/telugu/i, 'te'], [/bengali/i, 'bn'], [/punjabi/i, 'pa'],
];

/** ID genérico o propio («candlestream:550», «tmdb:550», tt…) → parseo común. */
export function parseCandlestreamId(rawId, type) {
  return parsePrefixedId(String(rawId ?? ''), type, 'candlestream');
}

async function tmdbAndImdb(generic, opts) {
  let tmdbId = generic.tmdbId || '';
  let imdbId = generic.imdbId || '';
  if (generic.imdbId && !tmdbId) {
    const meta = await cinemetaMeta(generic.kind, generic.imdbId, opts).catch(() => null);
    tmdbId = meta?.tmdbId || '';
    if (meta?.imdbId) imdbId = meta.imdbId;
  }
  return { tmdbId, imdbId };
}

/** Idiomas de audio que el nombre/descripción declaran, en orden de aparición. */
export function candleLanguages(...texts) {
  const joined = texts.filter(Boolean).join(' ');
  const hits = [];
  for (const [re, code] of LANG_TOKENS) {
    const m = joined.search(re);
    if (m >= 0) hits.push({ m, code });
  }
  return hits.sort((a, b) => a.m - b.m).map((h) => h.code);
}

/**
 * Entradas utilizables de una respuesta hdhub-streams: directos http(s) de
 * medio con su formato/calidad/idiomas/subtítulos. Exportado para tests.
 */
export function parseHdhubStreams(data, base = CANDLESTREAM_BASE) {
  const streams = data?.data?.streams;
  if (!Array.isArray(streams)) return [];
  const sharedSubs = data?.data?.subtitles;
  const out = [];
  const seen = new Set();
  for (const entry of streams) {
    const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
    const name = String(entry?.name || '');
    const description = String(entry?.description || '');
    if (!raw || JUNK_RE.test(`${name} ${description}`) || mediaIsTrailer(raw, `${name} ${description}`)) continue;
    const url = publicUrl(raw, base);
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    const format = formatOf(url.href, '');
    if (!format || seen.has(url.href)) continue;
    seen.add(url.href);
    const filename = decodeURIComponent(url.pathname.split('/').pop() || '');
    const codes = candleLanguages(description, filename, name);
    out.push({
      url: url.href,
      format,
      quality: knownHeightLabel(entry?.quality) || knownHeightLabel(`${name} ${filename}`),
      language: codes.length === 1 ? codes[0] : '',
      subtitles: subtitleList([...(Array.isArray(entry?.subtitles) ? entry.subtitles : []), ...(Array.isArray(sharedSubs) ? sharedSubs : [])], 'candlestream', base),
    });
    if (out.length >= 12) break;
  }
  return out;
}

/** Extractor directo de CandleStream (vía HDHub); sin directos devuelve []. */
export async function resolveCandlestream(type, rawId, opts = {}) {
  const deadlineAt = providerDeadlineAt(opts, 10000);
  const generic = parseCandlestreamId(rawId, type);
  if (!generic || generic.slug) return [];
  const { tmdbId, imdbId } = await tmdbAndImdb(generic, opts);
  if (!tmdbId || leftMs(deadlineAt) <= 0) return [];
  const isTv = generic.kind === 'series';
  const season = generic.season ?? 1;
  const episode = generic.episode ?? 1;
  const params = new URLSearchParams({
    type: isTv ? 'tv' : 'movie',
    id: tmdbId,
  });
  if (isTv) { params.set('season', String(season)); params.set('episode', String(episode)); }
  if (imdbId) params.set('imdbId', imdbId);
  const page = isTv
    ? `${CANDLESTREAM_BASE}/watch/tv/${tmdbId}/${season}/${episode}`
    : `${CANDLESTREAM_BASE}/watch/movie/${tmdbId}`;
  const headers = {
    'User-Agent': UA,
    Accept: 'application/json,*/*',
    Referer: page,
    'x-candlestream-client': 'web',
  };
  const data = await fetchJson(`${CANDLESTREAM_BASE}/api/hdhub-streams?${params}`, {
    headers, timeoutMs: cappedTimeoutMs(opts.candlestreamTimeoutMs || 8000, deadlineAt), fetchImpl: opts.fetchImpl, trace: opts.trace,
  }).catch(() => null);
  return parseHdhubStreams(data).map((item) => {
    const stream = streamOf({
      site: 'candlestream', url: item.url, format: item.format, quality: item.quality, provider: 'HDHub',
      kind: generic.kind, season: generic.season, episode: generic.episode,
      language: item.language, subtitles: item.subtitles,
    });
    stream.name = streamDisplayName(['CandleStream', 'HDHub', item.format, item.quality]);
    return stream;
  });
}
