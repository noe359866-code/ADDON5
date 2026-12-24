// Vidora — iframe de reproducción en el sitio. El player es JavaScript puro:
// no expone URLs directas rastreables desde el HTML, así que el stream es un
// enlace externo que Stremio abre en su reproductor web con los params del
// iframe (documentados en vidora.ac/#docs).
import { cinemetaMeta } from './tmdbmap.js';
import { parseGenericId } from './genericids.js';

const SITE_URL = /^https?:\/\/(?:www\.)?vidora\.ac\/(movie|tv)\/(\d{1,10})(?:\/(\d+)\/(\d+))?/i;

export function vidoraBase(opts = {}) {
  return String(opts.vidoraBase || process.env.VIDORA_BASE || 'https://vidora.ac').replace(/\/+$/, '');
}

/** URL del sitio → { tmdbId, kind, season, episode }. */
export function parseVidoraUrl(rawId) {
  const match = String(rawId ?? '').trim().match(SITE_URL);
  if (!match) return null;
  return {
    tmdbId: match[2],
    kind: match[1].toLowerCase() === 'tv' ? 'series' : 'movie',
    season: match[3] ? Number(match[3]) : undefined,
    episode: match[4] ? Number(match[4]) : undefined,
  };
}

/** Enlace externo de Vidora para un ID genérico (IMDb vía Cinemeta o TMDb). */
export async function resolveVidora(type, rawId, opts = {}) {
  const parsed = parseVidoraUrl(rawId);
  let tmdbId = parsed ? parsed.tmdbId : '';
  let kind = parsed ? parsed.kind : (type === 'series' ? 'series' : 'movie');
  let season = parsed ? parsed.season : undefined;
  let episode = parsed ? parsed.episode : undefined;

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

  const base = vidoraBase(opts);
  const url = kind === 'series'
    ? `${base}/tv/${tmdbId}/${season ?? 1}/${episode ?? 1}`
    : `${base}/movie/${tmdbId}`;
  return [{
    name: 'Vidora',
    title: kind === 'series'
      ? `Serie · TMDb ${tmdbId} · S${String(season ?? 1).padStart(2, '0')}E${String(episode ?? 1).padStart(2, '0')}`
      : `Película · TMDb ${tmdbId}`,
    externalUrl: url,
  }];
}
