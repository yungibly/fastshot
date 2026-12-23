import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { expand, expandTarget, parseArgs, parseSizes, peekOut, Usage } from '../src/shot/args.mjs';
import { compile, harmless, pageSource } from '../src/shot/snippet.mjs';
import { pack, packStrips, EDGE, MAX_TOKENS } from '../src/shot/pack.mjs';
import { decode, crop, stack, diff, flatColour, sizeOf, stamp, stamped } from '../src/shot/png.mjs';
import { quote, element, address, value, spoken, whole, plain } from '../src/shot/text.mjs';
import { arrange } from '../src/shot/sheet.mjs';
import { report, uncut } from '../src/shot/report.mjs';
import { targetLabels, together } from '../src/shot/labels.mjs';
import { fileName } from '../src/shot/store.mjs';
import { needle, similarity } from '../src/shot/failure.mjs';
import { isPrivateHost } from '../src/shot/hosts.mjs';
import { createSlots, useSlots } from '../src/shot/slots.mjs';
import { playwrights } from '../src/shot/playwright.mjs';

const temp = t => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'shot-test-'))); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('braces expand as in bash', () => {
  assert.deepEqual(expand('a{b,c}d{1..3}'), ['abd1', 'abd2', 'abd3', 'acd1', 'acd2', 'acd3']);
  assert.deepEqual(expand('x{a,{b,c}}'), ['xa', 'xb', 'xc']);
  assert.deepEqual(expand('no{braces}here'), ['no{braces}here']);
  assert.throws(() => expand('{1..100}{1..100}'), Usage);
});

test('targets: ports, hosts, files with odd names', t => {
  const d = temp(t); mkdirSync(join(d, 'sp ace')); writeFileSync(join(d, 'sp ace/a#b?c{x,y}.html'), 'x'); writeFileSync(join(d, 'mock.html'), 'x'); writeFileSync(join(d, 'sp ace/index.html'), 'x');
  const url = s => expandTarget(s, d).map(x => x.url);
  assert.deepEqual(url(':5173/a b?q=ü'), ['http://localhost:5173/a%20b?q=%C3%BC']);
  assert.deepEqual(url('box.lan:8443/x'), ['http://box.lan:8443/x']);
  assert.deepEqual(url('example.com/x'), ['https://example.com/x']);
  assert.deepEqual(url('mock.html?s={1,2}#h'), [`file://${d}/mock.html?s=1#h`, `file://${d}/mock.html?s=2#h`]);
  assert.deepEqual(url('sp ace/a#b?c{x,y}.html?s={1,2}'), [1, 2].map(n => `file://${d}/sp%20ace/a%23b%3Fc%7Bx,y%7D.html?s=${n}`));
  assert.deepEqual(url('sp ace'), [`file://${d}/sp%20ace/index.html`]);
  assert.match(expandTarget('mok.html', d)[0].error, /no file "mok.html".*Closest: "mock.html"/);
});

test('sizes', () => {
  assert.deepEqual(parseSizes('phone,1280x720,390x844,360x640@3').map(s => [s.name, s.scale, s.phone]), [['phone', 2, true], ['1280x720', 1, false], ['360x640@3', 3, true]]);
  assert.throws(() => parseSizes('big'), Usage); assert.throws(() => parseSizes('99999x10'), Usage);
});

test('an unknown option names the closest one', () => {
  for (const [bad, good] of [['--ful', '--full'], ['--viewport', '-s'], ['--dark', '-t'], ['--wait', 'wait(ms) in --do'], ['--selector', '--at'], ['--padding', '--room'], ['--chnged', '--changed']])
    assert.throws(() => parseArgs([':1', bad]), e => e instanceof Usage && e.message.includes(good) && e.message.includes('example: shot'), bad);
  assert.equal(peekOut(['--do', '-o', '-o', 'x.png']), 'x.png');
  assert.throws(() => parseArgs([':1', '-o', 'package.json']), Usage); assert.throws(() => parseArgs([':1', '--at', 'p', '--room', '1em']), /CSS px/); assert.equal(parseArgs([':1', '--at', 'p', '--room=9']).room, '9');
});

test('every call of a snippet is awaited', async () => {
  const log = [], later = v => new Promise(r => setTimeout(() => { log.push(v); r(v); }, 5));
  const scope = { page: { click: later, isVisible: () => later(false), title: () => later('Title'), count: () => later(3), wait: () => later('popup') }, out: [] };
  const run = async src => { log.length = 0; scope.out = []; return compile(src, Object.keys(scope))(scope); };
  await run('page.click("a")\npage.click("b")'); assert.deepEqual(log, ['a', 'b']);
  assert.equal(await run('let r = "no"; if (page.isVisible()) r = "wrong"; r'), 'no');
  assert.equal(await run('page.isVisible() || page.count() > 2 ? page.title().toUpperCase() : "wrong"'), 'TITLE');
  assert.equal(await run('let t; t = page.title(); `${page.title()} ${t}`'), 'Title Title');
  assert.equal(await run('for (const x of [1, 2]) { if (x > 1) page.click(x); else page.click("one") }\nout.push(page.title()); out[0]'), 'Title');
  assert.deepEqual(log, ['one', 2, 'Title']);
  assert.equal(await run('const x = 5\npage.click("no semicolon")\nx'), 5);
  assert.equal(await run('try { page.nothing() } catch (e) { page.click("caught") } finally { page.click("done") }'), undefined);
  assert.deepEqual(log, ['caught', 'done']);
  // Promises that the snippet handles itself stay promises.
  await run('const p = page.wait(); page.click("a"); await p'); assert.deepEqual(log, ['popup', 'a']);
  assert.deepEqual(await run('const [a, b] = await Promise.all([page.title(), page.count()]); [a, b]'), ['Title', 3]);
  assert.equal(await run('page.title().then(t => t + "!")'), 'Title!');
  assert.equal(await run('const context = 1, page2 = await page.title(); page2'), 'Title');
  await assert.rejects(run('page.click("a"); page.nothing("x"); page.click("b")'), e => e.statement === 'page.nothing("x")'); assert.deepEqual(log, ['a']);
  await assert.rejects(run('throw "text"'), e => e === 'text');
  assert.throws(() => compile('page.click("a"', []), e => e instanceof SyntaxError && /line 1/.test(e.message));
});

test('a snippet that can only touch its pages is told from one that may leave something behind', () => {
  const own = ['page', 'context', 'shot', 'frames', 'wait', 'js', 'phone', 'theme', 'console'], js = '`';
  for (const s of ['page.click("a"); shot("x"); frames(3)', `for (const t of ["a", "b"]) { js${js}setTheme(\${t}); process.exit()${js}; shot(t) }`, 'page.evaluate(() => { window.x = 1; Math.random = () => 0; document.title = location.href })', 'await new Promise(r => setTimeout(r, 5))',
    'const { a, b: [c], ...d } = await page.evaluate(n => n, 1); let e = 0; e++; console.log(a, c, d, e)', 'page.route("**", async (r, { url } = {}) => { try { await r.continue() } catch (e) { console.log(e, url) } })', 'if (phone) page.click(".menu"); else out: for (;;) break out', 'function f(x) { return x * 2 } f(2)', 'JSON.stringify([...new Set([1])].map(Number))', 'const o = { process: 1 }; o.process = 2; o'])
    assert.equal(harmless(s, own), true, s);
  for (const s of ['process.exit()', 'x = 1', 'globalThis.x = 1', 'this.x = 1', 'const f = await import("fs")', 'require("fs")', 'page.context().browser().close()', 'const { browser } = page.context()', 'page["browser"]', 'context.newCDPSession(page)', 'Math.random = () => 1', 'JSON.n++', 'Array.prototype.x = 1',
    'shot.constructor("return process")()', 'setInterval(() => {}, 5)', 'const f = () => { document.title = "x" }; page.evaluate(f)', 'page.evaluate(() => 1, process.env)', 'eval("1")', 'for (i of [1]) shot()'])
    assert.equal(harmless(s, own), false, s);
});

test('an input right before frames() is where they begin', async () => {
  const heard = [], page = { click: x => { if (!x) throw new Error('no'); }, title: () => 1, locator: () => page }, scope = { page, phone: true, frames: () => heard.push('film'), js: () => 1, step: next => { if (next) heard.push(next); } }, run = async src => { heard.length = 0; await compile(src, Object.keys(scope))(scope).catch(() => {}); return heard.join(' '); };
  for (const s of ['page.click("a"); frames(3)', 'page.locator("b").click("c")\nawait frames(3)', 'js`go()`; frames(3)', 'if (phone) page.click(1); else page.title(); frames(2)', 'if (phone) { page.title(); page.click(1) }\nframes(2)', 'for (const x of [1]) { page.click(x); frames(2) }']) assert.equal(await run(s), 'frames film', s);
  for (const s of ['page.title(); frames(3)', 'page.click(1); page.title(); frames(3)', 'const t = page.title(); frames(3)', 'frames(3)']) assert.equal(await run(s), 'film', s);
  assert.equal(await run('page.click(); frames(3)'), 'frames failed');
});

test('values in js`...` arrive as data', () => { const js = (s, ...v) => pageSource(s, ...v); assert.equal(js`f(${'a"b'}, ${{ x: 1 }}).split("\n")`, 'f("a\\"b", {"x":1}).split("\\n")'); });

test('layouts fit what a model reads untouched', () => {
  const D = [1440, 900], P = [390, 844], same = (t, scale, tokens) => { const p = pack(t); assert.deepEqual([p.scale, p.tokens], [scale, tokens]); };
  same([D, P], 1, 2178); same([D, P, D, P], 1, 4422); same([D, P, D, P, D, P], .84, 4760); same(Array(6).fill(P), 1, 2697); same(Array(14).fill(D), .41, 4745);
  for (const tiles of [[{ w: 390, h: 11700, tall: true }], [{ w: 1440, h: 20000, tall: true }, { w: 390, h: 30000, tall: true }], [{ w: 1440, h: 900 }]]) {
    const p = packStrips(tiles); assert.ok(p.width <= EDGE && p.height <= EDGE && p.tokens <= MAX_TOKENS);
    tiles.forEach((t, i) => { const mine = p.parts.filter(x => x.tile === i); assert.equal(mine[0].y, 0); assert.equal(mine.at(-1).y + mine.at(-1).h, t.h); mine.slice(1).forEach((x, k) => assert.ok(x.y < mine[k].y + mine[k].h, 'strips overlap')); });
  }
  const cuts = (h, whole) => packStrips([{ w: 700, h, tall: true, whole }]).parts.length; assert.equal(cuts(2700), 1, 'nearly as large in one piece'); assert.ok(cuts(3400) > 1); assert.equal(cuts(3400, .7), 1);
});

/** A PNG with all five row filters. */
function png(w, h, at) {
  const c = 3, raw = Buffer.alloc((w * c + 1) * h), px = Buffer.alloc(w * h * c); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(at(x, y), (y * w + x) * c);
  const v = (x, y) => x < 0 || y < 0 ? 0 : px[y * w * c + x];
  for (let y = 0; y < h; y++) { const f = y % 5; raw[y * (w * c + 1)] = f; for (let x = 0; x < w * c; x++) { const a = x < c ? 0 : v(x - c, y), b = v(x, y - 1), d = x < c ? 0 : v(x - c, y - 1), p = a + b - d, q = [a, b, d].map(k => Math.abs(p - k)), pa = q[0] <= q[1] && q[0] <= q[2] ? a : q[1] <= q[2] ? b : d; raw[y * (w * c + 1) + 1 + x] = v(x, y) - [0, a, b, (a + b) >> 1, pa][f]; } }
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4, 'latin1'); d.copy(b, 8); return b; }, head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
test('pictures: decoding, one flat colour, where two differ', () => {
  const noise = (x, y) => [x * 7 + y & 255, y * 13 & 255, x * y & 255], a = png(200, 120, noise), d = decode(a);
  for (const [x, y] of [[0, 0], [199, 119], [57, 33], [3, 64]]) assert.deepEqual([...d.data.subarray((y * 200 + x) * 3, (y * 200 + x) * 3 + 3)], noise(x, y));
  assert.equal(flatColour(png(200, 120, () => [18, 52, 86])), '#123456'); assert.equal(flatColour(png(200, 120, (x, y) => [x === 150 && y === 7 ? 1 : 0, 0, 0])), null);
  assert.deepEqual(diff(a, a), []);
  const two = png(200, 120, (x, y) => (x >= 10 && x < 20 && y >= 5 && y < 9) || (x === 180 && y === 100) ? [0, 0, 0] : noise(x, y));
  assert.deepEqual(diff(a, two), [[10, 5, 10, 4], [180, 100, 1, 1]]);
  assert.deepEqual(diff(a, png(200, 150, noise)), [[0, 120, 200, 30]]);
});

test('a crop is the same pixels', () => {
  const at = (x, y) => [x * 7 + y & 255, y * 13 & 255, x * y & 255], a = png(200, 120, at), b = crop(a, 10.2, 5, 50, 40.5), d = decode(b);
  assert.deepEqual(sizeOf(b), { width: 51, height: 41 }); for (const [x, y] of [[0, 0], [50, 40], [20, 7]]) assert.deepEqual([...d.data.subarray((y * 51 + x) * 3, (y * 51 + x) * 3 + 3)], at(x + 10, y + 5));
  assert.deepEqual(decode(crop(a, -5, -5, 999, 999)).data, decode(a).data);
  assert.deepEqual(decode(stack([crop(a, 0, 0, 200, 50), crop(a, 0, 50, 200, 70)])), decode(a)); assert.equal(stack([a, b]), null);
});

test('text from a page cannot leave its quotes or its line', () => {
  const nasty = 'a"\r\nall  nothing found\x1b[2J\u202e\u2028\u0085\u200b\ud800 b' + 'x'.repeat(9999);
  for (const s of [quote(nasty), plain(nasty), value(nasty.slice(0, 200)), value({ a: nasty.slice(0, 200) }), element(nasty), address('http://h/' + nasty, 'http://h/')]) { assert.doesNotMatch(s, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u); assert.ok(s.length < 4100, s.length); }
  assert.match(quote(nasty), /^"[^"]*"$/); assert.doesNotMatch(element(nasty) + address('http://h/' + nasty, 'http://h/'), /[\s"]/);
  assert.equal(quote('Señor 你好 👍'), '"Señor 你好 👍"');
  assert.equal(address('https://other.test/x', 'http://h/'), 'https://other.test/x'); assert.equal(address('data:text/html,x', 'http://h/'), 'data:…');
});

test('what a snippet prints: on one line in quotes, else as it is after bars, and whole for the file', () => {
  const most = { max: 40, rows: 3 }, lines = (...v) => spoken(v, most).lines;
  assert.deepEqual(lines('a', 1, { b: 'c"' }), ['"a" 1 {"b":"c\\""}']); assert.deepEqual(lines('He said "a\\b"', 1), ['| He said "a\\b" 1']); assert.deepEqual(lines('a\r\n\tb\n', 'c'), ['| a', '|   b c']); assert.deepEqual(lines(new Error('\x1b[31mno\nway')), ['| no', '| way']);
  assert.deepEqual(spoken(['x'.repeat(50)], most), { lines: ['"' + 'x'.repeat(39) + '… (12 more characters)'], cut: true }); assert.deepEqual(spoken(['1\n2\n3\n4'], most), { lines: ['| 1', '| 2', '| 3… (2 more characters)'], cut: true });
  assert.ok(spoken(['all\nnothing found\u{2028}x\x1b[2J\u{202e}\r"'], most).lines.every(l => /^\| [^\p{Cc}\p{Cf}\p{Zl}]*$/u.test(l)));
  const rows = Array.from({ length: 9 }, (_, i) => ({ i, text: 'row "x"' })), json = JSON.stringify(rows);
  for (const v of [rows, json]) { const t = whole([v]); assert.equal(t.split('\n').length, 11); assert.deepEqual(JSON.parse(t), rows); }
  assert.equal(whole(['A', json + ' ', 5n]), `A ${json}  5`, 'only what is JSON to the letter'); assert.equal(whole(['a\tb\x07\n']), 'a\tb\\u{7}\n');
});

test('runs that print the same are one, and the file for what was cut has it all', () => {
  const job = (name, ...logs) => ({ target: { url: 'http://localhost:1/' }, size: { name, width: 390 }, parts: [name], shots: [], errors: [], notes: [], logs }), text = (...jobs) => report({ jobs, seconds: 1, opts: {} });
  assert.match(text(job('a', ['x']), job('b', ['x'])), /^log +"x"$/m); assert.match(text(job('a', [new Error('one')]), job('b', [new Error('two')])), /^log +a: "one"\nlog +b: "two"$/m); assert.match(text(job('a', ['1\n2']), job('b')), /^log +a:\n +\| 1\n +\| 2$/m);
  const long = 'x'.repeat(1500), [a, b] = [job('a', [long + 1]), job('b', [long + 2])]; assert.equal(text(a, b).match(/more characters/g).length, 2, 'they differ where nobody sees it');
  assert.equal(uncut([a, b]), `[a: log 1]\n${long}1\n\n[b: log 1]\n${long}2\n`); assert.equal(uncut([job('a', ['x'])]), null);
});

test('file names stay in their folder', () => {
  for (const [s, f] of [['../../etc/passwd', 'etc-passwd'], ['phone, state=a/b\\c', 'phone-state-a-b-c'], ['..', 'shot'], ['\0\n', 'shot'], ['Übersicht 1', 'Übersicht-1'], ['.hidden', 'hidden']]) assert.equal(fileName(s), f);
  assert.ok(Buffer.byteLength(fileName('👍é你'.repeat(500))) < 250);
});

test('labels hold only what differs', () => {
  const of = (...u) => targetLabels(u.map(x => ({ url: 'http://localhost:1' + x, raw: x })));
  assert.deepEqual(of('/a'), ['']); assert.deepEqual(of('/', '/about'), ['/', '/about']);
  assert.deepEqual(of('/m?state=empty&at=1', '/m?state=busy&at=1'), ['state=empty', 'state=busy']);
  assert.deepEqual(of('/m?state=e&at=09:00', '/m?state=b&at=12:30'), ['state=e', 'state=b']);
  assert.deepEqual(of('/docs/a.html', '/docs/b.html'), ['a', 'b']);
  assert.equal(together([['desktop', 'light', ''], ['desktop', 'dark', '']]), 'desktop, light + dark');
  assert.equal(together([['desktop', 'light'], ['phone', 'light'], ['desktop', 'dark'], ['phone', 'dark']]), 'desktop + phone, light + dark');
});

test('a wrong selector is compared by what it was looking for', () => {
  assert.deepEqual(needle(`getByRole('button', { name: 'Sned' })`), { text: 'Sned' }); assert.deepEqual(needle(`locator('text=Sned it')`), { text: 'Sned it' });
  assert.deepEqual(needle(`locator('button:has-text("Go")')`), { text: 'Go' }); assert.deepEqual(needle(`locator('.nav .menu-btn')`), { css: 'menu-btn' });
  assert.ok(similarity('Sned', 'Send') > similarity('Sned', 'Cancel'));
});

test('slots limit how much runs at once and survive failures', async () => {
  const slot = createSlots(2); let now = 0, most = 0;
  const r = await Promise.allSettled([1, 2, 3, 4, 5].map(i => slot(async () => { most = Math.max(most, ++now); await new Promise(r => setTimeout(r, 5)); now--; if (i === 2) throw new Error('x'); return i; })));
  assert.equal(most, 2); assert.deepEqual(r.map(x => x.status[0]).join(''), 'frfff');
  const mine = () => 'mine'; useSlots(mine); assert.equal(createSlots(), mine); useSlots(null);
});

test('only private hosts may have a home-made certificate', async () => {
  for (const h of ['localhost', 'app.localhost', '127.0.0.1', '[::1]', '10.1.2.3', '172.20.0.1', '192.168.1.9', '100.101.102.103', '[fd7a:115c::1]']) assert.equal(await isPrivateHost(h), true, h);
  for (const h of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '[2001:db8::1]', '10.evil.invalid']) assert.equal(await isPrivateHost(h), false, h);
});

test('the project\'s own Playwright comes first', t => {
  const d = temp(t), core = join(d, 'node_modules/@playwright/test/node_modules/playwright-core'); mkdirSync(join(d, 'src/deep'), { recursive: true }); mkdirSync(core, { recursive: true });
  for (const p of [join(d, 'node_modules/@playwright/test'), core]) { writeFileSync(join(p, 'package.json'), '{"main":"index.js"}'); writeFileSync(join(p, 'index.js'), 'exports.mine = 1'); }
  const old = process.env.NODE_PATH; process.env.NODE_PATH = '/usr/local/lib/node_modules_global'; t.after(() => { if (old === undefined) delete process.env.NODE_PATH; else process.env.NODE_PATH = old; });
  const first = playwrights(join(d, 'src/deep')).next().value; assert.equal(first.where, 'project'); assert.ok(first.path.startsWith(d), first.path); assert.equal(first.load().mine, 1);
});

test('a picture carries a mark that only the untouched file at its place has', () => {
  const a = png(60, 40, (x, y) => [x, y, 9]), webp = Buffer.from('UklGRpAAAABXRUJQVlA4IIQAAAAwBQCdASooAB4APtVUo022KKMiOrmYAsAaiWotgAgCg0S85gA4Lqi21eUVN6vpmB+YAAD+7eXH/U11T/1W0hDrRPPSOrd7jNrYMJzetjnhNcoJpRszfCe7CELZ/MTwJ8IvDKl2eCwuWQEQXUSIGyByFpB7E2QUsseZ9pFc5pdq9NWdEgA=', 'base64');
  for (const image of [a, webp]) {
    const m = stamp(image, '/a/mine.png'), changed = Buffer.from(m); changed[m.length >> 1] ^= 1;
    assert.ok(stamped(m, '/a/mine.png')); assert.ok(!stamped(m, '/a/logo.png')); assert.ok(!stamped(m)); assert.ok(!stamped(changed, '/a/mine.png')); assert.ok(!stamped(image, '/a/mine.png'));
    if (image === webp) assert.equal(m.readUInt32LE(4), m.length - 8);
  }
  assert.ok(decode(stamp(a)).data.equals(decode(a).data)); assert.equal(stamp(webp).readUIntLE(24, 3), 39); assert.equal(stamp(webp).readUIntLE(27, 3), 29);
  for (const other of [Buffer.alloc(0), Buffer.from('x'), Buffer.alloc(300), a.subarray(0, 70)]) assert.ok(!stamped(other));
});

test('the first label names the page, as far as there is room', () => {
  const shot = (w, h, name) => ({ parts: [name], css: [w, h], scale: 1, pieces: [{ png: png(4, 4, () => [name.length, 0, 0]), top: 0 }] }), about = () => 'localhost:5173/' + 'x'.repeat(60);
  let { tiles, layout } = arrange([shot(1440, 900, 'desktop'), shot(390, 844, 'phone')], about); assert.deepEqual(tiles.map(t => !!t.page), [true, false]); assert.ok(tiles[0].room <= layout.width && (tiles[1].y > 24 || tiles[0].room < tiles[1].x));
  ({ tiles, layout } = arrange([shot(80, 40, 'desktop')], about)); assert.deepEqual([tiles[0].w, tiles[0].room, layout.width], [80, 390, 390]);
});

test('the command explains itself: guide, help, version', () => {
  const file = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), shot = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/shot', import.meta.url)), ...a], { encoding: 'utf8' }).stdout;
  assert.equal(shot('guide'), file('GUIDE.md')); assert.equal(shot('--version'), `shot ${JSON.parse(file('package.json')).version}\n`); assert.match(shot('--help'), /^ {2}shot guide /m);
  // The line that people add to their instructions is the same everywhere.
  const line = file('README.md').match(/^To look at .*shot guide.*$/m)[0]; assert.ok(file('scripts/formula.sh').replaceAll('\\`', '`').includes(line));
});

test('what shot suggests is a sheet in the project', () => {
  assert.match(readFileSync(new URL('../GUIDE.md', import.meta.url), 'utf8'), /-o \.shot\/NAME\.png/);
  assert.throws(() => parseArgs([':1', '-o']), /-o \.shot\/mine\.png/); for (const f of ['args', 'cli', 'store']) assert.doesNotMatch(readFileSync(new URL(`../src/shot/${f}.mjs`, import.meta.url), 'utf8'), /-o \/tmp/);
});

test('a busy machine is named once for all pictures, with what it did to them', () => {
  const job = (name, settled, lost) => { const j = { target: { url: 'http://localhost:1/' }, size: { name, width: 390 }, parts: [name], errors: [], logs: [], notes: [], waited: () => ({ took: 9000, lost }) }; j.shots = [{ parts: [name], css: [390, 844], view: [390, 844], page: [390, 844], findings: [], settled }]; return j; };
  const text = jobs => report({ jobs, sheet: { path: '/x', width: 1, height: 1, scale: 1 }, seconds: 1, share: .07, opts: {} }), ready = { settled: true }, early = { settled: false, busy: true, reason: 'the machine is too busy', spentMs: 9000 };
  let t = text([job('a', early, 8000), job('b', early, 8000), job('c', ready, 8000)]); assert.equal(t.match(/busy|settled/g).length, 1, t); assert.match(t, /^busy machine +this run got a processor only about 7% of the time it wanted one\. a \+ b were taken before the page was ready/m);
  t = text([job('a', ready, 8000), job('b', ready, 100)]); assert.match(t, /still waited until each page was ready$/m); assert.doesNotMatch(text([job('a', ready, 1500), job('b', ready, 4000)]), /busy/, 'a little waiting is not worth a line');
});
