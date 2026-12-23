// The largest single sheet that a current Claude model reads without shrinking it: both edges within 2576 px and at most
// 4784 patches of 28 px. Tiles keep their order.
export const EDGE = 2576, MAX_TOKENS = 4784, GAP = 16, LABEL = 24;
export const tokens = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);

function rows(tiles, width, s) {
  let x = 0, y = 0, high = 0, W = 0; const pos = [];
  for (const [tw, th] of tiles) {
    const w = Math.max(1, Math.round(tw * s)), h = Math.max(1, Math.round(th * s)) + LABEL;
    if (x && x + w > width) { x = 0; y += high + GAP; high = 0; }
    pos.push([x, y]); x += w + GAP; high = Math.max(high, h); W = Math.max(W, x - GAP);
  }
  return [W, y + high, pos];
}

/** tiles: [[w, h], ...] in the pixels wanted at scale 1. Returns {scale, width, height, tokens, pos} or null if nothing fits. */
export function pack(tiles) {
  for (let k = 100; k > 4; k--) {
    const scale = k / 100; let best = null;
    for (let width = 280; width <= EDGE; width += 28) {
      const [w, h, pos] = rows(tiles, width, scale);
      if (Math.max(w, h) <= EDGE && tokens(w, h) <= MAX_TOKENS && (!best || tokens(w, h) < best.tokens)) best = { scale, width: w, height: h, tokens: tokens(w, h), pos };
    }
    if (best) return best;
  }
  return null;
}

/**
 * Like pack, but a tile may be tall: it is cut into strips laid side by side, with a small overlap so that no line of text
 * is lost at a cut. tiles: [{w, h, tall, whole}]. Returns the layout plus `parts`: [{tile, y, h, n, of}] in the tiles' own pixels.
 * In one piece it is easier to read, so nothing is cut if the pictures are nearly as large without: `whole` says how nearly.
 */
export function packStrips(tiles, overlap = 24) {
  const cut = strip => tiles.flatMap((t, tile) => {
    if (!t.tall || t.h <= strip) return [{ tile, y: 0, h: t.h, n: 1, of: 1 }];
    const of = Math.ceil((t.h - overlap) / (strip - overlap)), step = (t.h - overlap) / of;
    return Array.from({ length: of }, (_, i) => { const y = Math.round(i * step), end = Math.min(t.h, Math.round((i + 1) * step) + overlap); return { tile, y, h: end - y, n: i + 1, of }; });
  });
  let best = null;
  if (!tiles.some(t => t.tall && t.h > 600)) { const parts = cut(Infinity), p = pack(parts.map(x => [tiles[x.tile].w, x.h])); return p && { ...p, parts }; }
  for (let s = 100; s > 4 && !best; s -= s > 40 ? 4 : 2) for (const image of [2552, 2100, 1700, 1300, 900]) {
    const parts = cut(Math.floor(image / (s / 100))); if (parts.length > 120) continue;
    const p = pack(parts.map(x => [tiles[x.tile].w, x.h]));
    if (p && (!best || p.scale > best.scale || (p.scale === best.scale && p.tokens < best.tokens))) best = { ...p, parts };
  }
  const parts = cut(Infinity), p = best && pack(parts.map(x => [tiles[x.tile].w, x.h]));
  return p && p.scale >= best.scale * Math.max(...tiles.map(t => t.whole ?? .9)) ? { ...p, parts } : best;
}
