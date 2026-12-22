// The printed report. Every word that a page can influence goes through text.mjs first.
import { quote, element, elementWith, address, spoken, whole, plain } from './text.mjs';
import { join, together } from './labels.mjs';

// Loading node:http for these would cost every run 20 ms.
const ANSWER = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
const n = v => Number.isFinite(v) ? Math.round(v) : 0;
const by = f => f.by && f.by !== f.el ? element(f.by) : 'its own box';
const SAY = {
  'overflow-x': f => f.el === 'page' ? `the page scrolls sideways by ${n(f.px)}px` : `${el(f)} ${f.line ? 'has a line that ' : ''}reaches ${n(f.px)}px past the ${n(f.view)}px viewport`,
  'text-cut': f => `${el(f)} ${f.left ? `${n(f.left)}px off the left edge, cannot be scrolled to` : f.lost ? `${n(f.lost)} of ${n(f.of)} lines hidden by ${by(f)}` : `${n(f.px)}px hidden by ${by(f)}`}`,
  'text-overlap': f => `${el(f)} is under ${elementWith(f.over, f.overText)}`,
  'text-faint': f => `${el(f)} contrast ${Number.isFinite(f.ratio) ? f.ratio.toFixed(1) : '?'}:1`,
  'img-broken': f => `${el(f)} ${address(f.src, f.base)}`, 'img-pending': f => `${el(f)} ${address(f.src, f.base)}`, 'img-no-size': f => `${el(f)} ${address(f.src, f.base)}`,
  'img-stretched': f => `${el(f)} is ${n(f.from?.[0])}x${n(f.from?.[1])}, drawn at ${n(f.at?.[2])}x${n(f.at?.[3])}`,
  'loading': f => `${el(f)} is still showing`,
};
const el = f => elementWith(f.el, f.text);
/** Findings as {kind, text, at, key}. The key leaves out numbers, so that a moved element is still the same finding. */
function layout(shot, base) {
  return shot.findings.filter(f => f && Object.hasOwn(SAY, f.kind)).map(f => { const at = Array.isArray(f.at) ? f.at.map(n) : [0, 0]; return { kind: f.kind, text: SAY[f.kind]({ ...f, base }), at, key: `${f.kind} ${el(f).replace(/\d+/g, '#')}` }; });
}
function events(job, base) {
  const seen = new Map();
  for (const e of job.errors) {
    const where = e.where?.url && /^(https?|file):/.test(e.where.url) ? `  ${address(e.where.url.replace(/[?#].*$/, ''), base, 80)}:${n(e.where.line)}` : '';
    const text = e.kind === 'failed' ? `${element(e.method)} ${address(e.url, base)} ${element(e.why)}` : quote(e.text, 200) + where, k = e.kind + text;
    if (seen.has(k)) seen.get(k).times++; else seen.set(k, { kind: e.kind, text, key: k.replace(/\d+/g, '#'), times: 1 });
  }
  return [...seen.values()].map(e => ({ ...e, text: e.text + (e.times > 1 ? `  (${e.times} times)` : '') }));
}
/** Everything found in one shot, in the order it is reported within a kind. */
function findings(job, s) {
  const base = job.target.url, list = [...events(job, base), ...layout(s, base)], say = (kind, text) => list.push({ kind, text, key: kind });
  if (s.status >= 400) list.push({ kind: 'HTTP', text: `the server answered ${n(s.status)}`, key: 'HTTP', top: true });
  if (s.flat) say('blank', `the whole picture is ${s.flat}`);
  if (s.settled?.busy) { /* once for all of them, see below */ } else if (s.settled && !s.settled.settled) say('not settled', `after ${(s.settled.spentMs / 1000).toFixed(0)} s: ${s.settled.reason}`);
  else if (s.settled?.moving) s.settled.steps ? say('mid-movement', `a script moves ${element(s.settled.moving)} by one step per frame, and after 3 s it had not arrived. If it should: --do 'wait(3000)'`) : say('still moving', `a script was still moving ${element(s.settled.moving)} after 3 s`);
  if (job.size.phone && s.view?.[0] > job.size.width * 1.2) say('no viewport tag', `without <meta name=viewport> a phone lays the page out ${n(s.view[0])}px wide and shrinks it`);
  if (s.unchecked) say('not checked', 'the page did not answer the layout check');
  return list;
}
export const findingKeys = (job, shot) => findings(job, shot).slice(0, 100).map(f => ({ key: f.key, text: `${f.kind}: ${f.text}` }));

const ORDER = ['page error', 'console error', 'failed', 'blank', 'not settled', 'still moving', 'mid-movement', 'no viewport tag', 'overflow-x', 'text-cut', 'text-overlap', 'text-faint', 'img-broken', 'img-pending', 'img-no-size', 'img-stretched', 'loading', 'not checked'];
export const clock = t => { const d = new Date(t), old = Date.now() - t > 18 * 3600e3; return (old ? `${d.getMonth() + 1}/${d.getDate()} ` : '') + d.toTimeString().slice(0, 5); };

// What the snippets logged and returned. Jobs that say the same are one, without a name.
const LOGS = 30, SAID = [['log', { max: 1000, rows: 20 }, j => j.logs], ['result', { max: 4000, rows: 60 }, j => j.result === undefined || foreign(j.result) ? [] : [[j.result]]]];
function said(jobs) {
  return SAID.map(([what, most, pick]) => {
    const all = jobs.map(j => ({ what, most, list: pick(j), more: what === 'log' && j.unkept || 0, name: jobs.length > 1 ? join(j.parts) : '' })).filter(s => s.list.length), text = s => s.list.map(v => spoken(v, { max: Infinity, rows: Infinity }).lines.join('\n')).join('\n');
    return all.length > 1 && all.length === jobs.length && all.every(s => text(s) === text(all[0])) ? [{ ...all[0], name: '' }] : all;
  });
}
/** All of it for a file, if the report leaves anything out, else null. */
export function uncut(jobs) {
  const all = said(jobs).flat(); if (!all.some(s => s.list.length > LOGS || s.list.some(v => spoken(v, s.most).cut))) return null;
  const head = (s, t) => `[${s.name ? `${s.name}: ` : ''}${t}]\n`;
  return all.flatMap(s => [...s.list.map((v, i) => head(s, s.what === 'log' ? `log ${i + 1}` : s.what) + whole(v) + '\n'), ...s.more ? [head(s, `${s.more} more logs were not kept`)] : []]).join('\n');
}

/** targets: what was shot. again: {time, other, command} for a repeated run. jobs, the arranged sheet, text: the file with what uncut() gave, and the run's facts -> the report's text. */
export function report({ targets = [], again, jobs, sheet, seconds, waited = 0, share = 1, opts, notes = [], files = [], problem, text }) {
  const out = [], shots = jobs.flatMap(j => j.shots.map(s => Object.assign(s, { job: j }))), looked = shots.filter(s => !s.frame || s === s.job.shots.at(-1));
  const add = (left, text) => out.push([left, text]);
  const count = shots.length;
  if (sheet) out.push(`${sheet.path}  ${sheet.note ? sheet.note + ', ' : ''}${sheet.width}x${sheet.height}${Math.abs(sheet.scale - 1) > .001 ? ` at ${Math.round(sheet.scale * 100)}%` : ''}, ${count} shot${count === 1 ? '' : 's'}, ${seconds.toFixed(1)}s`);
  else out.push(`no picture  ${plain(problem || 'nothing could be shot', 200)}, ${seconds.toFixed(1)}s`);
  // What this is a picture of, first of all: in a shared folder it may be somebody else's page.
  const place = t => t.match(/^https?:\/\/[^/]+|^file:.*\//)?.[0], list = [...new Set(targets)], first = place(list[0] ?? '');
  if (list.length) add(list.length > 1 ? 'targets' : 'target', list.slice(0, 8).map((t, i) => i && first && place(t) === first ? t.slice(first.length) || '/' : t).join(', ') + (list.length > 8 ? ` and ${list.length - 8} more` : ''));
  if (again) add('again', `the command of ${clock(again.time)}${again.other ? ', given by ANOTHER SESSION' : ''}: ${again.command}`);
  if (sheet?.dropped) add('note', `${sheet.dropped} more pictures did not fit. They are beside the sheet`);

  // One name for a set of shots: the kind alone when it is all of them, the job's name when it is the whole job.
  const nameOf = set => {
    if (jobs.length === 1 && shots.length < 2) return '';
    const whole = jobs.filter(j => { const l = looked.filter(s => s.job === j); return l.length && l.every(s => set.has(s)); });
    if (whole.length === jobs.length) return '';
    const rest = [...set].filter(s => !whole.includes(s.job));
    return rest.length || !whole.length ? together([...set].map(s => s.parts)) : together(whole.map(j => j.parts));
  };

  // A page that the server could not give is no picture of the page.
  const answers = new Map(); for (const s of looked) if (s.status >= 400) { const k = n(s.status); answers.set(k, (answers.get(k) || new Set()).add(s)); }
  for (const [k, set] of answers) { const who = nameOf(set); add(`HTTP ${k}`, `${who ? `${who}: ` : ''}the server answered ${k}${ANSWER[k] ? ` ${ANSWER[k]}` : ''}, so this is probably not the page you want`); }

  // Failures first.
  const failed = new Map();
  for (const j of jobs) if (j.failure) { const t = `${j.failure.kind}\n${j.failure.statement ? plain(j.failure.statement, 160) + '\n' : ''}${j.failure.text}`; failed.has(t) ? failed.get(t).push(j) : failed.set(t, [j]); }
  for (const [t, list] of failed) { const [kind, ...rest] = t.split('\n'), who = list.length === jobs.length ? '' : together(list.map(j => j.parts)); rest.forEach((r, i) => add(i ? '' : kind, (i ? '  ' : who ? `${who}: ` : '') + plain(r, 600))); }

  // Pages that had to wait for a processor. It is nobody's fault here, so it is said once, with what it did to the pictures.
  const early = looked.filter(s => s.settled?.busy), slowed = jobs.some(j => { const w = j.waited?.(); return w && w.lost > 2000 && w.lost > w.took / 2; });
  if (early.length || slowed) {
    const names = nameOf(new Set(early)), cut = jobs.some(j => j.failure && j.failure.kind !== 'not loaded');
    add('busy machine', `this run got a processor only about ${Math.max(1, Math.round(100 * share))}% of the time it wanted one. ${early.length ? `${names ? `${names} ${early.length > 1 ? 'were' : 'was'} taken` : 'The pictures were taken'} before the page was ready, because the time for the call ran out. Take ${early.length > 1 ? 'those' : 'that one'} again when less is running (shot --status)` : cut ? 'What failed may only have needed more time' : `So it took longer${looked.every(s => s.settled?.settled) ? ', and still waited until each page was ready' : ''}`}`);
  }

  // What the snippet returned and logged.
  for (const all of said(jobs)) {
    for (const s of all) s.list.slice(0, LOGS).forEach((v, i) => {
      const { lines } = spoken(v, s.most), left = i ? '' : s.what, who = s.name && `${s.name}: `;
      if (who && lines.length > 1) { add(left, who.trim()); for (const l of lines) add('', l); } else lines.forEach((l, k) => add(k ? '' : left, who + l));
    });
    const more = Math.max(0, ...all.map(s => s.list.length + s.more - LOGS)); if (more) add('', `and ${more} more`);
  }
  if (text) add('uncut', `${text} has all that --do logged and returned`);

  // Findings: the same one in several shots is one line.
  const all = new Map();
  const put = (shot, f, i = 0) => { const k = f.kind + '\n' + f.text; let e = all.get(k); if (!e) all.set(k, e = { ...f, i, shots: new Set(), fresh: false }); e.shots.add(shot); if (shot.base && !shot.base.findings?.some(b => b.key === f.key)) e.fresh = true; };
  const fixed = new Map();
  for (const s of looked) {
    const list = findings(s.job, s);
    list.forEach((f, i) => put(s, f, i));
    if (s.base?.findings && !s.job.failure) for (const b of s.base.findings) if (!list.some(f => f.key === b.key)) (fixed.get(b.text) || fixed.set(b.text, new Set()).get(b.text)).add(s);
  }
  const groups = new Map();
  for (const e of [...all.values()].filter(e => !e.top).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.fresh - a.fresh || a.i - b.i)) { const who = nameOf(e.shots), k = who + '\n' + e.kind; groups.has(k) ? groups.get(k).push(e) : groups.set(k, [e]); }
  const lines = [...groups].map(([k, list]) => ({ who: k.split('\n')[0], kind: k.split('\n')[1], list })), clean = looked.filter(s => ![...all.values()].some(e => e.shots.has(s)) && !s.unchecked && !s.missing);
  let before = null;
  for (const { who, kind, list } of [...lines.filter(l => !l.who), ...lines.filter(l => l.who).sort((a, b) => a.who < b.who ? -1 : a.who > b.who ? 1 : 0)]) {
    list.slice(0, 3).forEach((e, i) => { const t = (e.fresh ? 'NEW ' : '') + (who ? `${kind}: ` : '') + e.text + (e.at ? ` (at ${e.at[0]},${e.at[1]})` : ''); add(who ? (who === before ? '' : who) : i ? '' : kind, t); before = who; });
    if (list.length > 3) add('', `and ${list.length - 3} more ${kind}`);
  }
  if (looked.length && clean.length) add(clean.length === looked.length ? (looked.length > 1 ? 'all' : 'page') : clean.length > 1 ? 'all others' : nameOf(new Set(clean)) || 'page', jobs.some(j => j.failure) ? 'nothing else found' : 'nothing found');
  [...fixed].slice(0, 3).forEach(([t, set], i) => { const who = nameOf(set); add(i ? '' : 'FIXED', (who ? `${who}: ` : '') + plain(t, 300)); });
  if (fixed.size > 3) add('', `and ${fixed.size - 3} more`);

  // Facts about the pictures.
  const facts = (left, pick, tail = '') => { const m = new Map(); for (const s of looked) { const t = pick(s); if (t) m.has(t) ? m.get(t).add(s) : m.set(t, new Set([s])); } if (!m.size) return; const items = [...m].map(([t, set]) => [nameOf(set), t].filter(Boolean).join(' ')); add(left, items.slice(0, 4).join('; ') + (items.length > 4 ? `; and ${items.length - 4} more` : '') + tail); };
  if (opts.at) facts('close-up', s => s.count > 1 ? `the first visible of ${n(s.count)} matches` : s.count === 1 && '1 match');
  if (!opts.at && !opts.full) facts('below the fold', s => { if (s.full) return '';  const m = n(s.page?.[1]) - n(s.view?.[1]); return m > 8 && `${m}px`; }, ' more (--full)');
  if (!opts.at) facts('scrolls inside', s => s.inner && `${element(s.inner.el)} hides ${n(s.inner.more)}px more`);
  if (!opts.themesGiven && looked.some(s => s.dark === true)) add('themes', 'the page has dark rules (-t light,dark)');
  const moved = [...new Set(jobs.map(j => j.landed && !sameplace(j.landed, j.target.url) && address(j.landed, j.target.url)).filter(Boolean))]; if (moved.length) add('redirected', `to ${moved.slice(0, 3).join(', ')}`);
  for (const g of (sheet?.same || []).slice(0, 4)) add('identical', together(g.map(s => s.parts), 6).replaceAll(' + ', ' = '));

  // Since the last run.
  const known = shots.filter(s => s.changes);
  if (known.length) {
    const same = known.filter(s => !s.changes.length), diff = known.filter(s => s.changes.length), left = `since ${clock(Math.min(...known.map(s => s.base.time)))}`;
    const set = l => { const w = nameOf(new Set(l)); return w ? w + ' ' : ''; };
    if (!diff.length) add(left, `${known.length === shots.length ? '' : set(same)}identical`.trim());
    else {
      const m = new Map(); for (const s of diff) { const t = [...(s.grown ? [`the page is ${Math.abs(s.grown)}px ${s.grown > 0 ? 'taller' : 'shorter'}`] : []), ...s.changes.filter(c => c.at).slice(0, 3).map(c => `${elementWith(c.el, c.text)} (${c.at.map(n).join(',').replace(/^(-?\d+,-?\d+),(\d+),(\d+)$/, '$1 $2x$3')})${c.again ? ' as last time, so it may differ on every run' : ''}`)].join('; ') + (s.changes.length > 3 ? `; and ${s.changes.length - 3} more areas` : ''); m.has(t) ? m.get(t).push(s) : m.set(t, [s]); }
      [...m].slice(0, 6).forEach(([t, l], i) => add(i ? '' : left, `${set(l)}changed: ${t}`)); if (m.size > 6) add('', `and ${m.size - 6} more shots changed`);
      if (same.length) add('', `${set(same) || ''}identical`);
    }
  }
  if (opts.changed && known.length < shots.length) add('note', known.length ? `no earlier run to compare with for ${together(shots.filter(s => !s.changes).map(s => s.parts))}` : 'no earlier run to compare with. The next one will compare with this');
  for (const t of new Set([...notes, ...jobs.flatMap(j => j.notes)])) add('note', plain(t, 300));
  if (waited >= 1) add('waited', `${waited.toFixed(0)} s for the browsers of other runs (shot --status shows them)`);
  if (files.length) add('full size', `${files.slice(0, 6).join(files.some(f => f.includes(' to ')) ? ', ' : ' ')}${files.length > 6 ? ` and ${files.length - 6} more` : ''}, beside the sheet`);

  const width = Math.min(30, Math.max(...out.filter(Array.isArray).map(l => l[0].length), 12));
  return out.map(l => Array.isArray(l) ? `${l[0].padEnd(width)}  ${l[1]}`.trimEnd() : l).join('\n') + '\n';
}
/** A Playwright object (a Response, a Locator) is the left-over of an action, not an answer. */
const foreign = v => v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null && !(v instanceof Date) && !(v instanceof Error);
const sameplace = (a, b) => { try { const [x, y] = [new URL(a), new URL(b)], p = u => u.pathname.replace(/\/(index\.html)?$/, ''); return x.host === y.host && p(x) === p(y); } catch { return true; } };
