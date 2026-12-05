// Extractores de hosts embebidos: devuelven la URL reproducible (m3u8/mp4)
// a partir de la página del embed, junto con el Referer que exige el CDN.
import { fetchText, postForm, resolveUrl, originOf } from './http.js';
import { unpackPacker } from './packer.js';
import { solveAltcha, decryptVoeConfig, utf8ToBytes, base64FromBytes } from './crypto.js';

const VIDHIDE_HOSTS = [
  'morencius.com', 'vidhide.com', 'vidhidepro.com', 'vidhidehub.com',
  'vidhideart.com', 'vidhidepremium.com', 'thevidhub.com', 'vidonline.site',
  'vidtube.com', 'minochinos.com', 'minochinos.pro', 'vidhide.cc',
];

const VOE_HOSTS = [
  'voe.sx', 'voe.js.org', 'voe.un-block-voe.net', 'voe.block-work.org',
  'jessicachoosemake.com',
];

const NETU_HOSTS = [
  'waaw.to', 'waaw.tv', 'waaw.com', 'netu.to', 'netu.tv', 'netu.com',
  'hqq.to', 'hqq.tv', 'dood.cx', 'dood.to', 'doodstream.com',
];

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function matches(host, list) {
  return list.some((d) => host === d || host.endsWith('.' + d));
}

export function classifyEmbed(url, serverName = '') {
  const host = hostOf(url);
  const server = String(serverName || '').toLowerCase();
  if (server.includes('vidhide') || server.includes('mino') || matches(host, VIDHIDE_HOSTS)) return 'vidhide';
  if (server.includes('voe') || matches(host, VOE_HOSTS) || /(^|\.)voe\./.test(host)) return 'voe';
  if (server.includes('netu') || server.includes('waaw') || matches(host, NETU_HOSTS)) return 'netu';
  return 'generic';
}

// Extrae el HLS de un embed de VidHide/Minochinos (P.A.C.K.E.R. + JWPlayer).
async function resolveVidhide(embedUrl, opts) {
  const res = await fetchText(embedUrl, { ...opts, referer: opts.pageReferer || 'https://flixlatam.com/' });
  if (!res) return null;
  const unpacked = unpackPacker(res.text);
  if (!unpacked) return null;
  // JWPlayer de VidHide/Minochinos: var links = {hls4: 'https://...m3u8', ...}
  const linksMatch = unpacked.match(/var\s+links\s*=\s*\{([\s\S]*?)\}/);
  if (linksMatch) {
    const body = linksMatch[1];
    const pick = (key) => (body.match(new RegExp(key + "\\s*:\\s*['\"]([^'\"]+)['\"]")) || [])[1];
    const hls = pick('hls4') || pick('hls2') || pick('hls3') || pick('hls');
    if (hls) return { url: resolveUrl(embedUrl, hls), referer: originOf(embedUrl) + '/' };
  }
  const any = unpacked.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
  if (any) return { url: any[0], referer: originOf(embedUrl) + '/' };
  return null;
}

// waaw/netu: el m3u8 suele estar en un `src: '...'` del reproductor.
async function resolveNetu(embedUrl, opts) {
  const res = await fetchText(embedUrl, { ...opts, referer: opts.pageReferer || 'https://flixlatam.com/' });
  if (!res) return null;
  const m = res.text.match(/src\s*:\s*['"]([^'"]*\.m3u8[^'"]*)['"]/i)
    || res.text.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
  if (!m) return null;
  return { url: resolveUrl(embedUrl, m[1] || m[0]), referer: originOf(embedUrl) + '/' };
}

// VOE: redirección JS, portal Altcha y blob de configuración ofuscado.
async function resolveVoe(embedUrl, opts) {
  const fetchImpl = opts.fetchImpl;
  const referer = opts.pageReferer || 'https://flixlatam.com/';
  const voeUrl = /^https?:/i.test(embedUrl) ? embedUrl : 'https://voe.sx/' + String(embedUrl).replace(/^\/+/, '');

  let gateUrl = voeUrl;
  let gateHtml = '';
  const first = await fetchText(voeUrl, { ...opts, referer });
  if (first) {
    if (first.text.includes('altcha-widget')) {
      gateHtml = first.text;
    } else {
      const redir = first.text.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/);
      if (redir) gateUrl = redir[1].split('#')[0];
    }
  }
  if (!gateHtml) {
    const gate = await fetchText(gateUrl, { ...opts, referer });
    if (!gate) return null;
    gateHtml = gate.text;
  }
  if (!gateHtml.includes('altcha-widget')) return null;
  const token = (gateHtml.match(/name="_token"\s+value="([^"]+)"/) || [])[1];
  const challengeUrl = (gateHtml.match(/challenge="([^"]+)"/) || [])[1];
  if (!token || !challengeUrl) return null;

  const chalRes = await fetchText(challengeUrl, { ...opts, referer: gateUrl });
  if (!chalRes) return null;
  let chal;
  try {
    chal = JSON.parse(chalRes.text);
  } catch {
    return null;
  }
  const p = chal && chal.parameters;
  if (!p) return null;
  const solution = solveAltcha(p);
  if (!solution) return null;

  const payload = base64FromBytes(utf8ToBytes(JSON.stringify({
    challenge: { parameters: p, signature: chal.signature },
    solution: { counter: solution.counter, derivedKey: solution.derivedKey, time: 0 },
  })));
  const body = '_token=' + encodeURIComponent(token) + '&access=0&altcha=' + encodeURIComponent(payload);
  const post = await postForm(gateUrl, body, {
    ...opts,
    referer: gateUrl,
    headers: { Origin: originOf(gateUrl) },
  });
  if (!post) return null;
  const playerHtml = post.text;
  if (playerHtml.includes('altcha-widget') || playerHtml.includes('Confirm you')) return null;

  const blobMatch = playerHtml.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  if (!blobMatch) return null;
  let blobStr;
  try {
    blobStr = JSON.parse(blobMatch[1])[0];
  } catch {
    return null;
  }
  if (typeof blobStr !== 'string' || blobStr.length < 8) return null;
  const cfg = decryptVoeConfig(blobStr);
  if (!cfg) return null;
  const url = cfg.source || cfg.direct_access_url;
  return url ? { url, referer: originOf(gateUrl) + '/' } : null;
}

// Genérico: fuentes comunes (filemoon, streamwish, mp4upload, ...).
async function resolveGeneric(embedUrl, opts) {
  const res = await fetchText(embedUrl, { ...opts, referer: opts.pageReferer || 'https://flixlatam.com/' });
  if (!res) return null;
  const text = res.text;
  const patterns = [
    /sources\s*:\s*\[\s*\{[^}]*file\s*:\s*['"]([^'"]+)['"]/i,
    /["']file["']\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i,
    /["']src["']\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i,
    /https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i,
    /https?:\/\/[^"'\s<>]+\.mp4[^"'\s<>]*/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      const url = resolveUrl(embedUrl, m[1] || m[0]);
      if (!/videojs|skins|\.css|advert/i.test(url)) {
        return { url, referer: originOf(embedUrl) + '/' };
      }
    }
  }
  return null;
}

// Punto de entrada: decide el extractor según el servidor/host.
export async function extractFromEmbed(embedUrl, { server, pageReferer, ...opts } = {}) {
  try {
    const kind = classifyEmbed(embedUrl, server);
    let result = null;
    if (kind === 'vidhide') result = await resolveVidhide(embedUrl, { ...opts, pageReferer });
    else if (kind === 'voe') result = await resolveVoe(embedUrl, { ...opts, pageReferer });
    else if (kind === 'netu') result = await resolveNetu(embedUrl, { ...opts, pageReferer });
    if (!result) result = await resolveGeneric(embedUrl, { ...opts, pageReferer });
    return result;
  } catch {
    return null;
  }
}
