// Escaneo mínimo de HTML por expresiones regulares (sin DOM): los
// proveedores latinos leen buscadores, pestañas y iframes del HTML del
// servidor, como ya hacen DramaHQ o Movy con matchAll sobre el markup.
// No pretende ser un parser: solo anclas e iframes bien formados.
import { plain } from './provider-common.js';

const ATTR_RE = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g;

export function parseAttrs(tagInner) {
  const attrs = {};
  ATTR_RE.lastIndex = 0;
  let match;
  while ((match = ATTR_RE.exec(String(tagInner || '')))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

/** [{ href, inner, text, attrs, index }] de cada <a>…</a> del documento. */
export function scanAnchors(html) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match;
  const text = String(html || '');
  while ((match = re.exec(text))) {
    const attrs = parseAttrs(match[1]);
    out.push({
      href: attrs.href || '',
      inner: match[2] || '',
      text: plain(match[2] || ''),
      attrs,
      index: match.index,
    });
  }
  return out;
}

/** src de cada <iframe> (con entidades resueltas por el llamante si quiere). */
export function scanIframes(html) {
  const out = [];
  const re = /<iframe\b([^>]*)>/gi;
  let match;
  const text = String(html || '');
  while ((match = re.exec(text))) {
    const attrs = parseAttrs(match[1]);
    if (attrs.src) out.push({ src: attrs.src, attrs, index: match.index });
  }
  return out;
}
