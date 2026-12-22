// What the machine is doing: cores, memory, pressure, and which browsers run for whom. Reads /proc only; without it (macOS) the numbers are missing.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const read = f => { try { return fs.readFileSync(f, 'latin1'); } catch { return ''; } };

/** Real cores: two threads of one core do not draw twice as fast. */
function cores() {
  const all = os.availableParallelism(), seen = new Set(); let chip = '';
  for (const l of read('/proc/cpuinfo').split('\n')) if (l.startsWith('physical id')) chip = l; else if (l.startsWith('core id')) seen.add(chip + l);
  return Math.max(1, Math.min(all, seen.size || all));
}

// For tests: {"free": GB of memory to pretend, "wait": ms that a page waits at most}
const pretend = (() => { try { return JSON.parse(process.env.SHOT_TEST); } catch { return null; } })() ?? {};

/** Free and total memory in GB. */
function memory() { const m = read('/proc/meminfo'), n = k => +new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(m)?.[1] / 2 ** 20; return m ? { free: pretend.free ?? n('MemAvailable'), total: n('MemTotal') } : { free: os.freemem() / 2 ** 30, total: os.totalmem() / 2 ** 30 }; }

/** Share of time (0 to 1) in which something waited for the cpu, the disk or memory. sample() keeps a short history, recent() reads it. */
class Pressure {
  constructor(span = 2000) { this.span = span; this.log = []; }
  sample(now = performance.now()) {
    const v = {}; for (const k of ['cpu', 'io', 'memory']) { const t = /^some .*total=(\d+)/m.exec(read(`/proc/pressure/${k}`)); if (t) v[k] = t[1] / 1000; }
    if (this.log.length && now - this.log.at(-1).now < 50) return; this.log.push({ now, v }); while (this.log.length > 2 && this.log[1].now <= now - this.span) this.log.shift();
  }
  recent() { const a = this.log[0], b = this.log.at(-1); if (!b || !('cpu' in b.v)) return null; const o = {}; for (const k in b.v) o[k] = b.now > a.now ? Math.min(1, (b.v[k] - a.v[k]) / (b.now - a.now)) : +/avg10=([\d.]+)/.exec(read(`/proc/pressure/${k}`))?.[1] / 100; return o; }
}

// How many pages are drawn at once: twice the cpu threads. With 4 threads and 7 calls for 24 pictures each, 16 pages at once starved
// each other: one call in seven lost pictures. 8, 6 and 4 lost none. With 7 calls for 2 pictures 8 was as quick as 16 on average,
// 6 and 4 were slower. In short memory only one is, until the others have waited long enough (turns.cjs).
const PAGES = +process.env.SHOT_MAX_PAGES || Math.max(4, 2 * os.availableParallelism());
const ROOM = 1.5; // GB. A browser with a big page takes about half of one
const fits = busy => busy < PAGES && (busy < 1 || memory().free > ROOM);

const DRIVEN = /^--?(remote-debugging-pipe|remote-debugging-port=\d+|juggler-pipe|inspector-pipe)$/;
function processes() {
  const all = new Map(), uptime = parseFloat(read('/proc/uptime'));
  let list = []; try { list = fs.readdirSync('/proc'); } catch { return all; }
  for (const pid of list) {
    if (!/^\d+$/.test(pid)) continue; const s = read(`/proc/${pid}/stat`); if (!s) continue;
    const f = s.slice(s.lastIndexOf(')') + 2).split(' '); all.set(+pid, { pid: +pid, comm: s.slice(s.indexOf('(') + 1, s.lastIndexOf(')')), parent: +f[1], ticks: +f[11] + +f[12], rss: +f[21] * 4096 / 2 ** 20, age: uptime - f[19] / 100 });
  }
  return all;
}
/** A process by the name of its script or program, and its folder. Never its arguments: those can hold anything. */
function describe(pid) {
  const a = read(`/proc/${pid}/cmdline`).split('\0'), script = /^(node|bun|deno|python[\d.]*|ruby|perl|bash|sh)$/.test(path.basename(a[0])) ? a.slice(1).find(x => x && !x.startsWith('-') && /^[^\s]+$/.test(x)) : null;
  if (script?.endsWith('/src/daemon/worker.mjs')) return { name: 'a shot daemon', cwd: '' };
  let cwd = ''; try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`); } catch { /* another user's */ }
  return { name: path.basename(script || a[0] || '').slice(0, 40), cwd };
}

/** Busy share of the cpus, every automated browser with its owner, and the busiest other programs, measured over `ms`. */
async function survey(ms = 400) {
  const cpu = () => { const f = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number); return f.length > 4 ? { all: f.slice(0, 8).reduce((a, b) => a + b, 0), idle: f[3] + f[4] } : null; };
  const c0 = cpu(), p0 = processes(), t0 = performance.now(); await new Promise(r => setTimeout(r, ms));
  const c1 = cpu(), p1 = processes(), s = (performance.now() - t0) / 1000, kids = new Map(); if (!c1) return null;
  for (const p of p1.values()) { p.cpu = Math.max(0, p.ticks - (p0.get(p.pid)?.ticks ?? p.ticks)) / 100 / s; if (!kids.has(p.parent)) kids.set(p.parent, []); kids.get(p.parent).push(p); }
  const used = new Set(), browsers = [], driven = new Map([...p1.values()].map(p => [p.pid, read(`/proc/${p.pid}/cmdline`).split('\0')]).filter(([, a]) => !a.some(x => x.startsWith('--type=')) && a.some(x => DRIVEN.test(x))));
  for (const p of p1.values()) {
    if (!driven.has(p.pid) || driven.has(p.parent)) continue; // a process that is just being born looks like its parent
    let mem = 0, busy = 0; const stack = [p]; while (stack.length) { const q = stack.pop(); if (used.has(q.pid)) continue; used.add(q.pid); mem += +/^Pss:\s+(\d+)/m.exec(read(`/proc/${q.pid}/smaps_rollup`))?.[1] / 1024 || q.rss; busy += q.cpu; stack.push(...(kids.get(q.pid) || [])); }
    browsers.push({ pid: p.pid, owner: p.parent, line: (() => { const l = []; for (let x = p.parent; x > 1 && l.length < 30; x = p1.get(x)?.parent) l.push(x); return l; })(), cpu: busy, mb: mem, age: p.age });
  }
  const others = [...p1.values()].filter(p => !used.has(p.pid) && p.cpu > .15 && p.pid !== process.pid).sort((a, b) => b.cpu - a.cpu).slice(0, 5).map(p => ({ ...describe(p.pid), name: describe(p.pid).name || p.comm, pid: p.pid, cpu: p.cpu }));
  return { busy: 1 - (c1.idle - c0.idle) / Math.max(1, c1.all - c0.all), threads: os.cpus().length, browsers, others };
}
module.exports = { pretend, PAGES, ROOM, fits, cores, memory, Pressure, survey, describe };
