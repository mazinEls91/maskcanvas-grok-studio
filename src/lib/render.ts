/** Browser-side image work: decoding, the marked image for the AI, alignment levels and the final composite. */
import { drawBadges, fillShapes, paintRegionLayer } from './badges';
import { buildBlendMask } from './mask';
import { autoAlign, toGray, type Level, type Transform } from './align';
import { numberRegions, rasterize, type Region } from './regions';
import { dilate } from './mask';

export interface Picture { img: HTMLImageElement; width: number; height: number; blob: Blob }

/** iOS Safari refuses canvases above ~16.7 MP, so very large photos are scaled down on import. */
export const MAX_PIXELS = 16_000_000;
/** Images handed to the AI are capped here: plenty for any current generator and quick to paste. */
export const SEND_MAX_SIDE = 2048;

export async function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { throw new Error('That file is not an image this browser can open.'); }
  return img;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not encode the image.'))), type, quality));
}

/** Decode, honour EXIF orientation (the browser does this when drawing), and cap the size. */
export async function loadPicture(blob: Blob): Promise<{ picture: Picture; downscaled: boolean }> {
  const img = await decodeImage(blob);
  const w = img.naturalWidth, h = img.naturalHeight;
  if (!w || !h) throw new Error('That image is empty.');
  if (w * h <= MAX_PIXELS) return { picture: { img, width: w, height: h, blob }, downscaled: false };
  const f = Math.sqrt(MAX_PIXELS / (w * h));
  const c = document.createElement('canvas');
  c.width = Math.floor(w * f); c.height = Math.floor(h * f);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  const small = await canvasToBlob(c, 'image/jpeg', 0.95);
  return { picture: { img: await decodeImage(small), width: c.width, height: c.height, blob: small }, downscaled: true };
}

function sized(W: number, H: number, maxSide: number) {
  const f = Math.min(1, maxSide / Math.max(W, H));
  return { w: Math.round(W * f), h: Math.round(H * f), f };
}

export function renderClean(photo: Picture, maxSide = SEND_MAX_SIDE): HTMLCanvasElement {
  const { w, h } = sized(photo.width, photo.height, maxSide);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo.img, 0, 0, w, h);
  return c;
}

/** The "map" image: photo + tinted, outlined, numbered areas. */
export function renderMarked(photo: Picture, regions: Region[], maxSide = SEND_MAX_SIDE): HTMLCanvasElement {
  const c = renderClean(photo, maxSide);
  const { w, h, f } = sized(photo.width, photo.height, maxSide);
  const ctx = c.getContext('2d')!;
  const items = numberRegions(regions, photo.width, photo.height);
  const outline = Math.max(2, Math.round(Math.max(w, h) / 380));
  const layer = document.createElement('canvas'); layer.width = w; layer.height = h;
  for (const region of regions) {
    const item = items.find(i => i.regionId === region.id)!;
    if (!item.bbox) continue;
    paintRegionLayer(layer, item.color, region.kind, outline, lc => fillShapes(lc, region.shapes, p => ({ x: p.x * f, y: p.y * f })), 0.22);
    ctx.drawImage(layer, 0, 0);
  }
  drawBadges(ctx, items, p => ({ x: p.x * f, y: p.y * f }), f, { radius: Math.max(14, Math.round(Math.max(w, h) * 0.02)) });
  return c;
}

function grayAt(src: CanvasImageSource, w: number, h: number) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return toGray(ctx.getImageData(0, 0, w, h).data, w, h);
}

/** Find the transform that lines the result up with the parts of the photo that should not have changed. */
export function alignResult(photo: Picture, result: Picture, regions: Region[]): { transform: Transform; error: number } {
  const W = photo.width, H = photo.height;
  const levels: Level[] = [96, 320, 800].filter((lw, i) => i === 0 || lw < Math.max(W, H)).map(side => {
    const b = sized(W, H, side), r = sized(result.width, result.height, side);
    // Ignore edit areas (plus a margin) — they are supposed to differ.
    const edits = regions.filter(x => x.kind === 'edit').flatMap(x => x.shapes);
    const changed = dilate(rasterize(edits, b.w, b.h, b.f), b.w, b.h, Math.max(1, Math.round(b.w * 0.03)));
    let any = 0;
    const weight = new Float32Array(b.w * b.h);
    for (let i = 0; i < weight.length; i++) { weight[i] = changed[i] ? 0 : 1; any += weight[i]; }
    return { base: grayAt(photo.img, b.w, b.h), result: grayAt(result.img, r.w, r.h), weight: any > weight.length * 0.05 ? weight : undefined };
  });
  return autoAlign(levels, W, H, result.width, result.height);
}

/** Draw the result into photo space with transform t. */
export function drawAligned(ctx: CanvasRenderingContext2D, result: Picture, t: Transform) {
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(result.img, t.tx, t.ty, result.width * t.sx, result.height * t.sy);
}

/** Final image at full photo resolution: original everywhere, result only inside the chosen edit areas. */
export function renderComposite(photo: Picture, result: Picture, t: Transform, regions: Region[], feather: number, mode: 'final' | 'raw' = 'final'): HTMLCanvasElement {
  const W = photo.width, H = photo.height;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const ctx = out.getContext('2d')!;
  if (mode === 'raw') {
    ctx.drawImage(photo.img, 0, 0, W, H);
    drawAligned(ctx, result, t);
    return out;
  }
  const scale = Math.min(1, 2048 / Math.max(W, H));
  const { alpha, width: mw, height: mh } = buildBlendMask(regions, W, H, scale, feather);
  const m = document.createElement('canvas'); m.width = mw; m.height = mh;
  const mctx = m.getContext('2d')!;
  const data = mctx.createImageData(mw, mh);
  for (let i = 0; i < alpha.length; i++) data.data[i * 4 + 3] = alpha[i];
  mctx.putImageData(data, 0, 0);
  drawAligned(ctx, result, t);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(m, 0, 0, W, H);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.drawImage(photo.img, 0, 0, W, H);
  ctx.globalCompositeOperation = 'source-over';
  return out;
}
