import { getStroke } from 'perfect-freehand';
import type { Point } from '../packages/shared/types';

/** One Apple Pencil / stylus sample in original-pixel coordinates. */
export interface PenSample { x: number; y: number; pressure: number }

export interface PointerLike {
  pointerType?: string;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  altitudeAngle?: number;
}

/** Tilt away from vertical in degrees (0 = upright pencil). Uses altitudeAngle (Safari) or tiltX/tiltY. */
export function tiltDegrees(event: PointerLike): number {
  if (typeof event.altitudeAngle === 'number' && Number.isFinite(event.altitudeAngle) && event.altitudeAngle > 0) {
    return Math.max(0, Math.min(90, 90 - (event.altitudeAngle * 180) / Math.PI));
  }
  const tx = Math.abs(event.tiltX ?? 0), ty = Math.abs(event.tiltY ?? 0);
  return Math.max(0, Math.min(90, Math.max(tx, ty)));
}

/**
 * Effective stroke pressure for a pointer sample. Only real pens report pressure; mouse/touch get a
 * constant 0.5 so strokes keep a steady width. A strongly tilted pencil shades a little wider, like graphite.
 */
export function effectivePressure(event: PointerLike): number {
  if (event.pointerType !== 'pen') return 0.5;
  const raw = typeof event.pressure === 'number' && event.pressure > 0 ? event.pressure : 0.5;
  const tilt = tiltDegrees(event);
  const shading = tilt > 45 ? 1 + Math.min(0.5, (tilt - 45) / 90) : 1;
  return Math.max(0.05, Math.min(1.5, raw * shading));
}

/** Palm rejection: in Pencil-only mode fingers navigate (pan/zoom) and never draw. */
export function pointerRole(pointerType: string | undefined, pencilOnly: boolean, activeTouches = 0): 'draw' | 'gesture' {
  if (pointerType === 'touch' && (pencilOnly || activeTouches >= 2)) return 'gesture';
  return 'draw';
}

/** Ramer–Douglas–Peucker simplification for closed outlines. */
export function simplifyPoints(points: Point[], tolerance: number): Point[] {
  if (points.length < 4) return points.slice();
  const sq = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = points[s], b = points[e];
    const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
    let max = 0, index = -1;
    for (let i = s + 1; i < e; i++) {
      const p = points[i];
      const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
      const ex = a.x + t * dx - p.x, ey = a.y + t * dy - p.y, d = ex * ex + ey * ey;
      if (d > max) { max = d; index = i; }
    }
    if (max > sq && index > 0) { keep[index] = 1; stack.push([s, index], [index, e]); }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * Pressure-sensitive outline (perfect-freehand) for a pencil stroke, as a closed polygon in original pixels.
 * `size` is the brush diameter in original pixels.
 */
export function pencilStrokeOutline(samples: PenSample[], size: number, bounds?: { width: number; height: number }, done = true): Point[] {
  if (!samples.length) return [];
  const input = samples.length === 1 ? [samples[0], { ...samples[0], x: samples[0].x + 0.01 }] : samples;
  const outline = getStroke(input.map(s => [s.x, s.y, s.pressure]), {
    size: Math.max(1, size),
    thinning: 0.65,
    smoothing: 0.5,
    streamline: 0.35,
    simulatePressure: false,
    last: done,
  });
  let points: Point[] = outline.map(([x, y]) => ({ x, y }));
  if (bounds) points = points.map(p => ({ x: Math.max(0, Math.min(bounds.width, p.x)), y: Math.max(0, Math.min(bounds.height, p.y)) }));
  const tolerance = Math.max(0.25, size / 200);
  if (points.length > 600) points = simplifyPoints(points, tolerance);
  if (points.length > 9000) points = simplifyPoints(points, tolerance * 4);
  return points.length >= 3 ? points : [];
}
