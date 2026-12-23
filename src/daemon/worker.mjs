// A `shot` run that stands ready: the command loaded, the project's Playwright loaded, its browser started. All that costs more
// than most pages do. So after a call that left nothing but pages behind it closes those and stands ready again. A call that may have
// left more, such as one whose --do uses `process`, takes its worker along, so nothing of one session can reach another.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const [, , kind, , home, core] = process.argv; // home: a folder of the project, but not yet the one of the call
process.on('disconnect', () => process.exit(1)); // the daemon is gone, and with it the one who asked
const say = m => new Promise(r => (process.connected ? process.send(m, () => r()) : r()));

let give; const calls = [], next = () => (calls.length ? Promise.resolve(calls.shift()) : new Promise(r => { give = r; }));
const waiting = new Map(); let serial = 0;
process.on('message', m => { if (m.run) { if (give) { give(m.run); give = null; } else calls.push(m.run); } if (m.go) { waiting.get(m.go)?.(); waiting.delete(m.go); } });

const [{ main }, driver, slots, { playwrights }, { parseArgs }] = await Promise.all(['cli', 'driver', 'slots', 'playwright', 'args'].map(f => import(`../shot/${f}.mjs`)));
// The browser starts while TMPDIR is still a folder of the daemon, so that a run that is cancelled leaves nothing in the caller's.
let running = false, session = null, asked = null;
async function start() {
  session = await driver.openBrowser({ cwd: home });
  session.browser.on('disconnected', () => { if (!running) process.exit(1); });
}
if (kind === 'cold') {
  asked = await next(); let fine = true; try { parseArgs(asked.argv); } catch { fine = false; } // then there will be no page to open
  if (fine) try { await start(); } catch { /* main tries again and says what is wrong */ }
} else {
  try { if (playwrights(home).next().value?.path !== core) throw new Error('Playwright was moved or removed'); await start(); say({ ready: true }); } catch (e) { await say({ failed: String(e?.message ?? e).split('\n')[0] }); process.exit(1); }
}

// Every page takes a turn of the whole machine. waited() is the time in which this run could do nothing because of others.
let open = 0, queued = 0, idle = null, sum = 0;
const note = () => { const stuck = queued > 0 && open === 0; if (stuck && idle === null) idle = performance.now(); if (!stuck && idle !== null) { sum += performance.now() - idle; idle = null; } };
const waited = () => sum + (idle === null ? 0 : performance.now() - idle);
slots.useSlots(async work => {
  const id = ++serial, go = new Promise(r => waiting.set(id, r)); queued++; note(); say({ take: id });
  await go; queued--; open++; note(); try { return await work(); } finally { open--; note(); say({ done: id }); }
});

const pending = () => process.getActiveResourcesInfo().filter(x => x === 'Timeout').length, usual = pending();
/** Closes the pages of the call before. False if something else is left, which only the end of this process removes. */
async function tidy() {
  process.chdir('/'); const { browser } = session, end = performance.now() + 5000;
  for (const c of browser.contexts()) c.close().catch(() => {});
  while (browser.isConnected() && performance.now() < end) { if (!browser.contexts().length && !open && !queued && pending() <= usual) return true; await new Promise(r => setTimeout(r, 10).unref()); }
  return false;
}

// While nobody calls, Node sees no reason to clean up after the call before, and that is as much memory as it needs itself.
setFlagsFromString('--expose-gc'); const sweep = runInNewContext('gc');
for (let rest = null; ;) {
  asked ??= await next(); clearTimeout(rest); running = true; sum = 0; if (session) driver.offer({ ...session, close: async () => {} });
  const { argv, cwd, env: theirs, umask, origin, input } = asked; asked = null;
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, theirs);
  process.umask(umask);
  // Not the chdir of node:process: Playwright puts its own in place, which remembers the folder, and process.cwd() would go on naming the old one.
  try { process.chdir(cwd); } catch { await say({ end: { code: 2, err: 'shot: the working folder does not exist any more\n' } }); process.exit(2); }
  if (process.cwd() !== cwd) { await say({ end: { code: 1, err: `shot: this run landed in ${process.cwd()} instead of ${cwd}, so it was stopped. SHOT_DAEMON=off avoids that\n` } }); process.exit(1); }
  const end = await new Promise(r => { main(argv, { started: origin - performance.timeOrigin, waited, input: () => input ?? '', end: r }); });
  end.clean &&= !!session; await say({ end }); running = false;
  if (!end.clean || !await tidy()) process.exit(end.code);
  say({ ready: true }); rest = setTimeout(sweep, 1500).unref();
}
