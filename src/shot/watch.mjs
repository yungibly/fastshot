// Runs in every document before its own scripts, and keeps note of what the page still has going that will end by itself:
// timers, workers that owe an answer, databases, drawing loops. Without it a reader has to guess from silence.
// The functions stay the native ones behind a Proxy: same arguments, results, errors and names.
//
// It also serves the page's requestAnimationFrame callbacks. While somebody only waits for the page to get ready (`slow`), they run
// 15 times a second instead of 60, inside real frames and with real timestamps, as on a busy machine. That halves the work of a page
// that scripts animate, for example with a chart library. For a second after the page starts, and after every input, they run at full
// rate, and so do CSS animations, scrolling, video, timers and workers always. Fewer than 15 make libraries that limit the time
// between two frames run in slow motion.
//
// And it holds the page's time for frames(). Then scripts, timers, animation frames and the animations of the browser all stand still, and
// go on by exactly what step() is told, sixty frames to the second of the page's own time. So a picture shows its moment, however long the
// machine takes to get there and to take it. Afterwards the page stays behind the machine by that, so that no time is missing for it.
// Videos, workers, the network and smooth scrolling know nothing of this.
//
// A loop of animation frames either goes by the clock or it does not, and that decides two things. One that looks at the time may be
// waiting for its moment, like a tween with a delay, although nothing moves yet: so the page is not ready while such a loop is young.
// One that never looks (a follower of the mouse, a tracker of positions) waits for nothing. And if that one moves something, it does
// so by a step per frame, and would arrive later with fewer frames: so it always gets all of them.
export function watch() {
  const key = Symbol.for('shot.watch'); if (key in window) return;
  let helper = false; const now = performance.now.bind(performance), apply = Reflect.apply, construct = Reflect.construct, source = Function.prototype.toString;
  // `at`: the time while it is held. A script that waits in a loop for the time to pass must see it pass, so every look at it adds a little: `told`.
  const born = Date.now() - now(), FRAME = 1000 / 60, SLOWEST = 4; let held = false, at = 0, told = 0, lag = 0, ahead = 0;
  const time = () => held ? told = Math.max(told + .005, at) : now() - lag, wall = () => Math.floor(born + time()), own = () => held || lag > 0;
  const timers = new Map(), beats = new Map(), rounds = new Map(), jobs = new Set(), workers = new Set(), asked = new WeakMap(); let finished = 0, acted = -1e9, old = new Set();
  const { setTimeout: later, clearTimeout: never, requestAnimationFrame: raf, cancelAnimationFrame: caf } = window, background = window.scheduler?.postTask?.bind(window.scheduler);
  const wrap = (o, name, f) => { try { const d = Object.getOwnPropertyDescriptor(o, name); if (d?.configurable && typeof d.value === 'function') Object.defineProperty(o, name, { ...d, value: new Proxy(d.value, { apply: f }) }); } catch { /* not in this browser */ } };
  const type = name => window[name]?.prototype ?? {};

  // A timer that is set again and again is a poll. It counts only during its first second.
  const poll = (delay, what) => {
    const k = `${delay} ${typeof what === 'function' ? apply(source, what, []).slice(0, 300) : what}`, t = now(); let r = rounds.get(k);
    if (!r || t - r.last > delay + 300) { if (rounds.size > 500) rounds.clear(); rounds.set(k, r = { first: t, n: 0 }); }
    r.last = t; return ++r.n > 3 && t - r.first > 1000;
  };
  const note = (id, delay, what) => { delay = Math.max(0, +delay || 0); if (delay <= 6000) timers.set(id, { due: now() + delay, delay, poll: poll(delay, what) }); };
  // Each timer with its time, for when that is held. The native one still wakes it, unless step() was first.
  const alarms = new Map();
  const ring = x => {
    if (held) { x.missed = true; return; } const rest = x.at - time();
    if (!x.every && x.lag !== lag && rest > 1) return again(x, rest);
    if (x.every) x.at = time() + x.every; else alarms.delete(x.id); x.run();
  };
  const again = (x, rest) => { Object.assign(x, { lag, missed: false, native: later.call(window, ring, rest, x) }); note(x.id, rest, x.what); };
  const alarm = (f, self, a, every) => {
    const what = a[0]; if (typeof what !== 'function') return apply(f, self, a);
    const x = { what, lag, every, at: time() + Math.max(every, 1, +a[1] || 0), run: () => apply(what, window, a.slice(2)) }, id = apply(f, self, [() => ring(x), a[1]]);
    x.id = x.native = id; alarms.set(id, x); return id;
  };
  wrap(window, 'setTimeout', (f, self, a) => { const id = alarm(f, self, a, 0); note(id, a[1], a[0]); return id; });
  wrap(window, 'setInterval', (f, self, a) => { const delay = Math.max(4, +a[1] || 0), id = alarm(f, self, a, delay); beats.set(id, { from: now(), delay }); return id; });
  for (const name of ['clearTimeout', 'clearInterval']) wrap(window, name, (f, self, a) => { const x = alarms.get(+a[0]); if (x) { alarms.delete(x.id); never.call(window, x.native); } timers.delete(a[0]); beats.delete(a[0]); return apply(f, self, a); });
  wrap(window, 'requestIdleCallback', (f, self, a) => { const id = apply(f, self, a); note({}, 50, a[0]); return id; });
  wrap(type('Scheduler'), 'postTask', (f, self, a) => { note({}, a[1]?.delay, a[0]); return apply(f, self, a); });
  if (window.AbortSignal) wrap(AbortSignal, 'timeout', (f, self, a) => { note({}, a[0], ''); return apply(f, self, a); });

  // Animation frames. One native request serves all callbacks of the page.
  const GAP = 1000 / 15, FAST = 1000, calls = new Map(), loop = { from: 0, last: -1e9, clock: -1e9, steps: -1e9 }; let slow = false, full = now() + FAST, last = -1e9, ended = -1e9, serial = 0, native = 0, timer = 0, turn = null, served = 0;
  // Every way to ask for the time that animation libraries use. A callback that takes the frame's time as an argument has it anyway.
  const clock = mine => (f, self, a) => { if (turn) turn.clock = true; return own() ? mine() : apply(f, self, a); };
  wrap(type('Performance'), 'now', clock(time)); wrap(Date, 'now', clock(wall));
  const Day = Date; window.Date = Day.prototype.constructor = new Proxy(Day, {
    construct: (D, a, target) => { if (turn && !a.length) turn.clock = true; return construct(D, a.length || !own() ? a : [wall()], target); }, apply: (D, self, a) => own() ? new D(wall()).toString() : apply(D, self, a),
  });
  const timely = f => f.length > 0 || /\[native code\]|\barguments\b|\bDate\b|\btimeline\b/.test(apply(source, f, []));
  const run = t => {
    native = 0; if (held) return; if (slow && t - last < GAP - 8 && now() >= full) return arm(); // half a frame early at most: a heavy frame starts its callbacks late
    last = t; serve(t - lag); arm();
  };
  const serve = t => {
    served++;
    for (const id of [...calls.keys()]) {
      const f = calls.get(id), mine = turn = { clock: false, again: false }; if (calls.delete(id)) try { apply(f, undefined, [t]); } catch (e) { reportError(e); }
      if (mine.again) if (mine.clock || timely(f)) loop.clock = now(); else { loop.steps = now(); full = Math.max(full, loop.steps + 200); }
    }
    turn = null; ended = now();
  };
  const arm = () => {
    if (held || native || !calls.size) return; const wait = last + GAP - now();
    // The timer ends a little early: the callbacks then run in the next real frame.
    if (!slow || now() < full || wait <= 17) { if (timer) { never.call(window, timer); timer = 0; } native = raf.call(window, run); }
    else timer ||= later.call(window, () => { timer = 0; native ||= raf.call(window, run); }, wait - 12);
  };
  wrap(window, 'requestAnimationFrame', (f, self, a) => {
    if (typeof a[0] !== 'function' || (self !== undefined && self !== window)) return apply(f, self, a);
    const t = now(); if (!turn && !calls.size && t - loop.last > 300) loop.from = t; loop.last = t;
    if (turn) turn.again = true; else if (t - ended < 2) loop.clock = t; // a loop of promises asks right after the frame, and nothing tells what it goes by
    calls.set(++serial, a[0]); if (!turn) arm(); return serial;
  });
  wrap(window, 'cancelAnimationFrame', (f, self, a) => { calls.delete(+a[0]); if (!calls.size && native) { caf.call(window, native); native = 0; } });
  const input = (names, f) => { for (const n of names) window.addEventListener(n, f, { capture: true, passive: true }); };
  input(['pointerdown', 'pointermove', 'pointerup', 'keydown', 'wheel', 'touchstart', 'touchmove'], e => { if (e.isTrusted) { full = Math.max(full, now() + FAST); arm(); } });
  input(['pointerdown', 'keydown', 'click', 'input', 'change', 'submit'], () => { acted = now(); });

  // The time in hand. The driver stops the browser's own timeline from outside. Here every animation is moved by what is asked for, less what that
  // timeline did meanwhile. A page that sets the start of an animation by its clock, as Motion does, has to find both at the same time.
  const line = window.AnimationTimeline && Object.getOwnPropertyDescriptor(AnimationTimeline.prototype, 'currentTime'), begin = window.Animation && Object.getOwnPropertyDescriptor(Animation.prototype, 'startTime');
  const getter = (f, back = 1) => new Proxy(f, { apply: (f, self, a) => { const v = apply(f, self, a); return typeof v === 'number' ? v + back * ahead : v; } });
  if (line && begin) {
    Object.defineProperty(AnimationTimeline.prototype, 'currentTime', { ...line, get: getter(line.get) });
    Object.defineProperty(Animation.prototype, 'startTime', { ...begin, get: getter(begin.get), set: new Proxy(begin.set, { apply: (f, self, [v]) => apply(f, self, [typeof v === 'number' ? v - ahead : v]) }) });
  }
  const Channel = window.MessageChannel, frame = f => new Promise(ok => { raf.call(window, () => { f?.(); ok(); }); }), task = () => new Promise(ok => { const c = new Channel(); c.port1.onmessage = () => { c.port1.close(); ok(); }; c.port2.postMessage(0); });
  const native0 = () => line?.get.call(document.timeline) ?? null; let seen = null, roots = [], drawings = [], flowing = null, flow = false;
  const find = () => { roots = [document]; drawings = [...document.querySelectorAll('svg')].filter(s => !s.ownerSVGElement && s.querySelector('animate,animateTransform,animateMotion,set')); (function walk(root) { for (const e of root.querySelectorAll('*')) if (e.shadowRoot) { roots.push(e.shadowRoot); walk(e.shadowRoot); } })(document); };
  const move = ms => {
    const t = native0(), add = seen === null || t === null ? 0 : ms - (t - seen); at += ms; seen = t; if (t !== null) ahead = at - t; if (Math.abs(add) < .001) return;
    for (const root of roots) for (const a of root.getAnimations()) if (a.playState === 'running' && a.timeline === document.timeline) a.currentTime += add * a.playbackRate;
    for (const s of drawings) if (!s.animationsPaused()) s.setCurrentTime(Math.max(0, s.getCurrentTime() + add / 1000));
  };
  const ripe = () => { let x = null; for (const y of alarms.values()) if (y.at < at + .5 && (!x || y.at < x.at)) x = y; return x; };
  const tick = async (ms, draw) => {
    move(ms);
    for (let x; (x = ripe());) { await task(); if (!alarms.has(x.id)) continue; if (x.every) x.at += x.every; else { alarms.delete(x.id); never.call(window, x.native); } try { x.run(); } catch (e) { reportError(e); } }
    if (draw) await frame(() => serve(at)); else { serve(at); await task(); }
  };
  const hands = {
    /** From now on time stands still, or with `until` goes on by itself until the next input. That is then the moment where it stands. */
    async hold(until) {
      flow = false; await flowing; if (!held) { at = told = time(); held = true; seen = native0(); find(); }
      if (until) { flow = true; flowing = (async () => { for (let last = now(); flow && held;) { const t = now(), ms = Math.min(50, t - last); last = t; await tick(ms, true); } })(); }
    },
    /** The next ms, in frames that fit into them. A machine that needs many times as long for each draws only some of them. */
    async step(ms) {
      await hands.hold(); find(); if (!ms) { move(0); return frame(); } const n = Math.max(1, Math.round(ms / FRAME)), from = at, begun = now();
      for (let i = 1; i <= n; i++) await tick(from + ms * i / n - at, i === n || now() - begun < SLOWEST * (at - from + FRAME));
      await frame();
    },
    async release() {
      flow = false; await flowing; if (!held) return; const t = native0(); if (seen !== null && t !== null) at += t - seen;
      lag = now() - Math.max(at, told); held = false; for (const x of alarms.values()) if (x.missed && !x.every) again(x, Math.max(0, x.at - time())); arm();
    },
  };
  input(['pointermove', 'pointerdown', 'touchstart', 'wheel', 'keydown', 'click', 'input', 'change', 'submit', 'focusin'], () => { flow = false; });

  // Work with an end that shows nowhere else.
  const job = () => { const j = { since: now() }; jobs.add(j); return () => { if (jobs.delete(j)) finished++; }; };
  // The page gets the promise that follows, not one that is handled already: an unhandled rejection stays one.
  const promised = (f, self, a) => { const p = apply(f, self, a), end = job(); return p instanceof Promise ? p.then(v => { end(); return v; }, e => { end(); throw e; }) : (end(), p); };
  const events = (...names) => (f, self, a) => { const o = apply(f, self, a), end = job(); for (const n of names) o.addEventListener(n, end); return o; };
  for (const n of ['deriveBits', 'deriveKey', 'generateKey', 'encrypt', 'decrypt', 'sign', 'verify', 'digest']) wrap(type('SubtleCrypto'), n, promised);
  for (const n of ['compile', 'instantiate', 'compileStreaming', 'instantiateStreaming']) wrap(window.WebAssembly ?? {}, n, promised);
  wrap(window, 'createImageBitmap', promised); wrap(type('HTMLImageElement'), 'decode', promised); wrap(type('ServiceWorkerContainer'), 'register', (...a) => { helper = true; return promised(...a); });
  wrap(type('IDBFactory'), 'open', events('success', 'error', 'blocked')); wrap(type('IDBDatabase'), 'transaction', events('complete', 'abort', 'error'));

  // A worker owes something from its start, and from every message to it, until it says something.
  const Native = window.Worker;
  if (Native) {
    const Worker = new Proxy(Native, { construct(f, a, target) { const w = construct(f, a, target === Worker ? f : target), s = { since: now(), began: now(), limit: 1000 }; workers.add(s); asked.set(w, s); w.addEventListener('message', () => { if (now() - s.began < 2000) finished++; s.since = null; }); return w; } });
    Object.defineProperty(window, 'Worker', { ...Object.getOwnPropertyDescriptor(window, 'Worker'), value: Worker }); Object.defineProperty(Native.prototype, 'constructor', { ...Object.getOwnPropertyDescriptor(Native.prototype, 'constructor'), value: Worker });
    wrap(Native.prototype, 'postMessage', (f, self, a) => { const s = asked.get(self); if (s) Object.assign(s, { since: now(), began: now(), limit: 3000 }); return apply(f, self, a); });
  }

  // Idle once since the last look: no script waits for its turn. A task of the lowest priority shows it. An idle callback does not:
  // after a frame Chromium may give none for seconds, although nothing is going on.
  let idle = !background, asking = false;
  /** longest: timers up to this delay (ms) count. slow: from now on serve fewer animation frames, or all again, except to loops that count them. stretch: see probe.mjs. */
  Object.defineProperty(window, key, { value: Object.assign(({ longest = 0, slow: less, stretch = 1 }) => {
    const t = now(); if (less !== slow) { slow = less; arm(); }
    let due = null; for (const [id, x] of timers) if (t > x.due + 50) timers.delete(id); else if (!x.poll && x.delay <= longest) due = Math.max(due ?? 0, x.delay);
    for (const x of beats.values()) if (x.delay <= Math.min(500, longest) && t - x.from < 1000) due = Math.max(due ?? 0, x.delay);
    const looping = calls.size > 0 || t - loop.last < 150;
    const rested = idle; if (background) { idle = false; if (!asking) { asking = true; background(() => { idle = true; asking = false; }, { priority: 'background' }).catch(() => {}); } }
    return {
      timer: due, finished, rested, unsure: helper || workers.size > 0, acted: t - acted, served, waiting: calls.size > 0,
      job: [...jobs].some(j => t - j.since < 5000 * stretch), worker: [...workers].some(s => s.since !== null && t - s.since < s.limit * stretch),
      // A loop of animation frames: is there one, did it start just now, does it go by the clock, does it take a step per frame?
      looping, young: looping && t - loop.from < 1500, clock: looping && t - loop.clock < 300, steps: looping && t - loop.steps < 300,
      // Something that can still change the page is on its way. A beat of half a minute, as development servers keep, is not.
      expecting: timers.size > 0 || [...beats.values()].some(x => x.delay <= 5000) || jobs.size > 0 || workers.size > 0 || calls.size > 0,
      /** The first loading sign that shows and that nobody has waited for in vain. `enough`: the time for those that show is up. */
      fresh: (signs, shown, enough) => { old = new Set(signs.filter(e => old.has(e) || (enough && shown.includes(e)))); return shown.find(e => !old.has(e)); },
    };
  }, hands) });
}
