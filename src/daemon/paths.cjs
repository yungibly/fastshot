// Where the daemon listens, and how it is started.
'use strict';
const fs = require('node:fs'), path = require('node:path');

/** Creates `dir` if needed. True only for a real folder of this user that nobody else can enter: anyone who could write there could pose as the daemon. */
function privateDir(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch { /* it exists, or the check below says no */ }
  try { const s = fs.lstatSync(dir); return s.isDirectory() && s.uid === process.getuid() && !(s.mode & 0o077); } catch { return false; }
}
const writable = dir => { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } };

/** $SHOT_DIR, else a folder on the user's own tmpfs, else one in /tmp. */
function daemonDir(env = process.env) {
  if (env.SHOT_DIR) return env.SHOT_DIR;
  if (env.XDG_RUNTIME_DIR && writable(env.XDG_RUNTIME_DIR)) return path.join(env.XDG_RUNTIME_DIR, 'shot');
  return `/tmp/shot-${process.getuid()}`;
}
// A shell in a container or sandbox may see the same folder. Its localhost and its files are others, so it gets a daemon of its own.
const space = () => { try { return ['net', 'mnt'].map(n => /\d+/.exec(fs.readlinkSync(`/proc/self/ns/${n}`))[0]).join('-'); } catch { return 'only'; } };
const socketPath = env => path.join(daemonDir(env), `daemon-${space()}.sock`);

/** Starts the daemon in a session of its own. Harmless when one runs already: the second one ends by itself. `warm`: a project folder to
 *  get a browser ready for. False if the folder is not safe to use or cannot be written, so that no daemon will come. Never throws. */
function start(env = process.env, warm) {
  const dir = daemonDir(env); if (!privateDir(dir)) return false;
  const { NODE_OPTIONS, ...rest } = env; // a preload meant for the caller must not run in the daemon
  let log; try { log = fs.openSync(path.join(dir, 'daemon.log'), 'a', 0o600); } catch { return false; }
  try {
    const child = require('node:child_process').spawn(process.execPath, [path.join(__dirname, 'daemon.cjs'), socketPath(env)], { cwd: '/', detached: true, stdio: ['ignore', log, log], env: { ...rest, ...(warm && { SHOT_WARM: JSON.stringify([warm, NODE_OPTIONS]) }) } });
    child.on('error', () => {}); child.unref(); return true;
  } catch { return false; } finally { fs.closeSync(log); }
}
module.exports = { daemonDir, socketPath, privateDir, start };
