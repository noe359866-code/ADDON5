// Desempaquetador de P.A.C.K.E.R. (Dean Edwards) sin eval.
// Entrada: eval(function(p,a,c,k,e,d){...}('PAYLOAD',BASE,COUNT,'DICT'.split('|'),0,{}))
// Sustituye cada token \b<indice en base BASE>\b por su entrada del diccionario.
export function unpackPacker(str) {
  const source = String(str || '');
  const start = source.indexOf('eval(function(p,a,c,k,e,d)');
  if (start === -1) return null;
  const open = source.indexOf("}('", start);
  if (open === -1) return null;
  let j = open + 2;
  const quote = source[j];
  if (quote !== "'" && quote !== '"') return null;
  j += 1;
  let payload = '';
  while (j < source.length) {
    const ch = source[j];
    if (ch === '\\') {
      payload += source[j + 1];
      j += 2;
      continue;
    }
    if (ch === quote) {
      j += 1;
      break;
    }
    payload += ch;
    j += 1;
  }

  const readNum = (s) => {
    let i = s;
    while (i < source.length && (source[i] === ',' || source[i] === ' ')) i += 1;
    let n = 0;
    while (i < source.length && /\d/.test(source[i])) {
      n = n * 10 + (source.charCodeAt(i) - 48);
      i += 1;
    }
    return { n, s: i };
  };
  const readStr = (s) => {
    let i = s;
    while (i < source.length && source[i] !== "'" && source[i] !== '"') i += 1;
    const q = source[i];
    i += 1;
    let out = '';
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === q) break;
      out += ch;
      i += 1;
    }
    return out;
  };

  const base = readNum(j);
  const count = readNum(base.s);
  const dictStr = readStr(count.s);
  const dict = dictStr.split('|');
  // Dean Edwards: los índices del diccionario se escriben en base 36.
  for (let ci = count.n; ci-- > 0;) {
    if (dict[ci]) {
      const word = ci.toString(36);
      payload = payload.replace(new RegExp('\\b' + word + '\\b', 'g'), dict[ci]);
    }
  }
  return payload;
}
