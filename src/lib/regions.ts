/**
 * Regions, numbering and geometry. Everything is in ORIGINAL photo pixels so masks, prompt boxes and the final
 * composite agree no matter how the canvas is zoomed.
 *
 * Adapted from MaskCanvas `packages/shared/region-numbers.ts` (MIT).
 */

export interface Point { x: number; y: number }

/** Every shape is a closed polygon (brush strokes are stored as their outline). `erase` cuts it out of the region. */
export interface Shape { points: Point[]; erase?: boolean }

export interface Region {
  id: string;
  /** 'edit' areas get numbers 1, 2, 3…; 'keep' areas (K1, K2…) are protected and never take result pixels. */
  kind: 'edit' | 'keep';
  /** What to do in this area ("make the sky a warm sunset"). */
  note: string;
  /** Shapes on the photo being edited. */
  shapes: Shape[];
  /**
   * Two-photo mode: shapes on the "take from" photo. Area N on that photo pairs with area N on the photo being
   * edited, so numbers always match. Only edit areas use this.
   */
  fromShapes?: Shape[];
  /** Whether the result is used inside this area (Result step). Defaults to true. */
  useResult?: boolean;
}

export interface Box { x: number; y: number; width: number; height: number }

export interface NumberedRegion {
  regionId: string;
  number: number;
  /** "1", "2"… for edit areas, "K1", "K2"… for keep areas. */
  tag: string;
  kind: Region['kind'];
  note: string;
  color: string;
  colorName: string;
  bbox: Box | null;
  anchor: Point | null;
  areaPx: number;
}

/** High-contrast colours with plain names, so the prompt can say "area 1 (red outline)". */
export const PALETTE: Array<{ hex: string; name: string }> = [
  { hex: '#ff3b30', name: 'red' },
  { hex: '#007aff', name: 'blue' },
  { hex: '#34c759', name: 'green' },
  { hex: '#ff9500', name: 'orange' },
  { hex: '#af52de', name: 'purple' },
  { hex: '#ff2d92', name: 'pink' },
  { hex: '#00c7be', name: 'teal' },
  { hex: '#ffcc00', name: 'yellow' },
  { hex: '#5856d6', name: 'indigo' },
  { hex: '#a2845e', name: 'brown' },
];
export const KEEP_COLOR = { hex: '#8e8e93', name: 'grey' };

export function regionTags(regions: Region[]): Map<string, { number: number; tag: string; color: string; colorName: string }> {
  const out = new Map<string, { number: number; tag: string; color: string; colorName: string }>();
  let edit = 0, keep = 0;
  for (const region of regions) {
    if (region.kind === 'keep') {
      keep++;
      out.set(region.id, { number: keep, tag: `K${keep}`, color: KEEP_COLOR.hex, colorName: KEEP_COLOR.name });
    } else {
      edit++;
      const c = PALETTE[(edit - 1) % PALETTE.length];
      out.set(region.id, { number: edit, tag: String(edit), color: c.hex, colorName: c.name });
    }
  }
  return out;
}

export function rectShape(a: Point, b: Point, erase = false): Shape {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y), x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  return { points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], erase };
}

/**
 * Rasterise shapes into a 0/1 mask (nonzero winding, like canvas `fill()`), sampled at pixel centres.
 * `scale` maps original pixels to mask pixels. Shapes are applied in order: erase shapes clear what came before.
 */
export function rasterize(shapes: Shape[], width: number, height: number, scale = 1, into?: Uint8Array): Uint8Array {
  const mask = into ?? new Uint8Array(width * height);
  for (const shape of shapes) {
    const pts = shape.points;
    if (pts.length < 3) continue;
    const value = shape.erase ? 0 : 1;
    let minY = Infinity, maxY = -Infinity;
    for (const p of pts) { minY = Math.min(minY, p.y * scale); maxY = Math.max(maxY, p.y * scale); }
    const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(height - 1, Math.ceil(maxY));
    const xs: number[] = [], dirs: number[] = [];
    for (let y = y0; y <= y1; y++) {
      const sy = y + 0.5;
      xs.length = 0; dirs.length = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const ay = pts[j].y * scale, by = pts[i].y * scale;
        if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) {
          const ax = pts[j].x * scale, bx = pts[i].x * scale;
          xs.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
          dirs.push(by > ay ? 1 : -1);
        }
      }
      if (!xs.length) continue;
      const order = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
      let winding = 0;
      for (let k = 0; k < order.length - 1; k++) {
        winding += dirs[order[k]];
        if (!winding) continue;
        const xa = Math.max(0, Math.ceil(xs[order[k]] - 0.5)), xb = Math.min(width - 1, Math.floor(xs[order[k + 1]] - 0.5));
        const row = y * width;
        for (let x = xa; x <= xb; x++) mask[row + x] = value;
      }
    }
  }
  return mask;
}

const geometryCache = new WeakMap<Shape[], { key: string; bbox: Box | null; anchor: Point | null; areaPx: number }>();
const NO_SHAPES: Shape[] = [];

/** Bounding box, badge anchor (deepest interior point, so badges sit inside L-shapes and rings) and area. */
export function shapesGeometry(shapes: Shape[], width: number, height: number): { bbox: Box | null; anchor: Point | null; areaPx: number } {
  const key = `${width}x${height}`;
  const cached = geometryCache.get(shapes);
  if (cached && cached.key === key) return cached;
  const result = computeGeometry(shapes, width, height);
  geometryCache.set(shapes, { key, ...result });
  return result;
}

function computeGeometry(shapes: Shape[], width: number, height: number) {
  const empty = { bbox: null, anchor: null, areaPx: 0 };
  if (!shapes.some(s => !s.erase) || !width || !height) return empty;
  const f = Math.min(1, 320 / Math.max(width, height));
  const gw = Math.max(1, Math.round(width * f)), gh = Math.max(1, Math.round(height * f));
  const mask = rasterize(shapes, gw, gh, f);
  const INF = 1e9;
  const d = new Float64Array(gw * gh);
  let count = 0, minX = gw, minY = gh, maxX = -1, maxY = -1;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x;
    if (mask[i]) { d[i] = INF; count++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (!count) return empty;
  // Two-pass chamfer distance transform inside the mask.
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= gw || y >= gh ? 0 : d[y * gw + x]);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x; if (!d[i]) continue;
    d[i] = Math.min(d[i], at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.414, at(x + 1, y - 1) + 1.414);
  }
  for (let y = gh - 1; y >= 0; y--) for (let x = gw - 1; x >= 0; x--) {
    const i = y * gw + x; if (!d[i]) continue;
    d[i] = Math.min(d[i], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.414, at(x - 1, y + 1) + 1.414);
  }
  let best = -1, bx = 0, by = 0;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const v = d[y * gw + x]; if (!v) continue;
    const score = v - 0.001 * Math.hypot(x - cx, y - cy);
    if (score > best) { best = score; bx = x; by = y; }
  }
  const round = (v: number) => Math.round(v * 10) / 10;
  const x0 = Math.max(0, minX / f), y0 = Math.max(0, minY / f), x1 = Math.min(width, (maxX + 1) / f), y1 = Math.min(height, (maxY + 1) / f);
  return {
    bbox: { x: round(x0), y: round(y0), width: round(x1 - x0), height: round(y1 - y0) },
    anchor: { x: round((bx + 0.5) / f), y: round((by + 0.5) / f) },
    areaPx: Math.round(count / (f * f)),
  };
}

/** Shapes of an area on one side. The "from" photo only carries edit areas. */
export function sideShapes(region: Region, side: Side): Shape[] {
  if (side === 'edit') return region.shapes;
  return region.kind === 'edit' ? region.fromShapes ?? NO_SHAPES : NO_SHAPES;
}
export type Side = 'edit' | 'from';

/** Numbers + geometry on one photo. Numbering always comes from the full list, so both photos agree. */
export function numberRegions(regions: Region[], width: number, height: number, side: Side = 'edit'): NumberedRegion[] {
  const tags = regionTags(regions);
  return regions.map(region => {
    const t = tags.get(region.id)!;
    return { regionId: region.id, number: t.number, tag: t.tag, kind: region.kind, note: region.note, color: t.color, colorName: t.colorName, ...shapesGeometry(sideShapes(region, side), width, height) };
  });
}

/** The same areas, but with the "from" shapes in `shapes`, for drawing on the take-from photo. Keep areas are left out. */
export function fromView(regions: Region[]): Region[] {
  return regions.filter(r => r.kind === 'edit').map(r => ({ ...r, shapes: r.fromShapes ?? NO_SHAPES }));
}

/** Swap which photo is edited: edit-area shapes trade places; Keep areas (edit photo only) are dropped. */
export function swapSides(regions: Region[]): { regions: Region[]; droppedKeeps: number } {
  return {
    regions: regions.filter(r => r.kind === 'edit').map(r => ({ ...r, shapes: r.fromShapes ?? [], fromShapes: r.shapes })),
    droppedKeeps: regions.filter(r => r.kind === 'keep' && r.shapes.some(s => !s.erase)).length,
  };
}
