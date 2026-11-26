import sharp from 'sharp';
import type { Project } from '../packages/shared/types.js';
import { numberRegions, type NumberedRegion } from '../packages/shared/region-numbers.js';
import { rasterizeRegion, type Store } from './store.js';

function hexToRgb(hex: string): [number, number, number] {
  const v = hex.replace('#', '');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
const xml = (s: string) => s.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!));

/** SVG with numbered badges + dashed region boxes, sized to the photo. */
export function badgesSvg(items: NumberedRegion[], width: number, height: number): string {
  const r = Math.max(14, Math.round(Math.max(width, height) * 0.017));
  const font = Math.round(r * 1.05);
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`];
  for (const item of items) {
    if (!item.anchor || !item.bbox) continue;
    const { x, y, width: w, height: h } = item.bbox;
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${item.color}" stroke-width="${Math.max(2, r * 0.14)}" stroke-dasharray="${r * 0.6} ${r * 0.4}" opacity="0.85"/>`);
  }
  for (const item of items) {
    if (!item.anchor) continue;
    const { x, y } = item.anchor;
    const name = item.name.trim().slice(0, 28);
    if (name) {
      const tw = name.length * font * 0.56;
      parts.push(`<rect x="${x + r * 0.6}" y="${y - r * 0.75}" width="${tw + r * 1.8}" height="${r * 1.5}" rx="${r * 0.75}" fill="#111315" fill-opacity="0.8"/>`);
      parts.push(`<text x="${x + r * 1.4}" y="${y}" dominant-baseline="central" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="${Math.round(font * 0.8)}" font-weight="600" fill="#fff">${xml(name)}</text>`);
    }
    parts.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${item.color}" stroke="#fff" stroke-width="${Math.max(2, r * 0.16)}"/>`);
    parts.push(`<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="${item.tag.length > 2 ? Math.round(font * 0.82) : font}" font-weight="700" fill="#fff">${xml(item.tag)}</text>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

/**
 * Annotated composite PNG: photo + colour-coded translucent region overlays with outlines + numbered badges,
 * at the photo's original resolution, so a model can see exactly where #1, #2, … are.
 */
export async function renderAnnotated(store: Store, project: Project, options: { versionId?: string } = {}): Promise<{ png: Buffer; regions: NumberedRegion[] }> {
  const version = project.versions.find(item => item.id === (options.versionId ?? project.baseVersionId)) ?? project.versions.find(item => item.id === project.baseVersionId)!;
  const base = await store.readAsset(project.id, version.asset);
  const { width, height } = project;
  const items = numberRegions(project.regions, width, height);
  const overlay = Buffer.alloc(width * height * 4);
  const edge = Math.max(1, Math.round(Math.max(width, height) / 600));
  for (const region of project.regions) {
    const item = items.find(i => i.regionId === region.id)!;
    if (!item.bbox) continue;
    const mask = await rasterizeRegion(region, width, height);
    const [cr, cg, cb] = hexToRgb(item.color);
    const fillAlpha = region.kind === 'keep' ? 0.28 : 0.36;
    const x0 = Math.max(0, Math.floor(item.bbox.x) - 1), y0 = Math.max(0, Math.floor(item.bbox.y) - 1);
    const x1 = Math.min(width - 1, Math.ceil(item.bbox.x + item.bbox.width) + 1), y1 = Math.min(height - 1, Math.ceil(item.bbox.y + item.bbox.height) + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      let border = false;
      for (let d = 1; d <= edge && !border; d++) {
        if (x - d < 0 || x + d >= width || y - d < 0 || y + d >= height || !mask[i - d] || !mask[i + d] || !mask[i - d * width] || !mask[i + d * width]) border = true;
      }
      const hatch = region.kind === 'keep' && ((x + y) % 14 < 3);
      const a = border ? 0.95 : hatch ? 0.5 : fillAlpha;
      // "over" blend onto whatever overlay is already there
      const o = i * 4, prevA = overlay[o + 3] / 255, outA = a + prevA * (1 - a);
      overlay[o] = Math.round((cr * a + overlay[o] * prevA * (1 - a)) / outA);
      overlay[o + 1] = Math.round((cg * a + overlay[o + 1] * prevA * (1 - a)) / outA);
      overlay[o + 2] = Math.round((cb * a + overlay[o + 2] * prevA * (1 - a)) / outA);
      overlay[o + 3] = Math.round(outA * 255);
    }
  }
  const composed = await sharp(base)
    .ensureAlpha()
    .composite([
      { input: overlay, raw: { width, height, channels: 4 } },
      { input: Buffer.from(badgesSvg(items, width, height)) },
    ])
    .png()
    .toBuffer();
  // sharp applies composite last in a pipeline, so drop the alpha channel in a second pass.
  const flat = await sharp(composed).removeAlpha().png().toBuffer();
  return { png: flat, regions: items };
}
