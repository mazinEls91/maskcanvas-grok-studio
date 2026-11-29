/**
 * Numbered badges drawn on the canvas and on the marked image sent to the AI.
 * Adapted from MaskCanvas `app/region-badges.ts` (MIT).
 */
import type { NumberedRegion, Point } from './regions';

export interface BadgeStyle {
  radius: number;
  activeId?: string | null;
  box?: boolean;
  /** Put the badge on the area's top-left corner instead of its middle, so it doesn't hide what's inside (a face). */
  corner?: { width: number; height: number };
}

const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

export function drawBadges(ctx: CanvasRenderingContext2D, items: NumberedRegion[], toScreen: (p: Point) => Point, scale: number, style: BadgeStyle) {
  ctx.save();
  for (const item of items) {
    if (!item.anchor || !item.bbox) continue;
    const active = style.activeId === item.regionId;
    if (style.box && active) {
      const a = toScreen({ x: item.bbox.x, y: item.bbox.y });
      ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5; ctx.strokeStyle = item.color; ctx.globalAlpha = 0.9;
      ctx.strokeRect(a.x, a.y, item.bbox.width * scale, item.bbox.height * scale);
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    const r = style.radius * (active ? 1.15 : 1);
    let p = toScreen(item.anchor);
    if (style.corner) {
      const c = toScreen({ x: item.bbox.x, y: item.bbox.y });
      p = { x: Math.max(r + 2, Math.min(style.corner.width - r - 2, c.x - r * 0.35)), y: Math.max(r + 2, Math.min(style.corner.height - r - 2, c.y - r * 0.35)) };
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = item.color;
    ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = r * 0.5; ctx.fill(); ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(1.5, r * 0.16); ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(r * (item.tag.length > 1 ? 0.95 : 1.15))}px ${FONT}`;
    ctx.fillText(item.tag, p.x, p.y + r * 0.04);
  }
  ctx.restore();
}

/**
 * Paint one region as a cached layer: translucent tint + crisp outline just outside its edge.
 * `paintShapes` fills the region's shapes (with erase cut-outs) in the layer's coordinate space.
 */
export function paintRegionLayer(layer: HTMLCanvasElement, color: string, kind: 'edit' | 'keep', outlinePx: number, paintShapes: (ctx: CanvasRenderingContext2D) => void, fillAlpha = 0.3) {
  const w = layer.width, h = layer.height;
  const solid = document.createElement('canvas'); solid.width = w; solid.height = h;
  const s = solid.getContext('2d')!;
  s.fillStyle = color;
  paintShapes(s);
  const ctx = layer.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  // dilate in 8 directions, then cut the inside away → outline ring
  const d = Math.max(1, outlinePx);
  for (let a = 0; a < 16; a++) {
    const t = (a / 16) * Math.PI * 2;
    ctx.drawImage(solid, Math.cos(t) * d, Math.sin(t) * d);
  }
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(solid, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  // tint (keep areas get diagonal hatching so "protected" reads at a glance)
  ctx.globalAlpha = fillAlpha;
  ctx.drawImage(solid, 0, 0);
  ctx.globalAlpha = 1;
  if (kind === 'keep') {
    const hatch = document.createElement('canvas'); hatch.width = w; hatch.height = h;
    const hc = hatch.getContext('2d')!;
    hc.strokeStyle = '#fff'; hc.globalAlpha = 0.55; hc.lineWidth = Math.max(1, d * 0.6);
    const gap = Math.max(8, d * 5);
    hc.beginPath();
    for (let x = -h; x < w; x += gap) { hc.moveTo(x, h); hc.lineTo(x + h, 0); }
    hc.stroke();
    hc.globalCompositeOperation = 'destination-in';
    hc.drawImage(solid, 0, 0);
    ctx.drawImage(hatch, 0, 0);
  }
}

/** Fill shapes into ctx, applying erase cut-outs in order. `map` converts original pixels to ctx space. */
export function fillShapes(ctx: CanvasRenderingContext2D, shapes: Array<{ points: Point[]; erase?: boolean }>, map: (p: Point) => Point) {
  for (const shape of shapes) {
    if (shape.points.length < 3) continue;
    ctx.globalCompositeOperation = shape.erase ? 'destination-out' : 'source-over';
    ctx.beginPath();
    const p0 = map(shape.points[0]);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < shape.points.length; i++) { const p = map(shape.points[i]); ctx.lineTo(p.x, p.y); }
    ctx.closePath();
    ctx.fill('nonzero');
  }
  ctx.globalCompositeOperation = 'source-over';
}
