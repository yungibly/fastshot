// Everything that touches the browser or knows how time passes. Usually time is real: `advance` sleeps. Between hold() and release() the page's
// time runs only when `advance` asks it to; nothing outside this file may notice.
import { setTimeout as sleep } from 'node:timers/promises';
import { statfsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playwrights, browsers } from './playwright.mjs';
import { probe } from './probe.mjs';
import { watch } from './watch.mjs';
import { crop } from './png.mjs';
import { useful, processor, follow } from './useful.mjs';
import { address, element } from './text.mjs';

export { useful, processor };
export class NoBrowser extends Error {}
const QUIET = 100;       // ms of page time without any change before a page counts as ready
const UNSURE = 300;      // the same for a page with workers or sockets, whose next message nothing announces
const SPARSE = 500, SPARSE_FOR = 4000; // the same while a loop of animation frames keeps changing the layout: a number that counts up ever slower
const AFTER_LOAD = 1200, AFTER_ACTION = 999; // the longest timers that are waited for. A second or more after a click takes away again: "Copied"
const SIGNS = 5000;      // how long signs that say the page is loading are waited for, all together, since the last input
const POLLING = 2000, RETRYING = 4000; // a request that repeats is news for this long after the page or an input started it, longer while it fails
const MOTION = 3000;     // how long script-driven motion without any layout change is waited for
const STEP_TIMEOUT = 5000; // for one Playwright action in a snippet: a wrong selector should not cost 30 s
// What development servers keep open to reload the page after a change: Vite, Next, webpack, live-reload. It brings no content.
const RELOAD = /^wss?:.*\/\?token=[\w-]{12}$|\/(_next\/)?webpack-hmr\b|\/__webpack_hmr\b|\/livereload\b|\/browser-sync\//;
const pages = new WeakMap();
// Headless Chromium on Linux fits the letters of web fonts to whole pixels, each of them, so the gaps between them are not those that people see.
// No Mac and no phone does that, and neither does Chromium with a window.
const ALWAYS = process.platform === 'linux' ? ['--font-render-hinting=none'] : [];

let ready = null;
/** Hands over a browser that is running already: the next openBrowser() returns it, if it still lives. */
export function offer(session) { ready = session; }

/** {browser, kind, close()}. Takes the first Playwright whose browser starts, then any Chromium on the machine. */
export async function openBrowser({ cwd = process.cwd() } = {}) {
  const given = ready; ready = null; if (given?.browser.isConnected()) { follow(given.browser); return given; }
  const options = { args: [...ALWAYS, ...(process.env.SHOT_BROWSER_ARGS || '').split(/\s+/).filter(Boolean)] }, found = [...playwrights(cwd)], errors = [];
  if (roomy('/dev/shm')) options.ignoreDefaultArgs = ['--disable-dev-shm-usage'];
  if (process.env.SHOT_BROWSER) options.executablePath = process.env.SHOT_BROWSER;
  // Playwright still removes its folders after the browser has closed, and this process does not wait for that. So they get a folder of their own.
  const start = async (pw, extra) => {
    const temp = mkdtempSync(join(tmpdir(), 'shot-')), was = process.env.TMPDIR; process.on('exit', () => rmSync(temp, { recursive: true, force: true })); process.env.TMPDIR = temp;
    try { const browser = await pw.load().chromium.launch({ ...options, ...extra }); follow(browser); return { browser, kind: 'realtime', close: () => browser.close().catch(() => {}) }; }
    finally { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; }
  };
  for (const pw of found) { try { return await start(pw); } catch (e) { errors.push(`${pw.where} (${pw.path}): ${line(e)}`); } }
  if (found.length && !options.executablePath) for (const executablePath of [...new Set(browsers())].slice(0, 4)) { try { return await start(found[0], { executablePath }); } catch (e) { errors.push(`${executablePath}: ${line(e)}`); } }
  if (!found.length) throw new NoBrowser('Playwright was not found in this project, globally, or next to shot.\ninstall: npm install -g playwright && npx playwright install chromium-headless-shell');
  throw new NoBrowser(`no Chromium could be started.\n${errors.slice(0, 4).map(e => `  ${e}`).join('\n')}\ninstall: npx playwright install chromium-headless-shell`);
}
/** Playwright sends the browser's shared bitmaps to files under /tmp, for containers with a tiny /dev/shm. Where there is room, that only loads the disk. Seven heavy pages at once took 2.5 GB. */
export const ROOM = 4 * 2 ** 30, roomy = (dir, bytes = ROOM) => { try { const s = statfsSync(dir); return s.bavail * s.bsize >= bytes; } catch { return false; } };
const line = e => String(e?.message ?? e).split('\n').find(l => l.trim() && !/^[╔║╚]/.test(l))?.slice(0, 200);

/**
 * {context, page}: signed out, empty storage. `phone` means touch, a phone's user agent and its reading of the viewport tag.
 * `smooth`: never fewer animation frames, see watch.mjs.
 */
export async function newPage(browser, { width, height, scale = 1, theme = 'light', phone = false, baseURL, trustAnyCertificate = false, smooth = false }) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: scale, colorScheme: theme, baseURL, ignoreHTTPSErrors: trustAnyCertificate,
    ...(phone && { isMobile: true, hasTouch: true, userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version().split('.')[0]}.0.0.0 Mobile Safari/537.36` }),
  });
  await context.addInitScript(watch);
  const page = await context.newPage();
  pages.set(page, Object.assign(track(page, context), { phone, scale, smooth, slow: false, hold: false, mute: new Set(), step: limits(page) }));
  page.waitForTimeout = ms => advance(page, ms); if (phone) fingers(page);
  return { context, page };
}

/**
 * At phone sizes a click is a tap: a mouse would stay over what it clicked and bring up tips that no finger brings. Clicks of locators come
 * through their frame too. A double or right click, a long one and hover() stay with the mouse, as somebody asked for just that.
 */
function fingers(page) {
  const net = pages.get(page), plain = o => !Object.keys(o ?? {}).some(k => /^(button|clickCount|delay|steps)$/.test(k) && o[k] !== undefined && o[k] !== { button: 'left', clickCount: 1 }[k]);
  // Playwright's click waits for the page that it leads to, its tap does not. After an answer from the page, that has at least been asked for.
  const arrived = async frame => { await within(frame.evaluate(() => 0), STEP_TIMEOUT, 'late').catch(() => {}); for (const start = useful(); net.leaving() && useful() - start < STEP_TIMEOUT;) await sleep(10); };
  const teach = f => { const click = f.click.bind(f); f.click = async (selector, o) => { if (!plain(o)) return click(selector, o); await f.tap(selector, o); await arrived(f); }; };
  page.frames().forEach(teach); page.on('frameattached', teach);
  const click = page.mouse.click.bind(page.mouse); page.mouse.click = async (x, y, o) => { if (!plain(o)) return click(x, y, o); await page.touchscreen.tap(x, y); await arrived(page.mainFrame()); };
}

/** Playwright's own limits go by the clock. The function that this gives stretches them, before a step of a snippet, by what the page had to wait lately. */
function limits(page) {
  let k = 1, mark = [now(), useful()]; const set = [];
  for (const [name, start] of [['setDefaultTimeout', STEP_TIMEOUT], ['setDefaultNavigationTimeout', 30_000]]) { const f = page[name].bind(page); let ms = start; const put = () => f(Math.round(ms * k)); page[name] = v => { ms = v; put(); }; set.push(put); put(); }
  return () => {
    const t = now(), u = useful(), passed = t - mark[0]; if (passed < 500) return;
    const was = k; k = Math.min(10, passed / Math.max(1, u - mark[1])); if (k < 1.3) k = 1; if (passed > 3000) mark = [t, u]; if (k !== was) set.forEach(f => f());
  };
}
export const step = page => pages.get(page).step();

/** Page time in ms, the time that animations go by. Only differences mean anything. How long to wait for a page is a matter of useful(). */
export const now = () => performance.now();

let left = () => Infinity, reserve = 0;
/** left(): the ms until this call has to end. In the last 15 percent nothing waits any longer for a starved page: a picture as it is beats none. */
export function endsIn(f) { left = f; reserve = f() * .15; }
/** How much the browser had to wait since then: mark = [now(), useful()]. */
const starved = ([t, u]) => { const passed = now() - t; return passed > 1000 && (passed - (useful() - u)) / passed > .25; };

/** Lets `ms` of page time pass, with every animation frame in it. */
export async function advance(page, ms) { ms = Math.max(0, +ms || 0); if (pages.get(page)?.held) return hands(page, 'step', ms); await everyFrame(page); await sleep(ms); }

/**
 * Takes the page's time in hand: from now on it passes only in advance(), see watch.mjs. With `until` it goes on by itself until the next click,
 * key or other input reaches the page, and stands still at that moment. So nothing is lost of what an input starts.
 */
export async function hold(page, until = false) {
  const net = pages.get(page), cdp = await session(page), rate = playbackRate => cdp.send('Animation.setPlaybackRate', { playbackRate }); await everyFrame(page);
  if (!net.held) { net.held = async () => { await rate(1); await cdp.send('Animation.disable'); }; await hands(page, 'hold'); await cdp.send('Animation.enable'); await rate(0); }
  await hands(page, 'hold', until); if (!until) await hands(page, 'step', 0);
}
export async function release(page) { const net = pages.get(page), free = net?.held; if (!free) return; net.held = null; await free().catch(() => {}); await hands(page, 'release').catch(() => {}); }
/** One of the functions in watch.mjs that hold the time, in all frames. A page that has just gone to another one is asked again there. */
async function hands(page, what, arg) {
  const net = pages.get(page), main = page.mainFrame(), ask = f => f.evaluate(([what, arg]) => window[Symbol.for('shot.watch')]?.[what](arg), [what, arg]), limit = 15_000 + 20 * (+arg || 0);
  await Promise.all(page.frames().filter(f => !net.mute.has(f)).map(f => f === main ? within(ask(f).catch(e => { if (/context was destroyed|navigat/i.test(e.message)) return ask(f); throw e; }), limit, 'the page does not respond')
    : within(ask(f), limit, 'stuck').catch(e => silent(net, f, e))));
}

/** From now on the page gets all its animation frames again. With `hold` that stays so, except while settle() waits. */
export async function everyFrame(page, hold) {
  const net = pages.get(page); if (!net) return; if (hold) net.hold = true; if (!net.slow) return; net.slow = false;
  await Promise.all(page.frames().filter(f => !net.mute.has(f)).map(f => within(f.evaluate(() => { window[Symbol.for('shot.watch')]?.({ slow: false }); }), 1000, 'stuck').catch(e => silent(net, f, e))));
}

/** A child frame that does not answer, as Chromium's page for a blocked address, is left out until it does. */
function silent(net, frame, error) {
  if (error.message !== 'stuck' || !frame.parentFrame() || net.mute.has(frame)) return; const back = () => { net.mute.delete(frame); };
  net.mute.add(frame); frame.evaluate(() => 1).then(back, back);
}

/** A limit for a call into a page that may be stuck in a script of its own: `ms` that the page could use. until(): true ends it too. */
export async function within(promise, ms, what, until) {
  const stop = new AbortController(), start = useful();
  const late = async () => { for (let rest = ms; rest > 0 && !until?.(); rest = ms - (useful() - start)) await sleep(Math.min(1000, Math.max(20, rest)), null, { signal: stop.signal }); throw new Error(what); };
  try { return await Promise.race([promise, late()]); } finally { stop.abort(); promise.catch?.(() => {}); }
}

/**
 * Waits until the page is ready: loaded, no request in flight, fonts and visible pictures there, animations and short timers
 * over, no worker or database still at it, no sign in the picture that says it is loading, and then no change of the layout for a
 * moment. The same goes for its frames. Gives up after maxMs that the page could use and says what was still going on. What repeats without an
 * end does not count, and scripts can move things without end while nothing tells whether they will stop: that is waited for only so
 * long. `whole`: the picture will show the whole page.
 */
export async function settle(page, { maxMs = 10_000, whole = false } = {}) {
  const net = pages.get(page), begun = [now(), useful()], start = begun[1], states = new Map(); let quiet = null, samples = 0, finished = null, served = null, moving = null, movedAt = -Infinity, mover = null, restless = null, streak = 0, streakFrom = 0, changedAt = -Infinity, looked = start, reason = 'the page has not finished loading';
  net.slow = !net.smooth; // the look tells the page
  // A page that has just loaded may show its content after a second. After an action, a longer timer more likely takes something away again.
  const finish = async (settled, why, still = null, steps = false) => { net.ready ||= settled; const spentMs = Math.round(now() - begun[0]); if (net.hold) await everyFrame(page); return { settled, reason: why, moving: still, steps, spentMs }; };
  const cut = () => left() < reserve && starved(begun);
  const look = async (frame, limit) => within((async () => {
    if (!states.has(frame)) states.set(frame, await frame.evaluateHandle(() => ({})));
    return states.get(frame).evaluate(probe, { left: maxMs - (useful() - start), longest: net.ready ? AFTER_ACTION : AFTER_LOAD, slow: net.slow, whole, enough: net.signs >= SIGNS, stretch: Math.max(1, (now() - begun[0]) / Math.max(1, useful() - start)) });
  })(), limit, 'stuck', cut);
  for (;;) {
    let s, stuck = false; const main = page.mainFrame(), first = !states.has(main);
    try {
      s = await look(main, 5000);
      // A frame that Chromium refused to load, such as a file in a page from a server, never answers. The page has just answered, so it is not busy.
      const inner = await Promise.all(page.frames().slice(1, 12).filter(f => !net.mute.has(f)).map(f => look(f, 1000).catch(e => { states.delete(f); silent(net, f, e); return null; })));
      for (const t of inner) if (t) {
        for (const k of ['changed', 'moved', 'sign']) s[k] ??= t[k];
        for (const k of ['expecting', 'unsure', 'waiting', 'clock', 'steps']) s[k] ||= t[k];
        for (const k of ['finished', 'served']) s[k] += t[k] || 0;
        s.rested &&= t.rested !== false; s.acted = Math.min(s.acted ?? 0, t.acted ?? Infinity);
        for (const k of Object.keys(t.busy || {})) s.busy && (s.busy[k] ??= t.busy[k]);
        if (!t.loaded && s.loaded) s.changed ??= 'iframe';
      }
    } catch (e) {
      if (net.crashed || page.isClosed()) return finish(false, net.crashed ? 'the page crashed' : 'the page was closed');
      stuck = e.message === 'stuck'; states.clear(); // otherwise the page moved to a new document: look again there
    }
    if (s?.loaded) net.input(useful() - s.acted, now() - s.acted);
    const t = useful(), request = net.waiting(), b = s?.busy || {};
    // The first look has nothing to compare with.
    if (s?.changed && !first) { if (t - changedAt > SPARSE) { streak = 0; streakFrom = t; } streak++; changedAt = t; }
    if (s?.moved) { moving ??= t; movedAt = t; mover = s.moved; } else if (t - movedAt > 300) moving = null; // between two frames nothing moves
    if (s?.rested !== false) restless = null; else restless ??= t;
    if (stuck) reason = 'a script of the page is blocking it';
    else if (request) reason = `${request.method()} ${address(request.url(), page.url())} has not finished`;
    else if (!s?.loaded) reason = 'the page has not finished loading';
    else if (b.fonts) reason = 'fonts are loading';
    else if (b.image) reason = `a picture is loading: ${address(b.image, page.url())}`;
    else if (b.video) reason = 'a video is loading';
    else if (b.animation) reason = `an animation is running: ${element(b.animation)}`;
    else if (b.timer !== undefined) reason = `a timer of ${Math.round(+b.timer)} ms is running`;
    else if (b.worker) reason = 'a worker is busy';
    else if (b.job) reason = 'the page is still working';
    else if (b.drawing) reason = 'a canvas is being drawn';
    else if (b.loop) reason = 'a loop of animation frames has just started';
    else if (b.refresh) reason = 'the page is about to go to another one';
    // Only while something can still take the sign away. A mock of a loading page has nothing going on, and a reply that a snippet holds back is what it wants to see.
    else if (s.sign && net.signs < SIGNS && t - start < maxMs - 500 && (s.expecting || net.expecting()) && !net.holding()) { reason = `${element(s.sign)} says that the page is loading`; net.signs += t - looked; }
    else reason = null;
    looked = t;
    const change = s?.changed ? `the layout keeps changing: ${element(s.changed)}` : s?.moved && t - moving < MOTION ? `a script keeps moving ${element(s.moved)}` : null;
    // The quiet time starts at the last sample that differed, or at the last request or piece of work that ended.
    if (reason) quiet = null; else if (change || quiet === null || s.finished !== finished || (restless !== null && t - restless < (net.ready ? 500 : 1500))) { quiet = t; samples = 0; served = s.served; } else { samples++; if (net.last > quiet) quiet = net.last; }
    finished = s?.finished ?? null;
    const enough = (s?.clock || s?.steps) && streak > 2 && t - streakFrom < SPARSE_FOR ? SPARSE : s?.unsure || net.unsure() ? UNSURE : QUIET;
    // A script that asked for animation frames has had none in which to change something until two were served.
    const frames = !s?.waiting || s.served - served >= 2 || t - quiet >= 1000;
    if (quiet !== null && samples >= 2 && frames && t - quiet >= enough) return moving !== null && t - moving >= MOTION ? finish(true, null, element(mover), !!s.steps && !s.clock) : finish(true, null);
    if (cut()) return Object.assign(await finish(false, 'the machine is too busy'), { busy: true });
    if (t - start >= maxMs || (stuck && t - start >= maxMs / 2)) return finish(false, reason || change || 'it only just became quiet');
    // A look costs about 10 ms of the page's time per 2500 elements, so not more often than it helps.
    await sleep(quiet === null ? t - start < 400 ? 40 : 80 : change ? 80 : Math.min(100, Math.max(5, (enough - (useful() - quiet)) / Math.max(1, 2 - samples), frames ? 0 : 34)));
  }
}

/**
 * A PNG of the viewport, or of `clip` inside it, in the page's CSS px from the corner of what shows; with `quality` a WebP of
 * the viewport. It must not disturb the page: no size may change, not even for a moment. There is no fullPage for that
 * reason, see tall.mjs.
 * Playwright has Chromium pack a PNG as small as it can, and that takes more of the processor than drawing the picture. Packed fast it is a
 * quarter larger. `small` is for a picture whose size matters.
 */
export async function capture(page, { clip, quality, small = false } = {}) {
  if (quality) return shoot(page, { format: 'webp', quality });
  if (clip && pages.get(page).phone) {
    // Where a phone shrinks a page (no viewport tag, or content that is too wide), a clip makes Chromium lay the page out anew.
    const zoom = await within(page.evaluate(() => visualViewport.scale), 5000, 'the page does not respond');
    if (zoom !== 1) { const png = await capture(page), k = zoom * await page.evaluate(() => devicePixelRatio); return crop(png, clip.x * k, clip.y * k, clip.width * k, clip.height * k); }
  }
  if (!small) try { return await quick(page, clip); } catch (e) { if (page.isClosed() || pages.get(page).crashed || e.message === 'the page does not respond') throw e; /* else the way that Playwright knows */ }
  return within(page.screenshot({ clip, timeout: 0 }), 15_000, 'the page does not respond');
}
const shoot = async (page, o) => Buffer.from((await within((await session(page)).send('Page.captureScreenshot', { ...o, optimizeForSpeed: true }), 15_000, 'the page does not respond')).data, 'base64');

/** What Playwright does for a picture: fonts are there, and no caret shows, as that would come and go. */
async function quick(page, clip) {
  const net = pages.get(page), { width, height } = page.viewportSize(), { x, y } = clip ?? { x: 0, y: 0 }, { scale, phone } = net, caret = on => Promise.all(page.frames().filter(f => !net.mute.has(f)).map(f => within(f.evaluate(hideCaret, on), f.parentFrame() ? 1000 : 15_000, 'stuck').catch(e => silent(net, f, e))));
  // Without a clip Chromium takes the page as it stands, but in CSS pixels. With one it asks this session for the size and the scale to draw in, so it has to know them.
  const box = clip || scale !== 1 ? { x, y, width: Math.min(width, x + (clip?.width ?? width)) - x, height: Math.min(height, y + (clip?.height ?? height)) - y, scale: 1 } : null;
  if (box) {
    const at = await within(page.evaluate(() => [visualViewport.pageLeft, visualViewport.pageTop, visualViewport.scale]), 15_000, 'the page does not respond'), size = `${width}x${height}`;
    if (at[2] !== 1) { box.scale = at[2]; if (!clip) { box.width = Math.floor(width / at[2] + .001); box.height = Math.floor(height / at[2] + .001); } } box.x += at[0]; box.y += at[1];
    if (net.told !== size) { await (await session(page)).send('Emulation.setDeviceMetricsOverride', { mobile: phone, width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: scale, screenOrientation: phone && width <= height ? { angle: 0, type: 'portraitPrimary' } : { angle: phone ? 90 : 0, type: 'landscapePrimary' } }); net.told = size; }
  }
  const hidden = (await caret(true)).some(Boolean); try { return await shoot(page, { format: 'png', ...(box && { clip: box }) }); } finally { if (hidden) await caret(false); }
}
/** In the page: takes the caret out of the field that has it, or gives it back. True if there is one. */
async function hideCaret(on) {
  const key = Symbol.for('shot.caret'); if (!on) { const u = window[key]; delete window[key]; if (u) u.e.style.setProperty('caret-color', u.v, u.p); return false; }
  if (document.fonts?.status === 'loading') await document.fonts.ready;
  let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; if (!e?.style || !(e.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.tagName))) return false;
  Object.defineProperty(window, key, { configurable: true, value: { e, v: e.style.getPropertyValue('caret-color'), p: e.style.getPropertyPriority('caret-color') } }); e.style.setProperty('caret-color', 'transparent', 'important'); return true;
}

/** Runs code in the page as its console would: statements, top-level await, and `const` that lasts until the next call. */
export async function evaluate(page, expression) {
  const cdp = await session(page), send = (m, p) => within(cdp.send(m, p), 30_000, 'the code in the page did not finish in 30 s');
  pages.get(page).input(useful()); if (pages.get(page).held) await hands(page, 'hold');
  const { result, exceptionDetails: bad } = await send('Runtime.evaluate', { expression, replMode: true, awaitPromise: true, userGesture: true });
  if (bad) throw new Error((bad.exception?.description || bad.text || 'error').split('\n    at ')[0]);
  if (!result.objectId) return result.unserializableValue ? Number(result.unserializableValue) : result.value;
  const copy = await send('Runtime.callFunctionOn', { objectId: result.objectId, returnByValue: true, functionDeclaration: 'function(){try{const s=JSON.stringify(this);return s===undefined||s.length>200000?undefined:s}catch{}}' }).catch(() => null);
  cdp.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
  try { return JSON.parse(copy.result.value); } catch { return `[${result.description?.split('\n')[0].slice(0, 80) || 'object'}, not plain data]`; }
}
const session = page => { const p = pages.get(page); return p.cdp ??= page.context().newCDPSession(page); };

/** Follows a page's requests. waiting() names one that a reader would still wait for. */
function track(page, context) {
  // open: request -> what is known of it. again: requests of the same kind -> how often they came back since the page or an input started them.
  const open = new Map(), held = new Set(), again = new Map(), info = { last: 0, crashed: false, ready: false, signs: 0, acted: -Infinity, clock: -Infinity }, sockets = new Set(); let latest = -Infinity, navigation = null, stream = false;
  // A request that comes round again and again is a poll, and its replies are no news. Twice is not a poll: React's development mode does everything twice.
  const poll = o => o.rounds >= 2 && o.first > info.acted && o.start - o.first > (o.ok ? POLLING : RETRYING);
  const data = r => /^(xhr|fetch)$/.test(r.resourceType()), key = r => `${r.method()} ${r.url().replace(/([?&][^=&]*=)\d{10,}/g, '$1')} ${r.postData() ?? ''}`;
  info.waiting = () => { for (const [r, o] of open) if (!held.has(r) && !poll(o)) return r; return null; };
  info.holding = () => held.size > 0;
  /** True while the page is on its way to another one. */
  info.leaving = () => open.has(navigation);
  /** True while a message may come that nothing announces. */
  info.unsure = () => stream || sockets.size > 0;
  /** True while replies, polls or messages are coming in, which may still change what the page shows. */
  info.expecting = () => info.unsure() || open.size > held.size || useful() - latest < 1500;
  /** Somebody clicked, typed or ran code in the page at this time: the same requests as before are news again. */
  info.input = (t, clock = now()) => { if (clock <= info.clock + 100) return; info.clock = clock; info.acted = t; info.signs = 0; again.clear(); };
  page.on('request', r => {
    if (/^(data|blob):/.test(r.url()) || /^(eventsource|websocket|media|ping|beacon|texttrack|manifest)$/.test(r.resourceType())) return;
    const main = r.isNavigationRequest() && r.frame() === page.mainFrame(); if (main) navigation = r;
    const k = key(r), a = again.get(k), o = { key: k, start: useful(), first: a?.first ?? useful(), rounds: main ? 0 : a?.rounds ?? 0, ok: a?.ok ?? true };
    open.set(r, o); if (data(r)) latest = useful(); if (!poll(o)) info.last = useful();
  });
  const end = (r, ok) => {
    const o = open.get(r); if (!o) return; open.delete(r); held.delete(r); if (data(r)) latest = useful(); if (!poll(o)) info.last = useful();
    // Requests side by side are one round.
    let a = again.get(o.key); if (!a) again.set(o.key, a = { first: o.start, end: -Infinity, rounds: 0 }); if (again.size > 2000) again.clear(); if (o.start >= a.end) { a.rounds++; a.end = useful(); } a.ok = ok;
  };
  const good = new WeakSet();
  page.on('requestfinished', r => end(r, good.has(r))); page.on('requestfailed', r => end(r, false));
  page.on('response', r => { if (r.status() < 400) good.add(r.request()); if (/event-stream|ndjson|multipart\/x-mixed-replace/.test(r.headers()['content-type'] || '')) { stream ||= !RELOAD.test(r.url()); end(r.request(), true); } });
  // Messages of a socket are news only while it is new. Later they may never stop.
  page.on('websocket', w => {
    if (RELOAD.test(w.url())) return; const opened = info.last = useful(); sockets.add(w); w.on('close', () => sockets.delete(w));
    w.on('framereceived', ({ payload }) => { if (/^[^?]*\/$/.test(w.url()) ? payload === '{"type":"connected"}' : /\/ws$/.test(w.url()) && /^\{"type":"(hot|liveReload|overlay|hash)"/.test(payload)) sockets.delete(w); else if (useful() - opened < 1000) info.last = useful(); }); // an older Vite, webpack
  });
  // Requests of the document before do not matter any more, and some never report an end.
  page.on('framenavigated', f => { if (f !== page.mainFrame() || !navigation) return; info.ready = stream = false; info.signs = 0; sockets.clear(); again.clear(); for (const r of open.keys()) { if (r === navigation) break; open.delete(r); held.delete(r); } navigation = null; });
  page.on('crash', () => { info.crashed = true; });

  // A request that the snippet's own route handler is holding back does not count: a held reply is what the snippet wants to see.
  const wrapped = new WeakMap();
  for (const target of [page, context]) {
    const route = target.route.bind(target), unroute = target.unroute.bind(target);
    target.route = (url, handler, o) => {
      const f = (r, request) => {
        held.add(request);
        for (const m of ['fulfill', 'continue', 'abort', 'fallback']) { const go = r[m].bind(r); r[m] = (...a) => { held.delete(request); info.last = useful(); return go(...a); }; }
        return handler(r, request);
      };
      wrapped.set(handler, f); return route(url, f, o);
    };
    target.unroute = (url, handler) => unroute(url, handler && (wrapped.get(handler) || handler));
  }
  return info;
}
