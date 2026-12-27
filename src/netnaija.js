// Netnaija (netnaija.film): adaptador independiente del motor MovieBox/H5.
// La ficha pública usa /movieDetail/{slug-id} y /detail/{slug-id}; no se
// reutiliza el parser ni el estado de autenticación de MovieBoxOnline.
import {
  createMovieBoxSiteAdapter,
  resetMovieBoxAuth,
} from './moviebox.js';

export const NETNAIJA_DEFAULT_BASE = 'https://netnaija.film';
export const NETNAIJA_DEFAULT_API = 'https://h5-api.aoneroom.com';

export function netnaijaBase(opts = {}) {
  return String(opts.netnaijaBase || process.env.NETNAIJA_BASE || NETNAIJA_DEFAULT_BASE).replace(/\/+$/, '');
}

export function netnaijaApiBase(opts = {}) {
  return String(
    opts.netnaijaApiBase || opts.netnaijaApi || process.env.NETNAIJA_API || NETNAIJA_DEFAULT_API,
  ).replace(/\/+$/, '');
}

export function netnaijaEnabled(opts = {}) {
  if (opts.netnaijaEnabled === false) return false;
  return process.env.NETNAIJA_DISABLED !== '1';
}

const config = {
  id: 'netnaija',
  label: 'Netnaija',
  prefix: 'netnaija',
  host: 'netnaija.film',
  urlPath: /^\/(?:movieDetail|detail)\/([^/?#]+)\/?$/i,
  api: (opts) => netnaijaApiBase(opts),
  site: (opts) => netnaijaBase(opts),
  enabled: (opts) => netnaijaEnabled(opts),
  // El reproductor de Netnaija conserva la ficha como Referer; el CDN recibe
  // el origen del sitio, no el origen de MovieBoxOnline.
  playReferer: ({ site, detailPath }) => `${site}/movieDetail/${detailPath}`,
  cdnReferer: ({ site }) => `${site}/`,
  downloadBase: ({ site }) => site,
  bingeGroup: 'netnaija',
};

const adapter = createMovieBoxSiteAdapter(config);

export function parseNetnaijaTarget(rawId, type) {
  return adapter.parseTarget(rawId, type);
}

export function resolveNetnaija(type, rawId, opts = {}) {
  return adapter.resolve(type, rawId, opts);
}

export function resetNetnaijaAuth() {
  resetMovieBoxAuth('netnaija');
}
