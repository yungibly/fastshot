// Time that the browser could use. On a busy machine a page gets a part of the processor time that it asks for, and five seconds by
// the clock may be half a second for the page. A limit by the clock would then blame the page. So every limit on a page counts on
// useful(), which goes slower as far as the browser wants to run and may not. A page that is blocked by its own script runs all the
// time and uses up its limit as fast as the clock goes. One that is starved gets longer.
//
// Linux notes for every process how long it ran and how long it waited for a processor (/proc/PID/schedstat, its main thread). The load
// average and /proc/pressure will not do: they count the waiting of everybody, and a page often runs freely beside many programs of
// lower priority. Where there is no such file, useful() is the ordinary clock.
import { readFileSync } from 'node:fs';

const EVERY = 100, NEW = 500; // ms between two looks at the processes, and at which processes there are
const SPAN = 1000; // over which the rate is taken. The kernel notes a wait when it ends, so in a short span it can be longer than the span
const LEAST = .1;  // the slowest it goes. Nobody waits for a page more than ten times as long as the clock says
const read = pid => { try { const [ran, waited] = readFileSync(`/proc/${pid}/schedstat`, 'latin1').split(' '); return { ran: ran / 1e6, waited: waited / 1e6 }; } catch { return null; } };
const known = new Set([process.pid]); // this process drives the page, so its waiting is the page's too
let browser = null, cdp = null, asking = false, asked = -Infinity, at = performance.now(), time = at, rate = 1, ran = 0, waited = 0, looks = [look(at)];

function look(t) { const all = new Map(); for (const pid of known) { const v = read(pid); if (v) all.set(pid, v); else known.delete(pid); } return { t, all }; }
/** What the processes did between two looks: [[ran, waited]] in ms. */
const between = (a, b) => [...b.all].filter(([pid]) => a.all.has(pid)).map(([pid, v]) => { const u = a.all.get(pid); return [v.ran - u.ran, v.waited - u.waited]; });

/** From now on this browser's processes count. */
export function follow(b) { if (b !== browser) { browser = b; cdp = null; asked = -Infinity; } }

async function ask(b) {
  asking = true;
  try { cdp ??= await b.newBrowserCDPSession(); for (const { id } of (await cdp.send('SystemInfo.getProcessInfo')).processInfo) known.add(id); } catch { if (b === browser) browser = null; }
  asking = false;
}

/** ms on a clock that goes slower the longer the browser waits for a processor. Only differences mean anything. */
export function useful() {
  const t = performance.now(); if (browser && !asking && t - asked > NEW) { asked = t; ask(browser); }
  if (t - looks.at(-1).t >= EVERY) measure(t);
  time += (t - at) * rate; at = t; return time;
}

function measure(t) {
  const now = look(t); for (const [r, w] of between(looks.at(-1), now)) { ran += r; waited += w; }
  looks.push(now); while (looks.length > 2 && looks[1].t <= t - SPAN) looks.shift();
  // The mean of what each process waited, by how much it wanted to run: one that sleeps says little about the machine.
  let sum = 0, weight = 0; for (const [r, w] of between(looks[0], now)) { sum += (r + w) * w; weight += r + w; }
  rate = Math.max(LEAST, 1 - (weight > 0 ? sum / weight / (t - looks[0].t) : 0));
}

/** ms that the browser's processes have run and have waited for a processor so far. */
export function processor() { useful(); return { ran, waited }; }
