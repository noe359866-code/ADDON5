// Zoryva (zoryva.me/embed) — API pública de embed por ID TMDb, según su
// propia documentación (/embed):
//   película: /embed/movie/{tmdbId}
//   serie:    /embed/tv/{tmdbId}/{season}/{episode}
// (La ruta /embed/anime/{anilistId}… es otra familia de IDs y no se sirve.)
// El reproductor vive en un iframe de su dominio, sin endpoint de URLs
// directas, así que se entrega como enlace externo con la URL limpia de
// la documentación (sin parámetros). Los IDs IMDb pasan por Cinemeta.
import { cinemetaMeta } from './tmdbmap.js';
import { parsePrefixedId } from './genericids.js';

const SITE_RE = /^https?:\/\/(?:www\.)?zoryva\.me\/embed\/(movie|tv)\/(\d{1,10})(?:\/(\d{1,4})\/(\d{1,4}))?(?:[/?#]|$)/i;

export function zoryvaBase(opts = {}) {
  return String(opts.zoryvaBase || process.env.ZORYVA_BASE || 'https://zoryva.me').replace(/\/+$/, '');
}

/** URL de Zoryva → { tmdbId, kind, season, episode } o null. */
export function parseZoryvaUrl(rawId) {
  const raw = String(rawId ?? '').trim();
  const match = raw.match(SITE_RE);
  if (!match) return null;
  const params = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?')) : '');
  const posInt = (value) => {
    if (value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : posInt(params.get('season')),
    episode: match[4] ? Number(match[4]) : posInt(params.get('episode')),
  };
}

export function zoryvaUrl(base, tmdbId, kind, season, episode) {
  return kind === 'series'
    ? `${base}/embed/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/embed/movie/${tmdbId}`;
}

export async function resolveZoryva(type, rawId, opts = {}) {
  const raw = String(rawId ?? '').trim();
  let tmdbId = '';
  let kind = type === 'series' ? 'series' : 'movie';
  let season;
  let episode;

  const site = parseZoryvaUrl(raw);
  if (site) {
    tmdbId = site.tmdbId;
    kind = site.kind;
    season = site.season;
    episode = site.episode;
  } else {
    const parsed = parsePrefixedId(raw, type, 'zoryva');
    if (!parsed) return [];
    kind = parsed.kind;
    season = parsed.season;
    episode = parsed.episode;
    tmdbId = parsed.tmdbId || '';
    if (!tmdbId && parsed.imdbId) {
      const meta = await cinemetaMeta(kind, parsed.imdbId, opts);
      tmdbId = meta ? meta.tmdbId : '';
    }
  }
  if (!tmdbId) return [];

  const title = kind === 'series'
    ? `Serie · TMDb ${tmdbId} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
    : `Película · TMDb ${tmdbId}`;

  return [{
    name: 'Zoryva',
    title,
    externalUrl: zoryvaUrl(zoryvaBase(opts), tmdbId, kind, season, episode),
  }];
}
