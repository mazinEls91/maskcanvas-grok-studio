import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StoreError, type Store } from './store.js';

/** Per-project Grok Studio sidecar: global instructions, use-case preset and reference photos. Lives next to project.json. */
export interface GrokContext {
  schemaVersion: 1;
  globalInstructions: string;
  useCase: string | null;
  speechLanguage: string;
  updatedAt: string;
  references: ReferencePhoto[];
}
export interface ReferencePhoto {
  id: string;
  name: string;
  role: 'face' | 'style' | 'other';
  asset: string;
  width: number;
  height: number;
  createdAt: string;
}

export const contextUpdateSchema = z.object({
  globalInstructions: z.string().max(20000).optional(),
  useCase: z.string().max(64).nullable().optional(),
  speechLanguage: z.string().max(16).optional(),
}).strict();

export const referenceUploadSchema = z.object({
  name: z.string().min(1).max(160),
  role: z.enum(['face', 'style', 'other']).default('face'),
  imageDataUrl: z.string().min(1),
}).strict();
const MAX_REFERENCES = 6;
const MAX_REFERENCE_BYTES = 30 * 1024 * 1024;
const REF_ID = /^ref-[0-9a-f-]{36}$/;

const empty = (): GrokContext => ({ schemaVersion: 1, globalInstructions: '', useCase: null, speechLanguage: 'en-US', updatedAt: new Date(0).toISOString(), references: [] });

export class GrokContextStore {
  constructor(private readonly store: Store) {}

  dir(projectId: string) { return path.join(this.store.dataDir, projectId, 'grok'); }
  private file(projectId: string) { return path.join(this.dir(projectId), 'context.json'); }

  async get(projectId: string): Promise<GrokContext> {
    await this.store.getProject(projectId); // 404 for unknown projects
    try { return { ...empty(), ...JSON.parse(await readFile(this.file(projectId), 'utf8')) }; }
    catch { return empty(); }
  }

  async save(projectId: string, context: GrokContext): Promise<GrokContext> {
    await mkdir(this.dir(projectId), { recursive: true });
    const next = { ...context, updatedAt: new Date().toISOString() };
    const tmp = `${this.file(projectId)}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2));
    await rename(tmp, this.file(projectId));
    return next;
  }

  async update(projectId: string, body: unknown): Promise<GrokContext> {
    const parsed = contextUpdateSchema.safeParse(body);
    if (!parsed.success) throw new StoreError('INVALID_REQUEST', 'Invalid Grok context update', 400);
    const current = await this.get(projectId);
    return this.save(projectId, { ...current, ...Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) });
  }

  private refFile(projectId: string, refId: string) {
    if (!REF_ID.test(refId)) throw new StoreError('INVALID_REFERENCE_ID', 'Invalid reference photo id', 400);
    return path.join(this.dir(projectId), 'references', `${refId}.png`);
  }

  /** Store a reference photo (e.g. the real face for a face swap). Normalised to an upright PNG, max 4096 px. */
  async addReference(projectId: string, body: unknown): Promise<GrokContext> {
    const parsed = referenceUploadSchema.safeParse(body);
    if (!parsed.success) throw new StoreError('INVALID_REQUEST', 'Reference upload needs a name, role and PNG/JPEG data URL', 400);
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(parsed.data.imageDataUrl);
    if (!match) throw new StoreError('INVALID_IMAGE', 'Reference photo must be a PNG, JPEG or WebP data URL', 400);
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > MAX_REFERENCE_BYTES) throw new StoreError('INVALID_IMAGE', 'Reference photo must be between 1 byte and 30 MB', 400);
    const current = await this.get(projectId);
    if (current.references.length >= MAX_REFERENCES) throw new StoreError('TOO_MANY_REFERENCES', `Up to ${MAX_REFERENCES} reference photos per project`, 409);
    let png: { data: Buffer; info: { width: number; height: number } };
    try {
      png = await sharp(bytes, { limitInputPixels: 80_000_000 }).rotate().resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
    } catch { throw new StoreError('INVALID_IMAGE', 'Could not decode the reference photo', 400); }
    const id = `ref-${randomUUID()}`;
    const file = this.refFile(projectId, id);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, png.data);
    const reference: ReferencePhoto = { id, name: parsed.data.name, role: parsed.data.role, asset: `references/${id}.png`, width: png.info.width, height: png.info.height, createdAt: new Date().toISOString() };
    return this.save(projectId, { ...current, references: [...current.references, reference] });
  }

  async readReference(projectId: string, refId: string): Promise<Buffer> {
    const current = await this.get(projectId);
    if (!current.references.some(r => r.id === refId)) throw new StoreError('REFERENCE_NOT_FOUND', 'Reference photo not found', 404);
    return readFile(this.refFile(projectId, refId));
  }

  async deleteReference(projectId: string, refId: string): Promise<GrokContext> {
    const current = await this.get(projectId);
    if (!current.references.some(r => r.id === refId)) throw new StoreError('REFERENCE_NOT_FOUND', 'Reference photo not found', 404);
    await rm(this.refFile(projectId, refId), { force: true });
    return this.save(projectId, { ...current, references: current.references.filter(r => r.id !== refId) });
  }
}
