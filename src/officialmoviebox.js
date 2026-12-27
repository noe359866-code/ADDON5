// OfficialMovieBox: adaptador independiente del motor MovieBox/H5.
// /moviesDetail/{slug-id} era la ficha indexada y /movies/{slug-id} la ruta
// de reproducción actual; ambas se aceptan sin confundirlas con MovieBox.
import {
  createMovieBoxSiteAdapter,
  resetMovieBoxAuth,
} from './moviebox.js';

export const OFFICIALMOVIEBOX_DEFAULT_BASE = 'https://officialmoviebox.com';
export const OFFICIALMOVIEBOX_DEFAULT_API = 'https://h5-api.aoneroom.com';

export function officialMovieBoxBase(opts = {}) {
  return String(
    opts.officialMovieBoxBase || process.env.OFFICIALMOVIEBOX_BASE || OFFICIALMOVIEBOX_DEFAULT_BASE,
  ).replace(/\/+$/, '');
}

export function officialMovieBoxApiBase(opts = {}) {
  return String(
    opts.officialMovieBoxApiBase || opts.officialMovieBoxApi || process.env.OFFICIALMOVIEBOX_API || OFFICIALMOVIEBOX_DEFAULT_API,
  ).replace(/\/+$/, '');
}

export function officialMovieBoxEnabled(opts = {}) {
  if (opts.officialMovieBoxEnabled === false) return false;
  return process.env.OFFICIALMOVIEBOX_DISABLED !== '1';
}

const config = {
  id: 'officialmoviebox',
  label: 'OfficialMovieBox',
  prefix: 'officialmoviebox',
  host: 'officialmoviebox.com',
  urlPath: /^\/(?:moviesDetail|movies|play)\/([^/?#]+)\/?$/i,
  api: (opts) => officialMovieBoxApiBase(opts),
  site: (opts) => officialMovieBoxBase(opts),
  enabled: (opts) => officialMovieBoxEnabled(opts),
  playReferer: ({ site, detailPath }) => `${site}/movies/${detailPath}`,
  cdnReferer: ({ site }) => `${site}/`,
  downloadBase: ({ site }) => site,
  bingeGroup: 'officialmoviebox',
};

const adapter = createMovieBoxSiteAdapter(config);

export function parseOfficialMovieBoxTarget(rawId, type) {
  return adapter.parseTarget(rawId, type);
}

export function resolveOfficialMovieBox(type, rawId, opts = {}) {
  return adapter.resolve(type, rawId, opts);
}

export function resetOfficialMovieBoxAuth() {
  resetMovieBoxAuth('officialmoviebox');
}
