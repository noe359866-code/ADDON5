// Extractores de los hosters que usa gnulahd (Vidara, Savefiles, Voe, Vidsonic,
// Vixeo, Filemoon) más un genérico basado en fuentes JWPlayer/Playerjs.
import { createHash } from 'node:crypto';
import { fetchText, postForm, postJson, resolveUrl, originOf } from './http.js';
import { unpackPacker } from './packer.js';

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function fileCode(url) {
  const path = String(url).split('?')[0];
  const m = path.match(/\/(?:e|d|embed|file)\/([A-Za-z0-9_-]+)/i)
    || path.match(/\/embed-([A-Za-z0-9_-]+)/i);
  if (m) return m[1];
  const last = path.trimEnd('/').split('/').pop();
  return last && /^[\w-]+$/.test(last) ? last : '';
}

// --- Vidara ------------------------------------------------------------------
// POST {base}/api/stream {"filecode":"<código>","device":"web"} → streaming_url
async function resolveVidara(url, referer, opts) {
  const origin = originOf(url);
  const code = fileCode(url);
  if (!origin || !code) return null;
  const data = await postJson(`${origin}/api/stream`, { filecode: code, device: 'web' }, {
    ...opts,
    referer: `${origin}/`,
    headers: { Origin: origin, Accept: 'application/json, */*' },
  });
  if (!data || typeof data.streaming_url !== 'string' || !data.streaming_url) return null;
  return { url: data.streaming_url, referer: `${origin}/` };
}

// --- Savefiles ---------------------------------------------------------------
// POST {base}/dl (form) → HTML con sources: [{file: "…"}]
async function resolveSavefiles(url, referer, opts) {
  const origin = originOf(url);
  const code = fileCode(url);
  if (!origin || !code) return null;
  const body = `op=embed&file_code=${encodeURIComponent(code)}&auto=1`
    + `&referer=${encodeURIComponent(referer || origin + '/')}`;
  const res = await postForm(`${origin}/dl`, body, {
    ...opts,
    referer: `${origin}/e/${code}`,
    headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (!res) return null;
  return extractSources(res.text, url, `${origin}/`);
}

// --- Vidsonic ----------------------------------------------------------------
// const _0x1 = '<hex>';  → pares hex → caracteres → invertir → URL
async function resolveVidsonic(url, referer, opts) {
  const res = await fetchText(url, { ...opts, referer: referer || originOf(url) + '/' });
  if (!res) return null;
  const m = res.text.match(/const\s+_0x1\s*=\s*['"]([^'"]+)['"]\s*;/);
  if (!m) return null;
  const hex = m[1].replace(/\|/g, '').trim();
  if (hex.length < 16 || hex.length % 2 !== 0) return null;
  let decoded = '';
  for (let i = 0; i < hex.length; i += 2) {
    decoded += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  decoded = decoded.split('').reverse().join('');
  if (!/^https?:\/\//i.test(decoded)) return null;
  return { url: decoded, referer: originOf(url) + '/' };
}

// --- Vixeo -------------------------------------------------------------------
// <div id="streamsonic-player-root" data-config="<base64>"> → JSON.source
async function resolveVixeo(url, referer, opts) {
  const res = await fetchText(url, { ...opts, referer: referer || originOf(url) + '/' });
  if (!res) return null;
  const m = res.text.match(/data-config\s*=\s*"([^"]+)"/i);
  if (m) {
    try {
      const raw = Buffer.from(m[1].trim(), 'base64').toString('utf8');
      const node = JSON.parse(raw);
      if (node && typeof node.source === 'string' && /^https?:\/\//i.test(node.source)) {
        return { url: node.source, referer: originOf(url) + '/' };
      }
    } catch {
      /* prueba Vidsonic */
    }
  }
  return resolveVidsonic(url, referer, opts);
}

// --- VOE ---------------------------------------------------------------------
// Redirecciones + portal Altcha (SHA-256 de salt+n) + payload F7.
function rot13(input) {
  return String(input).replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

function base64Flexible(input) {
  const clean = String(input).trim().replace(/[\r\n]/g, '');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function decryptF7(encoded) {
  try {
    let s = rot13(encoded);
    for (const token of ['@$', '^^', '~@', '%?', '*~', '!!', '#&']) {
      s = s.split(token).join('_');
    }
    s = s.split('_').join('');
    const b1 = base64Flexible(s).toString('utf8');
    let shifted = '';
    for (let i = 0; i < b1.length; i += 1) {
      shifted += String.fromCharCode(b1.charCodeAt(i) - 3);
    }
    const reversed = shifted.split('').reverse().join('');
    return JSON.parse(base64Flexible(reversed).toString('utf8'));
  } catch {
    return null;
  }
}

async function solveAltcha(challengeUrl, referer, opts) {
  const ch = await fetchText(challengeUrl, { ...opts, referer });
  if (!ch) return null;
  let node;
  try {
    node = JSON.parse(ch.text);
  } catch {
    return null;
  }
  const algorithm = String(node.algorithm || 'SHA-256');
  const challenge = String(node.challenge || '');
  const salt = String(node.salt || '');
  const maxNumber = Math.min(parseInt(node.maxnumber || '100000', 10) || 100000, 2000000);
  const signature = String(node.signature || '');
  if (!challenge || !salt || !signature || algorithm.toUpperCase() !== 'SHA-256') return null;
  let found = -1;
  for (let n = 0; n <= maxNumber; n += 1) {
    if (createHash('sha256').update(salt + n, 'utf8').digest('hex') === challenge) {
      found = n;
      break;
    }
  }
  if (found < 0) return null;
  const payload = Buffer.from(JSON.stringify({
    algorithm, challenge, number: found, salt, signature,
  }), 'utf8').toString('base64');
  return payload;
}

async function resolveVoe(url, referer, opts) {
  let current = url;
  let html = '';
  let base = originOf(url);
  for (let i = 0; i < 4; i += 1) {
    const res = await fetchText(current, { ...opts, referer: referer || `${base}/` });
    if (!res) break;
    current = res.url || current;
    base = originOf(current);
    html = res.text;

    const altchaUrl = (html.match(/<altcha-widget[^>]+challengeurl=["']([^"']+)["']/i) || [])[1];
    if (altchaUrl) {
      const challengeUrl = resolveUrl(base, altchaUrl);
      const payload = await solveAltcha(challengeUrl, current, opts);
      if (payload) {
        const post = await postForm(current, `altcha=${encodeURIComponent(payload)}`, {
          ...opts,
          referer: current,
        });
        if (post) {
          current = post.url || current;
          base = originOf(current);
          html = post.text;
        }
      }
    }

    const redirect = (html.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/i) || [])[1]
      || (html.match(/window\.location\.replace\s*\(\s*['"]([^'"]+)['"]\s*\)/i) || [])[1]
      || (html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'\s>]+)["']/i) || [])[1];
    if (redirect && redirect !== current) {
      current = resolveUrl(base, redirect) || redirect;
    } else {
      break;
    }
  }
  if (!html) return null;

  const node = (() => {
    const m = html.match(/<script[^>]+type=["']application\/json["'][^>]*>\s*\[\s*"([^"]+)"\s*\]\s*<\/script>/i);
    return m ? decryptF7(m[1]) : null;
  })();
  if (node && typeof node.source === 'string' && /^https?:\/\//i.test(node.source)) {
    return { url: node.source, referer: `${base}/` };
  }
  if (node && typeof node.direct_access_url === 'string' && /^https?:\/\//i.test(node.direct_access_url)) {
    return { url: node.direct_access_url, referer: `${base}/` };
  }
  const directHls = (html.match(/['"]hls['"]\s*:\s*['"](https?:\/\/[^'"]+)['"]/i) || [])[1];
  if (directHls) return { url: directHls, referer: `${base}/` };
  return null;
}

// --- Fuentes genéricas -------------------------------------------------------
export function extractSources(html, pageUrl, referer) {
  const unpacked = unpackPacker(html) || html;
  const patterns = [
    /sources\s*:\s*\[\s*\{[^}]*?file\s*:\s*["']([^"']+)["']/i,
    /sources\s*:\s*\[\s*["']([^"']+)["']/i,
    /file\s*:\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
    /https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i,
    /https?:\/\/[^"'\s<>]+\.mp4[^"'\s<>]*/i,
  ];
  for (const re of patterns) {
    const m = unpacked.match(re) || html.match(re);
    if (m) {
      const url = resolveUrl(pageUrl, m[1] || m[0]);
      if (!/videojs|skins|\.css|advert/i.test(url)) return { url, referer: referer || pageUrl };
    }
  }
  return null;
}

// --- Filemoon ----------------------------------------------------------------
async function resolveFilemoon(url, referer, opts) {
  const res = await fetchText(url, { ...opts, referer: referer || originOf(url) + '/' });
  if (!res) return null;
  const iframe = (res.text.match(/<iframe\b[^>]*src=["']([^"']+)["']/i) || [])[1];
  let html = res.text;
  if (iframe) {
    const iframeRes = await fetchText(resolveUrl(url, iframe), { ...opts, referer: url });
    if (iframeRes) html = iframeRes.text;
  }
  const unpacked = unpackPacker(html) || html;
  const found = extractSources(unpacked, url, `${originOf(url)}/`);
  return found;
}

// --- Despacho ----------------------------------------------------------------
export async function resolveGnulaServer(srcUrl, serverTitle, refererPage, opts = {}) {
  try {
    const host = hostOf(srcUrl);
    const title = String(serverTitle || '').toLowerCase();
    let result = null;
    if (host.startsWith('savefiles.')) result = await resolveSavefiles(srcUrl, refererPage, opts);
    else if (/^vidara|^vidaarax|^vidavaca|^odysseusa\.|^handfacesnap\.|^namefacesnap\.|^thebesthosterv\.|^vidmatrixa\.|^vidchampions\.|^antarcticadocs\.|^nameitweb\./.test(host) || title.includes('vidara')) {
      result = await resolveVidara(srcUrl, refererPage, opts);
    } else if (host.startsWith('voe.') || host.includes('avoid') || title === 'voe') {
      result = await resolveVoe(srcUrl, refererPage, opts);
    } else if (host.startsWith('vidsonic.')) {
      result = await resolveVidsonic(srcUrl, refererPage, opts);
    } else if (host.startsWith('vixeo.')) {
      result = await resolveVixeo(srcUrl, refererPage, opts);
    } else if (host.startsWith('filemoon.')) {
      result = await resolveFilemoon(srcUrl, refererPage, opts);
    } else if (host.startsWith('byse') || host === 'n1mwq.org') {
      result = null; // Byse requiere ECDSA P-256 + AES-GCM + PoW (no implementado)
    }
    if (!result) {
      const res = await fetchText(srcUrl, { ...opts, referer: refererPage || originOf(srcUrl) + '/' });
      if (res) result = extractSources(res.text, srcUrl, refererPage);
    }
    return result;
  } catch {
    return null;
  }
}
