// Page content is untrusted. Whatever a page can influence passes through here before it is printed: one line, no control or
// direction characters, limited length, and in quotes unless its alphabet cannot form a sentence. Only what a snippet prints may have
// several lines. Then each has a bar in front.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu, COLOUR = /\x1b\[[\d;]*m/g;

/** Free text from a page: "like this". Quotes inside become ', so the closing quote is always ours. */
export function quote(s, max = 160) {
  const t = String(s ?? '').slice(0, max * 8).toWellFormed().replace(/\s+/g, ' ').replace(HIDDEN, '').trim().replace(/"/g, "'"), c = [...t];
  return `"${c.length > max ? c.slice(0, max - 1).join('') + '…' : t}"`;
}
/** An element as tag#id.class: letters, digits and # . - _ only. */
export const element = s => String(s ?? '').replace(/[^\w#.-]/g, '').slice(0, 60) || 'page';
/** An element with its text. */
export const elementWith = (el, text) => element(el) + (text?.trim?.() ? ' ' + quote(text, 28) : '');

/** An address in plain ASCII without spaces: the path for the page's own origin, else with the host. */
export function address(url, base, max = 110) {
  let u; try { u = new URL(url, base); } catch { return quote(url, max); }
  if (/^(data|blob|javascript):$/.test(u.protocol)) return u.protocol + '…';
  let s = u.pathname + u.search; try { const b = new URL(base); if (u.origin !== b.origin && u.host) s = u.protocol + '//' + u.host + s; if (u.protocol === 'file:' && b.protocol === 'file:') { const dir = b.pathname.replace(/[^/]*$/, ''); if (s.startsWith(dir)) s = s.slice(dir.length); } } catch { s = u.href; }
  s = s.replace(/[^\x21-\x7e]/g, c => encodeURIComponent(c.toWellFormed()));
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

const visible = (s, keep = '') => s.replace(HIDDEN, c => keep.includes(c) ? c : '\\u{' + c.codePointAt(0).toString(16) + '}');
const json = v => {
  if (typeof v === 'string') return JSON.stringify(v.toWellFormed());
  if (typeof v === 'function') return '[function]';
  if (typeof v === 'bigint' || typeof v === 'symbol') return String(v);
  try { return JSON.stringify(v, (k, x) => typeof x === 'bigint' ? String(x) : x) ?? String(v); } catch { return `[${v?.constructor?.name || 'object'}]`; }
};
/** A value that a snippet returned or logged, as JSON. The snippet is trusted but what it read from a page is not. */
export const value = v => visible(json(v));

const messages = values => values.map(v => v instanceof Error ? v.message.replace(COLOUR, '') : v), asIs = s => s.toWellFormed().replace(/\r\n/g, '\n');
/**
 * One console.log or the result as the report shows it: {lines, cut}. Usually as JSON. A text with line breaks or quotes in it is easier to
 * read as it is, so then each line gets a bar in front instead of quotes around it. A page can put nothing before the bar.
 */
export function spoken(values, { max, rows }) {
  values = messages(values); const bare = values.some(v => typeof v === 'string' && /[\n"\\]/.test(v));
  const all = values.map(v => bare && typeof v === 'string' ? visible(asIs(v), '\n\t').replace(/\n+$/, '').replaceAll('\t', '  ') : value(v)).join(' ');
  const some = all.slice(0, max).split('\n').slice(0, rows).join('\n'), rest = all.length - some.length, lines = (some.toWellFormed() + (rest ? `… (${rest} more characters)` : '')).split('\n');
  return { lines: bare ? lines.map(l => `| ${l}`) : lines, cut: rest > 0 };
}
/** The same for a file, where nothing is cut: texts as they are, and long JSON in lines, because a line can be too long for whoever reads the file. */
export function whole(values) {
  return messages(values).map(v => {
    const s = typeof v === 'string' ? asIs(v) : json(v);
    if (/^[[{]/.test(s)) try { const o = JSON.parse(s); if (JSON.stringify(o) === s) return visible(inLines(o), '\n'); } catch { /* not JSON */ }
    return visible(s, '\n\t');
  }).join(' ');
}
/** JSON with a line for each entry of what does not fit on one. */
function inLines(v, pad = '') {
  const s = JSON.stringify(v); if (s.length <= 120 || !v || typeof v !== 'object') return s;
  const list = Array.isArray(v), more = pad + ' ', all = list ? v.map(x => inLines(x, more)) : Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inLines(x, more)}`);
  return `${list ? '[' : '{'}\n${all.map(l => more + l).join(',\n')}\n${pad}${list ? ']' : '}'}`;
}

/** A message that this tool or Playwright wrote, possibly with page text inside. */
export const plain = (s, max = 300) => { const t = String(s ?? '').replace(COLOUR, '').toWellFormed().replace(/\s+/g, ' ').replace(HIDDEN, '').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };
