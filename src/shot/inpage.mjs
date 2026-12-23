// Functions that run in the page. The page may have tampered with what they use, so they return fields, not sentences:
// report.mjs checks each one and writes the text.

// Findings that would otherwise need a look at the picture. Reads layout only, changes nothing.
// Each finding: {kind, at: [x, y, w, h] in CSS px of the page, el: 'tag#id.class', text: its label, and what the kind needs}.
export function inspect() {
  if (!document.body || !document.scrollingElement) return { page: [0, 0], view: [0, 0], findings: [] };
  const W = document.documentElement.clientWidth, H = document.compatMode === 'CSS1Compat' ? document.documentElement.clientHeight : document.body.clientHeight, out = [], cache = new Map();
  const css = e => { let c = cache.get(e); if (!c) cache.set(e, c = getComputedStyle(e)); return c; };
  const up = e => e.parentElement || (e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null);
  const name = e => { const id = e.id && !/\d{3}|:/.test(e.id) ? '#' + e.id : ''; const cl = id ? '' : [...e.classList].filter(c => !/[:\[\]/]|\d{3}|^(css|sc|jsx)-/.test(c)).slice(0, 2).map(c => '.' + c).join('');
    const l = e.getAttribute('aria-label') || e.getAttribute('alt') || e.innerText || ''; return { el: e.tagName.toLowerCase() + id + cl, text: l.trim().slice(0, 80) }; };
  const add = (kind, r, e, more) => out.push({ kind, at: [r.left + scrollX, r.top + scrollY, r.width, r.height].map(Math.round), ...name(e), ...more });
  const all = []; (function walk(root) { for (const e of root.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) walk(e.shadowRoot); } })(document.body);
  const shown = e => { for (let p = e; p; p = up(p)) { const c = css(p); if (c.display === 'none' || +c.opacity < .05) return false; } return css(e).visibility === 'visible'; };
  const clips = c => /hidden|clip/.test(c.overflowX + c.overflowY), scrolls = c => /auto|scroll/.test(c.overflowX + c.overflowY);
  // The visible window of an element: the intersection of every clipping ancestor. Absolutely positioned
  // boxes escape clipping ancestors that are not their containing block.
  const clipOf = e => { let L = -1e9, T = -1e9, R = 1e9, B = 1e9, by = null, scroll = false, pos = css(e).position;
    for (let p = e, self = true; p; p = up(p), self = false) { const c = css(p); if (!self && pos === 'absolute' && c.position === 'static' && c.transform === 'none') continue; if (p === document.body || p === document.documentElement) break;
      if (clips(c) || scrolls(c)) { const r = p.getBoundingClientRect(); if (scrolls(c)) scroll = true; const x = r.left > L || r.right < R, y = r.top > T || r.bottom < B; if (c.overflowX !== 'visible') { L = Math.max(L, r.left); R = Math.min(R, r.right); } if (c.overflowY !== 'visible') { T = Math.max(T, r.top); B = Math.min(B, r.bottom); } if (x || y) by = by || p; }
      if (!self) pos = c.position; if (c.position === 'fixed') break; } return { L, T, R, B, by, scroll }; };
  // 1. Sideways scroll, and the outermost element that causes it (or, further down, the line of text).
  let sideways = 0;
  const over = document.scrollingElement.scrollWidth - W;
  if (over > 1 && !/hidden|clip/.test(css(document.documentElement).overflowX + css(document.body).overflowX)) {
    const wide = all.filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > W + 1 && css(e).position !== 'fixed' && !(k => k.R <= W + 1 && k.by !== e)(clipOf(e)) && shown(e); });
    const set = new Set(wide); wide.filter(e => { for (let p = up(e); p; p = up(p)) if (set.has(p)) return false; return true; }).sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right).slice(0, 3).forEach(e => { const r = e.getBoundingClientRect(); add('overflow-x', r, e, { px: Math.round(r.right - W), view: W }); });
    if (!wide.length) sideways = over;
  }
  // 2. Text: cut off, hidden, overlapping, or the colour of its background.
  const lines = []; let ell = 0;
  const rgb = s => { const m = s.match(/[\d.]+/g); if (!m || !s.startsWith('rgb')) return null; const [r, g, b, a = 1] = m.map(Number); return [r, g, b, a]; };
  const lum = c => { const f = v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
  // What lies behind a text without being one of its ancestors: a positioned layer, a picture, or a panel drawn by ::before or ::after.
  let layers = null; const painted = c => c.backgroundImage !== 'none' || (rgb(c.backgroundColor)?.[3] ?? 1) > .02;
  const layerBehind = (e, r, ground) => {
    const x = r.left + r.width / 2, y = r.top + r.height / 2, over = (e, x, y) => { const b = e.getBoundingClientRect(); return b.left <= x && b.right >= x && b.top <= y && b.bottom >= y; };
    for (let p = e; p; p = up(p)) { for (const w of ['::before', '::after']) { const c = getComputedStyle(p, w); if (c.content !== 'none' && /absolute|fixed/.test(c.position) && painted(c) && parseFloat(c.width) >= r.width / 2 && parseFloat(c.height) >= r.height / 2) return true; } if (p === ground) break; }
    layers ??= all.filter(o => /^(IMG|VIDEO|CANVAS|svg|IFRAME)$/.test(o.tagName) || css(o).position !== 'static' && painted(css(o))); const chain = new Set(); for (let p = e; p; p = up(p)) chain.add(p);
    return layers.some(o => !chain.has(o) && (!ground || ground.contains(o)) && over(o, x, y)); };
  // The browser's own ground, for pages that paint none.
  const schemes = (s => s === 'normal' ? document.querySelector('meta[name="color-scheme" i]')?.content ?? '' : s)(css(document.documentElement).colorScheme);
  const canvas = /dark/.test(schemes) && (!/light/.test(schemes) || matchMedia('(prefers-color-scheme: dark)').matches) ? [18, 18, 18, 1] : [255, 255, 255, 1];
  for (const e of all) {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(e.tagName)) continue;
    const own = [...e.childNodes].filter(n => n.nodeType === 3 && n.data.trim()); if (!own.length || !shown(e)) continue;
    const c = css(e), k = clipOf(e), box = e.getBoundingClientRect(); if (box.width <= 2 || box.height <= 2 || /rect\(0|inset\(50|inset\(100/.test(c.clip + c.clipPath)) continue;
    const ellipsis = c.textOverflow === 'ellipsis' || +c.webkitLineClamp > 0; if (ellipsis && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 2)) { ell++; }
    const zoom = e.offsetHeight ? box.height / e.offsetHeight : 1; let worst = 0, left = 0, wr, lost = 0, kept = 0;
    for (const n of own) { const g = document.createRange(); g.selectNodeContents(n); for (const r of g.getClientRects()) {
      if (r.width < 2 || r.height < 2) continue; const cx = Math.max(k.L - r.left, r.right - k.R, 0), cy = Math.max(k.T - r.top, r.bottom - k.B, 0) - Math.max(0, r.height - parseFloat(c.fontSize) * zoom) / 2, off = c.position === 'fixed' ? 0 : -(r.left + scrollX);
      const gone = r.right <= k.L || r.left >= k.R || r.bottom <= k.T || r.top >= k.B; if (!gone && off > 2 && off < r.width) { left = Math.max(left, off); wr = r; } if (gone) lost++, wr = wr || r; else kept++; if (!gone && !ellipsis && !k.scroll) { const w = Math.max(cx > 2 ? cx : 0, cy > 2 ? cy : 0); if (w > worst) { worst = w; wr = r; } }
      if (!gone && r.bottom + scrollY > 0 && r.right > 0) lines.push({ e, r, k }); } }
    const by = k.by ? name(k.by).el : ''; if (left && !k.scroll) add('text-cut', wr, e, { left: Math.round(left) }); else if (worst) add('text-cut', wr, e, { px: Math.round(worst), by }); else if (lost && kept && !ellipsis && !k.scroll) add('text-cut', wr, e, { lost, of: lost + kept, by });
    const fg = rgb(c.color); if (fg && c.webkitTextFillColor === c.color && c.backgroundClip !== 'text') { let bg = null, ground = null; for (let p = e; p; p = up(p)) { const q = css(p); if (q.backgroundImage !== 'none' || q.backdropFilter !== 'none' && q.backdropFilter) { bg = 0; break; } const b = rgb(q.backgroundColor); if (b && b[3] >= .98) { bg = b; ground = p; break; } if (b && b[3] > .02) { bg = 0; break; } if (q.position === 'absolute' || q.position === 'fixed') { bg = 0; break; } }
      bg ??= canvas; if (bg && lines.length && lines.at(-1).e === e) { const m = fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3])), a = lum(m), b = lum(bg), x = (Math.max(a, b) + .05) / (Math.min(a, b) + .05); if (x < 3 && !e.closest('[disabled],[aria-disabled=true]') && !layerBehind(e, lines.at(-1).r, ground)) add('text-faint', lines.at(-1).r, e, { ratio: x }); } }
  }
  if (sideways) { const far = lines.filter(l => l.r.right > W + 1 && l.k.R > W + 1).sort((a, b) => b.r.right - a.r.right)[0]; if (far) add('overflow-x', far.r, far.e, { px: Math.round(far.r.right - W), view: W, line: true }); else out.push({ kind: 'overflow-x', at: [W, 0, sideways, H], el: 'page', text: '', px: sideways, view: W }); }
  // Overlaps: sweep by top edge; both must really be painted at the crossing point, with nothing between them that hides the lower one: grounds that
  // let less than a fifth of it through together, as a menu may, a picture, or frosted glass. Below 4px of blur a text can still be read.
  const alpha = s => rgb(s)?.[3] ?? +(s.match(/\/ *([\d.e-]+)\)$/)?.[1] ?? 1), frosted = c => /url\(/.test(c.backdropFilter) || +c.backdropFilter?.match(/blur\(([\d.]+)px/)?.[1] >= 4;
  const THROUGH = .21, hides = (c, seen = 1) => alpha(c.backgroundColor) * seen > 1 - THROUGH || seen > .5 && (c.backgroundImage !== 'none' || frosted(c));
  const inside = (r, x, y) => r.left <= x && r.right >= x && r.top <= y && r.bottom >= y, some = (...v) => v.some(v => v && v !== 'none');
  const stacks = (e, c = css(e)) => c.zIndex !== 'auto' && (c.position !== 'static' || /flex|grid/.test(up(e) && css(up(e)).display)) || /fixed|sticky/.test(c.position) || c.opacity < 1 || c.isolation === 'isolate' || c.mixBlendMode !== 'normal' || some(c.transform, c.translate, c.scale, c.rotate, c.filter, c.backdropFilter, c.perspective, c.clipPath, c.maskImage) || /paint|layout|strict|content/.test(c.contain) || /transform|opacity|filter/.test(c.willChange);
  // With a negative z-index a layer goes to the bottom of what stacks around it. If the lower text is in there too, the layer is below both.
  const sinks = (c, e, low) => { if (!(c.zIndex < 0)) return false; while (e && !stacks(e)) e = up(e); return !e || e.contains(low); };
  // elementsFromPoint says nothing of a layer that is drawn by ::before or ::after, nor of one that the pointer goes through.
  const drawn = (e, which, x, y, low) => {
    const c = getComputedStyle(e, which); if (c.content === 'none' || !/absolute|fixed/.test(c.position) || c.visibility !== 'visible' || !hides(c, +c.opacity) || sinks(c, e, low)) return false;
    let p = e; while (p && !some(css(p).transform, css(p).filter, css(p).backdropFilter) && (c.position === 'fixed' || css(p).position === 'static')) p = up(p);
    const r = p ? p.getBoundingClientRect() : { left: 0, top: 0, right: W, bottom: H }, [T, R, B, L] = ['top', 'right', 'bottom', 'left'].map(s => parseFloat(c[s]) + parseFloat(c['margin-' + s])), m = new DOMMatrix(c.transform);
    return inside({ left: r.left + L, top: r.top + T, right: r.right - R, bottom: r.bottom - B }, x - m.e, y - m.f); };
  let through = null; const passed = (e, x, y, low) => (through ??= all.filter(o => { const c = css(o); return c.pointerEvents === 'none' && /absolute|fixed/.test(c.position) && hides(c, +c.opacity) && shown(o); })).some(o => e.contains(o) && inside(o.getBoundingClientRect(), x, y) && !sinks(css(o), up(o), low));
  lines.sort((a, b) => a.r.top - b.r.top); const seen = new Set(); let tries = 0;
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length && lines[j].r.top < lines[i].r.bottom - 3; j++) {
    const a = lines[i], b = lines[j]; if (a.e === b.e || a.e.contains(b.e) || b.e.contains(a.e)) continue;
    const l = Math.max(a.r.left, b.r.left, a.k.L, b.k.L), r = Math.min(a.r.right, b.r.right, a.k.R, b.k.R), t = Math.max(a.r.top, b.r.top, a.k.T, b.k.T), m = Math.min(a.r.bottom, b.r.bottom, a.k.B, b.k.B);
    if (r - l < 4 || m - t < Math.min(a.r.height, b.r.height) * .35 || l < 0 || t < 0 || r > W || m > H || tries++ > 400) continue;
    const x = (l + r) / 2, y = (t + m) / 2, st = document.elementsFromPoint(x, y), ia = st.indexOf(a.e), ib = st.indexOf(b.e); if (ia < 0 || ib < 0) continue;
    const low = ia < ib ? b.e : a.e, top = low === a.e ? b.e : a.e, mid = st.slice(Math.min(ia, ib), Math.max(ia, ib));
    if (mid.reduce((v, e) => e.contains(low) ? v : v * (1 - alpha(css(e).backgroundColor)), 1) < THROUGH || mid.some(e => !e.contains(low) && (hides(css(e)) || /^(IMG|VIDEO|CANVAS)$/.test(e.tagName) || passed(e, x, y, low)) || drawn(e, '::before', x, y, low) || drawn(e, '::after', x, y, low))) continue;
    const over = name(top), key = name(low).el + name(low).text + '\n' + over.el + over.text; if (seen.has(key)) continue; seen.add(key); add('text-overlap', { left: l, top: t, width: r - l, height: m - t }, low, { over: over.el, overText: over.text });
  }
  // 3. Pictures.
  for (const e of all) if (e.tagName === 'IMG' && shown(e)) { const r = e.getBoundingClientRect(), src = (e.currentSrc || e.src || '').slice(0, 500);
    if (!e.getAttribute('src') && !e.getAttribute('srcset')) continue; if (!e.complete) add('img-pending', r, e, { src }); else if (!e.naturalWidth) add('img-broken', r, e, { src });
    else if (r.width < 1 || r.height < 1) add('img-no-size', r, e, { src }); else { const q = (r.width / r.height) / (e.naturalWidth / e.naturalHeight); if (css(e).objectFit === 'fill' && (q > 1.05 || q < .95) && r.width > 8) add('img-stretched', r, e, { from: [e.naturalWidth, e.naturalHeight] }); } }
  // 4. Still loading. probe.mjs waits for these signs to go, by the same rule.
  const says = (e, t) => t.length < 100 && (/^\s*loading\b.*(…|\.\.\.)\s*$|^\s*(loading|please wait)[\s.!]*$/is.test(t) || /^\s*please wait\b/i.test(t) && !e.closest('h1,h2,h3,h4,h5,h6,a,button,th,td,label,option') || /^\s*loading( [a-z]+){1,2}\s*$/i.test(t) && !!e.closest('[role=status],[aria-live],[class*=load i],[class*=spin i],[id*=load i]'));
  for (const e of all) if (shown(e) && (e.getAttribute('aria-busy') === 'true' || (e.getAttribute('role') === 'progressbar' && !e.hasAttribute('aria-valuenow')) || (e.children.length === 0 && says(e, e.textContent)))) { const r = e.getBoundingClientRect(); if (r.width > 1 && r.right + scrollX > 0 && r.bottom + scrollY > 0) add('loading', r, e); }
  // 5. Most of the page may scroll inside an element, where neither the picture nor --full reaches.
  let inner = null; for (const e of all) if (e.scrollHeight > e.clientHeight + 40 && e.clientHeight * e.clientWidth > W * H / 3 && e !== document.body && scrolls(css(e)) && shown(e)) { const more = e.scrollHeight - e.clientHeight; if (!inner || more > inner.more) inner = { el: name(e).el, more }; }
  // 6. Dark rules: a media query, or a page that offers both schemes.
  const dark = (function any(rules, deep) { for (const r of rules) { if (r.media && /prefers-color-scheme:\s*dark/.test(r.media.mediaText)) return true; if (r.cssRules && deep < 3 && any(r.cssRules, deep + 1)) return true; } return false; });
  let hasDark = /dark/.test(document.querySelector('meta[name=color-scheme]')?.content || '') || /light.*dark|dark.*light/.test(css(document.documentElement).colorScheme); for (const s of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) { if (hasDark) break; if (/prefers-color-scheme:\s*dark/.test(s.media?.mediaText || '')) hasDark = true; else try { hasDark = dark(s.cssRules, 0); } catch { /* another origin's rules cannot be read */ } }
  // On a phone, content that is too wide also stretches the scrollable height, with nothing in it: measure the content then.
  const de = document.scrollingElement; let tall = de.scrollHeight; if (innerHeight > H + 1 && tall <= innerHeight + 1) tall = Math.ceil(Math.max(0, ...all.filter(e => css(e).position !== 'fixed' && shown(e)).map(e => e.getBoundingClientRect().bottom + scrollY)));
  return { page: [de.scrollWidth, tall], view: [W, H], ellipsis: ell, inner, dark: hasDark, findings: out.slice(0, 200) };
}

// For each box [x, y, w, h] in CSS px of the page: the smallest element that contains it.
export function containers(boxes) {
  const all = [...document.body.querySelectorAll('*')].map(e => { const r = e.getBoundingClientRect(); return [e, r.left + scrollX, r.top + scrollY, r.right + scrollX, r.bottom + scrollY, r.width * r.height]; }).filter(x => x[5] > 0);
  return boxes.map(([x, y, w, h]) => {
    let best = null; for (const c of all) if (c[1] <= x + 3 && c[2] <= y + 3 && c[3] >= x + w - 3 && c[4] >= y + h - 3 && (!best || c[5] <= best[5])) best = c;
    const e = best?.[0]; if (!e) return { el: 'page', text: '' };
    const id = e.id && !/\d{3}|:/.test(e.id) ? '#' + e.id : '', cl = id ? '' : [...e.classList].filter(c => !/[:\[\]/]|\d{3}|^(css|sc|jsx)-/.test(c)).slice(0, 2).map(c => '.' + c).join('');
    const own = e.getAttribute('aria-label') || (e.childElementCount < 3 && e.innerText) || '';
    return { el: e.tagName.toLowerCase() + id + cl, text: own.trim().slice(0, 80) };
  });
}

// Visible things a selector may have meant: their text, and how CSS would name them.
export function candidates() {
  const out = [];
  for (const e of document.querySelectorAll('a,button,input,select,textarea,summary,label,h1,h2,h3,h4,li,td,th,span,p,div,[role],[aria-label],[id]')) {
    if (out.length >= 1500) break;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(e).visibility !== 'visible') continue;
    const text = (e.getAttribute('aria-label') || e.getAttribute('placeholder') || (e.childElementCount < 3 ? e.innerText : '') || e.value || '').trim();
    out.push({ el: e.tagName.toLowerCase(), id: e.id.slice(0, 60), cls: [...e.classList].slice(0, 4).map(c => c.slice(0, 40)), text: text.slice(0, 80), active: /^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(e.tagName) || e.hasAttribute('role') });
  }
  return out;
}

// Scrolls one screen down; false at the end. Lets lazy pictures load and scroll-triggered parts appear before a full-page shot.
export function scrollStep(i) {
  const h = document.compatMode === 'CSS1Compat' ? document.documentElement.clientHeight : document.body.clientHeight, max = document.scrollingElement.scrollHeight - h;
  if (i < 0 || i > 60 || (i - 1) * h >= max) return false;
  scrollTo({ top: Math.min(i * h, max), behavior: 'instant' }); return true;
}

// Brings an element into view. True if anything had to move. What can be seen already stays where it is: a list that scrolls takes its rows away
// from under the mouse, and shows another place than the one that a snippet went to.
export function reveal(e) {
  const r = e.getBoundingClientRect(), x = scrollX, y = scrollY, W = document.documentElement.clientWidth, H = document.compatMode === 'CSS1Compat' ? document.documentElement.clientHeight : document.body.clientHeight;
  const up = e => e.parentElement || (e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null), v = { L: 0, T: 0, R: W, B: H };
  for (let q = e, p; (p = up(q)) && getComputedStyle(q).position !== 'fixed'; q = p) { const c = getComputedStyle(p), b = p.getBoundingClientRect(); if (p === document.body || p === document.documentElement) break; if (c.overflowX !== 'visible') { v.L = Math.max(v.L, b.left); v.R = Math.min(v.R, b.right); } if (c.overflowY !== 'visible') { v.T = Math.max(v.T, b.top); v.B = Math.min(v.B, b.bottom); } }
  // All of it shows, or it is larger than the place it is in and fills that.
  const shows = (a, b, from, to) => to - from > 1 && (a >= from - 1 && b <= to + 1 || a <= from + 1 && b >= to - 1);
  if (shows(r.left, r.right, v.L, v.R) && shows(r.top, r.bottom, v.T, v.B)) return false;
  e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const q = e.getBoundingClientRect(); return q.top !== r.top || q.left !== r.left || x !== scrollX || y !== scrollY;
}
