// Keeps `shot` workers ready, by kind: the same Playwright and the same environment that reaches the browser.
'use strict';
const fs = require('node:fs'), path = require('node:path'); const { spawn } = require('node:child_process');
const { privateDir } = require('./paths.cjs'), { memory } = require('./machine.cjs');
const WORKER = path.join(__dirname, 'worker.mjs'), finder = import('../shot/playwright.mjs'); // now, because an update may take our files away

// What Playwright reads when it is loaded, or the browser when it starts. A call gets a ready worker only if all of it is the same.
const FELT = /^(SHOT_BROWSER\w*|PLAYWRIGHT_\w+|CHROMIUM_\w+|CHROME_\w+|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_OPTIONS|npm_config_prefix|HOME|TMPDIR|TZ|LANG|LANGUAGE|LC_\w+|\w+_PROXY|FONTCONFIG_\w+|LD_\w+|XDG_\w+_(HOME|DIRS)|DISPLAY|WAYLAND_DISPLAY)$/i;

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
    let k = this.kinds.get(key); if (!k) this.kinds.set(key, k = { key, core, cwd, env, idle: [], making: 0, broken: 0 });
    return Object.assign(k, { at: Date.now(), cwd, env });
  }

  spawn(k, cold) {
    const root = scratch(this.dir), tmp = root && path.join(root, `${process.pid}-${++this.serial}`); if (tmp) fs.mkdirSync(tmp, { mode: 0o700 });
    const child = spawn(process.execPath, [WORKER, cold ? 'cold' : 'warm', String(process.pid), k.cwd, k.core], { cwd: '/', detached: true, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], env: { ...k.env, ...(tmp && { TMPDIR: tmp }) } });
    const w = { child, kind: k, kill: () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } } };
    this.all.add(w); child.stdin.on('error', () => {}); child.on('error', () => {});
    w.gone = new Promise(r => child.once('close', () => { if (tmp) setTimeout(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }, r), 100); else r(); })).then(() => this.all.delete(w)); // the browser ends right after its owner
    return w;
  }

  /** Makes sure that workers of this kind stand ready. */
  fill(k) {
    if (this.closed || !this.kinds.has(k.key) || Date.now() < k.broken || memory().free < 1.5) return;
    const recent = [...this.kinds.values()].sort((a, b) => b.at - a.at); for (const old of recent.slice(3)) this.drop(old);
    while (k.idle.length + k.making < Math.min(this.ready, memory().free > 4 ? 9 : 1)) { // about 145 MB each
      const w = this.spawn(k, false); k.making++; let done = false;
      const end = ok => { if (done) return; done = true; k.making--; if (ok && !this.closed && this.kinds.has(k.key)) k.idle.push(w); else { w.kill(); if (!ok && !this.closed) k.broken = Date.now() + 60e3; } };
      w.child.on('message', m => { if (m.ready) end(true); if (m.failed) { this.log(`no worker ready for ${k.core || 'unknown Playwright'}: ${m.failed}`); end(false); } });
      w.child.once('exit', () => { end(false); const i = k.idle.indexOf(w); if (i >= 0) { k.idle.splice(i, 1); setTimeout(() => this.fill(k), 1000).unref(); } });
      setTimeout(() => end(false), 60e3).unref();
    }
  }
  drop(k) { this.kinds.delete(k.key); for (const w of k.idle.splice(0)) w.kill(); }
  /** Drops what was not needed for a while, and everything ready when memory runs short. */
  tidy() { const short = memory().free < 1; for (const k of [...this.kinds.values()]) if (short || Date.now() - k.at > this.keep) this.drop(k); }

  /** A worker for one call: a ready one, else one that starts now. */
  get(k) { this.count.calls++; const w = k.idle.shift(); if (w) { this.count.warm++; return w; } return this.spawn(k, true); }

  /** Ends all ready ones, or really all. Resolves when they are gone. */
  async close(all = true) {
    this.closed = true; const l = [...this.all].filter(w => all || !w.busy);
    await Promise.race([Promise.all(l.map(w => { w.kill(); return w.gone; })), new Promise(r => setTimeout(r, 1500))]);
  }
}
module.exports = { Workers, WORKER, sweep };
