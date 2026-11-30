import test from 'node:test';
import assert from 'node:assert/strict';
import { effectivePressure, pencilStrokeOutline, pointerRole, tiltDegrees } from '../src/lib/pencil';

test('only real pens drive pressure; mouse and touch stay constant', () => {
  assert.equal(effectivePressure({ pointerType: 'mouse', pressure: 0.9 }), 0.5);
  assert.equal(effectivePressure({ pointerType: 'touch', pressure: 1 }), 0.5);
  assert.equal(effectivePressure({ pointerType: 'pen', pressure: 0.2, altitudeAngle: Math.PI / 2 }), 0.2);
  assert.equal(effectivePressure({ pointerType: 'pen', pressure: 0, altitudeAngle: Math.PI / 2 }), 0.5, 'hover/zero pressure falls back');
});

test('tilt comes from altitudeAngle (Safari) or tiltX/tiltY, and strong tilt shades wider', () => {
  assert.equal(Math.round(tiltDegrees({ altitudeAngle: Math.PI / 4 })), 45);
  assert.equal(tiltDegrees({ tiltX: -30, tiltY: 10 }), 30);
  const upright = effectivePressure({ pointerType: 'pen', pressure: 0.6, altitudeAngle: Math.PI / 2 });
  const tilted = effectivePressure({ pointerType: 'pen', pressure: 0.6, altitudeAngle: Math.PI / 12 });
  assert.ok(tilted > upright);
});

test('palm rejection routes fingers to pan/zoom only in Pencil-only mode, and two fingers always gesture', () => {
  assert.equal(pointerRole('pen', true), 'draw');
  assert.equal(pointerRole('mouse', true), 'draw');
  assert.equal(pointerRole('touch', true), 'gesture');
  assert.equal(pointerRole('touch', false), 'draw');
  assert.equal(pointerRole('touch', false, 2), 'gesture');
});

test('pressure changes the perfect-freehand outline width and stays inside the photo', () => {
  const line = (p: number) => Array.from({ length: 40 }, (_, i) => ({ x: 20 + i * 4, y: 50, pressure: p }));
  const height = (pts: { y: number }[]) => Math.max(...pts.map(p => p.y)) - Math.min(...pts.map(p => p.y));
  const light = pencilStrokeOutline(line(0.1), 24, { width: 400, height: 300 });
  const heavy = pencilStrokeOutline(line(1), 24, { width: 400, height: 300 });
  assert.ok(light.length >= 3 && heavy.length >= 3);
  assert.ok(height(heavy) > height(light) * 1.5, `heavy ${height(heavy)} vs light ${height(light)}`);
  const edge = pencilStrokeOutline([{ x: 1, y: 1, pressure: 1 }, { x: 5, y: 2, pressure: 1 }], 40, { width: 100, height: 100 });
  assert.ok(edge.every(p => p.x >= 0 && p.y >= 0));
});
