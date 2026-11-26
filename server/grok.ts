/**
 * Grok edit route: packages the source photo, reference photo(s), numbered annotated composite, region masks and
 * annotation JSON + instructions, sends them to a Grok client, and imports the returned image as a candidate
 * (composited with edit/keep mask protection by the store) for before/after review.
 *
 * The only client today is StubGrokClient. A real xAI client plugs in behind the same GrokClient interface once
 * Mazin supplies an API key (see README "Connecting the real Grok API").
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import * as archiver from 'archiver';
import sharp from 'sharp';
import { z } from 'zod';
import type { AnnotationDocument, Project } from '../packages/shared/types.js';
import { buildGrokPrompt, presetById } from '../packages/shared/grok-prompt.js';
import { numberRegions } from '../packages/shared/region-numbers.js';
import { exportAnnotations } from './annotations.js';
import { renderAnnotated } from './annotated.js';
import { GrokContextStore, type GrokContext } from './grok-store.js';
import { rasterizeRegion, StoreError, type Store } from './store.js';

// ---------- client interface ----------
export interface GrokEditPackage {
  projectId: string;
  width: number;
  height: number;
  prompt: string;
  useCase: string | null;
  globalInstructions: string;
  source: Buffer;                    // PNG, original resolution
  annotated: Buffer;                 // PNG, source + numbered overlays/badges
  references: Array<{ id: string; name: string; role: 'face' | 'style' | 'other'; png: Buffer }>;
  masks: Array<{ tag: string; regionId: string; kind: 'edit' | 'keep'; png: Buffer }>;
  targetRegionIds: string[];
  annotations: AnnotationDocument;
}
export interface GrokEditResult {
  image: Buffer;                     // PNG/JPEG at the source size (the store re-protects keep/outside pixels)
  text: string;
  model: string;
  live: boolean;                     // false for the stub
}
export interface GrokClient {
  readonly name: string;
  readonly live: boolean;
  edit(pkg: GrokEditPackage): Promise<GrokEditResult>;
}

/**
 * Offline stand-in for Grok. Produces a visible, deterministic edit inside each targeted region so the whole
 * package → candidate → review loop runs end to end: face-swap / feature-transfer paste the face reference into
 * the first region (cartoon-toned), other regions get a cartoon-style posterise + colour boost.
 */
export class StubGrokClient implements GrokClient {
  readonly name = 'stub';
  readonly live = false;

  async edit(pkg: GrokEditPackage): Promise<GrokEditResult> {
    const { width, height } = pkg;
    const base = await sharp(pkg.source).ensureAlpha().raw().toBuffer();
    const out = Buffer.from(base);
    const face = pkg.references.find(r => r.role === 'face') ?? pkg.references[0];
    const faceFirst = Boolean(face) && ['face-swap', 'feature-transfer', null].includes(pkg.useCase);
    const notes: string[] = [];
    let index = 0;
    for (const regionId of pkg.targetRegionIds) {
      const region = pkg.annotations.regions.find(r => r.id === regionId);
      const meta = pkg.annotations.numberedRegions?.find(r => r.regionId === regionId);
      if (!region || !meta?.bbox) continue;
      const mask = await rasterizeRegion(region, width, height);
      const x0 = Math.max(0, Math.floor(meta.bbox.x)), y0 = Math.max(0, Math.floor(meta.bbox.y));
      const bw = Math.max(1, Math.min(width - x0, Math.ceil(meta.bbox.width))), bh = Math.max(1, Math.min(height - y0, Math.ceil(meta.bbox.height)));
      if (index === 0 && faceFirst && face) {
        const patch = await sharp(face.png).resize(bw, bh, { fit: 'cover', position: 'attention' }).modulate({ saturation: 1.35 }).ensureAlpha().raw().toBuffer();
        for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
          const i = (y0 + y) * width + (x0 + x);
          if (!mask[i]) continue;
          const o = i * 4, p = (y * bw + x) * 4;
          for (let c = 0; c < 3; c++) out[o + c] = Math.round(Math.round(patch[p + c] / 36) * 36 * 0.9 + base[o + c] * 0.1);
        }
        notes.push(`${meta.tag}: placed the "${face.name}" reference face, re-toned to a flat cartoon palette.`);
      } else {
        for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) {
          const i = y * width + x;
          if (!mask[i]) continue;
          const o = i * 4;
          const r = base[o], g = base[o + 1], b = base[o + 2];
          const mean = (r + g + b) / 3;
          const boost = (v: number) => Math.max(0, Math.min(255, mean + (v - mean) * 1.6));
          out[o] = Math.round(boost(r) / 40) * 40; out[o + 1] = Math.round(boost(g) / 40) * 40; out[o + 2] = Math.round(boost(b) / 40) * 40;
        }
        notes.push(`${meta.tag}: applied a cartoon-style posterise and colour boost (stub for “${(region.intent || 'edit').slice(0, 80)}”).`);
      }
      index++;
    }
    const image = await sharp(out, { raw: { width, height, channels: 4 } }).removeAlpha().png().toBuffer();
    const text = [
      'Stub Grok client — no API call was made. This candidate only proves the package → edit → review loop.',
      ...notes,
      pkg.references.length ? `Received ${pkg.references.length} reference photo(s), ${pkg.masks.length} mask(s) and the numbered annotated image.` : `Received ${pkg.masks.length} mask(s) and the numbered annotated image (no reference photo).`,
    ].join('\n');
    return { image, text, model: 'grok-stub', live: false };
  }
}

export function createGrokClient(): GrokClient {
  // Real client intentionally not wired yet: Mazin will supply the key. Keep this the single switch point.
  return new StubGrokClient();
}

// ---------- packaging ----------
export const grokSubmitSchema = z.object({
  revision: z.number().int().nonnegative(),
  regionIds: z.array(z.string().min(1).max(80)).max(200).optional(),
}).strict();

const SUB_ID = /^grok-\d{8}-\d{6}-[0-9a-f]{6}$/;

function submissionId() {
  const d = new Date(); const p = (n: number) => String(n).padStart(2, '0');
  return `grok-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomUUID().slice(0, 6)}`;
}

function zip(files: Array<{ name: string; data: Buffer }>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = new archiver.ZipArchive({ zlib: { level: 6 } });
    const output = new PassThrough(); const chunks: Buffer[] = [];
    output.on('data', (c: Buffer) => chunks.push(c)); output.on('end', () => resolve(Buffer.concat(chunks)));
    output.on('error', reject); archive.on('error', reject);
    archive.pipe(output);
    for (const f of files) archive.append(f.data, { name: f.name });
    void archive.finalize();
  });
}

export interface GrokSubmission {
  id: string;
  projectId: string;
  createdAt: string;
  client: { name: string; live: boolean; model: string };
  baseVersionId: string;
  revision: number;
  candidateVersionId: string | null;
  targetRegions: string[];
  skipped: string[];
  prompt: string;
  response: string;
  files: string[];
  zip: string;
}

export class GrokService {
  private readonly contexts: GrokContextStore;
  constructor(private readonly store: Store, private readonly client: GrokClient = createGrokClient()) { this.contexts = new GrokContextStore(store); }

  status() {
    return { available: true, live: this.client.live, client: this.client.name, reason: this.client.live ? 'Connected to Grok' : 'Stub Grok client — packages are built and a simulated edit is returned; no API key is used yet.' };
  }

  private dir(projectId: string, id = '') { return path.join(this.contexts.dir(projectId), 'submissions', id); }

  async buildPackage(project: Project, context: GrokContext, regionIds?: string[]) {
    const annotations = await exportAnnotations(this.store, project.id);
    const numbered = numberRegions(project.regions, project.width, project.height);
    const usable = numbered.filter(n => n.kind === 'edit' && n.bbox);
    const requested = regionIds ? usable.filter(n => regionIds.includes(n.regionId)) : usable;
    const target = requested.filter(n => n.intent.trim());
    const skipped = requested.filter(n => !n.intent.trim()).map(n => n.tag);
    if (!target.length) {
      throw new StoreError('GROK_NO_INSTRUCTIONS', usable.length ? `Add an instruction to at least one numbered edit region (${usable.map(n => n.tag).join(', ')}) — type it or tap Speak.` : 'Mark at least one edit region on the photo first (Brush, Lasso, Rectangle or Suggest).', 400);
    }
    const base = project.versions.find(v => v.id === project.baseVersionId)!;
    const source = await this.store.readAsset(project.id, base.asset);
    const { png: annotated } = await renderAnnotated(this.store, project);
    const references = await Promise.all(context.references.map(async r => ({ id: r.id, name: r.name, role: r.role, png: await this.contexts.readReference(project.id, r.id) })));
    const masks = await Promise.all(numbered.filter(n => n.bbox).map(async n => {
      const region = project.regions.find(r => r.id === n.regionId)!;
      const raw = await rasterizeRegion(region, project.width, project.height);
      return { tag: n.tag, regionId: n.regionId, kind: n.kind, png: await sharp(raw, { raw: { width: project.width, height: project.height, channels: 1 } }).png().toBuffer() };
    }));
    const refFiles = references.map((r, i) => ({ file: `references/reference-${i + 1}-${r.role}.png`, role: r.role, name: r.name }));
    const prompt = buildGrokPrompt({
      width: project.width, height: project.height, globalInstructions: context.globalInstructions, useCase: context.useCase,
      references: refFiles, regions: numbered.filter(n => n.kind === 'keep' || target.some(t => t.regionId === n.regionId)),
      files: { source: 'source.png', annotated: 'annotated.png', masksDir: 'masks/' },
    });
    const pkg: GrokEditPackage = {
      projectId: project.id, width: project.width, height: project.height, prompt, useCase: context.useCase, globalInstructions: context.globalInstructions,
      source, annotated, references, masks, targetRegionIds: target.map(t => t.regionId), annotations,
    };
    return { pkg, refFiles, skipped, target };
  }

  async submit(projectId: string, body: unknown): Promise<{ submission: GrokSubmission; project: Project }> {
    const parsed = grokSubmitSchema.safeParse(body);
    if (!parsed.success) throw new StoreError('INVALID_REQUEST', 'Send { revision } from the saved project', 400);
    const project = await this.store.getProject(projectId);
    if (parsed.data.revision !== project.revision) throw new StoreError('REVISION_CONFLICT', 'Save your annotations before sending to Grok (the project changed).', 409);
    const context = await this.contexts.get(projectId);
    const { pkg, refFiles, skipped, target } = await this.buildPackage(project, context, parsed.data.regionIds);

    const id = submissionId();
    const dir = this.dir(projectId, id);
    await mkdir(dir, { recursive: true });
    const files: Array<{ name: string; data: Buffer }> = [
      { name: 'source.png', data: pkg.source },
      { name: 'annotated.png', data: pkg.annotated },
      ...pkg.references.map((r, i) => ({ name: refFiles[i].file, data: r.png })),
      ...pkg.masks.map(m => ({ name: `masks/region-${m.tag.replace('#', '')}${m.kind === 'keep' ? '-keep' : ''}.png`, data: m.png })),
      { name: 'annotations.json', data: Buffer.from(JSON.stringify(pkg.annotations, null, 2)) },
      { name: 'instructions.json', data: Buffer.from(JSON.stringify({ useCase: presetById(pkg.useCase)?.title ?? null, globalInstructions: pkg.globalInstructions, speechLanguage: context.speechLanguage, regions: target.map(t => ({ tag: t.tag, name: t.name, intent: t.intent, bbox: t.bbox })) }, null, 2)) },
      { name: 'prompt.txt', data: Buffer.from(`${pkg.prompt}\n`) },
    ];

    const result = await this.client.edit(pkg);
    const candidatePng = await sharp(result.image).png().toBuffer();
    files.push({ name: 'grok-response.txt', data: Buffer.from(`${result.text}\n`) }, { name: 'grok-candidate.png', data: candidatePng });

    // Import as a candidate: the store composites only the targeted edit regions and restores keep/outside pixels.
    const updated = await this.store.importCandidate(projectId, {
      revision: project.revision, baseVersionId: project.baseVersionId, regionId: pkg.targetRegionIds[0], regionIds: pkg.targetRegionIds,
      imageDataUrl: `data:image/png;base64,${candidatePng.toString('base64')}`, name: `Grok${result.live ? '' : ' (stub)'} · ${target.map(t => t.tag).join(' ')}`,
    });
    const candidate = [...updated.versions].reverse().find(v => v.status === 'candidate' && v.baseVersionId === project.baseVersionId) ?? null;

    const submission: GrokSubmission = {
      id, projectId, createdAt: new Date().toISOString(), client: { name: this.client.name, live: result.live, model: result.model },
      baseVersionId: project.baseVersionId, revision: project.revision, candidateVersionId: candidate?.id ?? null,
      targetRegions: target.map(t => t.tag), skipped, prompt: pkg.prompt, response: result.text,
      files: files.map(f => f.name), zip: `grok-package-${id}.zip`,
    };
    files.push({ name: 'submission.json', data: Buffer.from(JSON.stringify(submission, null, 2)) });
    for (const f of files) { await mkdir(path.dirname(path.join(dir, f.name)), { recursive: true }); await writeFile(path.join(dir, f.name), f.data); }
    await writeFile(path.join(dir, submission.zip), await zip(files));
    return { submission, project: updated };
  }

  async list(projectId: string): Promise<GrokSubmission[]> {
    await this.store.getProject(projectId);
    const ids = (await readdir(this.dir(projectId)).catch(() => [] as string[])).filter(n => SUB_ID.test(n)).sort().reverse().slice(0, 50);
    const out: GrokSubmission[] = [];
    for (const id of ids) { try { out.push(JSON.parse(await readFile(path.join(this.dir(projectId, id), 'submission.json'), 'utf8'))); } catch { /* incomplete */ } }
    return out;
  }

  async readFile(projectId: string, id: string, name: string): Promise<{ data: Buffer; type: string }> {
    await this.store.getProject(projectId);
    if (!SUB_ID.test(id)) throw new StoreError('NOT_FOUND', 'Submission not found', 404);
    const sub = JSON.parse(await readFile(path.join(this.dir(projectId, id), 'submission.json'), 'utf8').catch(() => { throw new StoreError('NOT_FOUND', 'Submission not found', 404); })) as GrokSubmission;
    if (name !== sub.zip && !sub.files.includes(name) && name !== 'submission.json') throw new StoreError('NOT_FOUND', 'File not in this package', 404);
    const data = await readFile(path.join(this.dir(projectId, id), name));
    const ext = path.extname(name).toLowerCase();
    return { data, type: ext === '.png' ? 'image/png' : ext === '.zip' ? 'application/zip' : ext === '.json' ? 'application/json' : 'text/plain; charset=utf-8' };
  }
}
