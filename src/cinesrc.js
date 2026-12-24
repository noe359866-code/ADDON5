// CineSrc (cinesrc.st) — la documentación oficial solo expone un reproductor
// embebido por ID TMDb (iframe), sin endpoint de URLs directas. El stream es
// por tanto un enlace externo que Stremio abre en su navegador; los IDs IMDb
// pasan por Cinemeta para obtener el TMDb.
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const SITE_URL = /^https?:\/\/(?:www\.)?cinesrc\.st\/(?:embed\/)?(movie|tv)\/(\d{1,10})(?:[/?#]|$)/i;

export function cineSrcBase(opts = {}) {
  return String(opts.cineSrcBase || process.env.CINESRC_BASE || 'https://cinesrc.st').replace(/\/+$/, '');
}

/** URL del sitio (…/embed/movie/278) → { tmdbId, kind, season, episode }. */
export function parseCineSrcUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  if (!match) return null;
  const query = String(rawId).includes('?') ? String(rawId).slice(String(rawId).indexOf('?')) : '';
  const params = new URLSearchParams(query);
  // `?s=abc` produciría NaN y una URL externa rota («?s=NaN»): solo enteros.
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

/** Enlace externo del embed de CineSrc para un ID genérico. */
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

  const base = cineSrcBase(opts);
  const url = kind === 'series'
    ? `${base}/embed/tv/${tmdbId}?s=${season ?? 1}&e=${episode ?? 1}`
    : `${base}/embed/movie/${tmdbId}`;
  return [{
    name: 'CineSrc',
    title: kind === 'series'
      ? `Serie · TMDb ${tmdbId} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
      : `Película · TMDb ${tmdbId}`,
    externalUrl: url,
  }];
}
