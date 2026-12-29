// Hackstore (hackstore.mx) — WordPress con la misma API JSON /wp-api/v1 que
// LaMovie y CineCalidad. Verificado: /wp-api/v1/search?postType=any&q=… devuelve
// posts {_id,title,slug,type:'movies'|'tvshows',release_date}, y
// /player?postId=…&demo=0 devuelve data.embeds {url,lang,quality} con idioma
// «latino - inglés» (dual) y servidores vimeos/videoapp/voe. Se reutiliza el
// motor de lamovie.js (score título+año, episodios por /single/episodes/list,
// extracción de embeds a directo vía hostextract) cambiando solo prefijo, marca
// y origen. Los embeds sin idioma latino/castellano se descartan en el motor.
import { resolveWpApiProvider } from './lamovie.js';

export function hackstoreApiBase(opts = {}) {
  return String(opts.hackstoreBase || process.env.HACKSTORE_BASE || 'https://hackstore.mx/wp-api/v1').replace(/\/+$/, '');
}

export async function resolveHackstore(type, rawId, opts = {}) {
  return resolveWpApiProvider(type, rawId, opts, {
    prefix: 'hackstore',
    brand: 'Hackstore',
    api: hackstoreApiBase(opts),
    timeoutOpt: 'hackstoreTimeoutMs',
    allowVimeosGuard: true,
  });
}
