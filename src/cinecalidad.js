// CineCalidad (cinecalidad.org) — misma API JSON /wp-api/v1 que LaMovie
// (blueprint: Master-HLS pr18 spanish-catalogs.js → resolveWpApiStreams de
// cuevana3.js, que ya contemplaba el origen .org oficial). Se reutiliza el
// motor de lamovie.js (score título+año con umbral, episodios por
// /single/episodes/list, embeds Latino/Castellano a directo vía hostextract)
// solo cambiando prefijo, marca y origen. El respaldo HTML DooPlay
// (cinecalidad.am) se deja fuera: la API cubre el mismo catálogo.
import { resolveWpApiProvider } from './lamovie.js';

export function cinecalidadApiBase(opts = {}) {
  return String(opts.cinecalidadBase || process.env.CINECALIDAD_BASE || 'https://cinecalidad.org/wp-api/v1').replace(/\/+$/, '');
}

export async function resolveCineCalidad(type, rawId, opts = {}) {
  return resolveWpApiProvider(type, rawId, opts, {
    prefix: 'cinecalidad',
    brand: 'CineCalidad',
    api: cinecalidadApiBase(opts),
    timeoutOpt: 'cinecalidadTimeoutMs',
    allowVimeosGuard: true,
  });
}
