/**
 * Blend mask for the final composite: which pixels come from the AI result.
 *
 * - Only edit areas with "use result" on take new pixels. Keep areas are cut out and always stay original.
 * - The soft edge is feathered INWARD: alpha is exactly 0 on and outside the area border, so nothing outside what
 *   you marked can change. Wider feather = smoother seam, eaten from the inside of the area.
 * - Photo borders are not feathered against (an area touching the frame edge uses the result right up to it).
 */
import { rasterize, type Region } from './regions';

/** Separable square min filter (erosion) with clamped borders. */
export function erode(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r < 1) return src.slice();
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    // distance to the next zero on the left / right
    let lastZero = -Infinity;
    const left = new Float64Array(w);
    for (let x = 0; x < w; x++) { if (!src[row + x]) lastZero = x; left[x] = x - lastZero; }
    lastZero = Infinity;
    for (let x = w - 1; x >= 0; x--) {
      if (!src[row + x]) lastZero = x;
      tmp[row + x] = left[x] > r && lastZero - x > r ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let lastZero = -Infinity;
    const up = new Float64Array(h);
    for (let y = 0; y < h; y++) { if (!tmp[y * w + x]) lastZero = y; up[y] = y - lastZero; }
    lastZero = Infinity;
    for (let y = h - 1; y >= 0; y--) {
      if (!tmp[y * w + x]) lastZero = y;
      out[y * w + x] = up[y] > r && lastZero - y > r ? 1 : 0;
    }
  }
  return out;
}

/** Square max filter (dilation). */
export function dilate(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < inv.length; i++) inv[i] = src[i] ? 0 : 1;
  const e = erode(inv, w, h, r);
  for (let i = 0; i < e.length; i++) e[i] = e[i] ? 0 : 1;
  return e;
}

/** One box-blur pass (radius k, clamped edges) along rows then columns, in place on a Float32Array. */
function boxBlur(a: Float32Array, w: number, h: number, k: number) {
  if (k < 1) return;
  const line = new Float32Array(Math.max(w, h));
  const pass = (n: number, get: (i: number) => number, set: (i: number, v: number) => void) => {
    for (let i = 0; i < n; i++) line[i] = get(i);
    let sum = 0;
    const at = (i: number) => line[Math.max(0, Math.min(n - 1, i))];
    for (let i = -k; i <= k; i++) sum += at(i);
    const d = 2 * k + 1;
    for (let i = 0; i < n; i++) { set(i, sum / d); sum += at(i + k + 1) - at(i - k); }
  };
  for (let y = 0; y < h; y++) pass(w, i => a[y * w + i], (i, v) => { a[y * w + i] = v; });
  for (let x = 0; x < w; x++) pass(h, i => a[i * w + x], (i, v) => { a[i * w + x] = v; });
}

/**
 * Alpha (0–255) at mask resolution `round(W*scale) × round(H*scale)`.
 * `feather` is the width of the soft ramp in ORIGINAL pixels.
 */
export function buildBlendMask(regions: Region[], W: number, H: number, scale: number, feather: number): { alpha: Uint8ClampedArray; width: number; height: number } {
  const mw = Math.max(1, Math.round(W * scale)), mh = Math.max(1, Math.round(H * scale));
  const edit = new Uint8Array(mw * mh);
  const keep = new Uint8Array(mw * mh);
  for (const r of regions) {
    if (r.kind === 'edit' && r.useResult !== false) {
      const m = rasterize(r.shapes, mw, mh, scale);
      for (let i = 0; i < m.length; i++) if (m[i]) edit[i] = 1;
    } else if (r.kind === 'keep') {
      rasterize(r.shapes, mw, mh, scale, keep);
    }
  }
  const hard = new Uint8Array(mw * mh);
  for (let i = 0; i < hard.length; i++) hard[i] = edit[i] && !keep[i] ? 1 : 0;

  const alpha = new Uint8ClampedArray(mw * mh);
  const ramp = feather * scale;
  if (ramp < 1) {
    for (let i = 0; i < hard.length; i++) alpha[i] = hard[i] ? 255 : 0;
    return { alpha, width: mw, height: mh };
  }
  // Erode past the blur's reach, then blur: the ramp runs from exactly 0 at the border to 1 about a ramp inside.
  // Three box passes of radius k spread at most 3k, so eroding by 3k+1 guarantees zero on the border itself.
  const k = Math.max(1, Math.round(ramp / 6));
  const core = erode(hard, mw, mh, 3 * k + 1);
  const f = new Float32Array(mw * mh);
  for (let i = 0; i < f.length; i++) f[i] = core[i];
  boxBlur(f, mw, mh, k); boxBlur(f, mw, mh, k); boxBlur(f, mw, mh, k);
  for (let i = 0; i < f.length; i++) alpha[i] = hard[i] ? Math.round(Math.min(1, f[i]) * 255) : 0;
  return { alpha, width: mw, height: mh };
}

export function defaultFeather(W: number, H: number): number {
  return Math.max(4, Math.round(Math.max(W, H) * 0.012));
}
