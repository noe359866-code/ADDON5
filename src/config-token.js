// Enlaces personales de Stremio: segmento {config} cifrado.
//
// La URL de instalación de cada usuario lleva un segmento opaco
// `/{token}/manifest.json` (y `/{token}/stream/…`, `/{token}/configure`) en el
// que la configuración viaja cifrada con AES-256-GCM (clave derivada de
// CONFIG_SECRET) y codificada en base64url. Así el enlace no enseña en claro
// qué idiomas ni qué idioma de proveedores eligió cada uno.
//
// Compatibilidad: el propio configurador de Stremio (y los enlaces antiguos)
// siguen produciendo el segmento JSON clásico
// `encodeURIComponent(JSON.stringify(config))`; `openConfigSegment` acepta los
// dos formatos, primero el token cifrado y si no, el JSON de siempre.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { parseUserConfigSegment, userLanguageConfig } from './languages.js';

const AAD = Buffer.from('raptor-config-v1');
const IV_LEN = 12;
const TAG_LEN = 16;
const MAX_SEGMENT = 4096;
// Un token sellado es base64url puro (sin «{», «%», «.»…). El JSON clásico
// siempre lleva «{» o comillas, así que ambos formatos no se confunden.
const SEALED_RE = /^[A-Za-z0-9_-]{32,4096}$/;
// Secreto efímero de proceso: mantiene los tokens estables entre createApp y
// workers del mismo arranque cuando no hay CONFIG_SECRET ni HLS_PROXY_SECRET.
let ephemeralSecret = '';

/** Clave de 32 bytes derivada del secreto (longitud libre, texto o hex). */
function keyOf(secret) {
  return createHash('sha256').update(`raptor-config-v1:${String(secret || '')}`).digest();
}

/**
 * Secreto efectivo para sellar/abrir el segmento {config}: options.configSecret
 * (pruebas) > CONFIG_SECRET > HLS_PROXY_SECRET > efímero del proceso. En
 * producción conviene fijar CONFIG_SECRET: con el efímero, los enlaces
 * personales dejan de abrirse al reiniciar el proceso.
 */
export function configSecretOf(options = {}, env = process.env) {
  const explicit = String(options.configSecret ?? '').trim() || String(env.CONFIG_SECRET ?? '').trim();
  if (explicit) return explicit;
  const shared = String(options.hlsProxySecret ?? '').trim() || String(env.HLS_PROXY_SECRET ?? '').trim()
    || String(env.DEBUG_TOKEN ?? '').trim();
  if (shared) return shared;
  if (!ephemeralSecret) ephemeralSecret = randomBytes(32).toString('hex');
  return ephemeralSecret;
}

/** true si el secreto es el efímero del proceso (los tokens caducan al reiniciar). */
export function configSecretIsEphemeral(options = {}, env = process.env) {
  return !(String(options.configSecret ?? '').trim()
    || String(env.CONFIG_SECRET ?? '').trim()
    || String(options.hlsProxySecret ?? '').trim()
    || String(env.HLS_PROXY_SECRET ?? '').trim()
    || String(env.DEBUG_TOKEN ?? '').trim());
}

/**
 * Configuración del usuario → segmento cifrado (base64url). Solo se sellan
 * las claves conocidas (userLanguageConfig); cualquier otro campo se descarta
 * antes de cifrar.
 *
 * Cifrado sintético (IV = HMAC(clave, texto claro), construcción SIV): la
 * misma configuración produce siempre el mismo token —la URL de instalación y
 * la caché de /stream no cambian entre recargas— y textos distintos no
 * comparten IV con la misma clave (no hay reutilización de nonce).
 */
export function sealConfigToken(config, secret) {
  const normalized = userLanguageConfig(config);
  if (!normalized) throw new Error('config inválida');
  const plain = Buffer.from(JSON.stringify(normalized), 'utf8');
  const key = keyOf(secret);
  const iv = createHmac('sha256', key).update(AAD).update(plain).digest().subarray(0, IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64url');
}

/** Segmento cifrado → configuración normalizada, o null si no abre. */
function openSealedToken(segment, secret) {
  let raw;
  try { raw = Buffer.from(segment, 'base64url'); } catch { return null; }
  if (!raw || raw.length < IV_LEN + TAG_LEN + 2) return null;
  const iv = raw.subarray(0, IV_LEN);
  const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ciphertext = raw.subarray(IV_LEN + TAG_LEN);
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyOf(secret), iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return userLanguageConfig(JSON.parse(plain));
  } catch {
    return null;
  }
}

/** true si el segmento tiene la forma de un token sellado (base64url). */
export function isSealedConfigToken(segment) {
  return SEALED_RE.test(String(segment || ''));
}

/**
 * Segmento {config} de la URL → configuración normalizada o null. Acepta el
 * token cifrado del enlace personal y, como compatibilidad, el JSON clásico
 * (configurador de Stremio y enlaces guardados).
 */
export function openConfigSegment(segment, secret) {
  const raw = String(segment || '');
  if (!raw || raw.length > MAX_SEGMENT) return null;
  if (SEALED_RE.test(raw)) return openSealedToken(raw, secret);
  return parseUserConfigSegment(raw);
}
