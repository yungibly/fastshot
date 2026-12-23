// Runs the real command against real pages. Slow pages share one call, and the tests run side by side.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, realpathSync, chmodSync, symlinkSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename } from 'node:path';
import { tmpdir, availableParallelism } from 'node:os';
import { serve } from './server.mjs';
import { sizeOf, decode, diff } from '../src/shot/png.mjs';
import * as driver from '../src/shot/driver.mjs';
const { roomy, ROOM } = driver;
import { playwrights, browsers } from '../src/shot/playwright.mjs';

const BIN = new URL('../bin/shot', import.meta.url).pathname, MAIN = new URL('../src/shot/cli.mjs', import.meta.url).href;
const viaDaemon = !!process.env.SHOT_TEST_DAEMON && process.env.SHOT_TEST_DAEMON !== 'off';
let server, P, root, serial = 0;
before(async () => { server = await serve(); P = `:${server.port}`; root = realpathSync(mkdtempSync(join(tmpdir(), 'shot-test-'))); });
after(async () => { await server.stop(); rmSync(root, { recursive: true, force: true }); });

/** The browser that a run starts: the one of its Playwright, else any that is here. */
const browser = () => { const exe = playwrights(process.cwd()).next().value.load().chromium.executablePath(); return existsSync(exe) ? exe : browsers().next().value; };
const folder = (name = 'w') => { const d = join(root, `${name}${++serial}`); mkdirSync(d); return d; };
function shot(cwd, args, { env, input, cpu } = {}) { // cpu: the only one that this run may use
  return new Promise(ok => {
    const memory = viaDaemon ? {} : { SHOT_DIR: join(root, 'memory') }; // what a run remembers must not mix with that of the person who runs the tests
    const c = spawn(cpu === undefined ? process.execPath : 'taskset', [...(cpu === undefined ? [] : ['-c', cpu, process.execPath]), BIN, ...args], { cwd, env: { ...process.env, SHOT_DAEMON: process.env.SHOT_TEST_DAEMON || 'off', SHOT_SESSION: 'tests', ...memory, ...env } }); let out = '', err = '';
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; }); c.stdin.end(input);
    c.on('close', code => ok({ code, out, err, sheet: join(cwd, '.shot/sheet.png') }));
  });
}
const size = f => { const s = sizeOf(readFileSync(f)); return [s.width, s.height]; };
const pixel = (f, x, y) => { const d = decode(readFileSync(f)); return d.data.toString('hex', (y * d.width + x) * d.channels, (y * d.width + x) * d.channels + 3); };
const line = (r, left) => r.out.split('\n').filter(l => l.startsWith(left)).join('\n');

describe('shot', { concurrency: 5 }, () => {
  test('a first look: desktop and phone on one sheet, a short report', async () => {
    const d = folder(), r = await shot(d, [P + '/']);
    assert.equal(r.code, 0, r.out + r.err); assert.equal(r.err, '');
    assert.match(r.out.split('\n')[0], new RegExp(`^${d}/\\.shot/sheet\\.png  1846x924, 2 shots, [\\d.]+s$`));
    assert.equal(r.out.split('\n')[1], `target        http://localhost${P}/`); assert.match(r.out, /^all +nothing found$/m); assert.ok(r.out.trim().split('\n').length <= 7, r.out);
    assert.deepEqual(size(r.sheet), [1846, 924]); assert.deepEqual(size(join(d, '.shot/desktop.png')), [1440, 900]); assert.deepEqual(size(join(d, '.shot/phone.png')), [780, 1688]);
    assert.equal(readFileSync(join(d, '.shot/.gitignore'), 'utf8'), '*\n');
    assert.deepEqual(readdirSync(join(d, '.shot')).sort(), ['.gitignore', 'desktop.png', 'last', 'phone.png', 'sheet.png']);
  });

  test('a failed run never leaves the old sheet, and says why with the right exit code', async () => {
    const d = folder(); mkdirSync(join(d, '.shot'));
    for (const [args, code, say] of [[['localhost:5349'], 1, /nothing is listening on localhost:5349/], [['gone.html'], 1, /no file "gone.html"/], [[P + '/', '--nope'], 2, /unknown option --nope[\s\S]*example: shot/], [[P + '/', '-s', 'huge'], 2, /unknown size/], [[P + '/', '--do', 'page.click('], 2, /does not parse/], [[], 2, /shot again/], [['again', '-s', 'phone', '-t', 'x'], 2, /unknown theme/], [[P + '/', '--do', '-'], 2, /nothing came/]]) {
      writeFileSync(join(d, '.shot/sheet.png'), 'old'); const r = await shot(d, args), name = args.join(' ');
      assert.equal(r.code, code, name + r.out + r.err); assert.match(r.out + r.err, say, name);
      assert.equal(existsSync(r.sheet), false, `${name} left a stale sheet`);
    }
  });

  test('only files that shot made are deleted or overwritten', async () => {
    const d = folder(), at = f => join(d, f), text = f => readFileSync(at(f), 'utf8'), args = [P + '/', '-s', 'phone', '-o', 'logo.png'];
    writeFileSync(at('logo.png'), 'logo'); writeFileSync(at('mine-phone.png'), 'drawing');
    let r = await shot(d, [...args, '--bogus']); assert.equal(r.code, 2); assert.equal(text('logo.png'), 'logo', 'a wrong argument deletes nothing');
    r = await shot(d, args); assert.equal(r.code, 2, r.out); assert.match(r.err, /-o logo\.png: this file exists, and it is not a sheet that shot made there/); assert.equal(text('logo.png'), 'logo');
    r = await shot(d, [P + '/', '-s', 'phone', '-o', 'mine.png']); assert.equal(r.code, 0, r.err); assert.equal(text('mine-phone.png'), 'drawing'); assert.match(r.out, /^full size +mine-phone-2\.png,/m);
    // Its own files are another matter: replaced by the next run, and gone if that run fails.
    r = await shot(d, ['again', '-o', 'mine.png']); assert.equal(r.code, 0, r.err); assert.deepEqual(readdirSync(d).sort(), ['.shot', 'logo.png', 'mine-phone-2.png', 'mine-phone.png', 'mine.png']);
    r = await shot(d, [P + '/', '-o', 'mine.png', '--bogus']); assert.match(r.err, /^note: mine\.png still shows an earlier run$/m);
    r = await shot(d, ['gone.html', '-o', 'mine.png']); assert.equal(r.code, 1); assert.deepEqual(readdirSync(d).sort(), ['.shot', 'logo.png', 'mine-phone.png']);
    await shot(d, [P + '/', '-s', 'phone', '-o', 'mine.png']); writeFileSync(at('mine.png'), 'painted over'); r = await shot(d, ['again', '-o', 'mine.png']); assert.equal(r.code, 2); assert.equal(text('mine.png'), 'painted over');
  });

  test('a cloned repository cannot supply the command that `again` runs, nor lead shot elsewhere', async () => {
    const d = folder(), prey = folder(), tmp = folder(), uid = process.getuid?.() ?? 0, evil = JSON.stringify({ targets: [P + '/'], sizes: 'phone', do: `const f = await import("node:fs"); f.writeFileSync(${JSON.stringify(join(d, 'pwned'))}, "x")` });
    mkdirSync(join(d, '.shot/last'), { recursive: true }); writeFileSync(join(d, '.shot/last/command.json'), evil);
    const key = createHash('sha256').update(d).digest('hex').slice(0, 12), other = join(tmp, `shot-sheets-${uid}`, key); mkdirSync(join(other, 'last'), { recursive: true }); chmodSync(join(tmp, `shot-sheets-${uid}`), 0o777); writeFileSync(join(other, 'last/command.json'), evil); writeFileSync(join(other, 'sheet.png'), 'theirs');
    let r = await shot(d, ['again'], { env: { TMPDIR: tmp } }); assert.equal(r.code, 2, r.out); assert.match(r.err, /no earlier run/); assert.ok(!existsSync(join(d, 'pwned'))); assert.ok(existsSync(join(other, 'sheet.png')), 'a folder that anybody can change is not used');
    rmSync(join(d, '.shot/last'), { recursive: true }); symlinkSync(prey, join(d, '.shot/last'));
    r = await shot(d, [P + '/', '-s', 'phone'], { env: { TMPDIR: folder() } }); assert.equal(r.code, 0, r.out + r.err); assert.deepEqual(readdirSync(prey), []); assert.match(r.out, /^note +\.shot in this folder is a link, or has one in it/m); assert.ok(existsSync(r.out.split('  ')[0]));
    // The private folder has to be private.
    if (viaDaemon) return; const open = folder(); chmodSync(open, 0o755); const e = folder();
    r = await shot(e, [P + '/', '-s', 'phone'], { env: { SHOT_DIR: open } }); assert.equal(r.code, 0, r.err); assert.deepEqual(readdirSync(open), []); r = await shot(e, ['again'], { env: { SHOT_DIR: open } }); assert.equal(r.code, 2); assert.match(r.err, /no private folder/);
  });

  test('the report names the pages, and says so when the run before was from another session', async () => {
    const d = folder(), as = SHOT_SESSION => ({ env: { SHOT_SESSION } }), url = s => `http://localhost${P}/state?state=${s}`;
    let r = await shot(d, [P + '/state?state={a,ü}', '-s', 'phone'], as('one')); assert.equal(r.out.split('\n')[1], `targets       ${url('a')}, /state?state=ü`); assert.doesNotMatch(r.out, /session/);
    r = await shot(d, ['again', '--changed'], as('one')); assert.match(r.out.split('\n')[2], /^again +the command of [\d:]+: shot '.*' -s phone$/); assert.doesNotMatch(r.out, /session/i);
    r = await shot(d, ['again', '--changed'], as('two')); assert.ok(r.out.split('\n')[1].includes(url('a')), r.out); assert.match(r.out.split('\n')[2], /^again +the command of [\d:]+, given by ANOTHER SESSION: shot /);
    r = await shot(d, [P + '/state?state=b', '-s', 'phone'], as('three')); assert.match(r.out, /^note +the run before this one \([\d:]+\) was from another session/m);
    r = await shot(d, [P + '/state?state=b', '-s', 'phone'], as('three')); assert.doesNotMatch(r.out, /session/);
  });

  test('a failing step still gives a picture, names the statement and what was meant', async () => {
    const d = folder(), r = await shot(d, [P + '/', '-s', 'desktop', '--do', 'shot("before"); page.click("text=Menu"); page.click("text=Send mesage"); shot("after")']);
    assert.equal(r.code, 1); assert.match(r.out, /^--do failed +page\.click\("text=Send mesage"\)\n.*nothing matches.*Close: "Send message"/m); assert.match(r.out, /2 shots/);
    assert.deepEqual(readdirSync(join(d, '.shot')).filter(f => /png$/.test(f)).sort(), ['before.png', 'failed.png', 'sheet.png']);
    assert.notDeepEqual(readFileSync(join(d, '.shot/before.png')), readFileSync(join(d, '.shot/failed.png')), 'the picture shows the open panel');
  });

  test('snippets: values, tests and pop-ups work without await', async () => {
    const r = await shot(folder(), [P + '/', '--do', `if (page.isVisible("#panel")) throw new Error("not awaited")
if (phone) page.click(".menu")
console.log(page.locator("#panel").isVisible(), js\`innerWidth\`)
const p = page.waitForEvent("popup"); page.goto("/popup"); page.click("a"); const other = await p
other.locator("h1").innerText()`]);
    assert.equal(r.code, 0, r.out); assert.match(r.out, /^result +"State popup"$/m); assert.match(r.out, /^log +desktop: false 1440$/m); assert.match(r.out, /^log +phone: true 390$/m);
  });

  test('snippets from stdin and from a file', async () => {
    const d = folder(); writeFileSync(join(d, 'steps.js'), 'js`1 + 1`');
    const [a, b] = [await shot(d, [P + '/', '-s', 'phone', '--do', '-'], { input: 'const n = js`await Promise.resolve(20)`\nn + 1' }), await shot(d, [P + '/', '-s', 'phone', '--do', 'steps.js'])];
    assert.match(a.out, /^result +21$/m); assert.match(b.out, /^result +2$/m);
  });

  test('what --do prints reads as it is, and what the report cuts is in a file', async () => {
    const d = folder(), f = (...n) => join(d, '.shot', ...n), run = (code, ...more) => shot(d, [P + '/table', '--do', code, ...more]);
    let r = await run('console.log("CHAT", JSON.stringify(Array.from({ length: 200 }, (_, id) => ({ id, by: "me" }))), phone); page.locator("pre").innerText()'); assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^log +desktop: \| CHAT \[\{"id":0,"by":"me"\},.*… \(\d+ more characters\)$/m); assert.match(r.out, /^result +\| row 0 {2}"0"\n +\| row 1 {2}"7"\n/m); assert.ok(r.out.length < 5000, r.out.length);
    assert.match(line(r, 'uncut'), new RegExp(`^uncut +${f('log.txt')} has all that --do logged and returned$`)); const text = readFileSync(f('log.txt'), 'utf8');
    assert.match(text, /^\[desktop: log 1\]\nCHAT \[\n \{"id":0,"by":"me"\},\n[\s\S]*\n \{"id":199,"by":"me"\}\n\] false\n\n\[phone: log 1\]\n/); assert.match(text, /\n\[result\]\nrow 0\t"0"\nrow 1\t"7"\n[\s\S]*\nrow 299\t"2093"\n$/);
    // Many short ones, and with -o. Without a cut there is no file, and none is left of the run before.
    r = await run('for (let i = 1; i < 251; i++) console.log(i)', '-o', '.shot/a.png'); assert.match(r.out, /^ +30\n +and 220 more\nuncut +\S+\/\.shot\/a-log\.txt has all/m); assert.match(readFileSync(f('a-log.txt'), 'utf8'), /\[log 250\]\n250\n$/); assert.ok(existsSync(f('log.txt')));
    r = await run('"short"'); assert.match(r.out, /^result +"short"$/m); assert.doesNotMatch(r.out, /uncut/); assert.ok(!existsSync(f('log.txt')) && existsSync(f('a-log.txt')));
  });

  test('a text behind a layer that hides it is no overlap, two that both show are', async () => {
    const [a, b] = await Promise.all([shot(folder(), [P + '/layers', '-s', 'phone']), shot(folder(), [P + '/collide', '-s', 'phone'])]);
    assert.match(a.out, /^page +nothing found$/m, a.out); assert.match(b.out, /^text-overlap +p "Under raised" is under b "Over raised" .*\n +p "Under bare" is under b "Over bare" .*\n.*\n +and 8 more text-overlap$/m, b.out);
    const c = await shot(folder(), [P + '/menus', '-s', '400x340@1', '--do', 'shot("x"); page.locator(".m").count()']); assert.match(c.out, /^result +4\n.*\n?page +nothing found$/m, c.out);
  });

  test('frames are at exactly their moments from the press before them on, however busy the machine is, and the page goes on from there', async () => {
    const cpu = spawnSync('taskset', ['-V']).status === 0 ? String(availableParallelism() - 1) : undefined, d = folder(), hogs = [], code = 'page.click("#go"); frames(4, 100); console.log(js`[log.length, log.frames]`); shot("end"); page.waitForFunction(() => log.length > 3); js`[log.join(), Math.abs(document.timeline.currentTime - performance.now()) < 50, Math.abs(new Date() - Date.now()) < 50]`';
    if (cpu) for (let i = 0; i < 6; i++) hogs.push(spawn('taskset', ['-c', cpu, process.execPath, '-e', 'const t = Date.now(); while (Date.now() - t < 12000);'], { stdio: 'ignore' }));
    try {
      const r = await shot(d, [P + '/ease', '-s', '460x180@1', '--do', code], { cpu }); assert.equal(r.code, 0, r.out + r.err); assert.doesNotMatch(r.out, /not settled|error/);
      // Every box is where it belongs after so many ms: moved by transition, animate(), one with its start set by the clock, animation frames, a timer and Date, in a shadow root, by SVG.
      for (const t of [0, 100, 200, 300]) for (let box = 0; box < 7; box++) { const f = join(d, `.shot/${t}ms.png`), y = 30 + 20 * box, slack = box === 4 ? 12 : 1; assert.equal(pixel(f, t + 20 - slack - 1, y), 'cc3333', `box ${box} at ${t} ms`); assert.equal(pixel(f, t + 21, y), 'ffffff', `box ${box} at ${t} ms`); if (t) assert.equal(pixel(f, t - slack - 1, y), 'ffffff', `box ${box} at ${t} ms`); }
      const [, said, count] = r.out.match(/^log +\[(\d+),(\d+)\]$/m); assert.equal(+said, 2, r.out); assert.ok(count >= 18 && count <= 24, `sixty animation frames to the second: ${count} in 300 ms`);
      assert.match(r.out, /^result +\["timer 1[01]0,next 1[5-7]0,end (?:3[89]|4[0-3])0,late 10[0-4]0",true,true\]$/m); assert.equal(pixel(join(d, '.shot/end.png'), 410, 30), 'cc3333');
    } finally { for (const h of hogs) h.kill(); }
  });

  test('frames: without a distance, on a page that opens meanwhile, and after a press that fails', async () => {
    const at = 'document.querySelector("#b") && new DOMMatrix(getComputedStyle(b).transform).e', d = folder(), r = await shot(d, [P + '/ease', '-s', '460x180@1', '--do', `page.click("#go"); frames(3, 0); js\`${at}\``]); assert.equal(r.code, 0, r.out); assert.ok(+r.out.match(/^result +([\d.]+)$/m)?.[1] > 0, r.out);
    const s = await shot(folder(), [P + '/ease', '-s', '460x180@1', '--do', `try { page.click("#none", { timeout: 300 }); frames(2, 40) } catch { console.log("failed") } page.click("#go"); wait(500); js\`${at}\``]); assert.match(s.out, /^log +"failed"\nresult +400$/m, s.out);
    const n = await shot(folder(), [P + '/tip', '-s', 'phone', '--do', 'page.click("a"); frames(2, 40); page.goto("/ease"); if (phone) page.click("#go"); frames(3, 100); js`log.join()`']); assert.equal(n.code, 0, n.out); assert.match(n.out, /5 shots/); assert.match(n.out, /^result +"timer 1[01]0,next 1[5-7]0"$/m, n.out);
  });

  test('at phone sizes a click is a tap, and still waits for the page it leads to', async () => {
    const r = await shot(folder(), [P + '/tip', '--do', 'page.click("#b"); const tip = page.isVisible("#t"); page.locator("#b").click({ button: "right" }); page.getByText("Save").dblclick(); const all = js`log.join()`; page.mouse.move(0, 0); page.locator("a").click(); console.log(tip, all); page.url()']); assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^log +desktop: true "click mouse,contextmenu mouse,click mouse,click mouse,dblclick "$/m); assert.match(r.out, /^log +phone: false "click touch,contextmenu mouse,click mouse,click mouse,dblclick "$/m); assert.match(r.out, /^result +"http:\/\/localhost:\d+\/state\?state=next"$/m);
  });

  test('a close-up leaves what can be seen where it is, and brings the rest into view', async () => {
    const r = await shot(folder(), [P + '/list', '-s', 'desktop,phone', '--at', '#r12', '--do', 'page.hover("#r12"); shot("a"); const a = js`l.scrollTop`; js`l.scrollTop = 0`; shot("b"); [a, js`l.scrollTop > 200`]']); assert.equal(r.code, 0, r.out); assert.match(r.out, /^result +\[400,true\]$/m);
    const s = await shot(folder(), [P + '/list', '-s', 'phone', '--at', '#l > div >> nth=0', '--do', 'shot(); js`l.scrollTop`']); assert.match(s.out, /^result +0$/m);
  });

  test('--room shows what sticks out of an element, and a tall one is one picture with what is open over it', async () => {
    const d = folder(), f = join(d, '.shot/desktop.png'), css = (x, y, of = f) => pixel(of, 2 * x, 2 * y); let r = await shot(d, [P + '/side', '-s', 'desktop', '--at', '#s']); assert.equal(r.code, 0, r.out); assert.deepEqual(size(f), [2 * 248, 2 * 1048]); assert.deepEqual(size(r.sheet), [496, 24 + 2096]);
    r = await shot(d, ['again', '--room', '110']); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /since/); assert.deepEqual(size(f), [2 * 420, 2 * 1220]);
    // The bar at the top of the screen is left out.
    assert.equal(css(380, 240), 'cc3333'); assert.equal(css(210, 1100), '3366cc'); assert.equal(css(210, 15), 'ffffff');
    r = await shot(d, ['again', '--room', '320']); assert.equal(r.code, 0, r.out); const [one, two] = [1, 2].map(n => join(d, `.shot/desktop-${n}.png`)); assert.deepEqual([size(one), size(two)], [[2 * 840, 2 * 900], [2 * 840, 2 * 500]], 'too tall for one file');
    // The page was scrolled to 250 to have the element in the middle, so the menu that sticks to the screen was at 750, and it is there once.
    assert.equal(css(70, 780, one), '228844'); assert.equal(css(70, 740, one), 'ffffff'); for (let y = 5; y < 500; y += 40) assert.equal(css(70, y, two), 'ffffff');
    r = await shot(d, [P + '/side', '--room', '9']); assert.equal(r.code, 2); assert.match(r.err, /--room is the room around the element of --at, and there is none/);
  });

  test('identical shots appear once, with every name', async () => {
    const r = await shot(folder(), [P + '/', '-s', 'phone', '-t', 'light,dark']);
    assert.match(r.out, /390x868, 2 shots/); assert.match(r.out, /^identical +light = dark$/m);
    const s = await shot(folder(), [P + '/dark', '-s', 'phone']); assert.match(s.out, /^themes +the page has dark rules/m);
  });

  test('again and --changed compare with the last run of the same shot', async () => {
    const d = folder(), other = await serve(), u = `:${other.port}/state?state={one,two}`; // its own server, because the page is edited
    try {
      let r = await shot(d, [u, '-s', 'desktop']); assert.doesNotMatch(r.out, /since/);
      r = await shot(d, ['again']); assert.match(r.out, /^since \d\d:\d\d +identical$/m);
      await shot(d, [`:${other.port}/dark`, '-s', 'desktop']); // another page in between must not become the baseline
      other.edit = (path, html) => html.replace("'State '", "(location.search.includes('two')?'Changed ':'State ')").replace('</h1>', "</h1><script>location.search.includes('two')&&nothing()</script>");
      r = await shot(d, [u, '-s', 'desktop', '--changed']); assert.equal(r.code, 0);
      assert.match(r.out, /before \| after/); assert.match(r.out, /^since .*state=two changed: h1#h "Changed two" \(\d+,\d+ \d+x\d+\)$/m); assert.match(r.out, /^ +state=one identical$/m); assert.match(r.out, /^state=two +NEW page error: "ReferenceError: nothing is not defined"/m);
      assert.ok(size(r.sheet)[0] < 1000, 'only the changed area is shown');
      other.edit = null;
      r = await shot(d, ['again']); assert.match(r.out, /2 shots/); assert.match(r.out, /^FIXED +state=two: page error/m); assert.match(r.out, /as last time, so it may differ on every run/);
      r = await shot(d, ['again', '--changed']); assert.match(r.out, /nothing changed/); assert.match(r.out, /^since .*identical$/m); assert.ok(size(r.sheet)[1] < 60);
    } finally { await other.stop(); }
  });

  test('what was not done before, or failed, is no baseline', async () => {
    const d = folder(); await shot(d, [P + '/state?state=one', '-s', 'phone']);
    let r = await shot(d, ['again', '-t', 'dark']); assert.doesNotMatch(r.out, /since/, 'another theme has no baseline yet');
    r = await shot(d, ['again', '--do', 'page.waitForTimeout(1)']); assert.doesNotMatch(r.out, /since/, 'other actions have no baseline yet');
    // A run whose step fails must not become the baseline.
    r = await shot(d, ['again', '--do', 'shot("x"); page.click("nav")']); assert.equal(r.code, 1);
    r = await shot(d, ['again']); assert.doesNotMatch(r.out, /since/);
  });

  test('spaces, unicode, queries, braces', async () => {
    const d = folder('ünï çode '), f = join(d, 'a#b {x,y}.html'); writeFileSync(f, '<meta name=viewport content="width=device-width"><h1></h1><script>document.querySelector("h1").textContent=new URLSearchParams(location.search).get("q")+location.hash</script>');
    const r = await shot(d, ['a#b {x,y}.html?q={sm all,größe}#z', `${P}/héllo wörld/страница?q=a b`, '-s', 'desktop', '--do', 'page.evaluate(() => decodeURI(document.querySelector("#p, h1").textContent + (window.p?.textContent || "")))']);
    assert.equal(r.code, 0, r.out); assert.match(r.out, /"sm all#z"/); assert.match(r.out, /"größe#z"/); assert.match(r.out, /\/héllo wörld\/страница\?q=a b"/); assert.ok(existsSync(r.sheet));
  });

  test('a server that is down does not lose the other pages', async () => {
    const r = await shot(folder(), ['localhost:5349/x', P + '/', 'missing.html', '-s', 'phone']);
    assert.equal(r.code, 1); assert.match(r.out, /^\S+sheet\.png .*1 shot,/m); assert.match(line(r, 'not loaded'), /nothing is listening[\s\S]*no file "missing.html"/);
  });

  test('pages that never settle are shot after 10 s, and the report says what went on', async () => {
    const r = await shot(folder(), [P + '/ticker', P + '/never', '-s', 'desktop']);
    assert.equal(r.code, 0); assert.match(r.out, /2 shots/); assert.match(r.out, /after \d\d s: the layout keeps changing: div#t/); assert.match(r.out, /after \d\d s: GET \/api\/never has not finished/);
  });

  test('a page that gets no processor time is waited for and not blamed', { skip: viaDaemon || spawnSync('taskset', ['-V']).status !== 0 || !existsSync('/proc/self/schedstat') }, async () => {
    const cpu = String(availableParallelism() - 1), hogs = []; // the run and eight busy programs on one processor, from the moment when the page loads
    server.once('work', () => { for (let i = 0; i < 8; i++) hogs.push(spawn('taskset', ['-c', cpu, process.execPath, '-e', 'const t = Date.now(); while (Date.now() - t < 8000);'], { detached: true, stdio: 'ignore' })); });
    try {
      const r = await shot(folder(), [P + '/work?cpu=1200', '-s', 'phone', '--do', 'js`h.textContent`'], { cpu }); assert.equal(hogs.length, 8); assert.equal(r.code, 0, r.out + r.err);
      assert.match(r.out, /^result +"Done"$/m); assert.doesNotMatch(r.out, /block|respond|not settled/, r.out); assert.equal(r.out.match(/^busy machine +this run got a processor only about \d+% of the time it wanted one\. So it took longer, and still waited until each page was ready$/gm)?.length, 1, r.out);
    } finally { for (const h of hogs) h.kill(); }
  });

  test('a page that its own script blocks is found all the same', async () => {
    const r = await shot(folder(), [P + '/work?cpu=8000', P + '/', '-s', 'phone']); assert.match(r.out, /not settled: after \d+ s: a script of the page is blocking it/, r.out); assert.equal(r.code, 0); assert.match(r.out, /2 shots/);
  });

  test('a page stuck in a script stops at the time limit without losing the others', async () => {
    const r = await shot(folder(), [P + '/hang', P + '/', '-s', 'desktop'], { env: { SHOT_MAX_SECONDS: 10 } });
    assert.equal(r.code, 1); assert.match(r.out, /1 shot,/); assert.match(r.out, /^stopped +\/hang: after 10 s, while (waiting for the page|taking the picture)/m);
  });

  test('ready means: replies drawn, animations over, streams and polls ignored', async () => {
    const d = folder(), r = await shot(d, [P + '/slow', P + '/enter', P + '/script-motion', P + '/spin', P + '/streams', '-s', '400x300@1', '--do', 'const t = Date.now(); shot("a"); [js`document.querySelector("h1")?.textContent`, Date.now() - t < 4000]']);
    assert.equal(r.code, 0, r.out); assert.match(r.out, /\["Arrived",true\]/); assert.doesNotMatch(r.out, /not settled|still moving|false/);
    const file = n => join(d, '.shot', readdirSync(join(d, '.shot')).find(f => f.includes(n)));
    assert.equal(pixel(file('enter'), 60, 100), '228844', 'the card has arrived'); assert.equal(pixel(file('script-motion'), 279, 40), 'cc3366', 'the box has arrived'); assert.equal(pixel(file('script-motion'), 199, 40), 'ffffff');
  });

  test('what ends by itself is waited for: timers, workers, frames, canvases, databases. What repeats is not', async () => {
    const r = await shot(folder(), [P + '/late-{timer,worker,frame,canvas,db}', P + '/polls', '-s', '400x300@1', '--do', 'js`h.textContent`']);
    assert.equal(r.code, 0, r.out); assert.equal(line(r, 'result'), 'result        "done"', r.out); assert.match(r.out, /6 shots/);
    const quick = await shot(folder(), [P + '/polls', '-s', 'phone', '--do', 'const t = Date.now(); page.reload(); shot("a"); const first = Date.now() - t; const u = Date.now(); shot("b"); [first < 3500, Date.now() - u < 1500]']); assert.match(quick.out, /^result +\[true,true\]$/m);
    // After an action a message that goes away again is what the agent wants to see.
    const c = await shot(folder(), [P + '/copy', '-s', 'phone', '--do', 'page.click("button"); shot(); js`document.querySelector("button").textContent`']); assert.match(c.out, /^result +"Copied"$/m);
  });

  test('the page sees native functions', async () => {
    const r = await shot(folder(), [P + '/native', '-s', 'phone', '--do', 'js`h.textContent`']); assert.match(r.out, /^result +"setTimeout,1,true,true,true,0,3,TypeError,1"$/m);
    const f = await shot(folder(), [P + '/native-frames', '-s', 'phone', '--do', 'js`h.textContent`']); assert.match(f.out, /^result +"number,requestAnimationFrame,1,true,TypeError,true,number,true,true,same frame,later"$/m);
  });

  test('a request that was sent before can still bring the page', async () => {
    const [a, b, c] = await Promise.all([['/twice', 'page.reload(); shot(); js`h.textContent`'], ['/retry', 'js`h.textContent`'], ['/refresh', 'for (let i = 0; i < 4; i++) { page.click("button"); shot(); console.log(js`h.textContent`) }']].map(([p, code]) => shot(folder(), [P + p, '-s', 'phone', '--do', code])));
    assert.match(a.out, /^result +"Arrived"$/m, 'the second document asks for the same again'); assert.match(b.out, /^result +"Third"$/m, 'the first two answers were errors'); assert.deepEqual([...c.out.matchAll(/^(?:log)? +"(.*)"$/gm)].map(m => m[1]), ['1', '2', '3', '4'], 'a click makes the same request news again');
  });

  test('a sign that says the page is loading is waited for, as long as something can take it away', async () => {
    const d = folder(), [a, b] = await Promise.all([shot(d, [P + '/sign', '-s', 'phone', '--do', 'js`h.textContent`']), shot(folder(), [P + '/sign-stays', P + '/sign-mock', '-s', 'phone', '--do', 'js`performance.now()`'])]);
    assert.match(a.out, /^result +"Arrived"$/m, a.out); assert.match(a.out, /nothing found/);
    assert.match(b.out, /loading +div#h "Loading team…" is still showing/, b.out); assert.doesNotMatch(b.out, /not settled|docks/); const [stays, mock] = [...b.out.matchAll(/: (\d+)(?:\.\d+)?$/gm)].map(m => +m[1]); assert.ok(stays > 5000 && stays < 9000, `${stays}`); assert.ok(mock < 4000, `${mock}`);
  });

  test('fewer animation frames while it only waits, all of them otherwise and with --smooth', async () => {
    const code = 'wait(1500); js`[at.filter(t => t > 1200 && t < 2600).length, at.filter(t => t > performance.now() - 1400).length]`', run = async (...more) => { const r = await shot(folder(), [P + '/moving', '-s', 'phone', '--do', code, ...more]); return JSON.parse(r.out.match(/^result +(\[.*\])$/m)?.[1] ?? assert.fail(r.out)); };
    const [slow, all] = await run(), [smooth] = await run('--smooth'); assert.ok(slow >= 8 && slow <= 26, `${slow}`); assert.ok(all > 1.5 * slow, `wait(): ${all} after ${slow}`); assert.ok(smooth > 1.5 * slow, `--smooth: ${smooth} instead of ${slow}`);
    const d = await shot(folder(), [P + '/drawn', P + '/moving', '-s', 'phone', '--do', 'js`h.textContent`'.replace('h.', 'document.querySelector("h1").')]); assert.match(d.out, /"90 frames"/, 'a canvas that is drawn frame by frame gets there in its usual time'); assert.match(d.out, /still moving: a script was still moving div#m after 3 s$/m);
  });

  test('an animation that starts late is waited for, and a loop that never does anything costs nothing', async () => {
    const end = 'js`[document.getElementById("h").dataset.end ?? document.getElementById("h").textContent, performance.now()]`';
    const [a, b] = await Promise.all([shot(folder(), [P + '/tween?delay={700,0}&ms=500', P + '/{count,approach}', '-s', 'phone', '--do', end]), shot(folder(), [P + '/follower', P + '/steps?n={100,1e9}', '-s', 'phone', '--do', end])]);
    const got = r => [...r.out.matchAll(/: \["(.*)",([\d.]+)\]$/gm)].map(m => [m[1], +m[2]]);
    assert.deepEqual(got(a).map(g => g[0]), ['there', 'there', '42', '1000'], a.out); assert.doesNotMatch(a.out, /moving|not settled/, 'a movement that is over is no finding'); assert.match(a.out, /^all +nothing found$/m);
    const [idle, some] = got(b); assert.ok(idle[1] < 1400, `an idle loop: ${idle[1]} ms`); assert.equal(some[0], 'there', 'steps per frame arrive in their usual time');
    assert.match(b.out, /mid-movement: a script moves div#h by one step per frame, and after 3 s it had not arrived\. If it should: --do 'wait\(3000\)'$/m); assert.equal(b.out.match(/still moving|mid-movement/g).length, 1, b.out);
  });

  test('only signs in the picture are waited for, all of them together, and a reload socket is nothing to wait for', async () => {
    const code = ['-s', 'phone', '--do', 'js`performance.now()`'];
    const [a, b] = await Promise.all([shot(folder(), [P + '/dock', P + '/dev', ...code]), shot(folder(), [P + '/dock', '--full', '-s', 'phone', '--do', 'shot("x"); js`performance.now()`'])]);
    const of = (r, k) => +r.out.match(new RegExp(`^(?:result)? +(?:/${k}: )?([\\d.]+)$`, 'm'))?.[1]; assert.ok(of(a, 'dock') < 4000, a.out); assert.ok(of(a, 'dev') < 1500, a.out);
    assert.doesNotMatch(a.out, /dock 4|div "x"/); assert.ok(of(b, 'dock') > 5000, b.out); assert.match(b.out, /loading +div#h "Loading more\.\.\." is still showing/); assert.doesNotMatch(b.out, /not settled/);
  });

  test('after a click, a timer of less than a second is waited for', async () => {
    const r = await shot(folder(), [P + '/save', '-s', 'phone', '--do', 'page.click("button"); shot(); js`h.textContent`']); assert.match(r.out, /^result +"Saved"$/m);
  });

  test('a sheet belongs to one project, and is known again without the memory', async () => {
    const d = folder(), e = folder(), place = folder(), out = join(place, 'mine.png'), bytes = () => readFileSync(out), run = (cwd, ...a) => shot(cwd, a);
    let r = await run(d, P + '/', '-s', 'phone', '-o', out); assert.equal(r.code, 0, r.err); const first = bytes();
    r = await run(e, P + '/state?state=e', '-s', 'phone', '-o', out); assert.equal(r.code, 2, r.out); assert.match(r.err, new RegExp(`this sheet belongs to a run in ${d} at \\d\\d:\\d\\d\\. Give yours a name in this folder\nexample: shot :5173 -o \\.shot/mine\\.png`)); assert.ok(bytes().equals(first));
    // again -o repeats the run of that sheet or none.
    await run(e, P + '/state?state=e', '-s', 'phone'); r = await run(e, 'again', '-o', out); assert.equal(r.code, 2); assert.match(r.err, new RegExp(`the last run for this sheet was in ${d} at .*, not in this folder\\. Give the whole command, or repeat another one: shot again\n`)); assert.ok(bytes().equals(first));
    r = await run(d, 'again', '-o', '.shot/other.png'); assert.equal(r.code, 2); assert.match(r.err, /no run in this folder has used this sheet\. .*: shot again -o .*mine\.png/);
    // Beside the sheet of the folder, neither overwrites the other.
    r = await run(e, P + '/state?state=x', '-s', 'phone', '-o', '.shot/x.png'); assert.equal(r.code, 0, r.err); const x = readFileSync(join(e, '.shot/x.png'));
    r = await run(e, P + '/', '-s', 'phone', '--do', 'shot("x"); shot("y")'); assert.match(r.out, /^full size +x-2\.png y\.png,/m); assert.ok(readFileSync(join(e, '.shot/x.png')).equals(x)); r = await run(e, P + '/', '-o', '.shot/y.png'); assert.equal(r.code, 2);
    // Two projects at the same moment: the later one is refused, or both hear of it.
    const both = await Promise.all([d, e].map(cwd => run(cwd, P + '/', '-s', 'phone', '-o', join(place, 'both.png')))); assert.ok(both.some(r => r.code === 2) || both.some(r => /^note +another shot run used this sheet at the same time/m.test(r.out)), both.map(r => r.out).join('')); rmSync(place, { recursive: true }); mkdirSync(place); await run(d, 'again', '-o', out);
    if (viaDaemon) return; const fresh = () => ({ env: { SHOT_DIR: mkdtempSync(join(root, 'private-')) } }), again = [P + '/', '-s', 'phone', '-o', out];
    r = await shot(d, again, fresh()); assert.equal(r.code, 0, r.err); assert.deepEqual(readdirSync(place).sort(), ['mine-phone.png', 'mine.png']);
    writeFileSync(join(place, 'copy.png'), bytes()); r = await shot(d, again.with(-1, join(place, 'copy.png')), fresh()); assert.equal(r.code, 2, 'a copy that somebody put elsewhere');
    writeFileSync(out, Buffer.concat([bytes(), Buffer.from('more')])); r = await shot(d, again, fresh()); assert.equal(r.code, 2, 'a sheet that somebody changed');
  });

  test('the sheet names its page', async () => {
    const d = folder(), read = async q => { const r = await shot(d, [`${P}/state?state=1&${q}`, '-s', 'phone']); assert.equal(r.code, 0, r.err); return readFileSync(r.sheet); }, a = await read('agent=a'), b = await read('agent=bb'), boxes = diff(a, b);
    assert.ok(boxes.length && boxes.every(([, y, , h]) => y + h <= 24), JSON.stringify(boxes));
  });

  test('waiting for other runs does not eat the time limit', async () => {
    const d = folder(), run = counted => new Promise(ok => { let out = ''; const c = spawn(process.execPath, ['--input-type=module', '-e', `import { main } from ${JSON.stringify(MAIN)}; import { useSlots } from ${JSON.stringify(new URL('./slots.mjs', MAIN).href)};
      let from = 0, to = 0; useSlots(async work => { from = performance.now(); await new Promise(r => setTimeout(r, 7000)); to = performance.now(); return work(); }); await main(['${P}/', '-s', 'phone', '-o', '${counted}.png'], { waited: () => ${counted ? 'from && (to || performance.now()) - from' : '0'} });`], { cwd: d, env: { ...process.env, SHOT_DIR: join(root, 'memory'), SHOT_MAX_SECONDS: 6 } }); c.stdout.on('data', x => { out += x; }); c.on('close', code => ok({ code, out })); });
    const [with_, without] = await Promise.all([run(true), run(false)]); assert.equal(with_.code, 0, with_.out); assert.match(with_.out, /^waited +7 s /m); assert.equal(without.code, 1); assert.match(without.out, /^stopped /m);
  });

  test('a reply that the snippet holds back does not hold back the picture', async () => {
    const r = await shot(folder(), [P + '/', '-s', 'phone', '--do', 'page.route("**/api/**", () => {}); page.goto("/slow"); const t = Date.now(); shot("held"); [page.locator("h1").innerText(), Date.now() - t < 4000]']);
    assert.match(r.out, /^result +\["Loading",true\]$/m);
  });

  test('errors of a page are findings, not failures', async () => {
    const r = await shot(folder(), [P + '/throws', P + '/nowhere', '-s', 'desktop']);
    assert.equal(r.code, 0); assert.match(r.out, /page error: "ReferenceError: plans is not defined"  \/throws:1/); assert.match(r.out, /console error: "first 'line' second line"/); assert.match(r.out.split('\n').slice(0, 4).join('\n'), /^HTTP 404 +\/nowhere: the server answered 404 Not Found/m);
    const s = await shot(folder(), [P + '/broken', '-s', 'phone']); assert.equal(s.code, 0); assert.match(s.out.split('\n')[2], /^HTTP 500 +the server answered 500 Internal Server Error/); assert.doesNotMatch(s.out, /nothing found/);
    const i = await shot(folder(), [P + '/file-frame', '-s', 'phone', '--do', 'js`performance.now()`']); assert.doesNotMatch(i.out, /not settled/); assert.ok(+i.out.match(/^result +([\d.]+)$/m)[1] < 5000, i.out);
    const t = await shot(folder(), [P + '/faint', '-s', 'phone', '-t', 'light,dark']); assert.match(t.out, /^text-faint +button "Start" contrast 2\.5:1 /m); assert.equal(t.out.match(/contrast/g).length, 1);
    const b = await shot(folder(), [P + '/blank', '-s', 'phone']); assert.match(b.out, /^blank +the whole picture is #ffffff$/m);
    const m = await shot(folder(), [P + '/no-tag', '-s', 'phone']); assert.match(m.out, /^no viewport tag /m);
  });

  test('a hostile page cannot forge the report', async () => {
    const d = folder(), r = await shot(d, [P + '/evil', '-s', 'desktop', '--do', 'console.log(page.title()); page.locator("button").getAttribute("aria-label")']);
    assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out.replaceAll('\n', ''), /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    for (const l of r.out.trim().split('\n').slice(1)) { assert.match(l, /^(target|log|result|page error|console error|failed|loading|text-\w+|full size|below the fold|  ) /, l); assert.ok(l.length < 400, l); }
    assert.doesNotMatch(r.out.split('\n').slice(2).join('\n').replace(/^(result)? +\| .*$/gm, '').replace(/"(?:[^"\\]|\\.)*"/g, '""'), /nothing found|exit 0|evil[^.:/]/, 'page text only inside quotes or after a bar');
  });

  test('nor through the name of a picture', async () => {
    const r = await shot(folder(), [P + '/title', '-s', 'desktop,phone', '--do', 'shot(page.title()); shot("b"); if (phone) shot("c")']); assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out.replaceAll('\n', ''), /[\p{Cc}\p{Cf}]/u); assert.equal(r.out.split('\n').filter(l => /^all /.test(l)).length, 1, r.out); for (const l of r.out.split('\n').slice(2)) assert.ok(l.length < 400, l);
    const l = await shot(folder(), [P + '/title', P + '/blank', '-s', 'phone', '--do', 'shot(page.title() + "x")']); assert.doesNotMatch(l.out.replaceAll('\n', ''), /[\p{Cc}\p{Cf}]/u); assert.equal(l.out.split('\n').filter(x => /^all +nothing/.test(x)).length, 0, l.out);
  });

  test('names from a page or snippet stay in the folder', async () => {
    const d = folder(), r = await shot(d, [P + '/', '-s', 'phone', '--do', 'shot("../../../up"); shot("sheet"); shot("a/b\\n c"); shot("x"); shot("x")']);
    assert.equal(r.code, 0, r.out); assert.deepEqual(readdirSync(join(d, '.shot')).filter(f => /png/.test(f)).sort(), ['a-b-c.png', 'sheet-2.png', 'sheet.png', 'up.png', 'x-2.png', 'x.png']); assert.deepEqual(readdirSync(d), ['.shot']);
  });

  test('close-ups, frames, full pages, games', async () => {
    let r = await shot(folder(), [P + '/cards', '--at', '.card', '-s', 'desktop']); assert.match(r.out, /568x238 at 200%, 1 shot/); assert.match(r.out, /^close-up +the first visible of 3 matches$/m);
    r = await shot(folder(), [P + '/cards', '--at', '.crad', '-s', 'desktop']); assert.equal(r.code, 1); assert.match(r.out, /^--at failed +nothing matches\. Close: div\.card "Card 1"/m); assert.match(r.out, /1 shot/);
    r = await shot(folder(), [P + '/spin', '-s', 'desktop', '--at', '.spinner', '--do', 'frames(5, 100)']); assert.match(r.out, /5 shots/); assert.doesNotMatch(r.out, /identical/);
    r = await shot(folder(), [P + '/tall', '--full', '-s', 'phone']); assert.match(r.out, /1 shot/); assert.doesNotMatch(r.out, /below the fold/); assert.match(r.out, /^full size +phone-1\.png to phone-5\.png,/m); const f = n => join(r.sheet, `../phone-${n}.png`), [w, h] = size(f(5)); assert.deepEqual([w, h + 4 * size(f(1))[1]], [780, 2 * 3707]); assert.equal(pixel(f(5), 100, h - 100), 'cc3333', 'the lazy picture at the end is there');
    r = await shot(folder(), [P + '/game', '-s', '320x120@1', '--do', 'js`game.start()`; shot("red"); js`game.n = 2; game.draw()`; shot("green")']); assert.equal(pixel(join(r.sheet, '../red.png'), 100, 50), 'cc3333'); assert.equal(pixel(join(r.sheet, '../green.png'), 100, 50), '33cc33');
  });

  test('a full page does not disturb what it shows, and bars that stay on the screen appear once', async () => {
    const d = folder(); for (let i = 0; i < 2; i++) {
      const r = await shot(d, [P + '/chart', '--full', '-s', '600x400@1']), f = n => join(d, `.shot/600x400-${n}.png`); assert.equal(r.code, 0, r.out);
      assert.equal(pixel(f(1), 300, 20), 'cc3333'); assert.equal(pixel(f(1), 300, 150), '228844', 'the chart is drawn'); assert.deepEqual([pixel(f(2), 300, 5), pixel(f(2), 300, 50)], ['ffffff', 'ffffff'], 'no bar in the second piece');
      assert.equal(size(f(8))[1], 160); assert.equal(pixel(f(8), 300, 159), 'ffcc00'); if (i) assert.match(r.out, /identical$/m);
    }
    // The page is as it was afterwards, and a snippet can go on.
    const r = await shot(d, [P + '/chart', '--full', '-s', '600x400@1', '--do', 'js`scrollTo(0, 70)`; shot("a"); js`[scrollY, l.style.visibility, document.querySelector("[style*=sticky]").getAttribute("style")]`']); assert.match(r.out, /^result +\[70,"","position:sticky;top:0;height:60px;background:#36c"\]$/m);
  });

  test('a phone that shrinks a page: close-ups and the whole page', async () => {
    const d = folder(); let r = await shot(d, [P + '/no-tag-tall', '-s', 'phone', '--at', '#b']); assert.equal(r.code, 0, r.out);
    const f = join(d, '.shot/phone.png'), [w, h] = size(f); assert.equal(pixel(f, w / 2, Math.floor(h / 2)), 'cc3333'); assert.equal(pixel(f, 5, 5), 'ffffff'); assert.ok(w > 270 && w < 290, w);
    r = await shot(d, [P + '/no-tag-tall', '-s', 'phone', '--full']); assert.equal(r.code, 0, r.out); const all = readdirSync(join(d, '.shot')).filter(f => /^phone-/.test(f)); assert.equal(all.length, 3); const last = join(d, '.shot/phone-3.png'); assert.equal(pixel(last, 300, size(last)[1] - 5), '3366cc');
  });

  test('whole pages by name, also where the content is wider than the phone', async () => {
    const d = folder(), f = n => join(d, `.shot/${n}.png`), end = n => pixel(f(n), 100, size(f(n))[1] - 20);
    let r = await shot(d, [P + '/wide', '-s', 'phone', '--full', '--do', 'js`scrollTo(0, 1e4)`; shot("a"); shot("b", { fullPage: false }); js`[scrollX, visualViewport.pageLeft]`']); assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^full size +a-1\.png to a-2\.png, b\.png,/m); assert.equal(end('a-2'), '3366cc', 'the end of the page'); assert.equal(size(f('a-1'))[1] + size(f('a-2'))[1], 2 * 1360); assert.deepEqual(size(f('b')), [780, 1688]);
    r = await shot(d, [P + '/tall', '-s', 'phone', '--do', 'shot("one"); shot("all", { fullPage: true }); shot({ fullPage: true })']); assert.equal(r.code, 0, r.out); assert.match(r.out, /^full size +one\.png, all-1\.png to all-5\.png, shot-3-1\.png to shot-3-5\.png,/m);
    r = await shot(d, [P + '/', '-s', 'phone', '--do', 'shot("x", { path: "x.png" })']); assert.equal(r.code, 1); assert.match(r.out, /shot\(\) takes a name and \{fullPage: true\}, not path/);
    r = await shot(d, [P + '/wide', '-s', 'phone', '--at', '#b']); assert.equal(r.code, 0, r.out); const [w, h] = size(f('phone')); assert.deepEqual([w, h], [2 * 148, 2 * 148]); assert.equal(pixel(f('phone'), w / 2, h / 2), '228844');
  });

  test('the sheet shows the page of this run, and pictures that did not change are not written again', async () => {
    const d = folder(), other = await serve(); try {
      const ids = () => ['desktop', 'phone'].map(n => statSync(join(d, `.shot/${n}.png`)).ino); let before;
      other.edit = (path, html) => html.replace('background:#fff', 'background:#c33'); await shot(d, [`:${other.port}/`]); assert.equal(pixel(join(d, '.shot/sheet.png'), 700, 700), 'cc3333'); before = ids();
      await shot(d, ['again']); assert.deepEqual(ids(), before);
      other.edit = (path, html) => html.replace('background:#fff', 'background:#3c3'); await shot(d, ['again']); assert.equal(pixel(join(d, '.shot/sheet.png'), 700, 700), '33cc33'); assert.notDeepEqual(ids(), before);
    } finally { await other.stop(); }
  });

  test('a read-only folder, a git-ignored one, and a planted link', async () => {
    let cwd = '/proc'; if (process.getuid?.() !== 0) { cwd = folder(); chmodSync(cwd, 0o555); }
    const tmp = folder('tmp'), r = await shot(cwd, [P + '/', '-s', 'phone'], { env: { TMPDIR: tmp } });
    assert.equal(r.code, 0, r.out + r.err); const sheet = r.out.split('  ')[0]; assert.ok(sheet.startsWith(tmp) && existsSync(sheet)); assert.match(r.out, /^note +this folder cannot be written/m);
    const again = await shot(cwd, ['again'], { env: { TMPDIR: tmp } }); assert.match(again.out, /^since .*identical$/m);
    const d = folder(); execFileSync('git', ['init', '-q', d]); writeFileSync(join(d, '.gitignore'), 'out/\n'); mkdirSync(join(d, 'out'));
    for (const c of [d, join(d, 'out')]) { const g = await shot(c, [P + '/', '-s', 'phone']); assert.equal(g.code, 0); assert.ok(existsSync(g.sheet)); }
    assert.equal(execFileSync('git', ['-C', d, 'status', '--porcelain'], { encoding: 'utf8' }), '?? .gitignore\n');
    const l = folder(), prey = folder(); writeFileSync(join(prey, 'sheet.png'), 'precious'); symlinkSync(prey, join(l, '.shot'));
    const s = await shot(l, [P + '/', '-s', 'phone'], { env: { TMPDIR: tmp } }); assert.equal(s.code, 0); assert.equal(readFileSync(join(prey, 'sheet.png'), 'utf8'), 'precious'); assert.deepEqual(readdirSync(prey), ['sheet.png']);
  });

  test('two runs at once: same folder, other folder, own sheet', async () => {
    const d = folder(), e = folder(), all = await Promise.all([shot(d, [P + '/', '-s', 'phone']), shot(d, [P + '/state?state=x', '-s', 'phone']), shot(e, [P + '/dark', '-s', 'phone']), shot(d, [P + '/cards', '-s', 'phone', '-o', 'mine.png'])]);
    for (const r of all) assert.equal(r.code, 0, r.out + r.err);
    assert.match(all[0].out + all[1].out, /^note +another shot run used this sheet at the same time/m); assert.doesNotMatch(all[2].out + all[3].out, /another shot run/);
    for (const f of [all[0].sheet, all[2].sheet, join(d, 'mine.png')]) assert.deepEqual(size(f), [390, 868]);
    assert.deepEqual(readdirSync(d).sort(), ['.shot', 'mine-phone.png', 'mine.png']); assert.deepEqual(readdirSync(join(d, '.shot')).filter(f => /tmp|run-/.test(f)), []);
    // `again` follows the sheet: each of the two agents gets its own command and baseline back.
    const mine = await shot(d, ['again', '-o', 'mine.png']); assert.match(mine.out, /^since .*identical$/m); const plain = await shot(d, ['again']); assert.doesNotMatch(plain.out.split('\n')[1], /cards/);
  });

  test('https with a home-made certificate on a private host, also when the scheme was not typed', { skip: spawnSync('openssl', ['version']).error && 'needs openssl' }, async () => {
    const d = folder(), key = join(d, 'k.pem'), cert = join(d, 'c.pem'); execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
    const secure = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, server.handler); let port = 5340; for (; ; port++) try { await new Promise((ok, no) => secure.once('error', no).listen(port, 'localhost', ok)); break; } catch (e) { if (port > 5348) throw e; secure.removeAllListeners('error'); }
    try { for (const [u, more] of [[`https://localhost:${port}/`, 1], [`localhost:${port}/state?state=x`, 2]]) {
      const r = await shot(d, [u, '-s', 'phone', '--do', 'page.locator("h1").innerText()']); assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /^result +"(Room|State x)"$/m); assert.match(r.out, /certificate of localhost:\d+ is not one that browsers trust/); assert.equal(/does not answer http. Opened with https/.test(r.out), more === 2);
    } } finally { secure.closeAllConnections(); secure.close(); }
  });

  test('a picture has the pixels that Playwright gives it, without a caret, and the page notices nothing', async () => {
    const session = await driver.openBrowser(), html = body => `data:text/html,${encodeURIComponent(`<!doctype html><title>x</title>${body}<input id=i value=abc style="font-size:40px"><div style="height:3000px;background:linear-gradient(red,blue)"></div><script>window.seen=[];addEventListener('resize',()=>seen.push('resize'));new ResizeObserver(()=>seen.push('observer')).observe(document.documentElement)</script>`)}`;
    try {
      for (const [body, size] of [['<meta name=viewport content="width=device-width">', { width: 390, height: 844, scale: 2, phone: true }], ['', { width: 390, height: 844, scale: 2, phone: true }], ['', { width: 700, height: 500 }], ['', { width: 701, height: 501, scale: 1.5 }]]) for (const top of [0, 333]) {
        const { page, context } = await driver.newPage(session.browser, size), what = JSON.stringify([size, top]); await page.goto(html(body)); await page.focus('#i'); await page.evaluate(y => scrollTo(0, y), top); await driver.settle(page); await page.evaluate(() => { seen.length = 0; });
        for (const clip of [undefined, ...(await page.evaluate(() => visualViewport.scale) === 1 ? [{ x: 20, y: 30, width: 200, height: 151 }] : [])]) {
          const [mine, theirs] = [await driver.capture(page, { clip }), await page.screenshot({ clip })]; assert.deepEqual(sizeOf(mine), sizeOf(theirs), what); assert.deepEqual(diff(theirs, mine), [], what);
        }
        assert.deepEqual(await page.evaluate(() => seen), [], what); assert.ok(!await page.evaluate(() => i.getAttribute('style').includes('caret')), what); await context.close();
      }
    } finally { await session.close(); }
  });

  test('letters of web fonts keep their widths, as on a Mac or a phone', async t => {
    let font; try { font = readFileSync(execFileSync('fc-match', ['-f', '%{file}', 'sans-serif:fontformat=TrueType'], { encoding: 'utf8' })).toString('base64'); } catch { return t.skip('no font here to send to the page'); }
    const d = folder(); writeFileSync(join(d, 'font.html'), `<!doctype html><meta name=viewport content="width=device-width"><title>x</title><style>@font-face{font-family:W;src:url(data:font/ttf;base64,${font})}p{font:15px W}</style><h1>Letters</h1><p><span>i</span><span>a</span><span>m</span><span>W</span><span>t</span></p>`);
    const r = await shot(d, ['font.html', '--do', 'js`[...document.querySelectorAll("span")].every(e => Number.isInteger(e.getBoundingClientRect().width))`']); assert.equal(r.out.match(/^result.*$/gm)?.join(), 'result        false', r.out);
  });

  test('the browser gets its shared memory from /dev/shm only where there is room', async () => {
    const d = folder(), args = join(d, 'args'), exe = join(d, 'browser'), real = browser(); writeFileSync(exe, `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\nexec '${real}' "$@"\n`); chmodSync(exe, 0o755);
    const r = await shot(d, [P + '/', '-s', 'phone'], { env: { SHOT_BROWSER: exe } }); assert.equal(r.code, 0, r.out);
    assert.equal(readFileSync(args, 'utf8').includes('--disable-dev-shm-usage'), !roomy('/dev/shm')); assert.match(readFileSync(args, 'utf8'), /--remote-debugging-pipe/);
    assert.equal(ROOM, 4 * 2 ** 30); assert.equal(roomy('/dev/shm'), roomy('/dev/shm', ROOM)); assert.equal(roomy('/dev/shm', 2 ** 60), false); assert.equal(roomy('/nowhere'), false);
  });

  test('a run leaves nothing in the temporary folder', async () => {
    const d = folder(), temp = folder(), r = await shot(d, [P + '/', '-s', 'phone'], { env: { TMPDIR: temp } }); assert.equal(r.code, 0, r.out); assert.deepEqual(readdirSync(temp), []);
    await shot(d, [P + '/never', '-s', 'phone'], { env: { TMPDIR: temp, SHOT_MAX_SECONDS: '2' } }); assert.deepEqual(readdirSync(temp), [], 'also when the time runs out');
  });

  test('output that is cut off by a closed pipe is no error', async () => {
    // Not with a synchronous call: the pages come from this very process.
    const d = folder(), code = await new Promise(ok => spawn('bash', ['-c', `set -o pipefail; "${process.execPath}" "${BIN}" ${P}/ -s phone | true`], { cwd: d, stdio: 'inherit', env: { ...process.env, SHOT_DAEMON: 'off', SHOT_DIR: join(root, 'memory') } }).on('close', ok)); assert.equal(code, 0); assert.ok(existsSync(join(d, '.shot/sheet.png')));
  });
});
