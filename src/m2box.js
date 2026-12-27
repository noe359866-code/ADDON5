// M2Box (m2box.org): adaptador independiente del motor MovieBox/H5.
// La interfaz publica tanto /detail/{slug-id} como /movies/{slug-id}; el
// Referer de reproducción se construye con la ruta /movies de este sitio.
import {
  createMovieBoxSiteAdapter,
  resetMovieBoxAuth,
} from './moviebox.js';

export const M2BOX_DEFAULT_BASE = 'https://m2box.org';
export const M2BOX_DEFAULT_API = 'https://h5-api.aoneroom.com';

export function m2BoxBase(opts = {}) {
  return String(opts.m2BoxBase || process.env.M2BOX_BASE || M2BOX_DEFAULT_BASE).replace(/\/+$/, '');
}

export function m2BoxApiBase(opts = {}) {
  return String(
    opts.m2BoxApiBase || opts.m2BoxApi || process.env.M2BOX_API || M2BOX_DEFAULT_API,
  ).replace(/\/+$/, '');
}

export function m2BoxEnabled(opts = {}) {
  if (opts.m2BoxEnabled === false) return false;
  return process.env.M2BOX_DISABLED !== '1';
}

const config = {
  id: 'm2box',
  label: 'M2Box',
  prefix: 'm2box',
  host: 'm2box.org',
  urlPath: /^\/(?:detail|movies|play)\/([^/?#]+)\/?$/i,
  api: (opts) => m2BoxApiBase(opts),
  site: (opts) => m2BoxBase(opts),
  enabled: (opts) => m2BoxEnabled(opts),
  playReferer: ({ site, detailPath }) => `${site}/movies/${detailPath}`,
  cdnReferer: ({ site }) => `${site}/`,
  downloadBase: ({ site }) => site,
  bingeGroup: 'm2box',
};

const adapter = createMovieBoxSiteAdapter(config);

export function parseM2BoxTarget(rawId, type) {
  return adapter.parseTarget(rawId, type);
}

export function resolveM2Box(type, rawId, opts = {}) {
  return adapter.resolve(type, rawId, opts);
}

export function resetM2BoxAuth() {
  resetMovieBoxAuth('m2box');
}
