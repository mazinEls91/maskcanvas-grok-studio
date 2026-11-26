import test from 'node:test';
import assert from 'node:assert/strict';
import type { Region } from './types';
import { numberRegions, regionTags } from './region-numbers';

const region = (id: string, kind: 'edit' | 'keep', shapes: Region['shapes'], name = id): Region => ({ id, name, kind, intent: `intent ${id}`, feather: 0, shapes });

test('edit regions are numbered #1..#n in list order, keep regions K1..Kn', () => {
  const regions = [
    region('a', 'edit', [{ type: 'rect', x: 10, y: 10, width: 40, height: 40 }]),
    region('k', 'keep', [{ type: 'rect', x: 100, y: 10, width: 40, height: 40 }]),
    region('b', 'edit', [{ type: 'rect', x: 200, y: 10, width: 40, height: 40 }]),
  ];
  const tags = regionTags(regions);
  assert.deepEqual([...tags.values()].map(t => t.tag), ['#1', 'K1', '#2']);
  assert.notEqual(tags.get('a')!.color, tags.get('b')!.color);
  // Reordering renumbers
  assert.equal(regionTags([regions[2], regions[0]]).get('b')!.tag, '#1');
});

test('bbox is in original pixels, anchor sits inside the region (even for L-shapes)', () => {
  const lShape = region('l', 'edit', [{ type: 'polygon', points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 80 }, { x: 80, y: 80 }, { x: 80, y: 400 }, { x: 0, y: 400 }] }]);
  const [item] = numberRegions([lShape], 800, 600);
  assert.deepEqual(item.bbox, { x: 0, y: 0, width: 400, height: 400 });
  const a = item.anchor!;
  const inside = (a.x <= 400 && a.y <= 80) || (a.x <= 80 && a.y <= 400);
  assert.ok(inside, `anchor ${JSON.stringify(a)} should be inside the L`);
  assert.ok(Math.abs(item.areaPx - (400 * 80 + 80 * 320)) / (400 * 80 + 80 * 320) < 0.15);
});

test('subtract shapes shrink the box; empty regions have no badge', () => {
  const cut = region('c', 'edit', [{ type: 'rect', x: 0, y: 0, width: 200, height: 100 }, { type: 'rect', x: 100, y: 0, width: 100, height: 100, subtract: true }]);
  const [item, emptyItem] = numberRegions([cut, region('e', 'edit', [])], 400, 400);
  assert.ok(item.bbox!.width <= 110, `width ${item.bbox!.width}`);
  assert.equal(emptyItem.anchor, null);
  assert.equal(emptyItem.tag, '#2');
});
