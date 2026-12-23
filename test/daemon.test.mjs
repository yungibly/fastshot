// The daemon: one per user, whatever happens to it, to its clients or to its browsers. Real processes and real browsers.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import paths from '../src/daemon/paths.cjs';
import turnsModule from '../src/daemon/turns.cjs';
import { playwrights } from '../src/shot/playwright.mjs';

const { Turns } = turnsModule, ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), linux = process.platform === 'linux';
const top = mkdtempSync(join(tmpdir(), 'fastshot-daemon-')), sleep = ms => new Promise(r => setTimeout(r, ms));
const held = {}; // by address: answers that wait until a test sends them
const site = createServer((q, s) => { const send = () => s.end('<!doctype html><title>Hello</title><h1>Hello</h1>'); s.setHeader('content-type', 'text/html'); if (q.url === '/never') s.write('<title>never</title>'); else if (q.url.startsWith('/held')) (held[q.url] ??= []).push(send); else send(); });
await new Promise(r => site.listen(0, '127.0.0.1', r)); const URL_ = `http://127.0.0.1:${site.address().port}/`;

const alive = pid => { try { process.kill(pid, 0); return !/ Z /.test(linux ? readFileSync(`/proc/${pid}/stat`, 'latin1') : ''); } catch { return false; } };
const until = async (what, f, ms = 15e3) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) assert.fail(`never happened: ${what}`); await sleep(25); } };
const children = pid => (linux ? readdirSync('/proc').filter(p => /^\d+$/.test(p)).filter(p => { try { const s = readFileSync(`/proc/${p}/stat`, 'latin1'); return +s.slice(s.lastIndexOf(')') + 2).split(' ')[1] === pid; } catch { return false; } }).map(Number) : []);

/** A daemon folder of its own, and a project folder to run in. */
let n = 0; const boxes = [];
function box(more = {}) {
  const dir = join(top, `d${++n}`), cwd = join(top, `p${n}`); mkdirSync(cwd);
  const env = { ...process.env, SHOT_DIR: dir, SHOT_SESSION: '', CLAUDE_CODE_SESSION_ID: '', ...more }; delete env.SHOT_DAEMON;
  const log = () => { try { return readFileSync(join(dir, 'daemon.log'), 'utf8'); } catch { return ''; } }, daemons = () => [...log().matchAll(/\[(\d+)\] listening/g)].map(m => +m[1]);
  const shot = (args, { input, at = ROOT, link, cwd: from = cwd, env: own = {} } = {}) => {
    const child = spawn(link ?? process.execPath, [...(link ? [] : [join(at, 'bin/shot')]), ...args], { cwd: from, env: { ...env, ...own }, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); let text = ''; child.stdin?.end(input);
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { text += d; });
    const done = new Promise(r => child.on('close', (code, signal) => r({ code, signal, text }))); return Object.assign(done, { child });
  };
  const up = async () => { const before = daemons().length; paths.start(env); return until('a daemon', () => daemons().length > before && daemons().at(-1)); };
  const b = { dir, cwd, env, log, daemons, shot, up, socket: paths.socketPath(env), status: () => shot(['--status']) }; boxes.push(b); return b;
}
const warm = b => until('a ready browser', async () => /, [1-9] browsers? ready now/.test((await b.status()).text));
/** A page that is being drawn, or waits for that, as an older daemon registers it. */
function turn(b, o = {}) {
  const q = request({ socketPath: b.socket, path: '/turn', method: 'POST', agent: false }, r => { t.granted = true; r.on('error', () => {}); r.resume(); }), t = { granted: false, closed: false, close: () => q.destroy() };
  q.on('error', () => {}); q.on('close', () => { t.closed = true; }); q.end(JSON.stringify({ session: 's', cwd: '/x/app', pid: ++n + 1e7, ...o })); return t;
}
// Each test has a daemon of its own, so several can run at once.
describe('daemon', { concurrency: 3 }, () => {
after(async () => {
  for (const b of boxes) for (const pid of b.daemons()) if (alive(pid)) process.kill(pid, 'SIGTERM');
  site.closeAllConnections(); site.close(); await sleep(400); rmSync(top, { recursive: true, force: true });
});

test('turns: sessions share evenly, then their runs, and a page whose time is over goes without a free place', async () => {
  let clock = 1e6, order = []; const turns = new Turns({ room: busy => busy < 2, now: () => clock, wait: 10e3 }), take = (session, pid = 1, o = {}) => { const ac = new AbortController(), p = turns.take({ session, pid, ...o }, ac.signal).then(() => order.push(session + pid)); p.catch(() => {}); return { p, stop: () => ac.abort() }; };
  const got = async () => { await sleep(1); return order.splice(0).join(' '); };
  const many = Array.from({ length: 6 }, () => take('a')); assert.equal(await got(), 'a1 a1'); const b = take('b'), other = take('a', 2); assert.equal(await got(), '');
  many[0].stop(); assert.equal(await got(), 'b1', 'the session without a turn goes before the one that asked earlier'); many[1].stop(); assert.equal(await got(), 'a2', 'and so does the run without one');
  many[2].stop(); await assert.rejects(many[2].p, /gave up/); assert.equal(turns.queue.length, 3);
  clock += 9900; turns.next(); assert.equal(await got(), ''); clock += 200; turns.next(); assert.equal(await got(), 'a1', 'one page, and not all of them into a full machine'); many[3].stop(); assert.equal(await got(), 'a1');
  take('c', 1, { since: 5 }); assert.equal(await got(), 'c1', 'one that is out already is only counted'); assert.equal(turns.held.size, 4); for (const t of [b, other]) t.stop();
});

test('ten calls at once start one daemon, the next call finds a browser ready', async () => {
  const b = box(), all = await Promise.all(Array.from({ length: 10 }, (_, i) => (i < 3 ? b.shot([URL_, '-s', 'desktop', '-o', `o${i}.png`]) : (paths.start(b.env, b.cwd), null))));
  for (const r of all.filter(Boolean)) assert.equal(r.code, 0, r.text);
  await until('the daemon', () => existsSync(b.socket)); await sleep(300); assert.equal(b.daemons().length, 1, b.log());
  assert.equal(statSync(b.dir).mode & 0o77, 0); assert.equal(statSync(b.socket).mode & 0o77, 0);
  await warm(b); const r = await b.shot([URL_, '-s', 'desktop']); assert.equal(r.code, 0, r.text);
  const s = await b.status(); assert.match(s.text, /calls? so far \([1-9] found a browser ready\)/); assert.doesNotMatch(s.text, /127\.0\.0\.1/, 'no arguments on the status screen');
});

test('arguments, stdin, environment, folder and exit code reach the run', async () => {
  const b = box({ HELLO: 'from here' }); await b.up();
  const r = await b.shot([URL_, '-s', 'desktop', '--do', '-'], { input: 'console.log(process.env.HELLO, process.cwd()); await page.title()' }); assert.equal(r.code, 0, r.text); assert.ok(existsSync(join(b.cwd, '.shot/sheet.png')));
  assert.match(r.text, /"?Hello"?/); assert.match(r.text, /from here/); assert.equal((await b.shot(['--nonsense'])).code, 2); assert.match((await b.status()).text, /2 calls so far/);
  const c = box(), first = await c.shot([URL_, '-s', 'desktop', '--do', '-'], { input: 'await page.title()' }); assert.match(first.text, /"Hello"/, 'also without a daemon'); await until('a daemon for the next call', () => c.daemons().length);
});

test('a snippet from stdin is never lost', async () => {
  const b = box(); mkdirSync(join(b.dir, 'daemon.log'), { recursive: true, mode: 0o700 }); // the log cannot be opened, as in a folder that is read-only
  assert.equal(paths.start(b.env), false); const r = await b.shot([URL_, '-s', 'desktop', '--do', '-'], { input: 'await page.title()' }); assert.equal(r.code, 0, r.text); assert.match(r.text, /"Hello"/);
  const c = box(); await c.up(); for (const env of [{}, { SHOT_DAEMON: 'off' }]) { const none = await c.shot([URL_, '-s', 'desktop', '--do', '-'], { input: ' \n', env }); assert.equal(none.code, 2, none.text); assert.doesNotMatch(none.text, /1 shot/); }
});

test('somebody else holds the lock name: a daemon starts all the same, and only one stays', { skip: !linux }, async () => {
  const b = box(), squatter = createSocket(s => s.destroy()); await new Promise(r => squatter.listen({ path: `\0${b.socket}` }, r));
  try {
    const t = performance.now(); await b.up(); assert.ok(performance.now() - t < 3000); assert.match((await b.status()).text, /up \d/);
    paths.start(b.env); await sleep(500); assert.equal(b.daemons().length, 1, 'one that answers is enough');
    const c = box(), other = createSocket(s => s.destroy()); await new Promise(r => other.listen({ path: `\0${c.socket}` }, r)); for (let i = 0; i < 6; i++) paths.start(c.env);
    await until('one daemon', () => c.daemons().length && c.daemons().filter(alive).length === 1 && existsSync(c.socket)); await sleep(1500); assert.equal(c.daemons().filter(alive).length, 1); assert.match((await c.status()).text, /up \d/); other.close();
  } finally { squatter.close(); }
});

test('low memory: pages go one by one, each waits only for a while, and that is not taken from the time of the call', async () => {
  const b = box({ SHOT_TEST: JSON.stringify({ free: 0.5, wait: 9000 }) }); await b.up(); const one = turn(b); await until('the first', () => one.granted); const run = b.shot([URL_, '-s', 'desktop'], { env: { SHOT_MAX_SECONDS: '9' } }); // as long as the wait, so that both together do not fit
  await until('a page in line', async () => /in line +1, because memory is short\n +1 page /.test((await b.status()).text)); const r = await run; assert.equal(r.code, 0, r.text); assert.match(r.text, /^waited +([89]|1\d) s /m); one.close();
});

test('a ready browser serves the folder of the call, not the one it was started in', async () => {
  const b = box({ SHOT_READY: '1' }), go = (name, args) => { const d = join(b.cwd, name); mkdirSync(d); writeFileSync(join(d, 'p.html'), `<!doctype html><title>${name}</title><h1>${name}</h1>`); return b.shot(['p.html', '-s', 'desktop', ...args], { cwd: d }); };
  await b.up(); await go('one', []); rmSync(join(b.cwd, 'one'), { recursive: true }); await warm(b); const r = await go('two', ['--do', 'console.log(process.cwd()); page.title()']); assert.equal(r.code, 0, r.text);
  assert.match(r.text, /"two"/); assert.ok(r.text.includes(join(b.cwd, 'two'))); assert.ok(existsSync(join(b.cwd, 'two/.shot/sheet.png'))); assert.match((await b.status()).text, /2 calls so far \(1 found/);
});

test('a call that leaves only pages behind gives its browser back, with nothing of it for the next one. Any other takes it along', { skip: !linux }, async () => {
  const b = box({ SHOT_READY: '1' }), pid = await b.up(), run = async (code, env) => { const r = await b.shot([URL_, '-s', 'desktop', '--do', code], { env }); assert.equal(r.code, 0, r.text); return r.text; }, store = '[localStorage.a ?? "none", document.cookie || "none", window.name || "none"].join()';
  assert.equal((await b.shot([URL_, '-s', 'desktop'])).code, 0); await warm(b); const [worker] = children(pid), [browser] = children(worker);
  assert.match(await run(`js\`localStorage.a = 1; document.cookie = "a=1"; window.name = "x"\`; page.context().newPage(); js\`${store}\``, { HELLO: 'one' }), /"1,a=1,x"/); assert.match(await run(`js\`${store}\``), /"none,none,none"/);
  assert.equal((await b.shot(['--nonsense'])).code, 2); assert.deepEqual(children(pid), [worker]); assert.deepEqual(children(worker), [browser], 'the same browser for all of them');
  const last = await run('console.log(process.pid, process.env.HELLO, process.cwd(), page.context().browser().contexts().length)', { HELLO: 'two' }); assert.match(last, new RegExp(`${worker}[^\\n]*two[^\\n]*${b.cwd}[^\\n]*1`)); await until('it is gone', () => !alive(worker) && !alive(browser));
  await warm(b); assert.notEqual(children(pid)[0], worker); assert.match((await b.status()).text, /5 calls so far/);
});

test('a call waits for a browser that is coming back instead of starting one', { skip: !linux }, async () => {
  const b = box({ SHOT_READY: '1' }), pid = await b.up(); await b.shot([URL_, '-s', 'desktop']); await warm(b); const [worker] = children(pid);
  for (let i = 0; i < 4; i++) assert.equal((await b.shot([URL_, '-s', 'desktop'])).code, 0); assert.deepEqual(children(pid), [worker]); assert.match((await b.status()).text, /5 calls so far \(4 found a browser ready\)/);
});

test('a snippet that ends the process, loops or kills its browser hurts only its own run', async () => {
  const b = box({ SHOT_MAX_SECONDS: '1' }); await b.up();
  const bad = ['process.exit(7)', 'process.kill(process.pid, "SIGKILL")', 'for (;;) {}'].map((code, i) => b.shot([URL_, '-s', 'desktop', '-o', `bad${i}.png`, '--do', code], { env: { SHOT_SESSION: `bad${i}`, SHOT_MAX_SECONDS: i === 2 ? '-9' : '60' } }));
  const good = await b.shot([URL_, '-s', 'desktop'], { env: { SHOT_SESSION: 'good', SHOT_MAX_SECONDS: '60' } }); assert.equal(good.code, 0, good.text);
  const [a, c, loop] = await Promise.all(bad); assert.equal(a.code, 7); assert.match(a.text, /ended with exit code 7 and without a report/); assert.equal(c.code, 1); assert.match(c.text, /was killed \(SIGKILL\).*memory.*Run it again/); assert.equal(loop.code, 1); assert.match(loop.text, /did not end in time/);
  assert.match((await b.status()).text, /running +0 of/);
});

test('a client that is killed takes its run along', { skip: !linux }, async () => {
  const b = box(), pid = await b.up(), run = b.shot([`${URL_}never`, '-s', 'desktop']); const worker = await until('a run', () => children(pid)[0]); const browser = await until('its browser', () => children(worker)[0]);
  run.child.kill('SIGKILL'); await until('worker and browser gone', () => !alive(worker) && !alive(browser)); assert.ok(alive(pid));
  assert.equal((await b.shot([URL_, '-s', 'desktop'])).code, 0);
});

test('a cold run that is cancelled leaves nothing in the temporary folder', { skip: !linux }, async () => {
  const temp = join(top, 'temp'); mkdirSync(temp); const b = box({ SHOT_READY: '0', TMPDIR: temp }), pid = await b.up(), run = b.shot([`${URL_}never`, '-s', 'desktop']), worker = await until('a run', () => children(pid)[0]); await until('its browser', () => children(worker)[0]); await sleep(300);
  run.child.kill('SIGKILL'); await until('the end of the run', () => !alive(worker)); await sleep(300); assert.deepEqual(readdirSync(temp).filter(f => /playwright/.test(f)), []);
  const own = existsSync(`/dev/shm/shot-${process.getuid()}`) ? readdirSync(`/dev/shm/shot-${process.getuid()}`) : []; assert.deepEqual(own.filter(f => f.startsWith(`${pid}-`)), []);
});

test('a daemon that is killed: the run says so, the next call works and nothing stays behind', { skip: !linux }, async () => {
  const b = box(), pid = await b.up(), run = b.shot([`${URL_}never`, '-s', 'desktop']), worker = await until('a run', () => children(pid)[0]), browser = await until('its browser', () => children(worker)[0]);
  b.shot([URL_, '-s', 'desktop', '-o', 'loop.png', '--do', 'for (;;) {}']); const loop = await until('a run in a loop', () => children(pid).find(p => p !== worker && / R /.test(readFileSync(`/proc/${p}/stat`, 'latin1')) && children(p).length)); await sleep(1500);
  process.kill(pid, 'SIGKILL'); const r = await run; assert.equal(r.code, 1); assert.match(r.text, /the daemon ended during this run/);
  await until('worker and browser gone', () => !alive(worker) && !alive(browser));
  assert.equal((await b.shot([URL_, '-s', 'desktop'])).code, 0); await until('a new daemon', () => b.daemons().length === 2); await until('it ends the loop', () => !alive(loop)); assert.match((await b.status()).text, /up \d/);
});

test('a ready browser that dies is replaced', { skip: !linux }, async () => {
  const b = box({ SHOT_READY: '1' }), pid = await b.up(); assert.equal((await b.shot([URL_, '-s', 'desktop'])).code, 0); await warm(b);
  const worker = children(pid)[0]; process.kill(children(worker)[0], 'SIGKILL'); await until('its worker ends', () => !alive(worker)); assert.equal((await b.shot([URL_, '-s', 'desktop'])).code, 0); await warm(b);
});

test('a newer version takes over: runs end where they are, their pages move and keep counting', async () => {
  const b = box({ SHOT_MAX_PAGES: '2', SHOT_TEST: JSON.stringify({ wait: 30e3 }) }), old = await b.up(), newer = join(top, 'newer'); for (const f of ['src', 'bin', 'package.json']) cpSync(join(ROOT, f), join(newer, f), { recursive: true }); symlinkSync(join(ROOT, 'node_modules'), join(newer, 'node_modules')); utimesSync(join(newer, 'src/daemon/daemon.cjs'), new Date(), new Date(Date.now() + 1e6));
  const run = b.shot([`${URL_}held`, '-s', 'desktop']), [send] = await until('its page', () => held['/held']), first = turn(b, { cwd: '/x/first' }); await until('two turns', () => first.granted); const second = turn(b);
  const next = b.shot([URL_, '-s', 'desktop', '-o', 'n.png'], { at: newer }); const pid = await until('the newer daemon', () => b.daemons()[1]); assert.equal((await next).code, 0);
  const text = await until('the pages on the new screen', async () => { const { text } = await b.status(); return /running +2 of at most 2 /.test(text) && /in line +1\n/.test(text) && text; }); assert.match(text, /1 page +\/x\/first/); assert.equal(second.granted, false); assert.ok(!first.closed);
  first.close(); await until('the one in line moves up', () => second.granted); send(); const r = await run; assert.equal(r.code, 0, r.text); assert.ok(alive(old)); second.close(); await until('the old daemon leaves', () => !alive(old)); assert.ok(alive(pid)); assert.equal(b.daemons().length, 2);
});

/** Homebrew's layout: a folder for each version, and links to the newest on PATH. An update links the new one and deletes the old. */
function brew() {
  const home = join(top, `brew${++n}`), bin = join(home, 'bin'), own = playwrights(ROOT).next().value.path, version = { shot: 0, node: 0 }; mkdirSync(bin, { recursive: true });
  const b = box({ PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, NODE_PATH: '' }), at = name => join(home, 'Cellar', name, `1.0.${version[name]}`);
  const update = name => {
    const old = at(name); version[name]++; const dir = at(name), file = join(dir, 'bin', name);
    if (name === 'node') { mkdirSync(dirname(file), { recursive: true }); try { linkSync(realpathSync(process.execPath), file); } catch { copyFileSync(process.execPath, file); } }
    else { for (const f of ['src', 'bin', 'GUIDE.md', 'node_modules/acorn']) cpSync(join(ROOT, f), join(dir, f), { recursive: true }); cpSync(own, join(dir, 'node_modules/playwright-core'), { recursive: true }); writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: `1.0.${version[name]}` })); }
    symlinkSync(file, join(home, 'link')); renameSync(join(home, 'link'), join(bin, name)); rmSync(old, { recursive: true, force: true }); return old;
  };
  update('node'); update('shot'); return { ...b, home, update, shot: (args, o) => b.shot(args, { ...o, link: join(bin, 'shot') }) };
}

for (const what of ['shot', 'node']) test(`${what} is updated and its old folder deleted: running calls deliver, the next one gets the new version, nothing stays behind`, { skip: !linux }, async () => {
  const b = brew(), call = (name, o, page = '') => b.shot([URL_ + page, '-s', 'desktop', '-o', `${name}/s.png`], o), picture = name => readFileSync(join(b.cwd, name, 's-desktop.png')); assert.equal((await call('first')).code, 0); await warm(b);
  const old = b.daemons()[0], page = `held-${what}`, runs = [call('ready', {}, page), call('alone', { env: { SHOT_DAEMON: 'off' } }, page)]; await until('both pages', () => held[`/${page}`]?.length === 2); const workers = children(old);
  const during = [0, 1, 2, 3].map(async i => { await sleep(i * 50); return call(`during${i}`); }); await sleep(100); const folder = b.update(what), next = await call('next'); assert.equal(next.code, 0, next.text);
  for (const send of held[`/${page}`]) send(); for (const r of await Promise.all(runs)) assert.equal(r.code, 0, r.text); for (const name of ['ready', 'alone', 'next']) assert.deepEqual(picture(name), picture('first'), name);
  for (const r of await Promise.all(during)) assert.ok(r.code === 0 || /Run it again/.test(r.text), r.text);
  await until('the old daemon and its browsers leave', () => ![old, ...workers].some(alive)); await until('nobody else is from the old folder', () => !readdirSync('/proc').some(p => { try { return /^\d+$/.test(p) && readFileSync(`/proc/${p}/cmdline`, 'latin1').includes(`${folder}/`); } catch { return false; } }));
  await warm(b); assert.ok(alive(b.daemons().at(-1))); assert.match((await b.shot(['--version'])).text, what === 'shot' ? /shot 1\.0\.2\n/ : /shot 1\.0\.1\n/); assert.equal((await call('after')).code, 0); assert.ok(!readdirSync(`/dev/shm/shot-${process.getuid()}`).some(f => f.startsWith(`${old}-`)));
});

test('a call whose files vanish while it is loaded says what to do', { skip: !linux }, async () => {
  const b = brew(), hook = join(b.home, 'hook.cjs'); writeFileSync(hook, `const { sep } = require('path'), dir = require('fs').realpathSync(process.argv[1]).split(sep).slice(0, -2).join(sep); process.nextTick(() => require('fs').rmSync(dir, { recursive: true, force: true }));`);
  const r = await b.shot([URL_], { env: { NODE_OPTIONS: `--require ${hook}` } }); assert.equal(r.code, 1); assert.match(r.text, /fastshot was updated during this run\. Run it again\./);
});

test('it ends by itself when idle, on request, and when its socket is taken away', async () => {
  const b = box({ SHOT_IDLE_MS: '1200' }), pid = await b.up(); const t = turn(b); await sleep(1800); assert.ok(alive(pid), 'a page is work'); t.close(); await until('idle exit', () => !alive(pid)); assert.ok(!existsSync(b.socket));
  const c = box(), two = await c.up(); assert.match((await c.shot(['--stop'])).text, /stopped/); await until('stop', () => !alive(two)); assert.match((await c.shot(['--stop'])).text, /no daemon is running/); assert.match((await c.status()).text, /not running/);
  const d = box(), three = await d.up(); rmSync(d.socket); await until('gone without its socket', () => !alive(three));
});

test('a folder that others can enter is not used', async () => {
  const b = box(); mkdirSync(b.dir, { mode: 0o755 }); const r = await b.shot([URL_, '-s', 'desktop']); assert.equal(r.code, 0, r.text); assert.ok(!existsSync(b.socket)); assert.equal((await b.status()).code, 1); assert.equal(paths.start(b.env), false);
  writeFileSync(join(top, 'file'), ''); assert.equal(paths.privateDir(join(top, 'file')), false);
});
});
