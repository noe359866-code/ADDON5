// Extractor de los reproductores públicos de 4movie.in. No necesita claves ni
// navegador: las APIs del sitio ya devuelven HLS y archivos de video directos.
import { decodeEntities, fetchText, USER_AGENT } from './http.js';

export const FOURMOVIE_BASE = 'https://4movie.in';
const DEFAULT_TIMEOUT = 8000;
const PROVIDERS = [
  { id: 'castle', label: 'EARTH', idParam: 'tmdb' },
  { id: 'cb', label: 'STAR', idParam: 'id' },
  { id: 'mars', label: 'MARS', idParam: 'id', kinds: ['movie'] },
];

const VIDEO_EXTENSIONS = {
  mp4: 'MP4', m4v: 'M4V', mkv: 'MKV', webm: 'WEBM', mov: 'MOV', avi: 'AVI',
  mpg: 'MPEG', mpeg: 'MPEG', mpe: 'MPEG', m2ts: 'M2TS', mts: 'MTS', ts: 'TS',
  ogv: 'OGV', ogg: 'OGG', wmv: 'WMV', flv: 'FLV', f4v: 'F4V',
};
const NON_VIDEO = /\.(?:html?|js|css|json|xml|jpe?g|png|gif|webp|svg|ico|vtt|srt|ass|ssa|ttml|zip|rar|7z|pdf|mp3|aac|wav|flac|m4a)(?:$|[/?#])/i;
const LANGUAGE_NAMES = {
  es: 'Español', en: 'Inglés', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada',
  ml: 'Malayalam', bn: 'Bengalí', mr: 'Maratí', ja: 'Japonés', ko: 'Coreano', zh: 'Chino',
  fr: 'Francés', de: 'Alemán', it: 'Italiano', pt: 'Portugués', ru: 'Ruso', uk: 'Ucraniano',
  ar: 'Árabe', tr: 'Turco', id: 'Indonesio', ms: 'Malayo', th: 'Tailandés', vi: 'Vietnamita',
  tl: 'Filipino', pl: 'Polaco', nl: 'Neerlandés', sv: 'Sueco', no: 'Noruego', da: 'Danés',
  fi: 'Finés', cs: 'Checo', hu: 'Húngaro', ro: 'Rumano', el: 'Griego', he: 'Hebreo',
  fa: 'Persa', ur: 'Urdu', pa: 'Panyabí', gu: 'Guyaratí', multi: 'Multi-audio',
  ost: 'Original (OST)', und: 'Original',
};
const LANGUAGE_CODES = {
  spanish: 'es', español: 'es', espanol: 'es', castellano: 'es', english: 'en', inglés: 'en',
  ingles: 'en', hindi: 'hi', 'हिन्दी': 'hi', tamil: 'ta', telugu: 'te', kannada: 'kn',
  malayalam: 'ml', bengali: 'bn', 'বাংলা': 'bn', marathi: 'mr', japanese: 'ja', japonés: 'ja',
  korean: 'ko', coreano: 'ko', chinese: 'zh', mandarin: 'zh', french: 'fr', français: 'fr',
  francés: 'fr', german: 'de', alemán: 'de', italian: 'it', italiano: 'it', portuguese: 'pt',
  portugués: 'pt', russian: 'ru', ruso: 'ru', ukrainian: 'uk', ucraniano: 'uk', arabic: 'ar',
  'اَلْعَرَبِيَّةُ': 'ar', turkish: 'tr', turco: 'tr', indonesian: 'id', malay: 'ms', thai: 'th',
  vietnamese: 'vi', filipino: 'tl', tagalog: 'tl', polish: 'pl', dutch: 'nl', swedish: 'sv',
  norwegian: 'no', danish: 'da', finnish: 'fi', czech: 'cs', hungarian: 'hu', romanian: 'ro',
  greek: 'el', hebrew: 'he', persian: 'fa', urdu: 'ur', punjabi: 'pa', gujarati: 'gu',
};

function numeric(value, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && (allowZero ? n >= 0 : n > 0) ? n : null;
}

function mediaId(value) {
  const text = String(value ?? '').trim();
  if (/^\d{1,12}$/.test(text) && Number(text) > 0) return { tmdbId: text };
  if (/^tt\d{6,12}$/i.test(text)) return { imdbId: text.toLowerCase() };
  return null;
}

function typeOf(value) {
  return /^(tv|series)$/i.test(String(value || '')) ? 'series' : 'movie';
}

function withEpisode(target, season, episode, defaultEpisode = false) {
  if (target.kind !== 'series') return target;
  const s = numeric(season, true);
  const e = numeric(episode);
  if (s !== null && e !== null) return { ...target, season: s, episode: e };
  if (season != null || episode != null) return null;
  return defaultEpisode ? { ...target, season: 1, episode: 1 } : target;
}

// IDs propios de 4movie y IDs de IMDb/TMDb usados por los catálogos de Stremio.
export function parseFourMovieId(value, type = 'movie', explicit = true) {
  const text = String(value || '');
  const parts = text.split(':');
  if (parts[0] === '4movie') parts.shift();
  else if (parts[0] === 'tmdb') parts.shift();
  if (parts[0] === 'tmdb') parts.shift();
  if (!parts.length) return null;

  let kind = typeOf(type);
  let explicitKind = false;
  if (/^(movie|tv|series)$/i.test(parts[0])) {
    kind = typeOf(parts.shift());
    explicitKind = true;
  }
  if (parts.length === 3 && kind === 'movie' && !explicitKind) kind = 'series';
  const identity = mediaId(parts[0]);
  if (!identity || parts.length > 3) return null;
  if (kind === 'movie' && parts.length !== 1) return null;
  if (parts.length === 2) return null;
  if (parts.length === 3 && kind !== 'series') return null;
  const target = { site: '4movie', kind, ...identity };
  return parts.length === 3
    ? withEpisode(target, parts[1], parts[2])
    : withEpisode(target, undefined, undefined, explicit);
}

export function parseFourMovieUrl(url, type = 'movie') {
  if (!url || !/^(?:www\.)?4movie\.in$/i.test(url.hostname) || !/^https?:$/.test(url.protocol)) return null;
  const path = url.pathname.replace(/\/$/, '');
  let match = path.match(/^\/(?:embed\/)?(movie|tv|series)\/(tt\d{6,12}|\d{1,12})(?:\/(\d{1,6})\/(\d{1,6}))?$/i);
  let kind;
  let identity;
  let season;
  let episode;
  if (match) {
    kind = typeOf(match[1]);
    identity = mediaId(match[2]);
    season = match[3];
    episode = match[4];
    if (kind === 'movie' && (season != null || episode != null)) return null;
  } else if (/^\/embed$/.test(path)) {
    kind = typeOf(url.searchParams.get('type') || type);
    identity = mediaId(url.searchParams.get('tmdb') || url.searchParams.get('id'));
  } else return null;
  if (!identity) return null;
  if (kind === 'series') {
    season ??= url.searchParams.get('season') ?? url.searchParams.get('s') ?? undefined;
    episode ??= url.searchParams.get('episode') ?? url.searchParams.get('e') ?? undefined;
    if ((season == null) !== (episode == null)) return null;
  }
  const target = withEpisode({ site: '4movie', kind, ...identity, url: url.href }, season, episode, true);
  return target;
}

function cleanText(value) {
  return decodeEntities(String(value || '')).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function cleanUrl(value) {
  return decodeEntities(String(value || '').trim()).replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
}

function safeUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const cleaned = cleanUrl(value);
  if (!cleaned || /^(?:javascript|data|blob|file|magnet):/i.test(cleaned)) return null;
  if (cleaned.startsWith('//')) return safeUrl('https:' + cleaned, base);
  if (!/^https?:\/\//i.test(cleaned) && !cleaned.startsWith('/')) return null;
  try {
    const url = new URL(cleaned, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') return null;
    if (/^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || /^\[?(?:::1|fc|fd|fe80)/i.test(host)) return null;
    return url;
  } catch { return null; }
}

function proxyInfo(value, base) {
  const url = safeUrl(value, base);
  if (!url || !/\/(?:api\/)?hls-proxy\/?$/i.test(url.pathname)) return null;
  const inner = safeUrl(url.searchParams.get('url'), base);
  if (!inner) return null;
  const audio = url.searchParams.get('audio') || '';
  const audioIndex = url.searchParams.get('audioIndex');
  const referer = safeUrl(url.searchParams.get('referer'), base);
  return { url, inner, audio, audioIndex, referer: referer?.href || '' };
}

function directCors(host) {
  return /(?:^|\.)(?:hscow\.com|fcxmb\.com)$/.test(host.toLowerCase());
}

function headerName(name) {
  const key = String(name || '').toLowerCase();
  return ({ referer: 'Referer', referrer: 'Referer', origin: 'Origin', 'user-agent': 'User-Agent', accept: 'Accept' })[key] || '';
}

function requestHeaders(raw, proxy) {
  const out = {};
  const sources = [raw?.headers, raw?.requestHeaders, raw?.proxyHeaders?.request];
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [name, value] of Object.entries(source)) {
      const canonical = headerName(name);
      if (!canonical || typeof value !== 'string' || !value.trim()) continue;
      if (canonical === 'Referer' || canonical === 'Origin') {
        const url = safeUrl(value, FOURMOVIE_BASE);
        if (url) out[canonical] = url.href;
      } else out[canonical] = value.trim().slice(0, 300);
    }
  }
  for (const field of ['referer', 'referrer', 'origin']) {
    const canonical = headerName(field);
    const url = safeUrl(raw?.[field], FOURMOVIE_BASE);
    if (url && !out[canonical]) out[canonical] = url.href;
  }
  if (proxy?.referer && !out.Referer) out.Referer = proxy.referer;
  if (proxy?.referer && !out.Origin) out.Origin = new URL(proxy.referer).origin;
  return out;
}

function filenameOf(raw) {
  const explicit = cleanText(raw?.filename || raw?.fileName || '');
  if (explicit && !/[\\/]/.test(explicit) && /\.[a-z0-9]{2,5}$/i.test(explicit)) return explicit;
  const detail = cleanText(raw?.detail || raw?.file || raw?.name || '');
  const match = detail.match(/(?:[\p{L}\p{N}._+\-()\[\] ]+\.(?:mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v))\b/iu);
  return match ? match[0].trim() : '';
}

function formatOf(url, raw, filename) {
  if (url && (NON_VIDEO.test(url.pathname) || /\/(?:embed|player|watch)\//i.test(url.pathname))) return '';
  const extension = (url?.pathname.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (extension === 'm3u8' || extension === 'm3u') return 'HLS';
  if (extension === 'mpd') return 'DASH';
  if (extension && VIDEO_EXTENSIONS[extension]) return VIDEO_EXTENSIONS[extension];
  const queryExtension = url && [...url.searchParams.values()].join(' ').match(/\.(m3u8|m3u|mpd|mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)(?:$|[?&#\s])/i);
  if (queryExtension) {
    const value = queryExtension[1].toLowerCase();
    if (value === 'm3u8' || value === 'm3u') return 'HLS';
    if (value === 'mpd') return 'DASH';
    return VIDEO_EXTENSIONS[value];
  }
  const fileExtension = (filename.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (fileExtension && VIDEO_EXTENSIONS[fileExtension]) return VIDEO_EXTENSIONS[fileExtension];
  const type = String(raw?.type || raw?.format || raw?.mimeType || '').toLowerCase();
  if (/mpegurl|m3u8|\bhls\b/.test(type)) return 'HLS';
  if (/\bdash\b|mpd/.test(type)) return 'DASH';
  if (/\bfmp4\b|fragmented/.test(type)) return 'MP4';
  if (/\b(?:mp4|m4v|mkv|webm|mov|avi|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)\b/.test(type)) {
    const match = type.match(/\b(mp4|m4v|mkv|webm|mov|avi|mpeg|m2ts|mts|ts|ogv|wmv|flv|f4v)\b/);
    return VIDEO_EXTENSIONS[match[1]] || match[1].toUpperCase();
  }
  if (/^(?:video|direct|file|stream)$/.test(type) || type.startsWith('video/')) return 'VIDEO';
  return '';
}

function qualityOf(raw, url) {
  const text = [raw?.quality, raw?.name, raw?.title, raw?.detail, url?.pathname].filter(Boolean).join(' ');
  if (/(?:2160p|4k|uhd|3840)/i.test(text)) return '4K';
  const match = text.match(/(?:^|[^\d])((?:1440|1080|720|576|540|480|360|240)p?)(?:[^\d]|$)/i);
  if (match) return `${match[1].replace(/p$/i, '')}p`;
  if (/\bfhd\b/i.test(text)) return '1080p';
  if (/\bhd\b/i.test(text)) return '720p';
  if (/\bsd\b/i.test(text)) return '480p';
  return '';
}

function languageCode(value) {
  const text = cleanText(value).toLowerCase().replace(/\s*(?:\[.*?\]|\(.*?\)|·.*)\s*$/, '').trim();
  if (LANGUAGE_NAMES[text] && text.length <= 3) return text;
  if (LANGUAGE_CODES[text]) return LANGUAGE_CODES[text];
  if (/^(?:es|en|hi|ta|te|kn|ml|bn|mr|ja|ko|zh|fr|de|it|pt|ru|uk|ar|tr|id|ms|th|vi|tl|pl|nl|sv|no|da|fi|cs|hu|ro|el|he|fa|ur|pa|gu)(?:[-_]|$)/i.test(text)) return text.slice(0, 2);
  if (/^multi(?:[- ]?audio)?$/i.test(text)) return 'multi';
  if (/^ost$|original/i.test(text)) return 'ost';
  return '';
}

function languageOf(raw) {
  const label = cleanText(raw?.languageName || raw?.language || '');
  const code = languageCode(raw?.language) || languageCode(label);
  if (label && !/^[a-z]{2,3}$/i.test(label)) return label;
  return LANGUAGE_NAMES[code] || (code ? code : '');
}

function providerOf(raw, fallback) {
  const explicit = cleanText(raw?.provider || '');
  const server = cleanText(raw?.server || '');
  const labels = { vegamovies: 'VegaMovies', moviebox: 'MovieBox', '4khdhub': '4KHDHub', vidrock: 'VidRock' };
  const provider = labels[explicit.toLowerCase()] || (explicit ? explicit.charAt(0).toUpperCase() + explicit.slice(1) : '');
  if (server && provider && server.toLowerCase() !== provider.toLowerCase()) return `${server} · ${provider}`;
  return server || provider || fallback;
}

function subtitleUrl(value, headers, base) {
  const url = safeUrl(value, base);
  if (!url) return null;
  if (proxyInfo(url.href, base)) return url.href;
  if (!/\.(?:vtt|srt|ass|ssa|ttml)(?:$|[/?#])/i.test(url.pathname)) return null;
  if (/thumbnails/i.test(url.pathname)) return null;
  const ref = headers?.Referer || headers?.referer || '';
  if (ref && safeUrl(ref, base)) {
    const proxy = new URL('/api/hls-proxy', base);
    proxy.searchParams.set('url', url.href);
    proxy.searchParams.set('referer', ref);
    return proxy.href;
  }
  return url.href;
}

function subtitlesOf(raw, base) {
  if (!Array.isArray(raw?.subtitles)) return [];
  const seen = new Set();
  const out = [];
  for (const sub of raw.subtitles) {
    if (!sub || typeof sub !== 'object') continue;
    const url = subtitleUrl(sub.url || sub.file || sub.src, sub.headers, base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const lang = languageCode(sub.lang || sub.language || sub.label || sub.name) || 'und';
    out.push({ id: `4movie-${lang}-${out.length + 1}`, url, lang });
  }
  return out;
}

function mediaKey(url, audio) {
  const copy = new URL(url.href);
  for (const key of [...copy.searchParams.keys()]) {
    if (/^(?:expires|signature|keyname|key-pair-id|policy|x-amz-.+|x-goog-.+)$/i.test(key)) copy.searchParams.delete(key);
  }
  copy.searchParams.sort();
  return `${copy.href}${audio ? `#audio=${audio}` : ''}`;
}

function streamEntries(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.streams) && data.streams.length) return data.streams;
  if (data && Array.isArray(data.sources) && data.sources.length) return data.sources;
  if (data && data.results && typeof data.results === 'object') return Object.values(data.results).flatMap((entry) => streamEntries(entry));
  if (data && typeof data === 'object') {
    if (data.url || data.rawUrl || data.hls_url || data.hlsUrl || data.file) return [data];
    const out = [];
    for (const [key, type] of [['hls', 'hls'], ['mp4', 'mp4'], ['video', 'video'], ['files', 'video']]) {
      const value = data[key];
      if (typeof value === 'string') out.push({ url: value, type });
      else if (Array.isArray(value)) for (const item of value) out.push(typeof item === 'string' ? { url: item, type } : { ...item, type: item?.type || type });
    }
    return out;
  }
  return [];
}

function selectUrl(raw, base) {
  const fields = [raw?.rawUrl, raw?.url, raw?.file, raw?.src, raw?.source, raw?.streamUrl, raw?.hls_url, raw?.hlsUrl, raw?.videoUrl, raw?.mp4, raw?.hls, raw?.link];
  const urls = fields.filter((value) => typeof value === 'string').map((value) => safeUrl(value, base)).filter(Boolean);
  const rawUrl = safeUrl(raw?.rawUrl, base);
  const primary = urls.find((url) => !proxyInfo(url.href, base)) || urls[0];
  const proxy = urls.map((url) => proxyInfo(url.href, base)).find(Boolean) || null;
  const media = rawUrl && !proxyInfo(rawUrl.href, base) ? rawUrl : (proxy?.inner || primary);
  return { media, proxy };
}

export function normalizeFourMovieStream(raw, base = FOURMOVIE_BASE, provider = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const type = String(raw.type || raw.format || '').toLowerCase();
  if (/^(?:iframe|embed|html|page|subtitle|audio|image)$/.test(type)) return null;
  const { media, proxy } = selectUrl(raw, base);
  if (!media) return null;
  const filename = filenameOf(raw);
  const format = formatOf(media, raw, filename);
  if (!format) return null;
  if (/(?:^|[/_.-])(?:preview|trailer)(?:$|[/_.-])/i.test(media.pathname)) return null;
  const quality = qualityOf(raw, media);
  const language = languageOf(raw);
  const label = providerOf(raw, provider);
  const headers = requestHeaders(raw, proxy);
  const audio = proxy && (proxy.audio || proxy.audioIndex != null && proxy.audioIndex !== '')
    ? `${proxy.audio || ''}${proxy.audioIndex != null && proxy.audioIndex !== '' ? `:${proxy.audioIndex}` : ''}`
    : '';
  const useProxy = Boolean(proxy && format === 'HLS' && audio);
  const playback = useProxy ? proxy.url : media;
  const nativeOnly = (format === 'HLS' && !useProxy && !directCors(media.hostname) && Boolean(proxy || headers.Referer || headers.Origin))
    || format === 'DASH'
    || Boolean(headers.Referer || headers.Origin) && !useProxy
    || playback.protocol === 'http:';
  const stream = {
    name: `4movie · ${format}${quality ? ` · ${quality}` : ''}`,
    title: [cleanText(raw.matchedTitle || raw.title || ''), label, language].filter(Boolean).join('\n'),
    url: playback.href,
    behaviorHints: {
      notWebReady: nativeOnly,
      proxyHeaders: { request: { 'User-Agent': USER_AGENT, ...headers }, response: {} },
    },
  };
  if (filename) stream.behaviorHints.filename = filename;
  const subtitles = subtitlesOf(raw, base);
  if (subtitles.length) stream.subtitles = subtitles;
  return { stream, key: mediaKey(media, audio), quality, provider: label, format };
}

function titleMatches(requested, matched) {
  const normalize = (value) => cleanText(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const a = normalize(requested);
  const b = normalize(matched);
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
}

function baseUrl(value) {
  try {
    const url = new URL(value || FOURMOVIE_BASE);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return FOURMOVIE_BASE;
    return url.origin + '/';
  } catch { return FOURMOVIE_BASE; }
}

async function json(url, opts, log) {
  const response = await fetchText(url, {
    ...opts,
    headers: { Accept: 'application/json, */*' },
    referer: opts.fourmovieReferer || baseUrl(opts.fourmovieBase),
    timeoutMs: opts.fourmovieTimeoutMs ?? opts.timeoutMs ?? DEFAULT_TIMEOUT,
  });
  if (!response) return null;
  try { return JSON.parse(response.text); }
  catch { if (log) log(`respuesta no JSON ${new URL(url).pathname}`); return null; }
}

function metadataOf(data) {
  if (!data || typeof data !== 'object') return null;
  const title = cleanText(data.title || data.name || '');
  const date = String(data.release_date || data.first_air_date || '');
  const year = (date.match(/^(\d{4})/) || [])[1] || '';
  return title || year ? { title, year } : null;
}

function providerUrl(base, provider, target, metadata) {
  const url = new URL(`/api/${provider.id}`, base);
  url.searchParams.set(provider.idParam, provider.id === 'mars' && target.imdbId ? target.imdbId : target.tmdbId);
  url.searchParams.set('type', target.kind === 'series' ? 'tv' : 'movie');
  if (target.kind === 'series') {
    url.searchParams.set('season', String(target.season));
    url.searchParams.set('episode', String(target.episode));
  }
  if (metadata?.title) url.searchParams.set('title', metadata.title);
  if (metadata?.year) url.searchParams.set('year', metadata.year);
  return url.href;
}

function qualityRank(value) {
  return ({ '4K': 2160, '1440p': 1440, '1080p': 1080, '720p': 720, '576p': 576, '540p': 540, '480p': 480, '360p': 360, '240p': 240 })[value] || 0;
}

export async function resolveFourMovie(target, opts = {}) {
  if (target?.site !== '4movie') return [];
  if (target.kind === 'series' && !target.imdbId && (numeric(target.season, true) === null || numeric(target.episode) === null)) return [];
  const base = baseUrl(opts.fourmovieBase);
  const log = opts.trace ? (line) => opts.trace.push(`4movie: ${line}`) : null;
  const budget = Math.min(Math.max(Number(opts.fourmovieTimeoutMs || opts.timeoutMs) || DEFAULT_TIMEOUT, 100), 30000);
  const deadline = Date.now() + budget;
  const remaining = (cap = budget) => Math.max(1, Math.min(cap, deadline - Date.now()));
  let identity = target;
  let metadata = target.title ? { title: target.title, year: target.year || '' } : null;

  if (target.imdbId) {
    const url = new URL(`/api/tmdb/find/${encodeURIComponent(target.imdbId)}`, base);
    url.searchParams.set('external_source', 'imdb_id');
    const data = await json(url.href, { ...opts, fourmovieTimeoutMs: remaining(4000) }, log);
    const group = target.kind === 'series' ? data?.tv_results : data?.movie_results;
    let match = Array.isArray(group) ? group.find((item) => mediaId(item?.id)?.tmdbId) : null;
    if (!match && mediaId(data?.id)?.tmdbId) match = data;
    if (!match && target.kind === 'series' && Array.isArray(data?.tv_episode_results)) {
      const episode = data.tv_episode_results.find((item) => mediaId(item?.show_id)?.tmdbId);
      if (episode) {
        match = { id: episode.show_id, name: episode.show_name || '' };
        identity = { ...identity, season: identity.season ?? numeric(episode.season_number, true), episode: identity.episode ?? numeric(episode.episode_number) };
      }
    }
    if (!match) { if (log) log(`IMDb ${target.imdbId} sin TMDb`); return []; }
    identity = { ...identity, tmdbId: String(match.id) };
    metadata = metadataOf(match) || metadata;
    if (log) log(`IMDb ${target.imdbId} → TMDb ${identity.tmdbId}`);
  }
  if (!identity.tmdbId || !mediaId(identity.tmdbId)?.tmdbId) return [];
  if (identity.kind === 'series' && (numeric(identity.season, true) === null || numeric(identity.episode) === null)) return [];

  const metadataPromise = metadata ? Promise.resolve(metadata) : json(
    new URL(`/api/tmdb/${identity.kind === 'series' ? 'tv' : 'movie'}/${identity.tmdbId}`, base).href,
    { ...opts, fourmovieTimeoutMs: remaining(1500) }, log,
  ).then(metadataOf);
  const jobs = PROVIDERS.filter((provider) => !provider.kinds || provider.kinds.includes(identity.kind)).map(async (provider) => {
    const data = await json(providerUrl(base, provider, identity, metadata), { ...opts, fourmovieTimeoutMs: remaining() }, log);
    const entries = streamEntries(data);
    if (log) log(`${provider.id}: ${entries.length} enlace(s)`);
    return { provider, data, entries };
  });
  const [responses, extraMetadata] = await Promise.all([Promise.allSettled(jobs), metadataPromise]);
  metadata = metadata || extraMetadata;
  const found = new Map();
  for (const response of responses) {
    if (response.status !== 'fulfilled') continue;
    const { provider, data, entries } = response.value;
    for (const raw of entries) {
      const matched = raw?.matchedTitle || data?.matchedTitle || '';
      if (matched && metadata?.title && !titleMatches(metadata.title, matched)) {
        if (log) log(`${provider.id}: título no coincide (${cleanText(matched)})`);
        continue;
      }
      const normalized = normalizeFourMovieStream(raw, base, provider.label);
      if (!normalized) continue;
      const { stream, key, quality } = normalized;
      if (metadata?.title && !cleanText(raw?.matchedTitle || raw?.title || '')) {
        stream.title = [metadata.title, stream.title].filter(Boolean).join('\n');
      }
      if (found.has(key)) {
        const previous = found.get(key);
        if (stream.subtitles?.length) {
          const seen = new Set((previous.stream.subtitles || []).map((sub) => sub.url));
          const subtitles = [...(previous.stream.subtitles || []), ...stream.subtitles.filter((sub) => !seen.has(sub.url))];
          if (subtitles.length) previous.stream.subtitles = subtitles;
        }
        continue;
      }
      found.set(key, { stream, quality, order: found.size });
    }
  }
  return [...found.values()].sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality) || a.order - b.order).map((item) => item.stream);
}
