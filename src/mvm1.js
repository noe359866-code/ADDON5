// Descifrado MVM1 de Movy (ECMAScript puro, port fiel del proveedor
// open-source phuanh004/direct-streams-providers src/movy/mvm1-byte-codecs.js).
//
// Payload: texto base64url de "mvm1" || JSON, XOR con un keystream derivado
// de seed + mediaId (PRNG propio). XOR es simétrico: `keystream` también sirve
// para cifrar en las pruebas con fixtures.

const MAGIC = [109, 118, 109, 49]; // "mvm1"

// Sextet lookup for both alphababets ('+/' and url-safe '-_'); -1 marks characters to skip.
const B64_LOOKUP = (function () {
  const t = new Int8Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i += 1) t[chars.charCodeAt(i)] = i;
  t[45] = 62; // '-'
  t[95] = 63; // '_'
  return t;
})();

function mix(e) {
  e = e >>> 0;
  e ^= e >>> 16;
  e = Math.imul(e, 0x85ebca6b) >>> 0;
  e ^= e >>> 13;
  e = Math.imul(e, 0xc2b2ae35) >>> 0;
  return (e ^ (e >>> 16)) >>> 0;
}

function rotl(e, a) {
  e = e >>> 0;
  a &= 31;
  return a === 0 ? e : ((e << a) | (e >>> (32 - a))) >>> 0;
}

function b64decode(str) {
  str = String(str || '');
  const out = new Uint8Array(Math.floor((str.length * 3) / 4));
  let o = 0;
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    const v = c < 128 ? B64_LOOKUP[c] : -1;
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

const UTF8_CHUNK = 8192;

function utf8decode(bytes) {
  const parts = [];
  const units = new Uint16Array(UTF8_CHUNK + 1);
  let k = 0;
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const c = bytes[i++];
    let cp;
    if (c < 0x80) {
      cp = c;
    } else if (c < 0xe0) {
      if (i >= len) cp = 0xfffd;
      else cp = ((c & 31) << 6) | (bytes[i++] & 63);
    } else if (c < 0xf0) {
      if (i + 1 >= len) {
        cp = 0xfffd;
        i = len;
      } else {
        cp = ((c & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
      }
    } else {
      if (i + 2 >= len) {
        cp = 0xfffd;
        i = len;
      } else {
        cp = ((c & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
      }
    }
    if (cp > 0xffff) {
      cp -= 0x10000;
      units[k++] = 0xd800 + (cp >> 10);
      units[k++] = 0xdc00 + (cp & 1023);
    } else {
      units[k++] = cp;
    }
    if (k >= UTF8_CHUNK) {
      parts.push(String.fromCharCode.apply(null, units.subarray(0, k)));
      k = 0;
    }
  }
  if (k) parts.push(String.fromCharCode.apply(null, units.subarray(0, k)));
  return parts.join('');
}

function initState(seed, mediaId) {
  let fnv = 0x811c9dc5;
  for (let t = 0; t < seed.length; t += 1) {
    fnv = Math.imul(fnv ^ seed.charCodeAt(t), 0x1000193) >>> 0;
  }
  const S = new Uint32Array(61);
  const used = new Uint8Array(61);
  let n = mix((mix(fnv) ^ mix(((Number(mediaId) >>> 0) ^ 0x9e3779b9) >>> 0)) >>> 0) >>> 0;
  for (let e = 0; e < 8; e += 1) {
    const a = n % 61;
    n = rotl((n + 0x9e3779b9) >>> 0, 7 + (7 & e));
    S[a] = (n ^ mix(n)) >>> 0;
    used[a] = 1;
    n = mix((n + a) >>> 0);
  }
  return { S, used, acc: mix(0xa5a5a5a5 ^ n) >>> 0 };
}

function xorKeystreamInPlace(data, seed, mediaId, checkMagic) {
  const len = data.length;
  if (checkMagic && len < MAGIC.length) throw new Error('mvm1 magic mismatch');
  const st = initState(seed, mediaId);
  const { S, used } = st;
  let acc = st.acc;
  let counter = 0;
  for (let e = 0; e < len;) {
    const dd = acc % 61;
    const negIn = used[dd] ? -1 : 0;
    const r = S[dd] >>> 0;
    const cc = Math.imul(0x9e3779b9, counter + 1) >>> 0;
    const nn = (r ^ cc) >>> 0;
    let b = (((acc ^ nn) >>> 0) | ((acc & nn & negIn) >>> 0)) >>> 0;
    b = (rotl((b + acc) >>> 0, 31 & dd) ^ rotl(acc, 31 & Math.imul(dd, 7))) >>> 0;
    acc = mix((b + 0x9e3779b9) >>> 0);
    S[dd] = acc >>> 0;
    used[dd] = 1;
    const word = acc >>> 0;
    counter += 1;
    data[e++] ^= 255 & word;
    if (e < len) data[e++] ^= (word >>> 8) & 255;
    if (e < len) data[e++] ^= (word >>> 16) & 255;
    if (e < len) data[e++] ^= (word >>> 24) & 255;
    if (checkMagic && counter === 1) {
      if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1] || data[2] !== MAGIC[2] || data[3] !== MAGIC[3]) {
        throw new Error('mvm1 magic mismatch');
      }
    }
  }
  return data;
}

/** Keystream de `len` bytes (simétrico: sirve para cifrar en pruebas). */
export function keystream(seed, mediaId, len) {
  const out = new Uint8Array(len);
  return xorKeystreamInPlace(out, seed, Number(mediaId), false);
}

/** Descifra el payload de api.wecollege.net/{server}/sources a JSON. */
export function decryptSources(payloadText, seed, mediaId) {
  const data = b64decode(payloadText);
  xorKeystreamInPlace(data, seed, Number(mediaId), true);
  return utf8decode(data.subarray(MAGIC.length));
}
