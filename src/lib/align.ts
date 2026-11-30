/**
 * Auto-align the AI result onto the original photo.
 *
 * Generators often return a different size, a slightly zoomed frame or a few pixels of drift. Compositing that
 * straight back would leave ghosted seams, so we search for the scale + shift that best matches the parts of the
 * photo that were NOT supposed to change (everything outside the edit areas), coarse to fine.
 *
 * Transform convention, in original pixels:  basePoint = (tx + sx * u, ty + sy * v)  for result pixel (u, v).
 */

export interface Gray { data: Float32Array; width: number; height: number }
export interface Transform { sx: number; sy: number; tx: number; ty: number }
export interface Level { base: Gray; result: Gray; weight?: Float32Array }

/** Luma, normalised to zero mean / unit variance so global colour or brightness shifts don't matter. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Gray {
  const n = width * height, data = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]; data[i] = v; sum += v; }
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) { data[i] -= mean; sq += data[i] * data[i]; }
  const sd = Math.sqrt(sq / n) || 1;
  for (let i = 0; i < n; i++) data[i] /= sd;
  return { data, width, height };
}

function sample(g: Gray, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const w = g.width, d = g.data;
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(g.height - 1, y0 + 1);
  const a = d[y0 * w + x0], b = d[y0 * w + x1], c = d[y1 * w + x0], e = d[y1 * w + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
}

/** Mean absolute difference over weighted base pixels for transform `t` (original units). */
export function alignmentError(level: Level, t: Transform, baseW: number, baseH: number, resW: number, resH: number, step = 1): number {
  const { base, result, weight } = level;
  const fbx = base.width / baseW, fby = base.height / baseH;
  const frx = result.width / resW, fry = result.height / resH;
  let err = 0, wsum = 0, total = 0;
  for (let y = 0; y < base.height; y += step) {
    const oy = (y + 0.5) / fby;
    const v = ((oy - t.ty) / t.sy) * fry - 0.5;
    for (let x = 0; x < base.width; x += step) {
      const i = y * base.width + x;
      const w = weight ? weight[i] : 1;
      if (!w) continue;
      total += w;
      const ox = (x + 0.5) / fbx;
      const u = ((ox - t.tx) / t.sx) * frx - 0.5;
      if (u < 0 || v < 0 || u > result.width - 1 || v > result.height - 1) continue;
      err += w * Math.abs(base.data[i] - sample(result, u, v));
      wsum += w;
    }
  }
  if (!total || wsum < total * 0.6) return Infinity;
  return err / wsum;
}

function centred(baseW: number, baseH: number, resW: number, resH: number, sx: number, sy: number): Transform {
  return { sx, sy, tx: (baseW - resW * sx) / 2, ty: (baseH - resH * sy) / 2 };
}

/** Plain fit with no search: stretch when the aspect ratio is (nearly) the same, otherwise cover and centre. */
export function initialTransform(baseW: number, baseH: number, resW: number, resH: number): Transform {
  const fx = baseW / resW, fy = baseH / resH;
  if (Math.abs(fx / fy - 1) < 0.02) return centred(baseW, baseH, resW, resH, fx, fy);
  const s = Math.max(fx, fy);
  return centred(baseW, baseH, resW, resH, s, s);
}

/**
 * Coarse-to-fine search. `levels` go from smallest to largest. Returns the best transform and its error on the
 * finest level (lower is better; ~0.1–0.3 is a clean match on normalised luma).
 */
export function autoAlign(levels: Level[], baseW: number, baseH: number, resW: number, resH: number): { transform: Transform; error: number } {
  const fx = baseW / resW, fy = baseH / resH;
  const starts = [centred(baseW, baseH, resW, resH, fx, fy), centred(baseW, baseH, resW, resH, fx, fx), centred(baseW, baseH, resW, resH, fy, fy)]
    .filter((t, i, all) => all.findIndex(o => Math.abs(o.sx - t.sx) < 1e-9 && Math.abs(o.sy - t.sy) < 1e-9) === i);

  // Coarse: scale ±8 % in 1 % steps, shift ±6 coarse pixels.
  const coarse = levels[0];
  const px = baseW / coarse.base.width;
  let best = { t: starts[0], e: Infinity };
  for (const s0 of starts) {
    for (let k = -8; k <= 8; k++) {
      const m = 1 + k * 0.01;
      const c = centred(baseW, baseH, resW, resH, s0.sx * m, s0.sy * m);
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
        const t = { ...c, tx: c.tx + dx * px, ty: c.ty + dy * px };
        const e = alignmentError(coarse, t, baseW, baseH, resW, resH);
        if (e < best.e) best = { t, e };
      }
    }
  }

  // Refine on each finer level: scale ±1 % in 0.25 % steps around the centre point, shift ±2.5 px of the previous level.
  let prevPx = px;
  for (let li = 1; li < levels.length; li++) {
    const level = levels[li];
    const lpx = baseW / level.base.width;
    const step = Math.max(1, Math.round(level.base.width / 160));
    const range = Math.ceil((prevPx * 2.5) / lpx);
    const shiftStep = Math.max(1, Math.round(range / 3));
    const start = best.t;
    let local = { t: start, e: alignmentError(level, start, baseW, baseH, resW, resH, step) };
    for (let k = -4; k <= 4; k++) {
      const m = 1 + k * 0.0025;
      // scale about the image centre so translation stays meaningful
      const sx = start.sx * m, sy = start.sy * m;
      const cx = baseW / 2, cy = baseH / 2;
      const tx0 = cx - (cx - start.tx) * m, ty0 = cy - (cy - start.ty) * m;
      for (let dy = -range; dy <= range; dy += shiftStep) for (let dx = -range; dx <= range; dx += shiftStep) {
        const t = { sx, sy, tx: tx0 + dx * lpx, ty: ty0 + dy * lpx };
        const e = alignmentError(level, t, baseW, baseH, resW, resH, step);
        if (e < local.e) local = { t, e };
      }
    }
    // Fine pass at this level: scale ±0.2 % in 0.1 % steps, shift ±shiftStep in 1-px steps.
    const mid = local.t;
    for (let k = -2; k <= 2; k++) {
      const m = 1 + k * 0.001;
      const cx = baseW / 2, cy = baseH / 2;
      const tx0 = cx - (cx - mid.tx) * m, ty0 = cy - (cy - mid.ty) * m;
      for (let dy = -shiftStep; dy <= shiftStep; dy++) for (let dx = -shiftStep; dx <= shiftStep; dx++) {
        if (!k && !dx && !dy) continue;
        const t = { sx: mid.sx * m, sy: mid.sy * m, tx: tx0 + dx * lpx, ty: ty0 + dy * lpx };
        const e = alignmentError(level, t, baseW, baseH, resW, resH, step);
        if (e < local.e) local = { t, e };
      }
    }
    best = local;
    prevPx = lpx;
  }
  return { transform: best.t, error: best.e };
}
