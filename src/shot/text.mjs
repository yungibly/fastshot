// Page content is untrusted. Whatever a page can influence passes through here before it is printed: one line, no control or
// direction characters, limited length, and in quotes unless its alphabet cannot form a sentence.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu;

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

/** A value that a snippet returned or logged, as JSON. The snippet is trusted but what it read from a page is not. */
export function value(v, max = 4000) {
  let s;
  if (typeof v === 'string') s = JSON.stringify(v.toWellFormed());
  else if (typeof v === 'function') s = '[function]';
  else if (typeof v === 'bigint' || typeof v === 'symbol') s = String(v);
  else if (v instanceof Error) return quote(v.message, 400);
  else { try { s = JSON.stringify(v, (k, x) => typeof x === 'bigint' ? String(x) : x) ?? String(v); } catch { s = `[${v?.constructor?.name || 'object'}]`; } }
  s = s.replace(HIDDEN, c => '\\u{' + c.codePointAt(0).toString(16) + '}');
  return s.length > max ? `${s.slice(0, max)}… (${s.length - max} more characters)` : s;
}

/** A message that this tool or Playwright wrote, possibly with page text inside. */
export const plain = (s, max = 300) => { const t = String(s ?? '').replace(/\x1b\[[\d;]*m/g, '').toWellFormed().replace(/\s+/g, ' ').replace(HIDDEN, '').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };
