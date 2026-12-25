import { streamDisplayName, publicUrl } from './provider-common.js';
// Resolutor de gnulahd (gnulahd.nu / ww3.gnulahd.nu).
//
// Cadena:
//   1. Ficha de la película (`/ver/<slug>/`) o del episodio (`/<slug>-<s>x<e>/`).
//   2. Credenciales inline `_gnrdPid` / `_gnrdTok` (o `a.gnrd-epc[data-id][data-t]`).
//   3. GET /wp-json/gnrd/v1/player?id=<pid>&t=<tok> → {"p": "<base64>"}.
//   4. Descifrado Base64 (url-safe) + XOR con la clave "gN7d".
//   5. JSON con langs[].servers[].{title,src} y dl[]; solo Vidara o un archivo
//      directo. No se consultan portales de descarga.
import { fetchText, resolveUrl, USER_AGENT } from './http.js';
import { directGnulaMedia, resolveGnulaServer } from './gnula-hosts.js';

const DEFAULT_BASE = 'https://ww3.gnulahd.nu';
const DEFAULT_TIMEOUT = 8000;
const XOR_KEY = Buffer.from('gN7d', 'utf8');

// --- Descifrado del reproductor ---------------------------------------------

export function decodeGnrdPayload(encodedBase64) {
  const cleaned = String(encodedBase64 || '').trim()
    .replace(/\r/g, '').replace(/\n/g, '').replace(/ /g, '');
  if (!cleaned) return null;
  const standard = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  let raw;
  try {
    raw = Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i] ^ XOR_KEY[i & 3];
  }
  return out.toString('utf8');
}

export function extractPlayerCiphertext(apiResponseText) {
  const trimmed = String(apiResponseText || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const node = JSON.parse(trimmed);
      const p = node && typeof node.p === 'string' ? node.p.trim() : '';
      return p || null;
    } catch {
      return null;
    }
  }
  return trimmed.replace(/^"+/, '').replace(/"+$/, '') || null;
}

function normalizeLang(label, flag = '') {
  const norm = String(label || '').toLowerCase();
  const f = String(flag || '');
  if (norm.includes('latino') || norm === 'lat' || f.includes('🇲🇽')) return 'Latino';
  if (norm.includes('castellano') || norm.includes('espana') || norm === 'cast' || f.includes('🇪🇸')) return 'Español';
  if (norm.includes('subtitul') || norm.includes('sub') || f.includes('🇺🇸')) return 'Subtitulado';
  return String(label || '').trim() || 'Latino';
}

export function parsePlayerPayload(decodedJson) {
  let root;
  try {
    root = JSON.parse(decodedJson);
  } catch {
    return { langs: [], downloads: [] };
  }
  const langs = [];
  if (root && Array.isArray(root.langs)) {
    for (const langNode of root.langs) {
      const label = normalizeLang(langNode.label, langNode.flag);
      const servers = [];
      if (Array.isArray(langNode.servers)) {
        for (const srv of langNode.servers) {
          const src = resolveUrl(DEFAULT_BASE, srv && srv.src);
          if (!src || !/^https?:\/\//i.test(src)) continue;
          const title = String((srv && srv.title) || '').trim()
            || String(src).split('/')[2].split('.')[0];
          servers.push({ title, src });
        }
      }
      if (servers.length) langs.push({ label, servers });
    }
  }
  const downloads = [];
  if (root && Array.isArray(root.dl)) {
    for (const d of root.dl) {
      const url = resolveUrl(DEFAULT_BASE, d && d.url);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      downloads.push({
        name: String((d && d.name) || 'Descarga').trim(),
        lang: normalizeLang(d && d.lang),
        url,
      });
    }
  }
  return { langs, downloads };
}

// --- Ficha -------------------------------------------------------------------

export function extractInlineCredentials(html) {
  const text = String(html || '');
  let m = text.match(/_gnrdPid\s*=\s*(\d+)\s*,\s*_gnrdTok\s*=\s*["']([^"']+)["']/);
  if (!m) {
    const pid = (text.match(/_gnrdPid\s*=\s*(\d+)/) || [])[1];
    const tok = (text.match(/_gnrdTok\s*=\s*["']([^"']+)["']/) || [])[1];
    if (pid && tok) m = [null, pid, tok];
  }
  if (!m) return null;
  return { pid: m[1], tok: m[2] };
}

// a.gnrd-epc con data-id / data-t / data-s / data-e (tarjetas de episodio).
export function extractEpisodeCards(html) {
  const out = [];
  const re = /<a\b[^>]*class="[^"]*gnrd-epc[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of String(html || '').matchAll(re)) {
    const tag = m[0];
    const id = (tag.match(/data-id\s*=\s*"([^"]+)"/i) || [])[1];
    const tok = (tag.match(/data-t\s*=\s*"([^"]+)"/i) || [])[1];
    const s = parseInt((tag.match(/data-s\s*=\s*"(\d+)"/i) || [])[1] || '0', 10);
    const e = parseInt((tag.match(/data-e\s*=\s*"(\d+)"/i) || [])[1] || '0', 10);
    const href = (tag.match(/href\s*=\s*"([^"]+)"/i) || [])[1];
    const hm = href ? href.match(/-(\d+)x(\d+)\/?$/i) : null;
    const season = s || (hm ? parseInt(hm[1], 10) : 1);
    const episode = e || (hm ? parseInt(hm[2], 10) : 0);
    if (id && episode > 0) {
      out.push({ id, tok, season, episode, url: href ? resolveUrl(DEFAULT_BASE, href) : '' });
    }
  }
  return out;
}

function credentialsFromPage(html, target) {
  const inline = extractInlineCredentials(html);
  if (inline) return inline;
  const cards = extractEpisodeCards(html);
  if (!cards.length) return null;
  const match = (target.season && target.episode)
    ? cards.find((c) => c.season === target.season && c.episode === target.episode)
    : null;
  const card = match || cards[0];
  return card && card.id ? { pid: card.id, tok: card.tok } : null;
}

// --- Construcción de URL de ficha -------------------------------------------

function buildPageUrl(target, base) {
  if (target.url) return target.url;
  if (!target.slug) return null;
  if (target.kind === 'series' && target.season && target.episode) {
    return `${base}/${target.slug}-${target.season}x${String(target.episode).padStart(2, '0')}/`;
  }
  return `${base}/ver/${target.slug}/`;
}

// --- API del reproductor -----------------------------------------------------

async function fetchPlayerPayload(creds, pageUrl, opts) {
  const token = encodeURIComponent(creds.tok.trim());
  const url = `${(opts.gnulahdBase || DEFAULT_BASE).replace(/\/$/, '')}`
    + `/wp-json/gnrd/v1/player?id=${encodeURIComponent(creds.pid.trim())}&t=${token}`;
  const res = await fetchText(url, {
    ...opts,
    referer: pageUrl || (opts.gnulahdBase || DEFAULT_BASE) + '/',
    headers: { Accept: 'application/json, */*' },
  });
  if (!res) return null;
  const cipher = extractPlayerCiphertext(res.text);
  if (!cipher) return null;
  const decoded = decodeGnrdPayload(cipher);
  if (!decoded) return null;
  return parsePlayerPayload(decoded);
}

// --- Rutas -------------------------------------------------------------------

export function parseGnulaPath(u) {
  const path = u.pathname || '';
  let m = path.match(/^\/ver\/([^/]+)\/?$/i);
  if (m) return { kind: 'movie', slug: m[1] };
  m = path.match(/^\/([^/]+)-(\d+)x(\d+)\/?$/i);
  if (m) {
    return { kind: 'series', slug: m[1], season: parseInt(m[2], 10), episode: parseInt(m[3], 10) };
  }
  return null;
}

// --- Resolución --------------------------------------------------------------

export async function resolveGnulahd(target, opts = {}) {
  const base = opts.gnulahdBase || DEFAULT_BASE;
  const streams = [];
  const trace = opts.trace || null;
  const log = (msg) => { if (trace) trace.push(String(msg)); };

  const budget = Math.min(Math.max(Number(opts.gnulahdTimeoutMs || opts.timeoutMs) || DEFAULT_TIMEOUT, 100), 30000);
  const deadline = Date.now() + budget;
  const remaining = (cap = budget) => Math.max(1, Math.min(cap, deadline - Date.now()));
  const pageUrl = buildPageUrl(target, base);
  log('pageUrl=' + pageUrl);
  if (!pageUrl) return streams;

  const page = await fetchText(pageUrl, { ...opts, timeoutMs: remaining(3000), referer: base + '/' });
  if (!page) {
    log('ficha: sin respuesta');
    return streams;
  }
  log('ficha: ' + page.status + ' bytes=' + page.text.length);

  const creds = credentialsFromPage(page.text, target);
  // Sin pid/token en el trace: ese rastro acaba en /debug y no debe llevar
  // ni siquiera un prefijo de la credencial del reproductor.
  log('creds=' + (creds ? 'ok' : 'null'));
  if (!creds) return streams;

  const payload = await fetchPlayerPayload(creds, pageUrl, { ...opts, timeoutMs: remaining(3000) });
  if (!payload) {
    log('player: sin payload');
    return streams;
  }
  log(`langs=${payload.langs.length} downloads=${payload.downloads.length}`);

  const jobs = [];
  for (const lang of payload.langs) {
    for (const srv of lang.servers) jobs.push({ ...srv, lang: lang.label });
  }
  for (const dl of payload.downloads) {
    if (directGnulaMedia(dl.url)) jobs.push({ title: dl.name, src: dl.url, lang: dl.lang });
  }
  log('servers=' + jobs.length);
  if (Date.now() >= deadline) return streams;

  const results = await Promise.allSettled(jobs.map(async (job) => {
    const extracted = await resolveGnulaServer(job.src, job.title, pageUrl, { ...opts, timeoutMs: remaining() });
    if (!extracted?.url) log(`server ${job.title}: sin stream o retirado`);
    return { job, extracted };
  }));
  const seen = new Set();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const { job, extracted } = result.value;
    const mediaUrl = publicUrl(extracted?.url);
    if (!mediaUrl || seen.has(mediaUrl.href)) continue;
    seen.add(mediaUrl.href);
    streams.push({
      name: streamDisplayName(['GnulaHD', job.lang, job.title]),
      title: `GnulaHD • ${job.lang}\nServidor: ${job.title}`,
      url: mediaUrl.href,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: {
          request: {
            'User-Agent': USER_AGENT,
            Referer: extracted.referer || pageUrl,
          },
          response: {},
        },
      },
    });
  }
  return streams;
}
