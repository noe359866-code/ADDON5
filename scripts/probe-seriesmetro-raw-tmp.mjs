// Validación temporal y acotada de SeriesMetro. No forma parte del addon.
// Los parámetros se imprimen como valores separados: sanitizeTrace borra las
// queries de las URLs, pero no estos campos,needed para revisar la cadena.
import { extractHostStream } from '../src/hostextract.js';
import { probeStream } from '../src/validate.js';

const SITE = 'https://www3.seriesmetro.net';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BASE_HEADERS = {
  'User-Agent': UA,
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

async function get(url, init = {}) {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { ...BASE_HEADERS, ...(init.headers || {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    return { status: response.status, url: response.url || url, type: response.headers.get('content-type') || '', text };
  } catch (error) {
    return { status: 0, url, type: '', text: '', error: String(error?.message || error).slice(0, 160) };
  }
}

function decode(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&').replace(/&#0?38;/gi, '&').replace(/&#x0?26;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#0?39;/gi, "'")
    .replace(/\\\//g, '/');
}

function plain(value) {
  return decode(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parameters(value, pageUrl) {
  try {
    const url = new URL(decode(value), pageUrl);
    return {
      url: url.href,
      trembed: url.searchParams.get('trembed') || '',
      trid: url.searchParams.get('trid') || '',
      trtype: url.searchParams.get('trtype') || '',
    };
  } catch { return null; }
}

function optionsOf(html, pageUrl) {
  const labels = new Map();
  for (const match of String(html).matchAll(/href=["']#options-(\d+)["'][^>]*>[\s\S]*?<span\b[^>]*class=["'][^"']*server[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)) {
    labels.set(match[1], plain(match[2]));
  }
  const starts = [...String(html).matchAll(/<div\b[^>]*\bid=["']options-(\d+)["'][^>]*>/gi)];
  const options = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const block = String(html).slice(start.index, starts[i + 1]?.index ?? html.length);
    const iframe = block.match(/<iframe\b[^>]*>/i)?.[0] || '';
    const attrs = [...iframe.matchAll(/\b(data-src|src)\s*=\s*["']([^"']+)["']/gi)]
      .map((match) => ({ name: match[1].toLowerCase(), value: match[2] }));
    const selected = attrs.find((attr) => attr.name === 'data-src' && /trembed=/i.test(attr.value))
      || attrs.find((attr) => /trembed=/i.test(attr.value));
    if (!selected) continue;
    const parsed = parameters(selected.value, pageUrl);
    if (!parsed?.trembed || !parsed?.trid || !parsed?.trtype) continue;
    options.push({ option: start[1], label: labels.get(start[1]) || '', ...parsed });
  }
  return options;
}

function metaOf(page) {
  const html = page.text;
  const title = plain(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
    || html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const yearText = html.match(/<span\b[^>]*class=["'][^"']*(?:year|date)[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1]
    || html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '';
  const year = yearText.match(/(?:19|20)\d{2}/)?.[0] || '';
  return { title, year, status: page.status, length: html.length, options: optionsOf(html, page.url).length };
}

async function inspect(name, url) {
  const page = await get(url);
  const options = optionsOf(page.text, page.url);
  console.log(`PAGE ${name} ${JSON.stringify({ ...metaOf(page), url: page.url, error: page.error || '' })}`);
  for (const option of options) {
    console.log(`OPTION ${JSON.stringify({ option: option.option, label: option.label, trembed: option.trembed, trid: option.trid, trtype: option.trtype })}`);
  }
  return { page, options };
}

async function probeOption(option, page) {
  const embed = await get(option.url, { headers: { Referer: page.url } });
  console.log(`EMBED ${JSON.stringify({ option: option.option, status: embed.status, length: embed.text.length, trembed: option.trembed, trid: option.trid, trtype: option.trtype, error: embed.error || '' })}`);
  if (embed.status !== 200) return false;
  const frame = [...embed.text.matchAll(/<iframe\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)]
    .map((match) => decode(match[1])).find((value) => /fastream\.to/i.test(value));
  if (!frame) {
    console.log(`NO_FRAME option=${option.option}`);
    return false;
  }
  console.log(`FRAME ${JSON.stringify({ option: option.option, url: frame })}`);
  const extracted = await extractHostStream(frame, page.url, {}).catch(() => null);
  if (!extracted?.url) {
    console.log(`NO_STREAM option=${option.option}`);
    return false;
  }
  console.log(`EXTRACTED ${JSON.stringify({ option: option.option, url: extracted.url, label: extracted.label, height: extracted.height, referer: extracted.referer })}`);
  const verdict = await probeStream({
    url: extracted.url,
    behaviorHints: { proxyHeaders: { request: {
      Referer: extracted.referer || page.url,
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
    } } },
  }, { timeoutMs: 10000 }).catch(() => 'error');
  console.log(`VERDICT ${JSON.stringify({ option: option.option, verdict })}`);
  return verdict === 'ok';
}

async function validate(name, url) {
  const { page, options } = await inspect(name, url);
  if (page.status !== 200 || !options.length) {
    console.log(`STOP ${name} status=${page.status} options=${options.length}`);
    return false;
  }
  // Una sola opción por ficha: suficiente para confirmar la cadena y evita
  // multiplicar peticiones mientras el WAF esté enfriando.
  const ok = await probeOption(options[0], page);
  console.log(`CHAIN ${name} ${ok ? 'ok' : 'not_ok'}`);
  return ok;
}

try {
  // La película es la comprobación nueva; el episodio ya tenía evidencia
  // previa. Si la primera ficha no responde, no se hacen más peticiones.
  const movie = await validate('movie', `${SITE}/pelicula/el-club-de-la-lucha/`);
  if (movie) await validate('episode', `${SITE}/capitulo/breaking-bad-temporada-1-capitulo-1/`);
} catch (error) {
  console.log(`PROBE_ERROR ${String(error?.message || error).slice(0, 300)}`);
}
