// Criptografía pura sobre node:crypto: SHA-256, AES-256-CBC y utilidades base64.
// Se usa para descifrar los enlaces del reproductor de flixlatam/embed69.
import crypto from 'node:crypto';

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function sha256Bytes(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest();
}

// Prueba de trabajo clásica de flixlatam: nonce tal que sha256(challenge+nonce)
// empieza con `difficulty` ceros. La clave AES es sha256(challenge+nonce+salt).
export function solvePow(challenge, difficulty, salt, timeoutMs = 10000) {
  const prefix = '0'.repeat(difficulty);
  const start = Date.now();
  let nonce = 0;
  for (;;) {
    if ((nonce & 255) === 0 && Date.now() - start > timeoutMs) return null;
    if (sha256Hex(challenge + nonce).startsWith(prefix)) {
      return sha256Bytes(challenge + nonce + salt);
    }
    nonce += 1;
  }
}

// AES-256-CBC con la clave ya derivada. El payload base64 es IV (16 B) + texto cifrado.
export function aesDecryptCbc(b64, key) {
  try {
    const raw = Buffer.from(String(b64), 'base64');
    if (raw.length < 32) return '';
    const iv = raw.subarray(0, 16);
    const data = raw.subarray(16);
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    decipher.setAutoPadding(true);
    const out = Buffer.concat([decipher.update(data), decipher.final()]);
    return out.toString('utf8');
  } catch {
    return '';
  }
}

// Enlace con tres partes separadas por '.' (formato antiguo): la del medio es
// base64 de un JSON con {"link": "..."}.
export function decodeDottedLink(link) {
  const parts = String(link).split('.');
  if (parts.length !== 3) return null;
  let s = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  try {
    const decoded = Buffer.from(s, 'base64').toString('utf8');
    const m = decoded.match(/"link"\s*:\s*"([^"]+)"/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function isDottedLink(link) {
  const parts = String(link).split('.');
  return parts.length === 3 && parts.every((p) => p.length > 0);
}

export function hexToBytes(hex) {
  const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  const out = [];
  for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}

export function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

export function utf8ToBytes(str) {
  return Array.from(Buffer.from(String(str), 'utf8'));
}

export function bytesToUtf8(bytes) {
  return Buffer.from(bytes).toString('utf8');
}

export function base64FromBytes(bytes) {
  return Buffer.from(bytes).toString('base64');
}

// Altcha v4: PBKDF2-HMAC-SHA256 con password = nonce || uint32-be(counter).
// Devuelve el primer counter cuya clave derivada empieza por keyPrefix.
export function solveAltcha(params, timeoutMs = 5000) {
  const { nonce, salt, cost, keyPrefix } = params || {};
  if (!nonce || !salt || !cost || !keyPrefix) return null;
  const prefix = parseInt(String(keyPrefix), 16);
  if (!Number.isFinite(prefix)) return null;
  const nonceBytes = hexToBytes(nonce);
  const saltBytes = Buffer.from(hexToBytes(salt));
  const password = Buffer.from(nonceBytes);
  const start = Date.now();
  for (let counter = 0; counter < 100000; counter += 1) {
    if ((counter & 63) === 0 && Date.now() - start > timeoutMs) return null;
    const pass = Buffer.concat([password, Buffer.from([
      (counter >>> 24) & 0xff,
      (counter >>> 16) & 0xff,
      (counter >>> 8) & 0xff,
      counter & 0xff,
    ])]);
    const dk = crypto.pbkdf2Sync(pass, saltBytes, cost, 32, 'sha256');
    if (dk[0] === prefix) {
      return { counter, derivedKey: dk.toString('hex') };
    }
  }
  return null;
}

// Descifrado del blob de configuración de VOE: ROT13, sustitución de tokens,
// base64, resta de 3, inversión y base64.
export function decryptVoeConfig(blob) {
  try {
    let s = String(blob);
    s = s.replace(/[a-zA-Z]/g, (c) => {
      const base = c <= 'Z' ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
    });
    for (const token of ['@$', '^^', '~@', '%?', '*~', '!!', '#&']) {
      s = s.split(token).join('_');
    }
    s = s.split('_').join('');
    const b = Buffer.from(s, 'base64').toString('latin1');
    let c = '';
    for (let i = 0; i < b.length; i += 1) {
      c += String.fromCharCode(((b.charCodeAt(i) - 3) & 0xff));
    }
    const r = c.split('').reverse().join('');
    return JSON.parse(Buffer.from(r, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}
