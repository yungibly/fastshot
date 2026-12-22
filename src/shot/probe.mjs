// Runs in the page, once per sample: is anything still going on, and did the layout change since the last sample?
// `state` is an object that the page itself cannot reach. Changes nothing. `left` is the page time (ms) that may still be spent,
// `longest` the delay up to which a pending timer counts as part of what is going on. `slow`: see watch.mjs. `whole`: the picture will
// show the whole page and not only what is in view. `enough`: signs that say the page is loading have been waited for long enough.
// `stretch`: how much longer than usual everything takes, because the machine is busy.
export function probe(state, { left, longest, slow, whole, enough, stretch }) {
  const doc = document, W = innerWidth, H = innerHeight, busy = {};
  if (doc.readyState === 'loading' || !doc.body) { window[Symbol.for('shot.watch')]?.({ slow }); return { loaded: false }; }
  const name = e => { if (!e?.tagName) return 'page'; const p = String(e.id || e.getAttribute('class')?.trim().split(/\s+/)[0] || ''); return e.tagName.toLowerCase() + (p ? (e.id ? '#' : '.') + p : ''); };

  // Animations: finite ones must end, endless ones do not count. One that outlasts the limit is like an endless one.
  const loose = new Set();
  for (const a of doc.getAnimations?.() || []) {
    if (a.playState !== 'running' || (a.timeline && a.timeline !== doc.timeline)) continue;
    const end = a.effect?.getComputedTiming?.().endTime, rest = (end - (a.currentTime ?? 0)) / Math.abs(a.playbackRate || 1), target = a.effect?.target;
    if (rest <= left) { if (rest > 0) busy.animation ??= name(target); continue; }
    // offset* ignores transforms, so only an endless animation of the layout itself has to be left out below.
    if (target && a.effect.getKeyframes?.().some(k => Object.keys(k).some(p => /^(width|height|min|max|margin|padding|top|left|right|bottom|inset|flex|font|line|letter|word|border.*Width|gap|grid|block|inline)/.test(p)))) { loose.add(target); target.querySelectorAll('*').forEach(e => loose.add(e)); }
  }
  for (const a of doc.querySelectorAll('animate,animateTransform,animateMotion,set')) try {
    const times = a.getAttribute('repeatCount'), rest = 1000 * (a.getStartTime() + a.getSimpleDuration() * (+times || 1) - a.ownerSVGElement.getCurrentTime());
    if (times !== 'indefinite' && rest > 0 && rest <= left) busy.animation ??= name(a.targetElement);
  } catch { /* not started, or without an end */ }
  if (doc.fonts?.status === 'loading') busy.fonts = true;

  // What the page still has going, noted by watch.mjs.
  const seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W; };
  const work = window[Symbol.for('shot.watch')]?.({ longest, slow, stretch }) || {};
  if (work.timer !== null && work.timer >= 0) busy.timer = +work.timer; if (work.job) busy.job = true; if (work.worker) busy.worker = true;
  // What a canvas shows cannot be compared, and a loop that goes by the clock may have its start still ahead.
  if (work.young) if ([...doc.querySelectorAll('canvas')].some(seen)) busy.drawing = true; else if (work.clock && work.waiting) busy.loop = true;
  if (/^\s*[012](\D|$)/.test(doc.querySelector('meta[http-equiv=refresh i]')?.content)) busy.refresh = true;
  for (const v of doc.querySelectorAll('video')) if (v.readyState < 2 && v.networkState === 2 && !v.error && seen(v) && !v.poster) { state.video ??= performance.now(); if (performance.now() - state.video < 3000 * stretch) busy.video = true; }

  // Pictures in view: arrived and decoded.
  state.decoded ??= new WeakMap();
  for (const img of doc.images) {
    if (!seen(img)) continue;
    const src = img.currentSrc || img.src; if (!src) continue;
    if (!img.complete) { busy.image ??= src; continue; }
    if (!img.naturalWidth) continue; // broken: it will not get better
    const known = state.decoded.get(img);
    if (known?.src !== src) { const entry = { src, done: false }; state.decoded.set(img, entry); img.decode().catch(() => {}).then(() => { entry.done = true; }); busy.image ??= src; } else if (!known.done) busy.image ??= src;
  }

  // Layout and text as one number per element. Motion made by scripts (inline styles, SVG attributes) as another: it moves the
  // picture without moving the layout.
  const sig = [], motion = [], els = [];
  // A sign that says the page is loading. inpage.mjs reports those that stay, by the same rule.
  // "Loading", "Loading orders…" and "Please wait while we …" are signs, "Loading dock 4 is free" is not.
  const signs = [], says = (e, t) => t.length < 100 && (/^\s*loading\b.*(…|\.\.\.)\s*$|^\s*(loading|please wait)[\s.!]*$/is.test(t) || /^\s*please wait\b/i.test(t) && !e.closest('h1,h2,h3,h4,h5,h6,a,button,th,td,label,option') || /^\s*loading( [a-z]+){1,2}\s*$/i.test(t) && !!e.closest('[role=status],[aria-live],[class*=load i],[class*=spin i],[id*=load i]'));
  const loading = e => { if (e.getAttribute('aria-busy') !== 'true' && !(e.getAttribute('role') === 'progressbar' && !e.hasAttribute('aria-valuenow')) && !(!e.childElementCount && says(e, e.textContent))) return; const b = e.getBoundingClientRect(); if (b.width > 1 && b.height > 1 && e.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false) signs.push(e); };
  // Only signs that the picture will show. A frame may itself be out of view.
  const frame = (() => { try { return whole || !frameElement ? null : [frameElement.getBoundingClientRect(), parent]; } catch { return null; } })(), hidden = !!frame && (frame[0].bottom <= 0 || frame[0].right <= 0 || frame[0].top >= frame[1].innerHeight || frame[0].left >= frame[1].innerWidth);
  const shows = e => { if (!whole) return !hidden && seen(e); const r = e.getBoundingClientRect(); return r.right + scrollX > 0 && r.bottom + scrollY > 0 && r.left + scrollX < doc.documentElement.scrollWidth; };
  const text = (h, d) => { const n = d.length, m = Math.min(n, 200); h = Math.imul(h, 31) + n | 0; for (let i = 0; i < m; i++) h = Math.imul(h, 31) + d.charCodeAt(i) | 0; if (n > 200) for (let i = n - 60; i < n; i++) h = Math.imul(h, 31) + d.charCodeAt(i) | 0; return h; };
  (function walk(root) {
    for (const e of root.querySelectorAll('*')) {
      if (e.shadowRoot) walk(e.shadowRoot);
      if (loose.has(e)) continue;
      let h = 0;
      if (e.offsetWidth !== undefined) { const w = e.offsetWidth, t = e.offsetHeight; if (w || t) h = Math.imul(Math.imul(Math.imul(e.offsetLeft + 7, 31) + e.offsetTop, 31) + w, 31) + t; }
      if (e.childNodes.length !== e.childElementCount && !/^(SCRIPT|STYLE|TEXTAREA)$/.test(e.tagName)) for (const n of e.childNodes) if (n.nodeType === 3) h = text(h, n.data);
      if ((e.hasAttribute('role') || e.hasAttribute('aria-busy') || (e.firstChild?.nodeType === 3 && !e.childElementCount && /^\s*[lp]/i.test(e.firstChild.data) && !/^(SCRIPT|STYLE|TEXTAREA)$/.test(e.tagName)))) loading(e);
      let v = 0;
      if (e.namespaceURI === 'http://www.w3.org/2000/svg') for (const a of e.attributes) v = text(v, a.value); else if (e.hasAttribute('style')) v = text(1, e.getAttribute('style'));
      sig.push(h | 0); motion.push(v); els.push(e);
    }
  })(doc);
  const first = (now, before) => { if (!before) return 'page'; for (let i = 0; i < now.length; i++) if (now[i] !== before[i]) return name(els[i]); return now.length === before.length ? null : 'page'; };
  const changed = first(sig, state.sig), moved = changed ? null : first(motion, state.motion);
  state.sig = sig; state.motion = motion;
  const sign = signs.length ? work.fresh?.(signs, signs.filter(shows), enough) : null;
  return { loaded: doc.readyState === 'complete', changed, moved, busy, sign: sign ? name(sign) : null, clock: !!work.clock, steps: !!work.steps, expecting: !!work.expecting, finished: +work.finished || 0, rested: work.rested !== false, unsure: !!work.unsure, acted: Math.max(0, +work.acted) || 0, served: +work.served || 0, waiting: !!work.waiting };
}
