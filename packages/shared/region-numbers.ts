import type { Point, Region, Shape } from './types';
import { rasterizeRegionMask } from '../../app/mask-morphology';

/** Distinct, colour-blind-friendly badge colours; #1 → index 0. */
export const BADGE_COLORS = ['#e4572e', '#2e86de', '#17a589', '#f39c12', '#8e44ad', '#d81b60', '#00897b', '#6d4c41', '#3949ab', '#7cb342'];
export const KEEP_BADGE_COLOR = '#55708f';

export interface Box { x: number; y: number; width: number; height: number }
export interface NumberedRegion {
  regionId: string;
  /** Sequential number among edit regions (#1, #2, …); keep regions use K1, K2, … */
  number: number;
  tag: string;
  kind: Region['kind'];
  name: string;
  intent: string;
  color: string;
  bbox: Box | null;
  anchor: Point | null;
  areaPx: number;
}

export function badgeColor(kind: Region['kind'], number: number): string {
  return kind === 'keep' ? KEEP_BADGE_COLOR : BADGE_COLORS[(number - 1) % BADGE_COLORS.length];
}

/** Numbers follow the region list order: edit regions #1…#n, keep regions K1…Kn. */
export function regionTags(regions: Region[]): Map<string, { number: number; tag: string; color: string }> {
  const out = new Map<string, { number: number; tag: string; color: string }>();
  let edit = 0, keep = 0;
  for (const region of regions) {
    const number = region.kind === 'edit' ? ++edit : ++keep;
    out.set(region.id, { number, tag: region.kind === 'edit' ? `#${number}` : `K${number}`, color: badgeColor(region.kind, number) });
  }
  return out;
}

function shapeBox(shape: Shape): Box {
  if (shape.type === 'rect') return { x: Math.min(shape.x, shape.x + shape.width), y: Math.min(shape.y, shape.y + shape.height), width: Math.abs(shape.width), height: Math.abs(shape.height) };
  const r = shape.type === 'brush' ? shape.radius : 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of shape.points) { x0 = Math.min(x0, p.x - r); y0 = Math.min(y0, p.y - r); x1 = Math.max(x1, p.x + r); y1 = Math.max(y1, p.y + r); }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function scaleShape(shape: Shape, f: number): Shape {
  if (shape.type === 'rect') return { ...shape, x: shape.x * f, y: shape.y * f, width: shape.width * f, height: shape.height * f };
  if (shape.type === 'brush') return { ...shape, radius: Math.max(0.5, shape.radius * f), points: shape.points.map(p => ({ x: p.x * f, y: p.y * f })) };
  return { ...shape, points: shape.points.map(p => ({ x: p.x * f, y: p.y * f })) };
}

const geometryCache = new WeakMap<Region, { key: string; bbox: Box | null; anchor: Point | null; areaPx: number }>();

/**
 * Bounding box (original pixels, clipped), badge anchor and approximate area for a region.
 * The anchor is the interior point farthest from the region edge (so badges sit inside L-shapes and rings).
 */
export function regionGeometry(region: Region, width: number, height: number): { bbox: Box | null; anchor: Point | null; areaPx: number } {
  const key = `${width}x${height}`;
  const cached = geometryCache.get(region);
  if (cached && cached.key === key) return cached;
  const result = computeGeometry(region, width, height);
  geometryCache.set(region, { key, ...result });
  return result;
}

function computeGeometry(region: Region, width: number, height: number) {
  const empty = { bbox: null, anchor: null, areaPx: 0 };
  if (!region.shapes.length || !width || !height) return empty;
  const f = Math.min(1, 160 / Math.max(width, height));
  const gw = Math.max(1, Math.round(width * f)), gh = Math.max(1, Math.round(height * f));
  const mask = rasterizeRegionMask(region.shapes.map(s => scaleShape(s, f)), gw, gh);
  // Two-pass chamfer distance transform inside the mask.
  const INF = 1e9;
  const d = new Float64Array(gw * gh);
  let count = 0, minX = gw, minY = gh, maxX = -1, maxY = -1;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x;
    if (mask[i]) { d[i] = INF; count++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; } else d[i] = 0;
  }
  if (!count) {
    // Thin strokes can vanish on the coarse grid; fall back to exact shape bounds.
    const boxes = region.shapes.filter(s => !s.subtract).map(shapeBox);
    if (!boxes.length) return empty;
    const x0 = Math.max(0, Math.min(...boxes.map(b => b.x))), y0 = Math.max(0, Math.min(...boxes.map(b => b.y)));
    const x1 = Math.min(width, Math.max(...boxes.map(b => b.x + b.width))), y1 = Math.min(height, Math.max(...boxes.map(b => b.y + b.height)));
    if (x1 <= x0 || y1 <= y0) return empty;
    return { bbox: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, anchor: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, areaPx: Math.round((x1 - x0) * (y1 - y0)) };
  }
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= gw || y >= gh ? 0 : d[y * gw + x]);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x; if (!d[i]) continue;
    d[i] = Math.min(d[i], at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.414, at(x + 1, y - 1) + 1.414);
  }
  let best = -1, bx = 0, by = 0;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  for (let y = gh - 1; y >= 0; y--) for (let x = gw - 1; x >= 0; x--) {
    const i = y * gw + x; if (!d[i]) continue;
    d[i] = Math.min(d[i], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.414, at(x - 1, y + 1) + 1.414);
  }
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const v = d[y * gw + x]; if (!v) continue;
    // Prefer deeper points; tie-break toward the box centre for a calm, predictable badge spot.
    const score = v - 0.001 * Math.hypot(x - cx, y - cy);
    if (score > best) { best = score; bx = x; by = y; }
  }
  // Exact bounds from geometry where possible, clipped to the photo.
  const boxes = region.shapes.filter(s => !s.subtract).map(shapeBox);
  const gx0 = minX / f, gy0 = minY / f, gx1 = (maxX + 1) / f, gy1 = (maxY + 1) / f;
  const ex0 = Math.max(0, Math.min(...boxes.map(b => b.x))), ey0 = Math.max(0, Math.min(...boxes.map(b => b.y)));
  const ex1 = Math.min(width, Math.max(...boxes.map(b => b.x + b.width))), ey1 = Math.min(height, Math.max(...boxes.map(b => b.y + b.height)));
  // Subtract shapes can only shrink the region: intersect exact bounds with the raster bounds (+1 cell slack).
  const slack = 1 / f;
  const x0 = Math.max(ex0, gx0 - slack), y0 = Math.max(ey0, gy0 - slack), x1 = Math.min(ex1, gx1 + slack), y1 = Math.min(ey1, gy1 + slack);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    bbox: { x: round(x0), y: round(y0), width: round(Math.max(0, x1 - x0)), height: round(Math.max(0, y1 - y0)) },
    anchor: { x: round(Math.max(0, Math.min(width, (bx + 0.5) / f))), y: round(Math.max(0, Math.min(height, (by + 0.5) / f))) },
    areaPx: Math.round(count / (f * f)),
  };
}

export function numberRegions(regions: Region[], width: number, height: number): NumberedRegion[] {
  const tags = regionTags(regions);
  return regions.map(region => {
    const t = tags.get(region.id)!;
    const geo = regionGeometry(region, width, height);
    return { regionId: region.id, number: t.number, tag: t.tag, kind: region.kind, name: region.name, intent: region.intent, color: t.color, ...geo };
  });
}
