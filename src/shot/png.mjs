// Just enough PNG for what Chromium writes: 8 bit RGB or RGBA, not interlaced. Used to compare pictures and to spot blank ones.
import { inflateSync, deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export const sizeOf = png => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

/** {width, height, channels, data} or null for a kind of PNG this does not read. */
export function decode(png) {
  const { width, height } = sizeOf(png), depth = png[24], type = png[25];
  if (depth !== 8 || (type !== 2 && type !== 6) || png[28] !== 0) return null;
  const parts = [];
  for (let p = 8; p < png.length;) { const n = png.readUInt32BE(p); if (png.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + n)); p += n + 12; }
  const raw = inflateSync(parts.length === 1 ? parts[0] : Buffer.concat(parts)), c = type === 2 ? 3 : 4, stride = width * c, data = Buffer.allocUnsafe(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    const filter = raw[i++], o = y * stride, up = o - stride;
    if (filter === 0) raw.copy(data, o, i, i + stride);
    else if (filter === 1) { for (let x = 0; x < stride; x++) data[o + x] = raw[i + x] + (x >= c ? data[o + x - c] : 0); }
    else if (filter === 2) { for (let x = 0; x < stride; x++) data[o + x] = raw[i + x] + (y ? data[up + x] : 0); }
    else if (filter === 3) { for (let x = 0; x < stride; x++) data[o + x] = raw[i + x] + (((x >= c ? data[o + x - c] : 0) + (y ? data[up + x] : 0)) >> 1); }
    else for (let x = 0; x < stride; x++) {
      const a = x >= c ? data[o + x - c] : 0, b = y ? data[up + x] : 0, d = x >= c && y ? data[up + x - c] : 0, p = a + b - d, pa = Math.abs(p - a), pb = Math.abs(p - b), pd = Math.abs(p - d);
      data[o + x] = raw[i + x] + (pa <= pb && pa <= pd ? a : pb <= pd ? b : d);
    }
    i += stride;
  }
  return { width, height, channels: c, data };
}

/**
 * The mark that shows later that shot made this very file: a chunk at the end with a digest of all that comes before it. A picture that
 * somebody has changed does not match any more. `place` ties it to one path, so that a copy under another name is not taken for ours.
 * Viewers ignore the chunk. PNG, and WebP, whose simple form has no room for chunks and becomes the extended one.
 */
const NOTE = 38, digest = b => createHash('sha256').update(b.subarray(12)).digest('hex').slice(0, 16); // the first 12 bytes of a WebP hold its length
export function stamp(image, place = '-') {
  const kind = kindOf(image), note = b => Buffer.from(`shot\0${createHash('sha256').update(place).digest('hex').slice(0, 16)} ${digest(b)}`, 'latin1');
  if (kind === 'png') { const body = image.subarray(0, -12); return Buffer.concat([body, chunk('tEXt', note(body)), image.subarray(-12)]); }
  if (kind !== 'webp') return image;
  let body = image; const first = image.toString('latin1', 12, 16);
  if (first === 'VP8 ') { const head = Buffer.alloc(18); head.write('VP8X', 'latin1'); head[4] = 10; head.writeUIntLE((image.readUInt16LE(26) & 0x3fff) - 1, 12, 3); head.writeUIntLE((image.readUInt16LE(28) & 0x3fff) - 1, 15, 3); body = Buffer.concat([image.subarray(0, 12), head, image.subarray(12)]); }
  else if (first !== 'VP8X') return image;
  const tail = Buffer.alloc(8 + NOTE); tail.write('SHOT', 'latin1'); tail.writeUInt32LE(NOTE, 4); note(body).copy(tail, 8);
  const out = Buffer.concat([body, tail]); out.writeUInt32LE(out.length - 8, 4); return out;
}
/** Did shot make this file for this place, and nobody has changed it since? */
export function stamped(image, place = '-') {
  const kind = kindOf(image), end = image.length - (kind === 'png' ? 16 : 0), at = end - NOTE - 8; if (!kind || at < 20) return false;
  const text = image.toString('latin1', at + 8, at + 8 + NOTE); return text === `shot\0${createHash('sha256').update(place).digest('hex').slice(0, 16)} ${digest(image.subarray(0, at))}`;
}
const kindOf = b => b.length > 60 && (b.readUInt32BE(0) === 0x89504e47 ? 'png' : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null);
const chunk = (type, body) => { const out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length, 0); out.write(type, 4, 'latin1'); body.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, body.length + 8)), body.length + 8); return out; };

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? n >>> 1 ^ 0xedb88320 : n >>> 1; return n; });
const crc = b => { let c = ~0; for (const v of b) c = CRC[(c ^ v) & 255] ^ c >>> 8; return ~c >>> 0; };
/** The part of a picture inside a box, in pixels, rounded outwards and kept inside the picture. */
export function crop(png, x, y, w, h) {
  const im = decode(png); if (!im) return png;
  const { width: W, height: H, channels: c, data } = im, l = Math.min(W - 1, Math.max(0, Math.floor(x + .01))), t = Math.min(H - 1, Math.max(0, Math.floor(y + .01)));
  const r = Math.max(l + 1, Math.min(W, Math.ceil(x + w - .01))), b = Math.max(t + 1, Math.min(H, Math.ceil(y + h - .01)));
  return encode({ width: r - l, height: b - t, channels: c, data: data.subarray((t * W + l) * c) }, W * c);
}
/** Pictures of the same width as one, each below the one before. Null if they do not fit together. */
export function stack(pngs) {
  const all = pngs.map(decode); if (all.some(p => !p || p.width !== all[0].width || p.channels !== all[0].channels)) return null;
  return encode({ ...all[0], height: all.reduce((h, p) => h + p.height, 0), data: Buffer.concat(all.map(p => p.data)) });
}
/** Pixels as a PNG, each row as its difference from the one above. `step`: the bytes from one row to the next. */
function encode({ width, height, channels: c, data }, step = width * c) {
  const stride = width * c, raw = Buffer.alloc((stride + 1) * height);
  for (let i = 0, from = 0, o = 0; i < height; i++, from += step, o += stride + 1) {
    if (!i) data.copy(raw, 1, 0, stride); else { raw[o] = 2; for (let k = 0; k < stride; k++) raw[o + 1 + k] = data[from + k] - data[from - step + k]; }
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = c === 3 ? 2 : 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 3 })), chunk('IEND', Buffer.alloc(0))]);
}

/** The colour as #rrggbb if the whole picture has only one, else null. One colour packs so well that most pictures need no decoding. */
export function flatColour(png) {
  const { width, height } = sizeOf(png);
  if (png.length > 2000 + width * height / 50) return null;
  const im = decode(png); if (!im) return null;
  const { data, channels: c } = im;
  // Every pixel equals the one before it exactly when the data equals itself moved by one pixel.
  if (data.compare(data, 0, data.length - c, c, data.length) !== 0) return null;
  return '#' + data.toString('hex', 0, 3);
}

/**
 * Where two pictures differ, as boxes in pixels, largest first. Differences closer than about 24 CSS px belong together.
 * Exact: any change of any channel counts. A change of size adds the part that only one of them has.
 */
export function diff(pngA, pngB, scale = 1) {
  const a = decode(pngA), b = decode(pngB);
  if (!a || !b || a.channels !== b.channels) return [[0, 0, sizeOf(pngB).width, sizeOf(pngB).height]];
  const cell = Math.max(4, Math.round(8 * scale)), gap = 24 * scale, c = a.channels, W = Math.min(a.width, b.width), H = Math.min(a.height, b.height), cols = Math.ceil(W / cell);
  let boxes = [];
  for (let y0 = 0; y0 < H; y0 += cell) {
    const hit = new Map(); // touched cells of this band, with their exact extent
    for (let y = y0; y < Math.min(H, y0 + cell); y++) {
      const oa = y * a.width * c, ob = y * b.width * c;
      if (a.data.compare(b.data, ob, ob + W * c, oa, oa + W * c) === 0) continue;
      for (let x = 0; x < W; x++) {
        const i = oa + x * c, j = ob + x * c;
        if (a.data[i] === b.data[j] && a.data[i + 1] === b.data[j + 1] && a.data[i + 2] === b.data[j + 2]) continue;
        const k = Math.floor(x / cell), h = hit.get(k);
        if (h) { if (x < h[0]) h[0] = x; if (x >= h[2]) h[2] = x + 1; h[3] = y + 1; } else hit.set(k, [x, y, x + 1, y + 1]);
      }
    }
    let run = null;
    for (let k = 0; k < cols; k++) {
      const h = hit.get(k); if (!h) continue;
      if (run && h[0] - run[2] <= gap) { run[2] = h[2]; run[1] = Math.min(run[1], h[1]); run[3] = Math.max(run[3], h[3]); } else boxes.push(run = h);
    }
    if (boxes.length > 400) boxes = merge(boxes, gap);
  }
  if (b.height > H) boxes.push([0, H, b.width, b.height]); else if (a.height > H) boxes.push([0, H - 1, b.width, H]);
  if (b.width > W) boxes.push([W, 0, b.width, b.height]);
  return merge(boxes, gap).map(([l, t, r, m]) => [l, t, r - l, m - t]).sort((p, q) => q[2] * q[3] - p[2] * p[3]);
}

function merge(boxes, gap) {
  const out = boxes.map(b => [...b]);
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      const p = out[i], q = out[j];
      if (p[0] - gap <= q[2] && q[0] - gap <= p[2] && p[1] - gap <= q[3] && q[1] - gap <= p[3]) { out[i] = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])]; out.splice(j--, 1); again = true; }
    }
  }
  return out;
}
