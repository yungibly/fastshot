// Command line: options, brace expansion, targets, sizes. Throws Usage for anything that is a bad argument.
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { resolve, dirname, basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export class Usage extends Error {}

export const MAX_JOBS = 48;
const NAMED = {
  desktop: { width: 1440, height: 900, scale: 1 },
  phone: { width: 390, height: 844, scale: 2 },
  tablet: { width: 820, height: 1180, scale: 2 },
};
const PHONE_MAX = 500; // CSS px: at or below this width a size is a phone

// option -> [canonical name, takes a value]
const OPTIONS = {
  '--do': ['do', true], '--at': ['at', true], '--room': ['room', true], '--full': ['full', false], '-s': ['sizes', true], '--size': ['sizes', true], '--sizes': ['sizes', true],
  '-t': ['themes', true], '--theme': ['themes', true], '--themes': ['themes', true], '--changed': ['changed', false], '--smooth': ['smooth', false],
  '-o': ['out', true], '--out': ['out', true], '--output': ['out', true], '-h': ['help', false], '--help': ['help', false], '--version': ['version', false],
};
const EXAMPLE = {
  do: `shot :5173 --do 'page.click("text=Menu")'`, at: `shot :5173 --at '.card'`, room: `shot :5173 --at '.card' --room 120`, full: 'shot :5173 --full', sizes: 'shot :5173 -s desktop,390x844@3',
  themes: 'shot :5173 -t light,dark', changed: 'shot again --changed', smooth: 'shot :5173 --smooth', out: 'shot :5173 -o .shot/mine.png', help: 'shot --help', version: 'shot --version',
};
// Options people know from other tools, and what does the same job here.
const HABIT = [
  [/^--?(wait|delay|timeout|sleep|wait-?for.*|network-?idle|selector-to-wait-for)$/i, 'do', `No wait option: shot waits by itself. For a timer or a game use wait(ms) in --do`, `shot :5173 --do 'wait(3000)'`],
  [/^--?(full-?page|whole|long)$/i, 'full'], [/^--?(selector|element|clip|crop|locator|zoom)$/i, 'at'], [/^--?(margin|padding|pad|around|space)$/i, 'room'],
  [/^--?(viewport.*|width|height|w|dims|device|resolution|window-size)$/i, 'sizes'], [/^--?(mobile|phone)$/i, 'sizes', '', 'shot :5173 -s phone'], [/^--?(desktop)$/i, 'sizes', '', 'shot :5173 -s desktop'],
  [/^--?(dark|dark-mode)$/i, 'themes', '', 'shot :5173 -t dark'], [/^--?(color-?scheme|scheme|mode)$/i, 'themes'],
  [/^--?(js|eval|script|exec|run|action|actions|click|type|press|e|code)$/i, 'do'], [/^--?(diff|compare|baseline)$/i, 'changed'], [/^--?(path|file|save|dest|dir)$/i, 'out'], [/^--?(\d*fps|framerate|frame-rate|full-?rate)$/i, 'smooth'],
];

const distance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
  return d[a.length][b.length];
};
const spelled = { do: '--do', at: '--at', room: '--room', full: '--full', sizes: '-s', themes: '-t', changed: '--changed', smooth: '--smooth', out: '-o', help: '--help', version: '--version' };

function unknown(opt) {
  const habit = HABIT.find(([re]) => re.test(opt));
  let name = habit?.[1], note = habit?.[2] || '', example = habit?.[3];
  if (!name) name = OPTIONS[Object.keys(OPTIONS).filter(o => o.length > 2).sort((a, b) => distance(opt, a) - distance(opt, b))[0]][0];
  return new Usage(`unknown option ${opt}. ${note || `Closest: ${spelled[name]}`}\nexample: ${example || EXAMPLE[name]}`);
}

/** Finds the sheet path before anything is checked, so that a stale sheet can be deleted even when the arguments are wrong. */
export function peekOut(argv) {
  for (let i = 0; i < argv.length; i++) {
    const [k, ...v] = argv[i].split('=');
    if (OPTIONS[k]?.[0] === 'do' && !v.length) { i++; continue; }
    if (OPTIONS[k]?.[0] === 'out') return v.length ? v.join('=') : argv[i + 1];
  }
}

export function parseArgs(argv) {
  const o = { targets: [], again: false };
  let rest = argv;
  if (argv[0] === 'again') { o.again = true; rest = argv.slice(1); }
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--') { o.targets.push(...rest.slice(i + 1)); break; }
    if (!a.startsWith('-') || a === '-') { o.targets.push(a); continue; }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1, key = eq > 0 ? a.slice(0, eq) : a, def = Object.hasOwn(OPTIONS, key) && OPTIONS[key];
    if (!def) throw unknown(key);
    const [name, takes] = def;
    if (!takes) { if (eq > 0) throw new Usage(`${key} takes no value\nexample: ${EXAMPLE[name]}`); o[name] = true; continue; }
    const value = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (value === undefined) throw new Usage(`${key} needs a value\nexample: ${EXAMPLE[name]}`);
    o[name] = value;
  }
  if (o.sizes !== undefined) parseSizes(o.sizes);
  if (o.themes !== undefined) parseThemes(o.themes);
  if (o.room !== undefined && !/^\d{1,4}$/.test(o.room)) throw new Usage(`--room needs the CSS px to show around the element of --at, got ${JSON.stringify(o.room)}\nexample: ${EXAMPLE.room}`);
  if (o.out !== undefined && !/[^/]\.png$/i.test(o.out)) throw new Usage(`-o needs a file name that ends in .png, got ${JSON.stringify(o.out)}\nexample: ${EXAMPLE.out}`);
  return o;
}

export function parseSizes(list) {
  const seen = new Map();
  for (const s of list.split(',').map(x => x.trim()).filter(Boolean)) {
    let v = Object.hasOwn(NAMED, s) && NAMED[s];
    if (!v) {
      const m = s.match(/^(\d{2,5})x(\d{2,5})(?:@(\d(?:\.\d+)?)x?)?$/i);
      if (!m) throw new Usage(`unknown size ${JSON.stringify(s)}. Use desktop, phone, tablet or WxH[@scale]\nexample: ${EXAMPLE.sizes}`);
      const width = +m[1], height = +m[2], known = Object.values(NAMED).find(n => n.width === width && n.height === height);
      v = { width, height, scale: m[3] ? +m[3] : known?.scale ?? (width <= PHONE_MAX ? 2 : 1) };
      if (width > 8000 || height > 8000 || v.scale < .5 || v.scale > 4) throw new Usage(`size ${s} is out of range: at most 8000 px a side, scale 0.5 to 4\nexample: ${EXAMPLE.sizes}`);
    }
    const name = Object.keys(NAMED).find(k => ['width', 'height', 'scale'].every(p => NAMED[k][p] === v[p])) || `${v.width}x${v.height}` + (m2(v) ? `@${v.scale}` : '');
    seen.set(name, { ...v, name, phone: v.width <= PHONE_MAX });
  }
  if (!seen.size) throw new Usage(`-s needs at least one size\nexample: ${EXAMPLE.sizes}`);
  return [...seen.values()];
}
const m2 = v => v.scale !== (v.width <= PHONE_MAX ? 2 : 1);

export function parseThemes(list) {
  const t = [...new Set(list.split(',').map(x => x.trim()).filter(Boolean))], bad = t.find(x => x !== 'light' && x !== 'dark');
  if (bad !== undefined || !t.length) throw new Usage(`unknown theme ${JSON.stringify(bad ?? list)}. Use light, dark or light,dark\nexample: ${EXAMPLE.themes}`);
  return t;
}

/** `{a,b}` and `{1..3}` as unquoted bash would expand them. `\{` keeps a brace. */
export function expand(s) {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] !== '{') continue;
    let depth = 0, cut = [i], end = -1;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '{') depth++; else if (s[j] === '}' && --depth === 0) { end = j; break; } else if (s[j] === ',' && depth === 1) cut.push(j);
    }
    if (end < 0) continue;
    cut.push(end);
    let parts = cut.slice(1).map((c, k) => s.slice(cut[k] + 1, c));
    const range = parts.length === 1 && parts[0].match(/^(-?\d+)\.\.(-?\d+)$/);
    if (range) { const [a, b] = [+range[1], +range[2]]; if (Math.abs(a - b) > 500) throw new Usage(`${s} expands to too many targets`); parts = Array.from({ length: Math.abs(b - a) + 1 }, (_, k) => String(a + Math.sign(b - a) * k)); }
    if (parts.length < 2 && !range) continue;
    const pre = s.slice(0, i), post = s.slice(end + 1), out = [];
    for (const p of parts) { out.push(...expand(p + post).map(x => pre + x)); if (out.length > 500) throw new Usage(`${s.slice(0, 80)} expands to too many targets`); }
    return out;
  }
  return [s];
}

const isFile = p => { try { return statSync(p); } catch { return null; } };
const filePage = p => { const st = isFile(p); if (!st) return null; if (!st.isDirectory()) return p; const index = join(p, 'index.html'); return existsSync(index) ? index : null; };

/** The file that a target names and the query and hash after it. A name that really contains ? or # wins over reading those as a query. */
function splitFile(t, cwd) {
  for (const cut of [t.length, ...[...t.matchAll(/[?#]/g)].map(m => m.index).reverse()]) { const page = t.slice(0, cut).trim() && filePage(resolve(cwd, t.slice(0, cut))); if (page) return { page, path: t.slice(0, cut), tail: t.slice(cut) }; }
  return null;
}

/** A target with its braces expanded and resolved. Braces that belong to the name of a file on disk stay. */
export function expandTarget(t, cwd) {
  const file = /[{]/.test(t) ? splitFile(t, cwd) : null;
  return (file ? expand(file.tail).map(tail => file.path + tail) : expand(t)).map(x => resolveTarget(x, cwd));
}

/** One target as typed -> {url} or {error}. A missing file is a page that did not load, not a bad argument, so the other targets still run. */
export function resolveTarget(raw, cwd) {
  const t = raw.trim();
  if (!t) return { raw, error: 'the target is empty' };
  if (/^(https?|file|data|about):/i.test(t)) { try { return { raw, url: new URL(t).href }; } catch { return { raw, error: 'not a valid URL' }; } }
  if (/^:\d{1,5}(?=$|[/?#])/.test(t)) return guess(raw, `http://localhost${t}`);
  const file = splitFile(t, cwd); if (file) return fromUrl(raw, pathToFileURL(file.page).href + file.tail);
  const cut = t.search(/[?#]/), path = cut < 0 ? t : t.slice(0, cut);
  if (/^(localhost|\[[0-9a-f:]+\]|\d{1,3}(\.\d{1,3}){3})(:\d{1,5})?(?=$|[/?#])/i.test(t)) return guess(raw, `http://${t}`);
  if (/^[\w-]+(\.[\w-]+)*:\d{1,5}(?=$|[/?#])/.test(t)) return guess(raw, `http://${t}`);
  if (/^([a-z0-9-]+\.)+[a-z]{2,}(?=$|[/?#])/i.test(t) && !/\.(html?|svg|xhtml|php|png|jpe?g|gif|webp|pdf|md|txt|js|mjs|tsx?|jsx|vue|svelte)$/i.test(path)) return fromUrl(raw, `https://${t}`);
  return { raw, error: `no file ${JSON.stringify(path)} in ${cwd}${near(resolve(cwd, path))}` };
}
const fromUrl = (raw, s) => { try { return { raw, url: new URL(s).href }; } catch { return { raw, error: 'not a valid URL' }; } };
/** The scheme was not typed, so it may turn out to be https. */
const guess = (raw, s) => ({ ...fromUrl(raw, s), guessed: true });
function near(p) {
  try {
    const b = basename(p).toLowerCase(), hit = readdirSync(dirname(p)).filter(f => /\.(html?|svg|xhtml)$/i.test(f)).map(f => [distance(b, f.toLowerCase()), f]).sort((x, y) => x[0] - y[0])[0];
    return hit && hit[0] <= Math.max(3, b.length / 2) ? `. Closest: ${JSON.stringify(hit[1])}` : '';
  } catch { return ''; }
}

export function readSnippet(value, cwd, stdin = () => readFileSync(0, 'utf8')) {
  if (value === '-') return stdin();
  if (/^[^\n;(){}`'"]+\.[cm]?js$/.test(value)) { try { return readFileSync(resolve(cwd, value), 'utf8'); } catch (e) { throw new Usage(`--do ${value}: ${e.code === 'ENOENT' ? 'no such file' : e.message}\nexample: ${EXAMPLE.do}`); } }
  return value;
}
