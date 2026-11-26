import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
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
}
