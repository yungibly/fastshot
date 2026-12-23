// Pictures taller than the screen, taken one screen at a time.
//
// The obvious way, Chromium's captureBeyondViewport (Playwright's fullPage), is not safe while the page's clock runs: it lays
// the page out at 1x1 for a moment. When a frame falls into that gap, resize and ResizeObserver handlers see it, charts start
// again and are caught without their lines. Scrolling changes no size. It also shows what a list only draws on scroll, and the
// pieces are as large as a model can read, with no huge bitmap in between.
import { capture, advance } from './driver.mjs';
import { sizeOf } from './png.mjs';

/** region: {x, y, width, height} in CSS px of the page; scale: pixels per CSS px. Gives PNGs that continue each other downwards. */
export async function capturePieces(page, region, { scale, firstWithFixed = true }) {
  const state = await page.evaluateHandle(begin), out = [], end = region.y + region.height;
  try {
    for (let y = region.y; y < end - .5;) {
      await state.evaluate(prepare, y > region.y || !firstWithFixed); await page.evaluate(scrollPage, { x: region.x, y });
      const v = await state.evaluate(place);
      await advance(page, 34); // two frames, for what is drawn on scroll
      const height = Math.min(v.top + v.height, end) - y; if (height < 1) break; // cannot scroll further
      const whole = region.x === v.left && region.width >= v.width - 1 && y === v.top && height >= v.height - 1;
      const png = await capture(page, { clip: whole ? undefined : { x: region.x - v.left, y: y - v.top, width: Math.min(region.width, v.left + v.width - region.x), height } });
      out.push(png);
      y += Math.min(height, sizeOf(png).height / scale / v.zoom); // a shrunk page does not end on a whole pixel
    }
  } finally { await state.evaluate(putBack).then(at => page.evaluate(scrollPage, at)).catch(() => {}); }
  return out;
}

/**
 * In the page: scrolls so that this point of the page is in the corner of what shows. Where the content is wider than a phone, only
 * a part of the window shows, and scrollTo never moves that part. Bringing an element into view does, so the page's root gets a
 * margin that puts its edge at the point.
 */
export function scrollPage({ x, y }) {
  const root = document.documentElement, v = visualViewport; scrollTo({ left: x, top: y, behavior: 'instant' });
  if (v.height > innerHeight - 1 && v.width > innerWidth - 1) return;
  const was = root.getAttribute('style'); root.style.setProperty('scroll-margin', `${-y}px 0 0 ${-x}px`, 'important'); root.scrollIntoView({ block: 'start', inline: 'start', behavior: 'instant' });
  if (was === null) root.removeAttribute('style'); else root.setAttribute('style', was);
}

/** In the page: where it was scrolled to, and what is open over it. A menu that sticks to the screen belongs to a place in the page all the same. */
function begin() {
  const open = [...document.querySelectorAll('[role=menu],[role=listbox],[role=tooltip],[role=dialog],[role=alertdialog],[popover],dialog')].map(e => [e, e.parentElement].find(e => e && getComputedStyle(e).position === 'fixed')).filter(e => e && e.getBoundingClientRect().width);
  return { changed: [], x: visualViewport.pageLeft, y: visualViewport.pageTop, open: [...new Set(open)].map(e => { const r = e.getBoundingClientRect(), t = getComputedStyle(e).translate; return { e, x: r.left + scrollX, y: r.top + scrollY, by: t === 'none' ? [] : t.split(' ') }; }) };
}
/** In the page: puts what is open back to its place in the page, after scrolling. Gives what shows of the page. */
function place(state) {
  for (const { e, x, y, by: [h = '0px', v = '0px'] } of state.open) { e.style.setProperty('translate', `${h} ${v}`, 'important'); const r = e.getBoundingClientRect(); e.style.setProperty('translate', `calc(${h} + ${x - r.left - scrollX}px) calc(${v} + ${y - r.top - scrollY}px)`, 'important'); }
  const v = visualViewport; return { left: v.pageLeft, top: v.pageTop, width: v.width, height: v.height, zoom: v.scale };
}

/** In the page: keeps bars that stick to the screen from appearing in every piece. */
function prepare(state, hide) {
  const root = document.documentElement, set = (e, rules) => { if (!state.changed.some(c => c[0] === e)) state.changed.push([e, e.getAttribute('style')]); for (const [k, v] of Object.entries(rules)) e.style.setProperty(k, v, 'important'); };
  if (!state.changed.length) { set(root, { 'scroll-snap-type': 'none', 'scroll-behavior': 'auto' }); for (const o of state.open) set(o.e, { transition: 'none' }); }
  if (hide) (function walk(from) {
    for (const e of from.querySelectorAll('*')) {
      if (e.shadowRoot) walk(e.shadowRoot);
      const c = getComputedStyle(e);
      if (c.position === 'sticky') set(e, { position: 'relative', inset: 'auto' });
      else if (c.position === 'fixed' && !(c.zIndex < 0) && !state.open.some(o => o.e.contains(e))) set(e, { opacity: '0', transition: 'none', animation: 'none' }); // a fixed background stays
    }
  })(document);
}
function putBack(state) { for (const [e, style] of state.changed.reverse()) if (style === null) e.removeAttribute('style'); else e.setAttribute('style', style); return { x: state.x, y: state.y }; }
