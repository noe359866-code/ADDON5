// Descifrado «vidy» de 1Flow — puerto fiel de
// Zenda-Cross/vega-providers providers/1flex/vidy.ts.
//
// Misma familia MVM1 que Movy pero con otro generador de keystream: la
// semilla larga (impar) usa un KSA tipo RC4 mezclado con K_TABLE y la corta
// (par) una tabla de61 con FNV; el resultado se XOR con el payload
// base64url de "mvm1" || JSON. XOR simétrico: `vidyKey` también sirve para
// cifrar fixtures en las pruebas.

const K_TABLE = [
  1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993,
  2453635748, 2870763221, 3624381080, 310598401, 607225278, 1426881987,
  1925078388, 2162078206, 2614888103, 3248222580,
];
const MAGIC_PREFIX = [109, 118, 109, 49]; // "mvm1"

const isEvenTri = (e) => (e * (e + 1) & 1) === 0;
const isOddTri = (e) => (e * (e + 1) & 1) === 1;

function mix32(e) {
  e >>>= 0;
  e ^= e >>> 16;
  e = Math.imul(e, 2246822507) >>> 0;
  e ^= e >>> 13;
  e = Math.imul(e, 3266489909) >>> 0;
  return (e ^= e >>> 16) >>> 0;
}

function rotl32(e, t) {
  e >>>= 0;
  t &= 31;
  return t === 0 ? e >>> 0 : ((e << t) | (e >>> (32 - t))) >>> 0;
}

const B64 = (function () {
  const t = new Int8Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i += 1) t[chars.charCodeAt(i)] = i;
  t[45] = 62; // '-'
  t[95] = 63; // '_'
  return t;
})();

function base64UrlToBytes(payload) {
  const out = new Uint8Array(Math.floor((payload.length * 3) / 4));
  let o = 0;
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < payload.length; i += 1) {
    const c = payload.charCodeAt(i);
    const v = c < 128 ? B64[c] : -1;
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 255;
      buf &= (1 << bits) - 1;
    }
  }
  return out.subarray(0, o);
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(binary));
}

// Estado del generador (S, acc) a partir de seed + mediaId.
function initKeyState(seed, mediaId) {
  let S;
  let acc;
  if (isOddTri(seed.length)) {
    S = Array(256);
    for (let i = 0; i < 256; i += 1) S[i] = i;
    let a = 0;
    for (let i = 0; i < 256; i += 1) {
      a = (a + S[i] + seed.charCodeAt(i % seed.length)) & 255;
      const tmp = S[i];
      S[i] = S[a];
      S[a] = tmp;
    }
    let h = 1732584193;
    for (let i = 0; i < seed.length; i += 1) {
      h = rotl32((h ^ Math.imul(seed.charCodeAt(i), K_TABLE[i & 15])) >>> 0, 5);
    }
    acc = mix32(h);
  } else {
    S = Array(61);
    let h = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
    }
    let x = mix32(mix32(h) ^ mix32((mediaId >>> 0) ^ 2654435769)) >>> 0;
    for (let i = 0; i < 8; i += 1) {
      if (isEvenTri(i)) {
        const k = x % 61;
        x = rotl32((x + 2654435769) >>> 0, 7 + (i & 7));
        S[k] = (x ^ mix32(x)) >>> 0;
        x = mix32((x + k) >>> 0);
      } else {
        S[i] = K_TABLE[i & 15];
      }
    }
    acc = mix32(2779096485 ^ x) >>> 0;
  }
  return { S, acc };
}

/** Keystream de `len` bytes (simétrico: sirve para cifrar en pruebas). */
export function vidyKey(seed, mediaId, len) {
  const { S, acc: startAcc } = initKeyState(String(seed), Number(mediaId));
  let acc = startAcc;
  const key = new Uint8Array(len);
  for (let i = 0, n = 0; i < len;) {
    const d = acc % 61;
    const r =0 - Number(d in S);
    const iv = S[d] >>> 0;
    const rhs = (iv ^ (Math.imul(2654435769, n + 1) >>> 0)) >>> 0;
    const w = ((acc ^ rhs) >>> 0) | ((acc & rhs & r) >>> 0);
    acc = mix32(
      (((rotl32((w + acc) >>> 0, d & 31) ^
        rotl32(acc, Math.imul(d, 7) & 31)) >>>
        0) + 2654435769) >>> 0
    );
    S[d] = acc >>> 0;
    n++;
    key[i++] = acc & 255;
    if (i < len) key[i++] = (acc >>> 8) & 255;
    if (i < len) key[i++] = (acc >>> 16) & 255;
    if (i < len) key[i++] = (acc >>> 24) & 255;
  }
  return key;
}

/** Descifra el payload de api.wecollege.net/{city}/sources a JSON. */
export function decryptVidyPayload(payload, seed, mediaId) {
  const buf = base64UrlToBytes(String(payload || ''));
  const key = vidyKey(seed, mediaId, buf.length);
  for (let i = 0; i < buf.length; i += 1) buf[i] ^= key[i];
  for (let i = 0; i < MAGIC_PREFIX.length; i += 1) {
    if (buf[i] !== MAGIC_PREFIX[i]) throw new Error('Vidy decrypt failed: bad seed');
  }
  return JSON.parse(decodeUtf8(buf.subarray(MAGIC_PREFIX.length)));
}
