// What `shot --status` prints: what runs, what waits and how busy the machine is. Names of folders and commands, never their arguments.
'use strict';
const os = require('node:os'), { survey, memory, cores, describe, PAGES, ROOM, Pressure } = require('./machine.cjs');

const time = ms => { const s = Math.max(0, ms) / 1000; return s < 10 ? `${s.toFixed(1)} s` : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`; };
const clean = s => String(s ?? '').replace(/[^\x20-\x7e\u00a0-\uffff]/g, '?');
const folder = d => { const h = os.homedir(), s = clean(d); const t = s === h ? '~' : s.startsWith(`${h}/`) ? `~${s.slice(h.length)}` : s; return t.length > 44 ? `...${t.slice(-41)}` : t; };
const who = x => (x.session === x.cwd ? '' : clean(/^[0-9a-f]{8}-/.test(x.session) ? x.session.slice(0, 6) : x.session.slice(0, 12)));
const size = mb => (mb < 1000 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);
const table = rows => { const w = []; for (const r of rows) r.forEach((c, i) => { w[i] = Math.max(w[i] || 0, c.length); }); return rows.map(r => `  ${r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()}\n`).join(''); };

/** state: from the daemon, or null when none runs. */
async function screen(state) {
  const m = await survey(), mem = memory(), now = Date.now(), { ready = [], running = [], waiting = [] } = state ?? {}, mine = new Set(); let t = '';
  if (state) t += `daemon   up ${time(state.up)}, ${state.count.calls} call${state.count.calls === 1 ? '' : 's'} so far (${state.count.warm} found a browser ready), ${ready.length} browser${ready.length === 1 ? '' : 's'} ready now\n`;
  else t += 'daemon   not running. The next `shot` starts it\n';
  const own = new Pressure(); own.sample(); const p = state ? state.pressure : own.recent(), pc = n => `${Math.round(100 * n)}%`;
  t += `machine  ${m ? `cpu ${pc(m.busy)} busy of ${m.threads} threads on ${cores()} cores, ` : ''}${mem.free.toFixed(1)} of ${mem.total.toFixed(1)} GB memory free\n`;
  if (p) t += `waiting  some program waited for the cpu ${pc(p.cpu)} of the last seconds, for the disk ${pc(p.io)}, for memory ${pc(p.memory)}\n`;

  const load = pid => { const b = (m?.browsers ?? []).filter(b => pid && (b.owner === pid || b.line.includes(pid))); if (!b.length) return ''; b.forEach(x => mine.add(x)); return `${b.length > 1 ? `${b.length} browsers` : 'browser'} ${b.reduce((n, x) => n + x.cpu, 0).toFixed(1)} cpu, ${size(b.reduce((n, x) => n + x.mb, 0))}`; };
  ready.forEach(load); // named above
  const runs = (list, more) => { const by = new Map(); for (const x of list) by.set(x.pid, [...(by.get(x.pid) ?? []), x]); return table([...by.values()].map(l => [`${l.length} page${l.length > 1 ? 's' : ''}`, folder(l[0].cwd), who(l[0]), ...more(l[0])])); };
  if (state) t += `\nrunning  ${running.length} of at most ${PAGES} pages\n${runs(running, x => [`for ${time(now - x.since)}`, load(x.pid)])}`;
  if (waiting.length) t += `\nin line  ${waiting.length}${mem.free < ROOM ? ', because memory is short' : ''}\n${runs(waiting, x => [`for ${time(now - x.asked)}`, x.until > now ? `goes in ${time(x.until - now)} at the latest` : 'after its other pages'])}`;
  const rest = (m?.browsers ?? []).filter(b => !mine.has(b));
  if (rest.length) t += `\nother automated browsers\n${table(rest.sort((a, b) => b.cpu - a.cpu).slice(0, 8).map(b => { const o = b.owner > 1 ? describe(b.owner) : { name: 'left behind, its script is gone', cwd: '' }; return [clean(o.name), folder(o.cwd), `for ${time(b.age * 1000)}`, `${b.cpu.toFixed(1)} cpu, ${size(b.mb)}`, `pid ${b.pid}`]; }))}${rest.length > 8 ? `  and ${rest.length - 8} more\n` : ''}`;
  if (m?.others.length) t += `\nother busy programs\n${table(m.others.map(o => [clean(o.name), folder(o.cwd), `${o.cpu.toFixed(1)} cpu`, `pid ${o.pid}`]))}`;
  return t;
}
module.exports = { screen };
