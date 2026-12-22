// Names for shots: only what differs between them. A label is a list of parts, [size, theme, target, name], '' where all agree.
import { plain } from './text.mjs';

const text = s => { try { s = decodeURIComponent(s); } catch { /* keep it as it is */ } return plain(s, 40); };

/** One short name for each target: the path, one query value or the hash, whichever tells them apart; else all that differ. */
export function targetLabels(targets) {
  if (targets.length < 2) return targets.map(() => '');
  const urls = targets.map(t => { try { return t.url ? new URL(t.url) : null; } catch { return null; } });
  const good = urls.filter(Boolean), sets = {};
  const paths = urls.map(u => u && (good.every(g => g.host === u.host) ? '' : u.host) + u.pathname), dir = shared(paths.filter(Boolean));
  sets.path = paths.map(p => p === null ? null : text(p.slice(dir.length) || p.split('/').filter(Boolean).at(-1) || '/').replace(/\.html?$/, '') || '/');
  for (const k of new Set(good.flatMap(u => [...u.searchParams.keys()]))) sets['?' + k] = urls.map(u => u && (u.searchParams.has(k) ? plain(`${k}${u.searchParams.get(k) ? '=' + u.searchParams.get(k) : ''}`, 40) : ''));
  sets.hash = urls.map(u => u && (u.hash ? text(u.hash) : ''));
  const differ = Object.values(sets).filter(v => new Set(v.filter(x => x !== null)).size > 1);
  const enough = differ.find(v => { const w = v.filter(x => x !== null); return new Set(w).size === w.length && w.every(Boolean); });
  const label = i => enough ? enough[i] : differ.map(v => v[i]).filter(Boolean).join(' ');
  return targets.map((t, i) => urls[i] ? label(i) || sets.path[i] : plain(t.raw, 40));
}
/** The folders that all paths share. */
function shared(paths) {
  if (!paths.length) return '';
  let d = paths[0].slice(0, paths[0].lastIndexOf('/') + 1);
  while (d && !paths.every(p => p.startsWith(d))) d = d.slice(0, d.slice(0, -1).lastIndexOf('/') + 1);
  return d.length > 1 ? d : '';
}

/** Parts may come from a page: its address, or a title that a snippet used as a name. */
const clean = parts => parts.map(p => plain(p ?? '', 60)), comma = parts => parts.filter(Boolean).join(', ');
export const join = parts => comma(clean(parts));

/** Several labels as one: `desktop, light + dark` when they differ in one part, else a list. */
export function together(list, max = 4) {
  if (list.length < 2) return join(list[0] || []);
  const n = Math.max(...list.map(p => p.length)), at = [...Array(n).keys()].filter(i => new Set(list.map(p => p[i])).size > 1);
  list = list.map(clean);
  const some = a => a.length > max ? `${a.slice(0, max - 1).join(' + ')} + ${a.length - max + 1} more` : a.join(' + ');
  if (at.length === 1) return comma(list[0].map((v, i) => i === at[0] ? some(list.map(p => p[i] || 'end')) : v));
  // Every combination of two parts: `desktop + phone, light + dark`.
  const sets = [...Array(n).keys()].map(i => [...new Set(list.map(p => p[i]))]), all = sets.reduce((k, s) => k * s.length, 1);
  if (all === list.length && new Set(list.map(p => p.join('\n'))).size === all) return comma(sets.map(some));
  return some(list.map(comma)).replaceAll(' + ', ' | ');
}
