import test from 'node:test';
import assert from 'node:assert/strict';
import { fromView, numberRegions, rasterize, rectShape, regionTags, swapSides, type Region } from '../src/lib/regions';
import { buildBlendMask, erode } from '../src/lib/mask';
import { autoAlign, initialTransform, toGray, type Level } from '../src/lib/align';
import { aspectLabel, buildBrief, missingNotes, unplaced } from '../src/lib/prompt';

const rect = (x: number, y: number, w: number, h: number, erase = false) => rectShape({ x, y }, { x: x + w, y: y + h }, erase);
const region = (id: string, kind: Region['kind'], shapes: Region['shapes'], note = `note ${id}`): Region => ({ id, kind, note, shapes });

test('edit areas are numbered 1..n in list order, keep areas K1..Kn, each with its own colour', () => {
  const regions = [region('a', 'edit', [rect(10, 10, 40, 40)]), region('k', 'keep', [rect(100, 10, 40, 40)]), region('b', 'edit', [rect(200, 10, 40, 40)])];
  const tags = regionTags(regions);
  assert.deepEqual([...tags.values()].map(t => t.tag), ['1', 'K1', '2']);
  assert.equal(tags.get('a')!.colorName, 'red');
  assert.equal(tags.get('b')!.colorName, 'blue');
  assert.equal(regionTags([regions[2], regions[0]]).get('b')!.tag, '1', 'reordering renumbers');
});

test('rasterize fills polygons at pixel centres and erase shapes cut holes', () => {
  const m = rasterize([rect(2, 2, 4, 3)], 10, 10);
  let count = 0; for (const v of m) count += v;
  assert.equal(count, 12);
  assert.equal(m[2 * 10 + 2], 1); assert.equal(m[1 * 10 + 2], 0); assert.equal(m[2 * 10 + 6], 0);
  const cut = rasterize([rect(0, 0, 10, 10), rect(0, 0, 5, 10, true)], 10, 10);
  assert.equal(cut[0], 0); assert.equal(cut[9], 1);
  // self-overlapping outline (like a brush stroke crossing itself) stays filled with nonzero winding
  const loop = rasterize([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] }], 10, 10);
  assert.equal(loop[55], 1);
});

test('bbox is in original pixels and the badge anchor sits inside an L-shape', () => {
  const l = region('l', 'edit', [{ points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 80 }, { x: 80, y: 80 }, { x: 80, y: 400 }, { x: 0, y: 400 }] }]);
  const [item] = numberRegions([l], 800, 600);
  assert.ok(Math.abs(item.bbox!.width - 400) <= 3 && Math.abs(item.bbox!.height - 400) <= 3, JSON.stringify(item.bbox));
  const a = item.anchor!;
  assert.ok((a.x <= 400 && a.y <= 80) || (a.x <= 80 && a.y <= 400), `anchor ${JSON.stringify(a)}`);
  const [emptyItem] = numberRegions([region('e', 'edit', [])], 100, 100);
  assert.equal(emptyItem.anchor, null);
});

test('blend mask: zero outside the area and inside keep areas, full strength deep inside, soft ramp at the edge', () => {
  const regions = [region('a', 'edit', [rect(20, 20, 60, 60)]), region('k', 'keep', [rect(60, 60, 30, 30)])];
  const { alpha, width } = buildBlendMask(regions, 100, 100, 1, 12);
  const at = (x: number, y: number) => alpha[y * width + x];
  assert.equal(at(10, 10), 0, 'outside');
  assert.equal(at(19, 50), 0, 'just outside the border');
  assert.equal(at(20, 50), 0, 'on the border (inward feather)');
  assert.equal(at(70, 70), 0, 'inside keep');
  assert.equal(at(40, 40), 255, 'deep inside');
  const mid = at(26, 40);
  assert.ok(mid > 0 && mid < 255, `ramp value ${mid}`);
  assert.ok(at(24, 40) < at(28, 40), 'ramp increases inward');
  // area touching the photo border is not feathered against the frame
  const edge = buildBlendMask([region('e', 'edit', [rect(0, 0, 50, 100)])], 100, 100, 1, 12);
  assert.equal(edge.alpha[50 * 100 + 0], 255);
  // useResult=false drops the area entirely
  const off = buildBlendMask([{ ...regions[0], useResult: false }], 100, 100, 1, 12);
  assert.equal(Math.max(...off.alpha), 0);
});

test('erode shrinks by the radius', () => {
  const src = rasterize([rect(10, 10, 20, 20)], 40, 40);
  const e = erode(src, 40, 40, 3);
  assert.equal(e[13 * 40 + 20], 1); assert.equal(e[12 * 40 + 20], 0);
});

// Non-periodic synthetic scene: seeded random rectangles + a gradient.
function scene(seed = 7) {
  let s = seed;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const rects = Array.from({ length: 60 }, () => ({ x: rnd() * 800, y: rnd() * 600, w: 20 + rnd() * 160, h: 20 + rnd() * 120, v: rnd() * 200 - 100 }));
  return (x: number, y: number) => {
    let v = 100 + x * 0.05 + y * 0.03;
    for (const r of rects) if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) v += r.v * 0.5;
    return Math.max(0, Math.min(255, v));
  };
}
function render(f: (x: number, y: number) => number, w: number, h: number, map: (x: number, y: number) => [number, number]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) { const [X, Y] = map(x + ox, y + oy); v += f(X, Y); }
    const i = (y * w + x) * 4; rgba[i] = rgba[i + 1] = rgba[i + 2] = v / 4; rgba[i + 3] = 255;
  }
  return toGray(rgba, w, h);
}

test('auto-align recovers scale and drift of a resized, re-coloured AI result', () => {
  const W = 800, H = 600, f = scene();
  // The "AI" returned 1024×760 (slightly different aspect), zoomed 3 % and drifted, and brighter.
  const resW = 1024, resH = 760;
  const truth = { sx: (W / resW) * 0.97, sy: (W / resW) * 0.97, tx: 18, ty: 9 };
  const bright = (x: number, y: number) => Math.min(255, f(x, y) * 0.85 + 30);
  const levels: Level[] = [96, 320].map(lw => {
    const bw = lw, bh = Math.round((lw * H) / W), rw = lw, rh = Math.round((lw * resH) / resW);
    return {
      base: render(f, bw, bh, (x, y) => [(x * W) / bw, (y * H) / bh]),
      result: render(bright, rw, rh, (u, v) => [truth.tx + truth.sx * (u * resW) / rw, truth.ty + truth.sy * (v * resH) / rh]),
    };
  });
  const { transform: t } = autoAlign(levels, W, H, resW, resH);
  // compare where the result's corners land
  for (const [u, v] of [[0, 0], [resW, 0], [0, resH], [resW, resH]]) {
    const ex = truth.tx + truth.sx * u, ey = truth.ty + truth.sy * v;
    const gx = t.tx + t.sx * u, gy = t.ty + t.sy * v;
    assert.ok(Math.hypot(ex - gx, ey - gy) < 4, `corner (${u},${v}) off by ${Math.hypot(ex - gx, ey - gy).toFixed(1)} px`);
  }
  const naive = initialTransform(W, H, resW, resH);
  assert.ok(Math.abs(naive.tx - t.tx) > 5, 'the search actually moved away from the naive fit');
});

test('brief lists numbered changes with colours and locations, keeps, rules, and skips areas without notes', () => {
  const regions = numberRegions([
    region('a', 'edit', [rect(0, 0, 200, 150)], 'make the sky a warm sunset'),
    region('k', 'keep', [rect(600, 400, 200, 200)], 'logo'),
    region('b', 'edit', [rect(300, 300, 100, 100)], ''),
  ], 800, 600);
  const text = buildBrief({ width: 800, height: 600, regions, overall: 'Photoreal.', attach: 'clean+marked' });
  assert.match(text, /Image 2: the same photo with numbered/);
  assert.match(text, /^1\. \(red outline, top left, x 0–25%, y 0–25%\): make the sky a warm sunset$/m);
  assert.match(text, /^K1\. \(grey, bottom right\): logo$/m);
  assert.doesNotMatch(text, /^2\./m);
  assert.match(text, /Change only area 1\./);
  assert.match(text, /aspect ratio as the photo \(4:3\)/);
  assert.deepEqual(missingNotes(regions), ['2']);
  const single = buildBrief({ width: 800, height: 600, regions, overall: '', attach: 'marked-only' });
  assert.match(single, /Remove every outline/);
  assert.equal(aspectLabel(4032, 3024), '4:3');
  assert.equal(aspectLabel(1179, 2556), '0.46:1');
});

test('two photos: area numbers match across both, keep areas live only on the edited photo', () => {
  const regions: Region[] = [
    { id: 'face', kind: 'edit', note: 'her face, drawn in the cartoon style', shapes: [rect(500, 100, 200, 200)], fromShapes: [rect(300, 200, 400, 500)] },
    { id: 'k', kind: 'keep', note: 'hair', shapes: [rect(450, 0, 300, 100)] },
    { id: 'bow', kind: 'edit', note: 'add her hair bow', shapes: [], fromShapes: [rect(700, 50, 100, 80)] },
  ];
  const edit = numberRegions(regions, 1200, 900);
  const from = numberRegions(regions, 1000, 1000, 'from');
  assert.deepEqual(edit.map(r => r.tag), ['1', 'K1', '2']);
  assert.deepEqual(from.map(r => r.tag), ['1', 'K1', '2'], 'same numbers on both photos');
  assert.ok(from[0].bbox && edit[0].bbox, 'area 1 measured on both photos');
  assert.equal(from[1].bbox, null, 'keep areas have no shape on the take-from photo');
  assert.deepEqual(fromView(regions).map(r => r.id), ['face', 'bow']);
  assert.deepEqual(regionTags(fromView(regions)).get('bow')!.tag, '2', 'numbering survives dropping keep areas');
  assert.deepEqual(unplaced(edit, from), ['2'], 'area 2 is only on the take-from photo');

  const text = buildBrief({ width: 1200, height: 900, regions: edit, from: { width: 1000, height: 1000, regions: from }, overall: '', attach: 'clean+marked' });
  assert.match(text, /^Edit Image 2 using parts of Image 1\./m);
  assert.match(text, /Image 3: a map with both photos side by side/);
  assert.match(text, /^1\. \(red\) Take area 1 of Image 1 \(centre\) → put it into area 1 of Image 2 \(top centre, x 42–58%, y 11–33%\): her face, drawn in the cartoon style$/m);
  assert.match(text, /^Do not touch in Image 2:\nK1\./m);
  assert.doesNotMatch(text, /^2\./m, 'area not yet placed on the edited photo is left out');
  assert.match(text, /From Image 1 take only what is inside its numbered areas/);
  assert.match(text, /Return one image: the edited Image 2/);

  const swapped = swapSides(regions);
  assert.equal(swapped.droppedKeeps, 1);
  assert.deepEqual(swapped.regions.map(r => r.id), ['face', 'bow']);
  assert.equal(swapped.regions[0].shapes, regions[0].fromShapes);
  assert.equal(swapped.regions[0].fromShapes, regions[0].shapes);
});
