// One per user, shared by every session and project. Started by paths.cjs: node daemon.cjs SOCKET
//
//   POST /shot    JSON {version, argv, cwd, env, umask, origin, input}. Answers with lines of JSON: {run}, then {o} and {e} for
//                 what the command prints, then {x} for its exit code. Hanging up ends the run.
//   POST /turn    JSON {session, cwd, pid, until, since}, from an older daemon whose runs are not over. Answers when it is this
//                 one's turn, which then lasts as long as the connection.
//   POST /status, /stop   as /shot
//
// Runs are workers (workers.cjs), turns are given out in turns.cjs. An abstract socket is the lock against a second daemon:
// the kernel drops it the moment its owner dies, however that happens.
'use strict';
const http = require('node:http'), fs = require('node:fs'), net = require('node:net'), path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const VERSION = require('./version.cjs'), { privateDir } = require('./paths.cjs');
const SOCK = process.argv[2], DIR = path.dirname(SOCK), IDLE = +process.env.SHOT_IDLE_MS || 15 * 60e3, began = Date.now();
const log = m => process.stderr.write(`${new Date().toISOString()} [${process.pid}] ${m}\n`);
process.on('unhandledRejection', e => log(`unhandled ${e?.stack || e}`));

let lock = null;
function alone(then) {
  const unlessAnswered = () => { const c = net.connect(SOCK); c.on('connect', () => process.exit(0)); c.on('error', then); };
  if (process.platform !== 'linux') return unlessAnswered();
  lock = net.createServer(s => s.destroy());
  lock.on('error', () => { if (ours()) process.exit(0); lock = null; log('another program holds the lock, so this goes on without it'); unlessAnswered(); }); lock.listen({ path: `\0${SOCK}` }, then);
}
/** Is it a daemon of this user that holds the lock? Its name is open to every user of the machine, so anyone could sit on it. */
function ours() {
  const read = f => { try { return fs.readFileSync(f, 'latin1'); } catch { return ''; } }, inode = read('/proc/net/unix').split('\n').map(l => l.trim().split(' ')).find(f => f.at(-1).replace(/@+$/, '') === `@${SOCK}`)?.at(-2); if (!inode) return false;
  for (const p of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(p) || +p === process.pid) continue; const a = read(`/proc/${p}/cmdline`).split('\0'); if (path.basename(a[1] || '') !== 'daemon.cjs' || a[2] !== SOCK) continue;
    try { for (const f of fs.readdirSync(`/proc/${p}/fd`)) if (fs.readlinkSync(`/proc/${p}/fd/${f}`) === `socket:[${inode}]`) return true; } catch { /* it ended, or belongs to somebody else */ }
  }
  return false;
}

if (!privateDir(DIR)) { log(`${DIR} is not a private folder`); process.exit(1); }
alone(() => {
  const { Turns, WAIT } = require('./turns.cjs'), { Workers, WORKER, sweep } = require('./workers.cjs'), { fits, pretend, Pressure } = require('./machine.cjs'), { screen } = require('./status.cjs');
  const pressure = new Pressure(), wait = pretend.wait ?? WAIT, turns = new Turns({ room: fits, wait }), workers = new Workers({ dir: DIR, ready: +(process.env.SHOT_READY ?? 2), log });
  let last = Date.now(), runs = 0, leaving = null, mine = null;
  try { if (fs.statSync(path.join(DIR, 'daemon.log')).size > 1e6) fs.truncateSync(path.join(DIR, 'daemon.log')); } catch { /* no log */ }

  const mark = () => { const s = fs.statSync(SOCK, { bigint: true }); return `${s.ino}/${s.ctimeNs}`; }; // the time too: a new socket often gets the old one's inode
  const own = () => { try { return mark() === mine; } catch { return false; } };
  const hangUp = () => { if (own()) fs.unlinkSync(SOCK); server.close(); lock?.close(); };

  /** Takes no more calls, lets the runs end, then goes. For a newer daemon the turns that are out are registered there. */
  function leave(why, heir) {
    if (leaving) return; leaving = why; left = Date.now(); log(`leaving: ${why}`); hangUp(); workers.close(false);
    if (heir) turns.hand(register);
    const wait = setInterval(() => { if (runs || (heir && (turns.held.size || turns.queue.length))) return; clearInterval(wait); quit(); }, 50);
  }
  async function quit() { await workers.close(true); log('gone'); process.exit(0); }

  /** Takes the same turn from the newer daemon. If none comes up within 2 s the turn counts as granted: nobody is left waiting. */
  let left = 0;
  const register = t => new Promise(resolve => (function attempt() {
    if (!turns.queue.includes(t) && !turns.held.has(t)) return resolve();
    const { session, cwd, pid, until, since } = t, give = () => { turns.give(t); resolve(); };
    const q = t.link = http.request({ socketPath: SOCK, path: '/turn', method: 'POST', agent: false }, r => { r.resume(); give(); });
    q.on('error', () => {}); q.on('close', () => { if (Date.now() < left + 2e3) setTimeout(attempt, 20); else give(); }); q.end(JSON.stringify({ session, cwd, pid, until, since }));
  })());

  const orphaned = () => !fs.existsSync(process.execPath) || !fs.existsSync(WORKER); // Node or fastshot was updated and the old one deleted
  const session = (env, cwd) => env.SHOT_SESSION || env.CLAUDE_CODE_SESSION_ID || cwd;
  async function shot(body, reply, gone) {
    const { argv, cwd, env, umask, origin } = body, held = new Map(), kind = await workers.kind(cwd, env); if (gone.aborted) return;
    const w = await workers.get(kind), limit = Math.max(5e3, origin + 1000 * (Number(env.SHOT_MAX_SECONDS) || 100) + wait + 7e3 - Date.now()); // in all below the 120 s of an agent's shell
    if (gone.aborted) return workers.stand(w);
    let said = false, timedOut = false; const stop = () => w.kill(), late = setTimeout(() => { timedOut = true; reply({ e: 'shot: the run did not end in time and was stopped. A loop in --do?\n' }); stop(); }, limit); gone.addEventListener('abort', stop, { once: true });
    const over = [], listen = (from, event, f) => { from.on(event, f); over.push(() => from.off(event, f)); }, say = (k, s) => { if (s) { said = true; reply({ [k]: s }); } };
    for (const [pipe, k] of [[w.child.stdout, 'o'], [w.child.stderr, 'e']]) { const d = new StringDecoder('utf8'); listen(pipe, 'data', b => say(k, d.write(b))); }
    const ended = new Promise(r => {
      const end = (code, signal) => r({ code, signal });
      listen(w.child, 'message', ({ end: m }) => { if (!m) return; say('o', m.out); say('e', m.err); if (m.clean) workers.expect(w, true); else w.going = true; end(m.code); });
      listen(w.child, 'close', end); listen(w.child, 'error', e => { say('e', `shot: Node could not be started: ${e.message}. Run it again.\n`); end(1); });
      listen(w.child, 'exit', (c, s) => setTimeout(end, 500, c, s)); // something that a snippet left running may keep the output open
    });
    listen(w.child, 'message', m => {
      if (m.take) { const ac = new AbortController(); held.set(m.take, ac); turns.take({ session: session(env, cwd), cwd, pid: w.child.pid }, ac.signal).then(() => w.child.send({ go: m.take }, () => {}), () => {}); }
      if (m.done) { held.get(m.done)?.abort(); held.delete(m.done); }
    });
    w.child.send({ run: { argv, cwd, env, umask, origin, input: body.input } }, () => {});
    const { code, signal } = await ended; for (const f of over) f();
    const why = signal === 'SIGKILL' ? 'was killed (SIGKILL) before it could report. Linux does that when memory runs out: `shot --status` shows what takes it. Run it again, with fewer pages, sizes or themes at once.'
      : signal ? `crashed (${signal}) before it could report. Run it again. If it happens again, try SHOT_DAEMON=off.` : !said ? `ended with exit code ${code} and without a report. Does --do end the process?` : '';
    if (why && !timedOut) reply({ e: `shot: this run ${why}\n` });
    clearTimeout(late); gone.removeEventListener('abort', stop); for (const ac of held.values()) ac.abort();
    reply({ x: code ?? 1 }); if (!leaving) setTimeout(() => workers.fill(kind), 150); // not while the next page is being drawn
  }

  const state = () => ({ up: Date.now() - began, ready: [...workers.kinds.values()].flatMap(k => k.idle.map(w => w.child.pid)), count: workers.count, pressure: (pressure.sample(), pressure.recent()), running: [...turns.held], waiting: [...turns.queue] });

  const server = http.createServer((q, s) => {
    const parts = []; q.on('data', d => parts.push(d)); q.on('error', () => {}); s.on('error', () => {});
    q.on('end', async () => {
      const body = Buffer.concat(parts).toString(), ac = new AbortController(); s.on('close', () => ac.abort()); last = Date.now();
      const reply = o => { if (!s.writableEnded) s.write(`${JSON.stringify(o)}\n`); };
      let o; try { o = JSON.parse(body || '{}'); } catch { s.writeHead(400).end(); return; }
      if (q.url === '/shot') {
        // a newer client, or these very files were replaced or deleted. The client runs by itself and starts the next daemon
        if (leaving || o.version > VERSION || (o.home === __dirname && o.version !== VERSION) || orphaned()) { leave(`version ${o.version} takes over`, true); s.writeHead(503).end(); return; }
        runs++; s.writeHead(200); reply({ run: 1 });
        try { await shot(o, reply, ac.signal); } catch (e) { log(e?.stack || e); reply({ e: `shot: ${e?.message || e}\n`, x: 1 }); }
        runs--; last = Date.now(); s.end(); return;
      }
      if (q.url === '/turn') { try { await turns.take(o, ac.signal); s.writeHead(200); s.flushHeaders(); } catch { s.destroy(); } return; }
      if (q.url === '/status') { s.writeHead(200); reply({ run: 1, o: await screen(state()), x: 0 }); s.end(); return; }
      if (q.url === '/stop') { s.writeHead(200); reply({ run: 1, o: runs ? `stopping, after ${runs} run${runs > 1 ? 's' : ''} that ${runs > 1 ? 'are' : 'is'} still going\n` : 'stopped\n', x: 0 }); s.end(() => leave('asked to')); return; }
      s.writeHead(404).end();
    });
  });
  server.requestTimeout = server.headersTimeout = server.timeout = server.keepAliveTimeout = 0;
  // The socket gets its name when it is ready, in one step. So nobody ever finds half a daemon, and closing this server (which removes
  // the name it was made with) cannot take away the socket of the next one.
  const made = path.join(DIR, `${process.pid}`), mask = process.umask(0o077); try { fs.unlinkSync(made); } catch { /* there was none */ }
  server.listen(made, () => {
    process.umask(mask); const { ino } = fs.statSync(made, { bigint: true }); fs.renameSync(made, SOCK); mine = mark(); log(`listening, version ${VERSION}`); sweep(DIR);
    if (!mine.startsWith(`${ino}/`)) { mine = null; leave('a second daemon started at the same moment', true); }
  });
  setInterval(() => {
    pressure.sample(); if (leaving || !mine) return; workers.tidy();
    if (runs || turns.held.size || turns.queue.length) last = Date.now(); else if (Date.now() - last > IDLE) leave('idle');
    if (!own()) leave('the socket was taken away', fs.existsSync(SOCK)); // by a second daemon, if there is one
    if (orphaned()) leave('its files are gone');
  }, Math.min(1000, IDLE / 2)).unref();
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { hangUp(); quit(); }); process.on('SIGHUP', () => {});
  // The call that started this daemon runs by itself. The next one of the same project shall find a browser ready.
  if (process.env.SHOT_WARM) { const [cwd, NODE_OPTIONS] = JSON.parse(process.env.SHOT_WARM); delete process.env.SHOT_WARM; setTimeout(async () => { if (!leaving) workers.fill(await workers.kind(cwd, { ...process.env, ...(NODE_OPTIONS && { NODE_OPTIONS }) })); }, 3000); }
});
