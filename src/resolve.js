// Normalización de ids de Stremio y despacho a los resolutores de cada web.
//
// Formatos aceptados:
//   - URL completa de flixlatam.com / gnulahd.nu / embed69.org
//     (cruda o codificada: https%3A%2F%2F...)
//   - flixlatam:<slug>[:temp[:epi]]  y  gnulahd:<slug>[-<s>x<e>]
//   - tt######## (película) y tt########:temp:epi (episodio)
//   - slug pelado (se prueba en flixlatam y luego en gnulahd)
import { resolveFlixlatam } from './flixlatam.js';
import { resolveGnulahd } from './gnulahd.js';
import { resolveVideoApp } from './videoapp.js';
import { extractFromEmbed } from './hosts.js';
import { parseGnulaPath } from './gnulahd.js';
import { USER_AGENT } from './http.js';

function decodeId(raw) {
  let id = String(raw ?? '');
  for (let i = 0; i < 2; i += 1) {
    if (/%[0-9A-Fa-f]{2}/.test(id)) {
      try {
        id = decodeURIComponent(id);
      } catch {
        break;
      }
    } else {
      break;
    }
  }
  return id;
}

function parseFlixlatamPath(u) {
  const p = u.pathname || '';
  let m;
  if ((m = p.match(/^\/pelicula\/([^/]+)/))) return { kind: 'movie', slug: m[1] };
  if ((m = p.match(/^\/(serie|anime)\/([^/]+)\/temporada\/(\d+)\/capitulo\/(\d+)/))) {
    return { kind: 'series', slug: m[2], season: Number(m[3]), episode: Number(m[4]) };
  }
  if ((m = p.match(/^\/(serie|anime)\/([^/]+)/))) {
    const hash = (u.hash || '').match(/s(\d+)-e(\d+)/);
    if (hash) return { kind: 'series', slug: m[2], season: Number(hash[1]), episode: Number(hash[2]) };
    return { kind: 'series', slug: m[2] };
  }
  return { kind: 'movie' };
}

function parseFlixlatamSlug(value) {
  const parts = String(value).split(':');
  if (parts.length >= 3) {
    const season = parts[parts.length - 2];
    const episode = parts[parts.length - 1];
    if (/^\d+$/.test(season) && /^\d+$/.test(episode)) {
      return { kind: 'series', slug: parts.slice(0, -2).join(':'), season: Number(season), episode: Number(episode) };
    }
  }
  return { kind: 'movie', slug: String(value) };
}

// gnulahd:<slug> o gnulahd:<slug>-<s>x<e>
function parseGnulahdSlug(value) {
  const m = String(value).match(/^(.+)-(\d+)x(\d+)$/i);
  if (m) {
    return { kind: 'series', slug: m[1], season: Number(m[2]), episode: Number(m[3]) };
  }
  return { kind: 'movie', slug: String(value) };
}

function parseVideoAppPath(url, type) {
  const m = url.pathname.match(/^\/e\/(movie|tv|anime)\/(\d+)(?:\/(\d+)\/(\d+))?\/?$/i);
  if (!m) return { site: 'videoapp', url: url.href, kind: type };
  const routeKind = m[1].toLowerCase();
  const series = routeKind !== 'movie';
  return {
    site: 'videoapp', url: url.href, kind: series ? 'series' : 'movie', routeKind,
    tmdbId: m[2], ...(series ? { season: Number(m[3]), episode: Number(m[4]) } : {}),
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
    let u;
    try {
      u = new URL(id);
    } catch {
      return { site: 'embed', url: id, kind: type };
    }
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'videoapp.zip' || host.endsWith('.videoapp.zip')) {
      return parseVideoAppPath(u, type);
    }
    if (host === 'flixlatam.com' || host.endsWith('.flixlatam.com')) {
      return { site: 'flixlatam', url: id, ...parseFlixlatamPath(u) };
    }
    if (host === 'gnulahd.nu' || host.endsWith('.gnulahd.nu') || host === 'gnula.nu' || host.endsWith('.gnula.nu')) {
      return { site: 'gnulahd', url: id, ...(parseGnulaPath(u) || { kind: 'movie' }) };
    }
    if (host === 'embed69.org' || host.endsWith('.embed69.org')) {
      return { site: 'embed69', url: id, kind: type };
    }
    return { site: 'embed', url: id, kind: type };
  }

  if (id.startsWith('videoapp:')) {
    return parseVideoAppId(id);
  }
  if (id.startsWith('flixlatam:')) {
    return { site: 'flixlatam', ...parseFlixlatamSlug(id.slice('flixlatam:'.length)) };
  }
  if (id.startsWith('gnulahd:')) {
    return { site: 'gnulahd', ...parseGnulahdSlug(id.slice('gnulahd:'.length)) };
  }
  if (/^tt\d+$/.test(id)) {
    return { site: 'imdb', imdb: id, kind: 'movie' };
  }
  if (/^tt\d+:\d+:\d+$/.test(id)) {
    const [imdb, season, episode] = id.split(':');
    return { site: 'imdb', imdb, season: Number(season), episode: Number(episode), kind: 'series' };
  }
  return { site: 'slug', slug: id, kind: type };
}

function dedupe(streams) {
  const seen = new Set();
  const out = [];
  for (const s of streams) {
    if (!s || !s.url || seen.has(s.url)) continue;
    seen.add(s.url);
    out.push(s);
  }
  return out;
}

export async function resolveStreams(type, rawId, opts = {}) {
  const target = parseTarget(type, rawId);
  let streams = [];

  if (target.site === 'flixlatam' || target.site === 'embed69') {
    streams = await resolveFlixlatam(target, opts);
  } else if (target.site === 'videoapp') {
    streams = await resolveVideoApp(target, opts);
  } else if (target.site === 'gnulahd') {
    streams = await resolveGnulahd(target, opts);
  } else if (target.site === 'imdb') {
    streams = await resolveFlixlatam(target, opts);
  } else if (target.site === 'embed') {
    const extracted = await extractFromEmbed(target.url, {
      fetchImpl: opts.fetchImpl,
      pageReferer: opts.pageReferer,
    });
    if (extracted && extracted.url) {
      streams = [{
        name: 'FlixLatam · directo',
        title: 'Enlace directo',
        url: extracted.url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: { 'User-Agent': USER_AGENT, Referer: extracted.referer || target.url },
            response: {},
          },
        },
      }];
    }
  } else if (target.site === 'slug') {
    const asMovie = { ...target, kind: target.kind === 'series' ? 'series' : 'movie' };
    streams = await resolveFlixlatam(asMovie, opts);
    if (streams.length === 0) {
      streams = await resolveGnulahd(asMovie, opts);
    }
  }
  return dedupe(streams);
}
