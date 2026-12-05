// Normalización de IDs de Stremio y despacho únicamente a las fuentes activas:
// gnulahd.nu y videoapp.zip. No consulta catálogos ni metadatos externos.
import { resolveGnulahd } from './gnulahd.js';
import { resolveVideoApp } from './videoapp.js';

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

function parseVideoAppPath(url, type) {
  const match = url.pathname.match(/^\/e\/(movie|tv|anime)\/(\d+)(?:\/(\d+)\/(\d+))?\/?$/i);
  if (!match) return { site: 'videoapp', url: url.href, kind: type };
  const routeKind = match[1].toLowerCase();
  const series = routeKind !== 'movie';
  return {
    site: 'videoapp', url: url.href, kind: series ? 'series' : 'movie', routeKind,
    tmdbId: match[2], ...(series ? { season: Number(match[3]), episode: Number(match[4]) } : {}),
  };
}

function parseVideoAppId(value) {
  const parts = String(value).split(':');
  if (parts.length === 2 && /^\d+$/.test(parts[1])) {
    return { site: 'videoapp', kind: 'movie', tmdbId: parts[1] };
  }
  if (parts.length === 5 && /^(movie|tv|anime)$/i.test(parts[1]) && /^\d+$/.test(parts[2])
    && /^\d+$/.test(parts[3]) && /^\d+$/.test(parts[4])) {
    const routeKind = parts[1].toLowerCase();
    const series = routeKind !== 'movie';
    return {
      site: 'videoapp', kind: series ? 'series' : 'movie', routeKind, tmdbId: parts[2],
      ...(series ? { season: Number(parts[3]), episode: Number(parts[4]) } : {}),
    };
  }
  return { site: 'videoapp', kind: 'movie', tmdbId: '' };
}

export function parseTarget(type, rawId) {
  const id = decodeId(rawId);
  if (/^https?:\/\//i.test(id)) {
    let url;
    try { url = new URL(id); } catch { return { site: 'unsupported', kind: type }; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'videoapp.zip' || host.endsWith('.videoapp.zip')) return parseVideoAppPath(url, type);
    if (host === 'gnulahd.nu' || host.endsWith('.gnulahd.nu') || host === 'gnula.nu' || host.endsWith('.gnula.nu')) {
      return { site: 'gnulahd', url: id, ...(parseGnulahdPath(url) || { kind: type }) };
    }
    return { site: 'unsupported', kind: type };
  }
  if (id.startsWith('videoapp:')) return parseVideoAppId(id);
  if (id.startsWith('gnulahd:')) {
    const value = id.slice('gnulahd:'.length);
    const match = value.match(/^(.+)-(\d+)x(\d+)$/i);
    return match
      ? { site: 'gnulahd', kind: 'series', slug: match[1], season: Number(match[2]), episode: Number(match[3]) }
      : { site: 'gnulahd', kind: 'movie', slug: value };
  }
  // IDs externos no se convierten en búsquedas por título.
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
  if (target.site === 'videoapp') return dedupe(await resolveVideoApp(target, opts));
  if (target.site === 'gnulahd') return dedupe(await resolveGnulahd(target, opts));
  return [];
}
