import type { Point } from '../packages/shared/types';
import type { NumberedRegion } from '../packages/shared/region-numbers';

export interface BadgeStyle { radius: number; font: number; showNames: boolean; activeId?: string | null; outline?: boolean }

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}

/** Draw numbered region badges (#1, #2, … and K1 for keep regions). `toScreen` maps original pixels to canvas space. */
export function drawRegionBadges(ctx: CanvasRenderingContext2D, items: NumberedRegion[], toScreen: (p: Point) => Point, scale: number, style: BadgeStyle) {
  ctx.save();
  for (const item of items) {
    if (!item.anchor || !item.bbox) continue;
    const active = style.activeId === item.regionId;
    if (style.outline !== false) {
      const a = toScreen({ x: item.bbox.x, y: item.bbox.y });
      ctx.setLineDash([6, 4]); ctx.lineWidth = active ? 2 : 1.25;
      ctx.strokeStyle = item.color; ctx.globalAlpha = active ? 0.95 : 0.6;
      ctx.strokeRect(a.x, a.y, item.bbox.width * scale, item.bbox.height * scale);
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    const p = toScreen(item.anchor);
    const r = style.radius * (active ? 1.15 : 1);
    ctx.font = `700 ${Math.round(style.font * (item.tag.length > 2 ? 0.86 : 1))}px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const name = style.showNames ? item.name.trim().slice(0, 22) : '';
    if (name) {
      ctx.font = `600 ${Math.round(style.font * 0.82)}px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
      const tw = ctx.measureText(name).width;
      const h = r * 1.5, x = p.x + r * 0.6, y = p.y - h / 2;
      roundRect(ctx, x, y, tw + r * 1.4 + r * 0.4, h, h / 2);
      ctx.fillStyle = 'rgba(17,19,21,0.78)'; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'left';
      ctx.fillText(name, x + r * 0.4 + r, p.y + 0.5);
      ctx.textAlign = 'center';
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = item.color; ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = r * 0.5; ctx.fill(); ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(1.5, r * 0.16); ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${Math.round(style.font * (item.tag.length > 2 ? 0.86 : 1))}px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
    ctx.fillText(item.tag, p.x, p.y + 0.5);
  }
  ctx.restore();
}
