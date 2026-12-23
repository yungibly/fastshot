// The one labelled sheet. `layout` decides what goes where; `compose` only draws, so another way of drawing can replace it.
import { createHash } from 'node:crypto';
import { newPage, capture } from './driver.mjs';
import { packStrips, LABEL } from './pack.mjs';
import { sizeOf } from './png.mjs';
import { together } from './labels.mjs';

const MAX_BYTES = 480_000; // a larger picture is re-encoded as JPEG when a model reads it
const LEAST = .7;          // of its bytes a PNG keeps at least when it is packed as small as can be
const whole = s => s.pieces.map(p => ({ png: p.png, y: Math.round(p.top * s.scale) }));
const sum = b => createHash('sha256').update(b).digest('hex');

/** The first label also says which page it is: in a shared folder the picture may be another run's by the time somebody looks at it. */
function signed(plan, page) {
  const first = plan.tiles.reduce((a, b) => b.y < a.y || (b.y === a.y && b.x < a.x) ? b : a), next = Math.min(...plan.tiles.filter(t => t !== first && t.x > first.x && t.y < first.y + LABEL).map(t => t.x - 8));
  // A small close-up alone would leave no room for it.
  if (next === Infinity) plan.layout.width = Math.max(plan.layout.width, Math.min(390, Math.ceil(8.2 * (first.label.length + 2 + page.length)) + 4));
  first.page = page; first.room = Math.min(next, plan.layout.width) - first.x; return plan;
}

/** Shots -> {tiles, layout, scale, same}. Shots with identical pixels become one tile with all their names. about(shot): its page, for the first label. */
export function arrange(shots, about = () => '') {
  const groups = new Map();
  for (const s of shots) { const k = `${s.css} ${s.close} ${s.pieces.map(p => sum(p.png))}`; groups.has(k) ? groups.get(k).push(s) : groups.set(k, [s]); }
  const units = [...groups.values()].map(g => { const s = g[0], zoom = s.close ? s.scale : 1; return { shot: s, label: together(g.map(x => x.parts)), w: Math.round(s.css[0] * zoom), h: Math.round(s.css[1] * zoom), k: s.scale / zoom, tall: s.css[1] * zoom > 1.5 * s.css[0] * zoom || s.css[1] * zoom > 2000, whole: s.close ? .7 : .9 }; }); // a close-up has twice the pixels it needs
  let shown = units, p = packStrips(units);
  while (!p && shown.length > 1) { shown = shown.slice(0, Math.ceil(shown.length / 2)); p = packStrips(shown); }
  if (!p) throw new Error('the pictures do not fit on a sheet');
  const tiles = p.parts.map((q, i) => { const u = shown[q.tile]; return { label: u.label + (q.of > 1 ? `  ${q.n}/${q.of}` : ''), images: whole(u.shot), src: [0, q.y * u.k, u.w * u.k, q.h * u.k], x: p.pos[i][0], y: p.pos[i][1], w: Math.max(1, Math.round(u.w * p.scale)), h: Math.max(1, Math.round(q.h * p.scale)) }; });
  return signed({ tiles, layout: { width: p.width, height: p.height }, scale: p.scale * (shown.every(u => u.shot.close) ? shown[0].shot.scale : 1), same: [...groups.values()].filter(g => g.length > 1), dropped: units.length - shown.length }, about(shown[p.parts[0].tile].shot));
}

/** Before and after, side by side, for every area that changed. Shots without an earlier run appear whole. */
export function arrangeChanges(shots, about = () => '') {
  const units = new Map();
  for (const s of shots) {
    if (s.changes && !s.changes.length) continue;
    if (!s.changes) { const id = s.pieces.map(p => sum(p.png)).join(), all = { images: whole(s), src: [0, 0, s.css[0] * s.scale, Math.min(s.css[1], 2500) * s.scale] }; units.has(id) ? units.get(id).parts.push(s.parts) : units.set(id, { shot: s, parts: [s.parts], note: 'new', panes: [all], k: s.scale }); continue; }
    for (const c of s.changes.slice(0, 3)) {
      const old = s.base.pieces[c.piece]?.png, png = s.pieces[c.piece].png, A = old && sizeOf(old), B = sizeOf(png); let [x, y, w, h] = c.px; const m = 24 * s.scale, wide = Math.min(B.width, Math.max(w + 2 * m, 320 * s.scale)), high = Math.min(B.height, Math.max(h + 2 * m, 120 * s.scale));
      x = Math.round(Math.max(0, Math.min(B.width - wide, x + w / 2 - wide / 2))); y = Math.round(Math.max(0, Math.min(B.height - high, y + h / 2 - high / 2)));
      const src = [x, y, Math.round(wide), Math.min(Math.round(high), 2500 * s.scale)], id = (old && sum(old)) + sum(png) + src, after = { images: [{ png, y: 0 }], src };
      if (units.has(id)) units.get(id).parts.push(s.parts); else units.set(id, { shot: s, parts: [s.parts], note: old ? '' : 'new', panes: old ? [{ images: [{ png: old, y: 0 }], src: [x, Math.min(y, A.height - 1), Math.min(src[2], A.width - x), Math.max(1, Math.min(src[3], A.height - y))] }, after] : [after], k: s.scale });
    }
  }
  const list = [...units.values()];
  if (!list.length) return signed({ tiles: [{ label: 'identical: nothing changed since the last run', x: 8, y: 8, w: 704, h: 0 }], layout: { width: 720, height: 40 }, scale: 1, same: [], none: true }, about(shots[0]));
  // A pair is one block for the layout, so before and after always stay side by side.
  const gap = 8, box = u => { const z = u.panes[0].src, w = Math.max(...u.panes.map(p => p.src[2])) / u.k; return { w: w * u.panes.length + gap * (u.panes.length - 1), h: Math.max(...u.panes.map(p => p.src[3])) / u.k, one: w, z }; };
  let shown = list, p; while (!(p = packStrips(shown.map(box))) && shown.length > 1) shown = shown.slice(0, Math.ceil(shown.length / 2));
  if (!p) throw new Error('the pictures do not fit on a sheet');
  const tiles = shown.flatMap((u, i) => { const b = box(u), one = Math.round(b.one * p.scale), name = together(u.parts); return u.panes.map((q, j) => ({ label: u.note ? `${name}  ${u.note}` : j ? 'after' : `${name}  before`, images: q.images, src: q.src, x: p.pos[i][0] + j * (one + Math.round(gap * p.scale)), y: p.pos[i][1], w: Math.round(q.src[2] / u.k * p.scale), h: Math.round(q.src[3] / u.k * p.scale) })); });
  return signed({ tiles, layout: { width: p.width, height: p.height }, scale: p.scale, same: [], dropped: list.length - shown.length }, about(shown[0].shot));
}

/**
 * Draws tiles on one picture and returns its bytes: PNG, or WebP when a PNG would be too large for a model to get untouched.
 * tiles: [{label, images: [{png, y}], src: [x, y, w, h], x, y, w, h on the sheet}]; the label goes in the 24 px above, and with
 * `page` that address after it, as far as `room` px allow. The images
 * of a tile lie below each other at `y`, and `src` is the part of them that shows, all in the images' own pixels.
 */
export async function compose(tiles, layout, { browser }) {
  const { context, page } = await newPage(browser, { ...layout });
  try {
    const seen = tiles.map(t => (t.images || []).filter(i => i.y < t.src[1] + t.src[3] && i.y + sizeOf(i.png).height > t.src[1])), images = [...new Set(seen.flat().map(i => i.png))];
    await page.evaluate(async ({ images, tiles, label }) => {
      document.body.style.cssText = 'margin:0;overflow:hidden;background:#4b5563';
      const urls = images.map(b => `data:image/png;base64,${b}`), wait = [];
      for (const t of tiles) {
        const name = document.body.appendChild(document.createElement('div')); name.textContent = t.label;
        if (t.page) { const a = name.appendChild(document.createElement('span')); a.textContent = `  ${t.page}`; a.style.cssText = 'font-weight:normal;color:#e5e7eb'; }
        name.style.cssText = `position:absolute;left:${t.x}px;top:${t.y}px;width:${t.room ?? t.w}px;height:${label}px;line-height:${label}px;font-family:sans-serif;font-size:14px;font-weight:bold;color:#fff;white-space:pre;overflow:hidden;text-overflow:ellipsis`;
        if (!t.seen.length) continue;
        const box = document.body.appendChild(document.createElement('div')), kx = t.w / t.src[2], ky = t.h / t.src[3];
        box.style.cssText = `position:absolute;left:${t.x}px;top:${t.y + label}px;width:${t.w}px;height:${t.h}px;overflow:hidden`;
        for (const { image, y } of t.seen) { const img = box.appendChild(new Image()); img.src = urls[image]; wait.push(img.decode().then(() => { img.style.cssText = `position:absolute;left:${-t.src[0] * kx}px;top:${(y - t.src[1]) * ky}px;width:${img.naturalWidth * kx}px;height:${img.naturalHeight * ky}px`; })); }
      }
      await Promise.all(wait);
    }, { images: images.map(b => b.toString('base64')), tiles: tiles.map(({ images: _, ...t }, i) => ({ ...t, seen: seen[i].map(p => ({ image: images.indexOf(p.png), y: p.y })) })), label: LABEL });
    let out = await capture(page); if (out.length > MAX_BYTES && out.length * LEAST < MAX_BYTES) out = await capture(page, { small: true });
    for (const quality of [92, 82, 70, 55]) { if (out.length <= MAX_BYTES) break; const smaller = await capture(page, { quality }); if (smaller.length < out.length) out = smaller; }
    return out;
  } finally { context.close().catch(() => {}); }
}
