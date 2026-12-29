// Descodificadores de la cadena prorcp de VidSrc: la página prorcp trae un
// <script> que expone la función vigente como window["<nombre>"]("<arg>") y
// el payload cifrado en un elemento cuyo id sale de descifrar ese argumento
// con la misma función. Los nombres y claves rotan por despliegue; estas
// diez variantes son las que circulan en los extractores públicos actuales
// (puros, sin eval: cada nombre mapea a su transformación inversa).
//
// Todas trabajan sobre cadenas binarias (latin1), como el atob del navegador.

const K1 = 'pWB9V)[*4I`Jpp?ozyB~dbr9yt!_n4u';
const K2 = 'X9a(O;FMV2-7VO5x;Ao\u0005:dN1NoFs?j,';
const K3 = '3SAY~#%Y(V%>5d/Yg"$G[Lh1rK4a;7ok';
const ROT_MAP = {
  x: 'a', y: 'b', z: 'c', a: 'd', b: 'e', c: 'f', d: 'g', e: 'h', f: 'i', g: 'j',
  h: 'k', i: 'l', j: 'm', k: 'n', l: 'o', m: 'p', n: 'q', o: 'r', p: 's', q: 't',
  r: 'u', s: 'v', t: 'w', u: 'x', v: 'y', w: 'z',
  X: 'A', Y: 'B', Z: 'C', A: 'D', B: 'E', C: 'F', D: 'G', E: 'H', F: 'I', G: 'J',
  H: 'K', I: 'L', J: 'M', K: 'N', L: 'O', M: 'P', N: 'Q', O: 'R', P: 'S', Q: 'T',
  R: 'U', S: 'V', T: 'W', U: 'X', V: 'Y', W: 'Z',
};

const fromB64 = (text) => Buffer.from(String(text), 'base64').toString('latin1');
const reversed = (text) => String(text).split('').reverse().join('');
const hexBytes = (text) => (String(text).match(/.{1,2}/g) || [])
  .map((pair) => String.fromCharCode(parseInt(pair, 16)));
const xorWith = (text, key) => {
  let out = '';
  for (let i = 0; i < text.length; i += 1) out += String.fromCharCode(text.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  return out;
};
const shiftChars = (text, delta) => {
  let out = '';
  for (let i = 0; i < text.length; i += 1) out += String.fromCharCode(text.charCodeAt(i) + delta);
  return out;
};
const everySecond = (text) => {
  let out = '';
  for (let i = 0; i < text.length; i += 2) out += text[i];
  return out;
};

function shiftedB64Decode(text, shift) {
  const plain = fromB64(reversed(text).replace(/-/g, '+').replace(/_/g, '/'));
  return shiftChars(plain, -shift);
}

export const VID_SRC_DECRYPTORS = {
  Iry9MQXnLs(text) {
    return fromB64(shiftChars(xorWith(hexBytes(text).join(''), K1), -3));
  },
  IGLImMhWrI(text) {
    const swapped = reversed(text).replace(/[a-zA-Z]/g, (c) => (
      String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13))
    ));
    return fromB64(reversed(swapped));
  },
  GTAxQyTyBx(text) {
    return fromB64(everySecond(reversed(text)));
  },
  C66jPHx8qu(text) {
    return xorWith(hexBytes(reversed(text)).join(''), K2);
  },
  MyL1IRSfHe(text) {
    const shifted = shiftChars(reversed(text), -1);
    let out = '';
    for (let i = 0; i < shifted.length; i += 2) out += String.fromCharCode(parseInt(shifted.slice(i, i + 2), 16));
    return out;
  },
  detdj7JHiK(text) {
    const decoded = fromB64(String(text).slice(10, -16));
    const key = K3.repeat(Math.ceil(decoded.length / K3.length)).slice(0, decoded.length);
    return xorWith(decoded, key);
  },
  nZlUnj2VSo(text) {
    return String(text).replace(/[xyzabcdefghijklmnopqrstuvwXYZABCDEFGHIJKLMNOPQRSTUVW]/g, (c) => ROT_MAP[c] || c);
  },
  laM1dAi3vO(text) {
    return shiftedB64Decode(text, 5);
  },
  GuxKGDsA2T(text) {
    return shiftedB64Decode(text, 7);
  },
  LXVUMCoAHJ(text) {
    return shiftedB64Decode(text, 3);
  },
};

/** Descifra `param` con la variante `name`; null si el nombre no existe o falla. */
export function decryptVidSrc(name, param) {
  const fn = VID_SRC_DECRYPTORS[String(name || '')];
  if (!fn || typeof param !== 'string') return null;
  try {
    const out = fn(param);
    return typeof out === 'string' && out ? out : null;
  } catch {
    return null;
  }
}
