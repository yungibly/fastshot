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
// A loop of animation frames either goes by the clock or it does not, and that decides two things. One that looks at the time may be
// waiting for its moment, like a tween with a delay, although nothing moves yet: so the page is not ready while such a loop is young.
// One that never looks (a follower of the mouse, a tracker of positions) waits for nothing. And if that one moves something, it does
// so by a step per frame, and would arrive later with fewer frames: so it always gets all of them.
export function watch() {
  const key = Symbol.for('shot.watch'); if (key in window) return;
  let helper = false; const now = performance.now.bind(performance), apply = Reflect.apply, construct = Reflect.construct, source = Function.prototype.toString;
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
  wrap(window, 'setTimeout', (f, self, a) => { const id = apply(f, self, a); note(id, a[1], a[0]); return id; });
  wrap(window, 'setInterval', (f, self, a) => { const id = apply(f, self, a); beats.set(id, { from: now(), delay: Math.max(4, +a[1] || 0) }); return id; });
  for (const name of ['clearTimeout', 'clearInterval']) wrap(window, name, (f, self, a) => { timers.delete(a[0]); beats.delete(a[0]); return apply(f, self, a); });
  wrap(window, 'requestIdleCallback', (f, self, a) => { const id = apply(f, self, a); note({}, 50, a[0]); return id; });
  wrap(type('Scheduler'), 'postTask', (f, self, a) => { note({}, a[1]?.delay, a[0]); return apply(f, self, a); });
  if (window.AbortSignal) wrap(AbortSignal, 'timeout', (f, self, a) => { note({}, a[0], ''); return apply(f, self, a); });

  // Animation frames. One native request serves all callbacks of the page.
  const GAP = 1000 / 15, FAST = 1000, calls = new Map(), loop = { from: 0, last: -1e9, clock: -1e9, steps: -1e9 }; let slow = false, full = now() + FAST, last = -1e9, ended = -1e9, serial = 0, native = 0, timer = 0, turn = null, served = 0;
  // Every way to ask for the time that animation libraries use. A callback that takes the frame's time as an argument has it anyway.
  const clock = (f, self, a) => { if (turn) turn.clock = true; return apply(f, self, a); };
  wrap(type('Performance'), 'now', clock); wrap(Date, 'now', clock);
  const timely = f => f.length > 0 || /\[native code\]|\barguments\b|\bDate\b|\btimeline\b/.test(apply(source, f, []));
  const run = t => {
    native = 0; if (slow && t - last < GAP - 8 && now() >= full) return arm(); // half a frame early at most: a heavy frame starts its callbacks late
    last = t; served++;
    for (const id of [...calls.keys()]) {
      const f = calls.get(id), own = turn = { clock: false, again: false }; if (calls.delete(id)) try { apply(f, undefined, [t]); } catch (e) { reportError(e); }
      if (own.again) if (own.clock || timely(f)) loop.clock = now(); else { loop.steps = now(); full = Math.max(full, loop.steps + 200); }
    }
    turn = null; ended = now(); arm();
  };
  const arm = () => {
    if (native || !calls.size) return; const wait = last + GAP - now();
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
  Object.defineProperty(window, key, { value: ({ longest = 0, slow: less, stretch = 1 }) => {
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
  } });
}
