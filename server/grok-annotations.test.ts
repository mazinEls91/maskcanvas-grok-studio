import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import sharp from 'sharp';
import { createApp } from './app.js';
import { createStore } from './store.js';

const roots: string[] = [];
after(async () => { await Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))); });

export async function startTestApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grokstudio-'));
  roots.push(root);
  const app = createApp({ store: createStore({ dataDir: root }), token: 'tok' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { 'content-type': 'application/json', 'x-maskcanvas-token': 'tok' };
  const png = await sharp({ create: { width: 320, height: 200, channels: 3, background: { r: 120, g: 140, b: 160 } } }).png().toBuffer();
  const project = await (await fetch(`${base}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ name: 'Test', imageDataUrl: `data:image/png;base64,${png.toString('base64')}` }) })).json() as { id: string; revision: number };
  return { base, headers, project, close: () => server.close(), root };
}

it('exports numbered regions with original-pixel boxes and intents, and renders an annotated PNG', async () => {
  const { base, headers, project, close } = await startTestApp();
  try {
    const regions = [
      { id: 'face', name: 'Face', kind: 'edit', intent: 'Swap in the reference face', feather: 0, shapes: [{ type: 'rect', x: 20, y: 20, width: 80, height: 60 }] },
      { id: 'bg', name: 'Background', kind: 'keep', intent: '', feather: 0, shapes: [{ type: 'rect', x: 200, y: 100, width: 100, height: 80 }] },
      { id: 'hair', name: 'Hair', kind: 'edit', intent: 'Make it curly', feather: 0, shapes: [{ type: 'polygon', points: [{ x: 150, y: 10 }, { x: 190, y: 10 }, { x: 170, y: 60 }] }] },
    ];
    const saved = await fetch(`${base}/api/projects/${project.id}/regions`, { method: 'PUT', headers, body: JSON.stringify({ revision: project.revision, regions }) });
    assert.equal(saved.status, 200);
    const ctx = await fetch(`${base}/api/projects/${project.id}/grok-context`, { method: 'PUT', headers, body: JSON.stringify({ globalInstructions: 'Cartoon style', useCase: 'face-swap' }) });
    assert.equal(ctx.status, 200);
    const doc = await (await fetch(`${base}/api/projects/${project.id}/annotations`)).json() as { numberedRegions: Array<{ tag: string; regionId: string; bbox: unknown; intent: string }>; instructions: { global: string } };
    assert.deepEqual(doc.numberedRegions.map(r => r.tag), ['#1', 'K1', '#2']);
    assert.deepEqual(doc.numberedRegions[0].bbox, { x: 20, y: 20, width: 80, height: 60 });
    assert.equal(doc.numberedRegions[2].intent, 'Make it curly');
    assert.equal(doc.instructions.global, 'Cartoon style');
    // The exported JSON still imports cleanly (extra fields are informational).
    const reimport = await fetch(`${base}/api/projects/${project.id}/annotations`, { method: 'POST', headers, body: JSON.stringify({ document: doc }) });
    assert.equal(reimport.status, 200);

    const annotated = await fetch(`${base}/api/projects/${project.id}/annotated.png`);
    assert.equal(annotated.status, 200);
    const buf = Buffer.from(await annotated.arrayBuffer());
    const meta = await sharp(buf).metadata();
    assert.equal(meta.width, 320); assert.equal(meta.height, 200);
    const { data } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => Array.from(data.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3));
    assert.notDeepEqual(px(25, 70), [120, 140, 160], 'inside #1 is tinted');
    assert.deepEqual(px(5, 190), [120, 140, 160], 'outside regions untouched');
  } finally { close(); }
});
