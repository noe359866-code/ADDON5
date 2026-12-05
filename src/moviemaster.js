// Resolutor de demo.moviemaster.lat.
//
// Cadena (la misma que usa el reproductor "money-player" de la web):
//   1. Página de la película/episodio → data-embed con <iframe src="/embed/movie|tv/{tmdb}..." data-pass="...">.
//   2. GET data-pass → { pass } (pase corta que firma el servidor del sitio).
//   3. GET {api}/embed/...?pass=... → PM_UI (y PM_EMBED).
//   4. GET {api}/servers?tmdb=...&type=...&pass=|ui= → lista de servidores.
//   5. GET {api}/video?...&embed={id}&r=1 → { url, type } reproducible.
import { fetchText, fetchJson, resolveUrl, decodeEntities, originOf, USER_AGENT } from './http.js';

const DEFAULT_BASE = 'https://demo.moviemaster.lat';
const DEFAULT_API = 'https://api-encrypted.moviemaster.lat';

// --- Parseo ------------------------------------------------------------------

export function parseDataEmbed(html, base = DEFAULT_BASE) {
  const text = String(html || '');
  const re = /data-embed\s*=\s*"([^"]*)"/gi;
  for (const m of text.matchAll(re)) {
    const tag = decodeEntities(m[1]);
    const src = (tag.match(/\ssrc\s*=\s*"([^"]+)"/i) || [])[1]
      || (tag.match(/\ssrc\s*=\s*'([^']+)'/i) || [])[1];
    const pass = (tag.match(/\sdata-pass\s*=\s*"([^"]+)"/i) || [])[1]
      || (tag.match(/\sdata-pass\s*=\s*'([^']+)'/i) || [])[1];
    if (src && /\/embed\/(movie|tv)\//i.test(src)) {
      return {
        src: resolveUrl(base, src),
        pass: pass ? resolveUrl(base, pass) : null,
      };
    }
  }
  // Variante con comillas simples en el atributo externo.
  const re2 = /data-embed\s*=\s*'([^']*)'/gi;
  for (const m of text.matchAll(re2)) {
    const tag = decodeEntities(m[1]);
    const src = (tag.match(/\ssrc\s*=\s*"([^"]+)"/i) || [])[1]
      || (tag.match(/\ssrc\s*=\s*'([^']+)'/i) || [])[1];
    const pass = (tag.match(/\sdata-pass\s*=\s*"([^"]+)"/i) || [])[1]
      || (tag.match(/\sdata-pass\s*=\s*'([^']+)'/i) || [])[1];
    if (src && /\/embed\/(movie|tv)\//i.test(src)) {
      return {
        src: resolveUrl(base, src),
        pass: pass ? resolveUrl(base, pass) : null,
      };
    }
  }
  return null;
}

export function extractTmdb(html) {
  const m = String(html || '').match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
  if (m) return { tmdb: m[2], type: m[1].toLowerCase() === 'tv' ? 'tv' : 'movie' };
  const m2 = String(html || '').match(/"tmdb"\s*:\s*(\d+)/i);
  if (m2) return { tmdb: m2[1], type: 'movie' };
  return null;
}

export function parseEmbedSrc(src) {
  const m = String(src || '').match(/\/embed\/(movie|tv)\/(\d+)(?:\/(\d+)\/(\d+))?/i);
  if (!m) return null;
  const out = {
    type: m[1].toLowerCase() === 'tv' ? 'tv' : 'movie',
    tmdb: m[2],
  };
  if (out.type === 'tv') {
    out.season = parseInt(m[3] || '1', 10);
    out.episode = parseInt(m[4] || '1', 10);
  }
  return out;
}

function playerParams(emb) {
  if (!emb) return '';
  let value = 'tmdb=' + encodeURIComponent(emb.tmdb) + '&type=' + encodeURIComponent(emb.type);
  if (emb.type === 'tv') {
    value += '&season=' + encodeURIComponent(emb.season || 1);
    value += '&episode=' + encodeURIComponent(emb.episode || 1);
  }
  return value;
}

// --- API ---------------------------------------------------------------------

async function getPass(passUrl, referer, opts) {
  if (!passUrl) return null;
  const data = await fetchJson(passUrl, { ...opts, referer, headers: { Accept: 'application/json' } });
  return data && typeof data.pass === 'string' ? data.pass : null;
}

async function getUi(src, pass, opts) {
  const sep = src.includes('?') ? '&' : '?';
  const url = src + sep + 'pass=' + encodeURIComponent(pass);
  // El API exige el Referer del sitio (demo.moviemaster.lat), no el suyo propio.
  const ref = (opts.moviemasterBase || DEFAULT_BASE) + '/';
  const res = await fetchText(url, { ...opts, referer: ref });
  if (opts.trace) {
    opts.trace.push(res
      ? `embed ${res.status}: ${res.text.slice(0, 400)}`
      : 'embed: sin respuesta');
  }
  if (!res) return null;
  const ui = (res.text.match(/PM_UI\s*=\s*"([^"]+)"/) || [])[1]
    || (res.text.match(/PM_UI\s*=\s*'([^']+)'/) || [])[1];
  return ui || null;
}

async function getServers(src, pass, ui, opts) {
  const emb = parseEmbedSrc(src);
  if (!emb) return [];
  const qs = playerParams(emb);
  const origin = originOf(src);
  const ref = (opts.moviemasterBase || DEFAULT_BASE) + '/';
  const suffixes = [];
  if (pass) suffixes.push('&pass=' + encodeURIComponent(pass));
  if (ui) suffixes.push('&ui=' + encodeURIComponent(ui));
  suffixes.push('');
  for (const suffix of suffixes) {
    const res = await fetchText(origin + '/servers?' + qs + suffix, {
      ...opts,
      referer: ref,
      headers: { Accept: 'application/json' },
    });
    if (opts.trace) {
      opts.trace.push(res
        ? `servers ${res.status}: ${res.text.slice(0, 400)}`
        : `servers: sin respuesta (${qs + suffix})`);
    }
    if (!res) continue;
    let data = null;
    try {
      data = JSON.parse(res.text);
    } catch {
      continue;
    }
    if (data && Array.isArray(data.servers) && data.servers.length) return data.servers;
  }
  return [];
}

async function getVideo(src, server, pass, ui, opts) {
  const emb = parseEmbedSrc(src);
  if (!emb) return null;
  const qs = playerParams(emb);
  const origin = originOf(src);
  const ref = (opts.moviemasterBase || DEFAULT_BASE) + '/';
  const base = origin + '/video?' + qs
    + '&noiframe=1&embed=' + encodeURIComponent(server.id || server.k)
    + '&r=1';
  const suffixes = [];
  if (ui) suffixes.push('&ui=' + encodeURIComponent(ui));
  if (pass) suffixes.push('&pass=' + encodeURIComponent(pass));
  suffixes.push('');
  for (const suffix of suffixes) {
    const res = await fetchText(base + suffix, {
      ...opts,
      referer: ref,
      headers: { Accept: 'application/json' },
    });
    if (opts.trace) {
      opts.trace.push(res
        ? `video ${res.status}: ${res.text.slice(0, 300)}`
        : `video: sin respuesta (${suffix})`);
    }
    if (!res) continue;
    let data = null;
    try {
      data = JSON.parse(res.text);
    } catch {
      continue;
    }
    if (data && typeof data.url === 'string' && data.url) return data;
  }
  return null;
}

// --- Construcción de URL de página -------------------------------------------

function buildPageUrl(target, base) {
  if (target.url) return target.url;
  if (target.slug) {
    if (target.kind === 'series') {
      if (target.season && target.episode) {
        return `${base}/series/${target.slug}/season/${target.season}/episode/${target.episode}`;
      }
      return `${base}/series/${target.slug}`;
    }
    return `${base}/movie/${target.slug}`;
  }
  if (target.tmdb) {
    if (target.kind === 'series') {
      return `${base}/series/${target.tmdb}`;
    }
    return `${base}/movie/${target.tmdb}`;
  }
  return null;
}

function langLabel(lang) {
  const map = { LAT: 'Latino', ESP: 'Español', SUB: 'Subtitulado', ENG: 'Inglés' };
  const key = String(lang || '').toUpperCase();
  return map[key] || key || 'Idioma';
}

// --- Resolución --------------------------------------------------------------

export async function resolveMoviemaster(target, opts = {}) {
  const base = opts.moviemasterBase || DEFAULT_BASE;
  const fallbackApi = opts.moviemasterApi || DEFAULT_API;
  const streams = [];
  const trace = opts.trace || null;
  const log = (msg) => { if (trace) trace.push(String(msg)); };

  const pageUrl = buildPageUrl(target, base);
  log('pageUrl=' + pageUrl);
  if (!pageUrl) return streams;

  const page = await fetchText(pageUrl, { ...opts, referer: base + '/' });
  if (!page) {
    log('ficha: sin respuesta');
    return streams;
  }
  log('ficha: ' + page.status + ' bytes=' + page.text.length);

  const infoTmdb = extractTmdb(page.text);
  log('tmdb en ficha=' + JSON.stringify(infoTmdb));

  let embed = parseDataEmbed(page.text, base);
  let src = embed && embed.src;
  const passUrl = embed && embed.pass;
  log('data-embed=' + JSON.stringify(embed));

  if (!src) {
    // Alternativa: deducir el id de TMDB del JSON-LD y construir el embed.
    const info = extractTmdb(page.text) || (target.tmdb ? { tmdb: String(target.tmdb), type: target.kind === 'series' ? 'tv' : 'movie' } : null);
    if (info) {
      const type = info.type === 'tv' ? 'tv' : 'movie';
      const season = target.season || 1;
      const episode = target.episode || 1;
      src = `${fallbackApi}/embed/${type}/${info.tmdb}`
        + (type === 'tv' ? `/${season}/${episode}` : '')
        + '?lang=LAT';
    log('src deducido=' + src);
    }
  }
  if (!src) {
    log('sin src de embed');
    return streams;
  }

  const origin = originOf(src);
  const pass = await getPass(passUrl, pageUrl, opts);
  log('pass=' + (pass ? pass.slice(0, 12) + '…' : null));
  const ui = pass ? await getUi(src, pass, opts) : null;
  log('ui=' + (ui ? ui.slice(0, 12) + '…' : null));
  const servers = await getServers(src, pass, ui, opts);
  log('servers=' + servers.length);
  if (!servers.length) return streams;

  const counted = {};
  for (const server of servers) {
    const data = await getVideo(src, server, pass, ui, opts);
    log('video ' + (server.id || server.k) + ' -> ' + (data && data.url ? data.url.slice(0, 90) : 'null'));
    if (!data || !data.url) continue;
    const lang = langLabel(server.lang);
    counted[lang] = (counted[lang] || 0) + 1;
    streams.push({
      name: `MovieMaster · ${lang} · Opción ${counted[lang]}`,
      title: `MovieMaster • ${lang}\nServidor: ${server.site || server.id || 'auto'}`,
      url: data.url,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: {
          request: {
            'User-Agent': USER_AGENT,
            Referer: origin + '/',
          },
          response: {},
        },
      },
    });
  }
  return streams;
}
