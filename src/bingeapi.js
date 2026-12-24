// BingeAPI — iframe del sitio bingeapi.st. Acepta IMDb o TMDb tal cual
// (sin resolución previa), tiene17 servidores y un buscador integrado, pero
// el contenido llega por XOR-streaming gestionado por su proxy: no hay endpoint
// de resolución estable que scrapear sin sandbox interactivo. El stream, por
// tanto, es el enlace externo del iframe (documentado en bingeapi.com/docs).
import { parseGenericId } from './genericids.js';

export function bingeAPIBase(opts = {}) {
  return String(opts.bingeAPIBase || process.env.BINGEAPI_BASE || 'https://bingeapi.st').replace(/\/+$/, '');
}

/** Enlace externo del embed de BingeAPI para IMDb o TMDb. */
export function resolveBingeAPI(type, rawId, opts = {}) {
  const generic = parseGenericId(rawId, type);
  if (!generic) return [];
  const id = generic.imdbId || generic.tmdbId || '';
  if (!/^(?:tt\d{6,12}|\d{1,10})$/.test(id)) return [];

  const kind = generic.kind;
  // "Specials (season 0) are not available on bingeapi.st" (documentación).
  if (kind === 'series' && (generic.season ?? 1) === 0) return [];

  const base = bingeAPIBase(opts);
  const url = kind === 'series'
    ? `${base}/embed/tv/${id}/${generic.season ?? 1}/${generic.episode ?? 1}`
    : `${base}/embed/movie/${id}`;
  return [{
    name: 'BingeAPI',
    title: kind === 'series'
      ? `Serie · ${id} · S${String(generic.season ?? 1).padStart(2, '0')}E${String(generic.episode ?? 1).padStart(2, '0')}`
      : `Película · ${id}`,
    externalUrl: url,
  }];
}
