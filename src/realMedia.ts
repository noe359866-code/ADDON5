import type { Lang } from './types';

/**
 * Conexión con un diccionario real: la API REST de Wikipedia
 * (https://{lang}.wikipedia.org/api/rest_v1/page/summary/{titulo}).
 *
 * Es libre, multilingüe (es/eu/en), no requiere clave y envía cabeceras
 * CORS permisivas, así que el navegador puede consultarla directamente.
 * De una sola llamada obtenemos:
 *   - `thumbnail.source`: foto real con licencia libre (Wikimedia Commons).
 *   - `extract`: definición/descripción real del término.
 *
 * La app sigue funcionando sin conexión: si no hay red o la búsqueda falla,
 * se devuelve `null` y la interfaz vuelve automáticamente al emoji. Lo ya
 * consultado se guarda en memoria y en localStorage, de modo que tras la
 * primera visita las fotos reales también aparecen sin conexión.
 */

export interface RealMedia {
  /** URL estable de la miniatura en Wikimedia Commons (licencia libre). */
  image: string;
  /** Definición o descripción real extraída de Wikipedia. */
  definition: string;
  /** Enlace al artículo original para atribución. */
  source: string;
}

/**
 * Categorías concretas para las que merece la pena buscar una foto real.
 * Las abstractas (acciones, emociones, días, meses, colores, números) se
 * quedan con su emoji, que en esos casos resulta más claro y accesible.
 */
const CONCRETE_CATEGORIES: ReadonlySet<string> = new Set([
  'animales',
  'naturaleza',
  'comida',
  'casa',
  'cuerpo',
  'ropa',
  'cole',
]);

export function shouldFetchReal(cat: string): boolean {
  return CONCRETE_CATEGORIES.has(cat);
}

const CACHE_PREFIX = 'hitzbidaia.realmedia.v1:';
const memory = new Map<string, RealMedia | null>();

function subdomain(lang: Lang): string {
  return lang === 'en' ? 'en' : lang === 'eu' ? 'eu' : 'es';
}

function readLocal(key: string): RealMedia | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    return raw ? (JSON.parse(raw) as RealMedia) : null;
  } catch {
    return null;
  }
}

function writeLocal(key: string, media: RealMedia): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(media));
  } catch {
    /* Cuota llena o navegador bloqueado: no es crítico, seguimos en memoria. */
  }
}

/**
 * Obtiene la foto real y la definición de un término en el idioma dado.
 * Devuelve `null` si no hay artículo, si es una página de desambiguación o
 * si no hay red. El resultado se cachea por (idioma, término).
 */
export async function getRealMedia(text: string, lang: Lang, cat?: string): Promise<RealMedia | null> {
  if (cat && !shouldFetchReal(cat)) return null;
  // En entornos sin navegador (SSR/pruebas) no se hacen peticiones de red.
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return null;

  const key = `${subdomain(lang)}:${text.toLowerCase()}`;
  if (memory.has(key)) return memory.get(key) ?? null;

  const cached = readLocal(key);
  if (cached) {
    memory.set(key, cached);
    return cached;
  }

  try {
    const endpoint = `https://${subdomain(lang)}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(text)}`;
    const res = await fetch(endpoint, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      memory.set(key, null);
      return null;
    }
    const data = (await res.json()) as {
      type?: string;
      thumbnail?: { source?: string };
      extract?: string;
      description?: string;
      content_urls?: { desktop?: { page?: string } };
    };
    // Las páginas de desambiguación no aportan una imagen única útil.
    if (data.type === 'disambiguation' || data.type === 'no-extract') {
      memory.set(key, null);
      return null;
    }
    const rawImg = data.thumbnail?.source;
    const image = rawImg ? rawImg.split('?')[0]! : '';
    const definition = (data.extract || data.description || '').trim();
    if (!image && !definition) {
      memory.set(key, null);
      return null;
    }
    const media: RealMedia = {
      image,
      definition,
      source: data.content_urls?.desktop?.page || `https://${subdomain(lang)}.wikipedia.org/`,
    };
    memory.set(key, media);
    writeLocal(key, media);
    return media;
  } catch {
    // Sin conexión, bloqueo de red o respuesta inválida: emoji al rescate.
    memory.set(key, null);
    return null;
  }
}

/** Limpia la caché en memoria (útil para pruebas). */
export function clearRealMediaCache(): void {
  memory.clear();
}
