// Keeps `shot` workers ready, by kind: the same Playwright and the same environment that reaches the browser. A worker that has served a
// call comes back if the call left nothing behind, see worker.mjs.
'use strict';
const fs = require('node:fs'), path = require('node:path'); const { spawn } = require('node:child_process');
const { privateDir } = require('./paths.cjs'), { memory } = require('./machine.cjs');
const WORKER = path.join(__dirname, 'worker.mjs'), finder = import('../shot/playwright.mjs'); // now, because an update may take our files away

// What Playwright reads when it is loaded, or the browser when it starts. A call gets a ready worker only if all of it is the same.
const FELT = /^(SHOT_BROWSER\w*|PLAYWRIGHT_\w+|CHROMIUM_\w+|CHROME_\w+|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_OPTIONS|npm_config_prefix|HOME|TMPDIR|TZ|LANG|LANGUAGE|LC_\w+|\w+_PROXY|FONTCONFIG_\w+|LD_\w+|XDG_\w+_(HOME|DIRS)|DISPLAY|WAYLAND_DISPLAY)$/i;

const CALLS = 50;     // that one worker serves. Then a new one takes its place, before a browser can grow old
const SPARE = 4;      // workers beyond `ready` that may stand ready after a rush, each for a minute
const REST = 60e3;

/** A folder for the browser's own files: on tmpfs if it has ample room, because a profile that lives for seconds has no business on a disk. */
function scratch(dir) {
  try { const s = fs.statfsSync('/dev/shm'), d = `/dev/shm/shot-${process.getuid()}`; if (s.bavail * s.bsize > 2 * 2 ** 30 && memory().free > 2 && privateDir(d)) return d; } catch { /* no such thing here */ }
  const d = path.join(dir, 'tmp'); return privateDir(d) ? d : null;
}
/** What daemons that were killed left behind: folders, and workers caught in an endless loop. */
function sweep(dir) {
  const dead = pid => { try { process.kill(pid, 0); } catch (e) { return e.code === 'ESRCH'; } try { return / Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'latin1')); } catch { return false; } };
  const script = pid => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0')[1] ?? ''; } catch { return ''; } }, parent = pid => /.*\) \S (\d+)/s.exec(fs.readFileSync(`/proc/${pid}/stat`, 'latin1'))[1];
  let all = []; try { all = fs.readdirSync('/proc').filter(p => /^\d+$/.test(p)); } catch { /* not Linux */ }
  for (const p of all) try { if (script(p).endsWith('/src/daemon/worker.mjs') && !script(parent(p)).endsWith('/daemon.cjs')) process.kill(+p, 'SIGKILL'); } catch { /* it ended */ }
  for (const root of [`/dev/shm/shot-${process.getuid()}`, path.join(dir, 'tmp')]) {
    let l = []; try { l = fs.readdirSync(root); } catch { continue; }
    for (const f of l) { const pid = /^(\d+)-/.exec(f)?.[1]; if (pid && dead(+pid)) fs.rm(path.join(root, f), { recursive: true, force: true }, () => {}); }
  }
}

class Workers {
  constructor({ dir, ready = 2, keep = 5 * 60e3, log = () => {} }) { Object.assign(this, { dir, ready, keep, log, kinds: new Map(), all: new Set(), serial: 0, closed: false, count: { calls: 0, warm: 0 } }); }

  async kind(cwd, env) {
    const { playwrights } = await finder; let core = '', version = '';
    const mine = process.env; process.env = { ...env }; // it looks into the environment, and this part of it runs in one go
    try { core = playwrights(cwd).next().value?.path || ''; } catch { /* the call itself will say what is wrong */ } finally { process.env = mine; }
    try { version = JSON.parse(fs.readFileSync(path.join(core, 'package.json'), 'utf8')).version; } catch { /* as above */ }
    const key = JSON.stringify([core, version, Object.entries(env).filter(([k]) => FELT.test(k)).sort()]);
    let k = this.kinds.get(key); if (!k) this.kinds.set(key, k = { key, core, cwd, env, idle: [], waiting: [], making: 0, broken: 0 });
    return Object.assign(k, { at: Date.now(), cwd, env });
  }

  spawn(k, cold) {
    const root = scratch(this.dir), tmp = root && path.join(root, `${process.pid}-${++this.serial}`); if (tmp) fs.mkdirSync(tmp, { mode: 0o700 });
    const child = spawn(process.execPath, [WORKER, cold ? 'cold' : 'warm', String(process.pid), k.cwd, k.core], { cwd: '/', detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...k.env, ...(tmp && { TMPDIR: tmp }) } });
    const w = { child, kind: k, calls: 0, at: 0, making: false, going: false, kill: () => { w.going = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } } };
    this.all.add(w); child.on('error', () => {});
    child.on('message', m => { if (m.ready) this.stand(w); }); child.once('exit', () => { this.expect(w, false); const { idle } = w.kind, i = idle.indexOf(w); if (i >= 0) { idle.splice(i, 1); setTimeout(() => this.fill(w.kind), 1000).unref(); } });
    w.gone = new Promise(r => child.once('close', () => { if (tmp) setTimeout(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }, r), 100); else r(); })).then(() => this.all.delete(w)); // the browser ends right after its owner
    return w;
  }

  /** Counts a worker that will stand ready in a moment, so that no other one is started for its place. If nothing comes of it, a call that waits for it goes on. */
  expect(w, soon, ready = false) { if (w.making === soon) return; w.making = soon; w.kind.making += soon ? 1 : -1; if (!soon && !ready && w.kind.making < w.kind.waiting.length) w.kind.waiting.shift()(); }
  /** This one can serve a call. It is one more than needed if others have come back in the meantime. */
  stand(w) {
    this.expect(w, false, true); w.busy = false; const next = w.kind.waiting.shift(); if (next) { if (w.calls < CALLS) return next(w); next(); }
    const k = this.kinds.get(w.kind.key), { free } = memory();
    if (this.closed || !k || w.calls >= CALLS || k.idle.length >= (free > 4 ? this.ready && this.ready + SPARE : Math.min(this.ready, 1))) return w.kill();
    w.kind = k; w.at = Date.now(); k.idle.push(w);
  }

  /** Makes sure that workers of this kind stand ready, or will when their calls are over. */
  fill(k) {
    if (this.closed || !this.kinds.has(k.key) || Date.now() < k.broken || memory().free < 1.5) return;
    const recent = [...this.kinds.values()].sort((a, b) => b.at - a.at); for (const old of recent.slice(3)) this.drop(old);
    const there = [...this.all].filter(w => w.kind === k && !w.going).length;
    for (let n = there; n < Math.min(this.ready, memory().free > 4 ? 9 : 1); n++) { // about 170 MB each
      const w = this.spawn(k, false); this.expect(w, true); let begun = false;
      const failed = why => { if (begun) return; begun = true; this.expect(w, false); w.kill(); if (this.closed) return; k.broken = Date.now() + 60e3; if (why) this.log(`no worker ready for ${k.core || 'unknown Playwright'}: ${why}`); };
      w.child.on('message', m => { if (m.ready) begun = true; if (m.failed) failed(m.failed); });
      w.child.once('exit', () => failed()); setTimeout(failed, 60e3).unref();
    }
  }
  drop(k) { this.kinds.delete(k.key); for (const w of k.idle.splice(0)) w.kill(); }
  /** Drops what was not needed for a while, and everything ready when memory runs short. */
  tidy() {
    const short = memory().free < 1, now = Date.now(); for (const k of [...this.kinds.values()]) if (short || now - k.at > this.keep) this.drop(k); else while (k.idle.length > this.ready && now - k.idle[0].at > REST) k.idle.shift().kill();
  }

  /** A worker for one call: a ready one, else one that starts now. The last one that came back goes first, so the others can rest until they are dropped. */
  async get(k) {
    this.count.calls++; let ready = k.idle.pop();
    if (!ready && k.making > k.waiting.length) ready = await new Promise(r => { k.waiting.push(r); setTimeout(() => { const i = k.waiting.indexOf(r); if (i >= 0) k.waiting.splice(i, 1)[0](); }, 3000); }); // sooner than one that starts only now
    const w = ready ?? this.spawn(k, true); if (ready) this.count.warm++; w.calls++; w.busy = true; return w;
  }

  /** Ends all ready ones, or really all. Resolves when they are gone. */
  async close(all = true) {
    this.closed = true; const l = [...this.all].filter(w => all || !w.busy);
    await Promise.race([Promise.all(l.map(w => { w.kill(); return w.gone; })), new Promise(r => setTimeout(r, 1500))]);
  }
}
module.exports = { Workers, WORKER, sweep };
