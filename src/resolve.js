// Normalización de IDs de Stremio y despacho únicamente a las fuentes activas.
import { resolveGnulahd } from './gnulahd.js';
import { parseFourMovieId, parseFourMovieUrl, resolveFourMovie } from './fourmovie.js';
import { isCinemaOsHost, parseCinemaOsId, parseCinemaOsUrl, resolveCinemaOs } from './cinemaos.js';
import { parseProviderId, parseProviderUrl, providerByUrl } from './provider-common.js';
import { resolveSvStream } from './svstream.js';
import { resolveCyneva } from './cyneva.js';
import { parseUniqueStreamId, parseUniqueStreamUrl, resolveUniqueStream } from './uniquestream.js';

// Proveedores retirados o no verificados: nunca se convierten en slugs de GnulaHD.
const DISABLED_SOURCE = /^(?:(?:flystream|streamlyfun|streamly|videoapp|vimeos|ghostflix|youplex):|(?:[a-z0-9-]+\.)*(?:flystream\.net|streamlyfun\.nl|videoapp\.zip|vimeos\.net|ghostflix\.st|youplex\.site)(?:[/?#]|$))/i;

function decodeId(raw) {
  let id = String(raw ?? '');
  for (let i = 0; i < 2; i += 1) {
    if (/%[0-9A-Fa-f]{2}/.test(id)) {
      try { id = decodeURIComponent(id); } catch { break; }
    } else break;
  }
  return id;
}

function parseGnulahdPath(url) {
  const path = url.pathname || '';
  let match = path.match(/^\/ver\/([^/]+)\/?$/i);
  if (match) return { kind: 'movie', slug: match[1] };
  match = path.match(/^\/([^/]+)-(\d+)x(\d+)\/?$/i);
  if (match) {
    return { kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) };
  }
  return null;
}

export function parseTarget(type, rawId) {
  const id = decodeId(rawId);
  if (DISABLED_SOURCE.test(id)) return { site: 'unsupported', kind: type };
  if (/^(?:uniquestream|uniquestreamanime|animeuniquestream):/i.test(id)) return parseUniqueStreamId(id, type) || { site: 'unsupported', kind: type };
  if (/^(?:svstream|cyneva):/i.test(id)) {
    const site = id.split(':')[0].toLowerCase();
    return parseProviderId(site, id, type) || { site: 'unsupported', kind: type };
  }
  if (/^(?:www\.)?(?:svstream\.cc|cyneva\.space|anime\.uniquestream\.net)(?:[/?#]|$)/i.test(id)) {
    try { return parseTarget(type, `https://${id}`); } catch { return { site: 'unsupported', kind: type }; }
  }
  if (/^cinemaos:/i.test(id)) return parseCinemaOsId(id, type) || { site: 'unsupported', kind: type };
  if (/^(?:www\.)?cinemaos\.live(?:[/?#]|$)/i.test(id)) {
    try { return parseCinemaOsUrl(new URL(`https://${id}`), type) || { site: 'unsupported', kind: type }; }
    catch { return { site: 'unsupported', kind: type }; }
  }
  if (/^https?:\/\//i.test(id)) {
    let url;
    try { url = new URL(id); } catch { return { site: 'unsupported', kind: type }; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'anime.uniquestream.net') return parseUniqueStreamUrl(url, type) || { site: 'unsupported', kind: type };
    const provider = providerByUrl(url);
    if (provider === 'ghostflix' || provider === 'youplex') return { site: 'unsupported', kind: type };
    if (provider) return parseProviderUrl(provider, url, type) || { site: 'unsupported', kind: type };
    if (isCinemaOsHost(url.hostname)) return parseCinemaOsUrl(url, type) || { site: 'unsupported', kind: type };
    if (host === '4movie.in') return parseFourMovieUrl(url, type) || { site: 'unsupported', kind: type };
    if (host === 'gnulahd.nu' || host.endsWith('.gnulahd.nu') || host === 'gnula.nu' || host.endsWith('.gnula.nu')) {
      return { site: 'gnulahd', url: id, ...(parseGnulahdPath(url) || { kind: type }) };
    }
    return { site: 'unsupported', kind: type };
  }
  if (id.startsWith('4movie:') || id.startsWith('tmdb:')) return parseFourMovieId(id, type) || { site: 'unsupported', kind: type };
  if (/^tt\d{6,12}(?::\d+:\d+)?$/i.test(id)) return parseFourMovieId(id, type, false) || { site: 'unsupported', kind: type };
  if (id.startsWith('gnulahd:')) {
    const value = id.slice('gnulahd:'.length);
    const match = value.match(/^(.+)-(\d+)x(\d+)$/i);
    return match
      ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
      : { site: 'gnulahd', kind: 'movie', slug: value };
  }
  // Otros IDs externos no se convierten en búsquedas por título.
  if (/^tt\d+$/i.test(id) || /^[a-z][a-z0-9+.-]*:/i.test(id)) {
    return { site: 'unsupported', kind: type };
  }
  const match = id.match(/^(.+)-(\d+)x(\d+)$/i);
  return match
    ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
    : { site: 'gnulahd', kind: type, slug: id };
}

function dedupe(streams) {
  const seen = new Set();
  return (streams || []).filter((stream) => {
    if (!stream?.url || seen.has(stream.url)) return false;
    seen.add(stream.url);
    return true;
  });
}

export async function resolveStreams(type, rawId, opts = {}) {
  const target = parseTarget(type, rawId);
  if (target.site === '4movie') return dedupe(await resolveFourMovie(target, opts));
  if (target.site === 'cinemaos') return dedupe(await resolveCinemaOs(target, opts));
  if (target.site === 'svstream') return dedupe(await resolveSvStream(target, opts));
  if (target.site === 'cyneva') return dedupe(await resolveCyneva(target, opts));
  if (target.site === 'uniquestream') return dedupe(await resolveUniqueStream(target, opts));
  if (target.site === 'gnulahd') return dedupe(await resolveGnulahd(target, opts));
  return [];
}
