import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'node:test';
import sharp from 'sharp';
import { startTestApp } from './grok-annotations.test.js';

const ORIGINAL = [120, 140, 160];

async function setup() {
  const app = await startTestApp();
  const { base, headers, project } = app;
  const regions = [
    { id: 'face', name: 'Face', kind: 'edit', intent: 'Swap in the reference face', feather: 0, shapes: [{ type: 'rect', x: 20, y: 20, width: 180, height: 100 }] },
    { id: 'eyes', name: 'Eyes', kind: 'keep', intent: '', feather: 0, shapes: [{ type: 'rect', x: 150, y: 40, width: 40, height: 40 }] },
    { id: 'hat', name: 'Hat', kind: 'edit', intent: '', feather: 0, shapes: [{ type: 'rect', x: 240, y: 10, width: 60, height: 40 }] },
  ];
  const saved = await (await fetch(`${base}/api/projects/${project.id}/regions`, { method: 'PUT', headers, body: JSON.stringify({ revision: project.revision, regions }) })).json() as { revision: number };
  return { ...app, revision: saved.revision };
}

it('reports the stub Grok client status', async () => {
  const { base, close } = await startTestApp();
  try {
    const status = await (await fetch(`${base}/api/grok/status`)).json() as { live: boolean; client: string };
    assert.equal(status.live, false); assert.equal(status.client, 'stub');
  } finally { close(); }
});

it('requires the token, a current revision and at least one instructed edit region', async () => {
  const { base, headers, project, revision, close } = await setup();
  try {
    const url = `${base}/api/projects/${project.id}/grok/submit`;
    assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision }) })).status, 403);
    assert.equal((await fetch(url, { method: 'POST', headers, body: JSON.stringify({ revision: revision - 1 }) })).status, 409);
    const none = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ revision, regionIds: ['hat'] }) });
    assert.equal(none.status, 400);
    assert.match(((await none.json()) as { error: { message: string } }).error.message, /instruction/i);
  } finally { close(); }
});

it('packages source, reference, annotated PNG, masks, JSON and prompt; the stub candidate only changes instructed edit pixels', async () => {
  const { base, headers, project, revision, close, root } = await setup();
  try {
    const face = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 230, g: 40, b: 40 } } }).png().toBuffer();
    const ref = await fetch(`${base}/api/projects/${project.id}/references`, { method: 'POST', headers, body: JSON.stringify({ imageDataUrl: `data:image/png;base64,${face.toString('base64')}`, role: 'face', name: 'Me' }) });
    assert.equal(ref.status, 201);
    await fetch(`${base}/api/projects/${project.id}/grok-context`, { method: 'PUT', headers, body: JSON.stringify({ globalInstructions: 'Cartoon style, keep the eyes', useCase: 'face-swap' }) });

    const res = await fetch(`${base}/api/projects/${project.id}/grok/submit`, { method: 'POST', headers, body: JSON.stringify({ revision }) });
    assert.equal(res.status, 201, await res.clone().text());
    const { submission, project: updated } = await res.json() as { submission: { id: string; files: string[]; zip: string; prompt: string; skipped: string[]; targetRegions: string[]; candidateVersionId: string; client: { live: boolean } }; project: { versions: Array<{ id: string; asset: string; status: string; regionIds?: string[] }> } };
    assert.equal(submission.client.live, false);
    assert.deepEqual(submission.targetRegions, ['#1']);
    assert.deepEqual(submission.skipped, ['#2'], 'edit region without an instruction is skipped, not guessed');
    for (const f of ['source.png', 'annotated.png', 'references/reference-1-face.png', 'masks/region-1.png', 'masks/region-K1-keep.png', 'masks/region-2.png', 'annotations.json', 'instructions.json', 'prompt.txt', 'grok-candidate.png']) {
      assert.ok(submission.files.includes(f), `package has ${f}`);
    }
    assert.match(submission.prompt, /#1/); assert.match(submission.prompt, /K1/); assert.match(submission.prompt, /Cartoon style/);
    const doc = JSON.parse(await readFile(path.join(root, project.id, 'grok', 'submissions', submission.id, 'annotations.json'), 'utf8'));
    assert.equal(doc.numberedRegions[0].tag, '#1');

    const zip = await fetch(`${base}/api/projects/${project.id}/grok/submissions/${submission.id}/${submission.zip}`);
    assert.equal(zip.status, 200); assert.equal(zip.headers.get('content-type'), 'application/zip');
    const mask = await fetch(`${base}/api/projects/${project.id}/grok/submissions/${submission.id}/masks/region-1.png`);
    assert.equal(mask.status, 200);
    assert.equal((await fetch(`${base}/api/projects/${project.id}/grok/submissions/${submission.id}/..%2F..%2Fproject.json`)).status, 404);
    const list = await (await fetch(`${base}/api/projects/${project.id}/grok/submissions`)).json() as Array<{ id: string }>;
    assert.equal(list[0].id, submission.id);

    const candidate = updated.versions.find(v => v.id === submission.candidateVersionId)!;
    assert.equal(candidate.status, 'candidate');
    const img = Buffer.from(await (await fetch(`${base}/api/projects/${project.id}/assets/${candidate.asset}`)).arrayBuffer());
    const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => Array.from(data.subarray((y * 320 + x) * info.channels, (y * 320 + x) * info.channels + 3));
    assert.notDeepEqual(px(60, 70), ORIGINAL, 'inside #1 is edited');
    assert.ok(px(60, 70)[0] > 180, 'stub pasted the red reference face');
    assert.deepEqual(px(170, 60), ORIGINAL, 'keep region K1 inside #1 is protected');
    assert.deepEqual(px(270, 30), ORIGINAL, 'uninstructed #2 is untouched');
    assert.deepEqual(px(5, 190), ORIGINAL, 'outside all regions untouched');
  } finally { close(); }
});
