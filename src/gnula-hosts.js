// GnulaHD solo consulta Vidara y acepta medios directos; no abre portales de descarga.
import { postJson, originOf } from './http.js';

const DOWNLOAD_HOST = /(?:^|\.)(?:1fichier\.com|1cloudfile\.com|gofile\.io|multiup\.io|megaup\.net|buzzheavier\.com|transfer\.it|powvideo\.org|filemirage\.com|pixeldrain\.com|vidnest\.io|p2pplay\.pro)$/i;
const DISABLED_HOST = /(?:^|\.)(?:byse[a-z0-9-]*\.[a-z0-9-]+|n1mwq\.org|voe\.[a-z0-9-]+|savefiles\.[a-z0-9-]+|vidsonic\.[a-z0-9-]+|vixeo\.[a-z0-9-]+|filemoon\.[a-z0-9-]+|videoapp\.zip|vimeos\.net)$/i;
const VIDARA_HOST = /^(?:vidara[a-z0-9-]*|vidaarax|vidavaca|odysseusa|handfacesnap|namefacesnap|thebesthosterv|vidmatrixa|vidchampions|antarcticadocs|nameitweb|ogbnequ)\.[a-z0-9-]+$/i;
const MEDIA = /\.(?:m3u8|m3u|mpd|mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)$/i;

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return ''; }
}

function fileCode(url) {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, '');
    const m = path.match(/\/(?:e|d|embed|file)\/([A-Za-z0-9_-]+)/i)
      || path.match(/\/embed-([A-Za-z0-9_-]+)/i);
    if (m) return m[1];
    const last = path.split('/').pop();
    return last && /^[\w-]+$/.test(last) ? last : '';
  } catch { return ''; }
}

function publicUrl(value, base) {
  try {
    const url = new URL(value, base);
    const host = hostOf(url.href);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || DOWNLOAD_HOST.test(host) || DISABLED_HOST.test(host)) return null;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') return null;
    if (/^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || /^\[?(?:::1|fc|fd|fe80)/i.test(host)) return null;
    if (/(?:^|[/_.-])(?:preview|trailer|sample)(?:$|[/_.-])/i.test(url.pathname)) return null;
    return url;
  } catch { return null; }
}

export function directGnulaMedia(value) {
  const url = publicUrl(value);
  if (!url || !MEDIA.test(url.pathname) || /\/(?:embed|e|player|watch)\//i.test(url.pathname)) return null;
  return url.href;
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
  const media = publicUrl(data.streaming_url, origin);
  if (!media || media.pathname === '/' || /\/(?:api|embed|e|player|watch)(?:\/|$)/i.test(media.pathname)
    || /\.(?:html?|php|js|css|json|jpe?g|png|gif|webp|svg|vtt|srt)(?:$|[/?#])/i.test(media.pathname)) return null;
  return { url: media.href, referer: `${origin}/` };
}

// --- Despacho ----------------------------------------------------------------
export async function resolveGnulaServer(srcUrl, _serverTitle, refererPage, opts = {}) {
  const direct = directGnulaMedia(srcUrl);
  if (direct) return { url: direct, referer: refererPage };
  const host = hostOf(srcUrl);
  if (!VIDARA_HOST.test(host)) return null;
  try { return await resolveVidara(srcUrl, refererPage, opts); }
  catch { return null; }
}
