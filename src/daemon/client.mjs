// The `shot` command's side of the daemon. Loads almost nothing, because it runs before every call.
import { connect } from 'node:net';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import paths from './paths.cjs';
import version from './version.cjs';

/** One request. Resolves to false if no daemon took it, else to its exit code; what it prints comes through `out` and `err`. */
function request(path, body, { out, err, file }) {
  return new Promise(resolve => {
    const text = Buffer.from(JSON.stringify(body)), c = connect(file); const quiet = setTimeout(() => c.destroy(), 5000); let head = '', rest = '', taken = false, code = null, chain = Promise.resolve();
    const write = (to, s) => { chain = chain.then(() => new Promise(r => to.write(s, () => r()))); };
    c.setEncoding('utf8'); c.on('connect', () => { c.write(`POST ${path} HTTP/1.0\r\nContent-Length: ${text.length}\r\n\r\n`); c.write(text); });
    c.on('data', d => {
      if (head !== true) { head += d; const i = head.indexOf('\r\n\r\n'); if (i < 0) return; if (!/^HTTP\/1\.\d 200 /.test(head)) return c.destroy(); d = head.slice(i + 4); head = true; }
      const lines = (rest + d).split('\n'); rest = lines.pop();
      for (const l of lines) { if (!l) continue; const m = JSON.parse(l); if (m.run) { taken = true; clearTimeout(quiet); } if (m.o) write(out, m.o); if (m.e) write(err, m.e); if ('x' in m) code = m.x; }
    });
    c.on('error', () => {});
    c.on('close', () => chain.then(() => { clearTimeout(quiet); if (code !== null) return resolve(code); if (!taken) return resolve(false); err.write('shot: the daemon ended during this run. Run it again.\n', () => resolve(1)); }));
  });
}

/** Runs the command in the daemon and ends this process with its exit code. False: no daemon, so run it here. One is started for the next call. */
export async function shot(argv, { env = process.env, out = process.stdout, err = process.stderr, exit = c => process.exit(c) } = {}) {
  const file = paths.socketPath(env), asked = argv.length === 1 && /^--(status|stop)$/.exec(argv[0])?.[1];
  if (!paths.privateDir(dirname(file))) { if (!asked) return false; err.write(`shot: ${dirname(file)} is not a private folder of this user\n`, () => exit(1)); return true; }
  for (const s of [out, err]) s.on?.('error', () => {});
  let cwd; try { cwd = process.cwd(); } catch { return false; }
  if (asked) {
    let code = await request(`/${asked}`, {}, { file, out, err });
    if (code === false) { const { default: { screen } } = await import('./status.cjs'); await new Promise(async r => out.write(asked === 'stop' ? 'no daemon is running\n' : await screen(null), r)); code = 0; }
    exit(code); return true;
  }
  if (!argv.length || argv[0] === 'guide' || argv.some(a => /^(-h|--help|--version)$/.test(a))) return false;
  const body = { version, home: dirname(fileURLToPath(import.meta.url)), argv, cwd, env, umask: process.umask(), origin: performance.timeOrigin };
  if (argv.some((a, i) => a === '-' && argv[i - 1] === '--do' || a === '--do=-')) { if (process.stdin.isTTY) return false; body.input = readFileSync(0, 'utf8'); }
  let code = false; try { code = await request('/shot', body, { file, out, err }); if (code === false) paths.start(env, cwd); } catch { /* then it runs here */ }
  if (code !== false) { exit(code); return true; }
  if (body.input === undefined) return false;
  // stdin is used up, so the command runs in a process that gets it again
  const { spawnSync } = await import('node:child_process'), r = spawnSync(process.execPath, process.argv.slice(1), { input: body.input, stdio: ['pipe', 'inherit', 'inherit'], env: { ...env, SHOT_DAEMON: 'off' } });
  if (r.status === null) err.write(`shot: the run ended by ${r.signal ?? r.error?.message}\n`, () => exit(1)); else exit(r.status);
  return true;
}
