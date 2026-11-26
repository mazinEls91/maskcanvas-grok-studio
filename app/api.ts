import type { AnnotationDocument, Capabilities, EditProposal, Job, Project, ProjectSummary, ProposalInput, ProposalSuggestion, Region } from '../packages/shared/types';

type Session = { token: string };
type ApiErrorBody = { error?: { code?: string; message?: string } };
export type PendingJobSubmission = {
  projectId: string;
  revision: number;
  regionId: string;
  idempotencyKey: string;
};
export type PlanJob = Job & {
  proposalId?: string;
  confirmationId?: string;
  regionIds?: string[];
  stepIndex?: number;
  stepCount?: number;
};
export interface ProposalDocument {
  format: 'maskcanvas.proposal';
  schemaVersion: 1;
  projectId: string;
  image: AnnotationDocument['image'];
  proposal: EditProposal;
}
export interface RebindResult {
  proposal: EditProposal;
  source: { projectId: string; baseVersionId: string; revision: number };
  target: { projectId: string; baseVersionId: string; revision: number };
  imageMatched: true;
}
export type GrantPurpose = 'analysis' | 'generation';
export type GrantBackend = 'agent' | 'qwen' | 'gpt';
export interface ProjectGrantInput {
  baseVersionId: string;
  purpose: GrantPurpose;
  backend: GrantBackend;
  destination: string;
  expiresAt?: string;
  maxJobs?: number;
}
export interface ProjectGrant extends ProjectGrantInput {
  id: string;
  projectId: string;
  createdAt: string;
  consumedJobs: number;
  revokedAt?: string;
}
export interface ProjectPermissions {
  grants: ProjectGrant[];
  processing: Partial<Record<'qwen' | 'gpt', { destination: string; modelId: string }>>;
  remoteGenerationEnabled: boolean;
}
export type PendingPlanJobSubmission = {
  projectId: string;
  proposalId: string;
  confirmationId: string;
  idempotencyKey: string;
  jobId?: string;
  grantId?: string;
};
const pendingJobsKey = 'maskcanvas.pendingJobs.v1';
const pendingPlanJobsKey = 'maskcanvas.pendingPlanJobs.v1';


/** The forked MaskCanvas core still produces some server messages in Chinese; show a clean English line instead. */
const CJK = /[\u3400-\u9fff\uff00-\uffef]/;
const CODE_MESSAGES: Record<string, string> = {
  INVALID_SESSION: 'Your session expired. Reload the page and try again.',
  LOCAL_ONLY: 'This server only accepts requests from this computer or an allowed network address.',
  INVALID_ORIGIN: 'Request blocked: the page origin is not allowed by the server.',
  REQUEST_TOO_LARGE: 'The request is too large.',
  INVALID_JSON: 'The request JSON is invalid.',
  INVALID_REQUEST: 'The request data is invalid.',
  INTERNAL_ERROR: 'The server hit an error while processing this request.',
  NOT_FOUND: 'Not found.',
  REVISION_CONFLICT: 'The project changed on the server (revision conflict). Reload and try again.',
  PROJECT_NOT_FOUND: 'Project not found.',
  INVALID_IMAGE: 'The image could not be read. Use a JPEG or PNG under 50 MB.',
};
export function englishServerMessage(message: string, code: string, status = 0): string {
  if (!CJK.test(message)) return message;
  const known = CODE_MESSAGES[code];
  if (known) return known;
  const words = code.replace(/[_-]+/g, ' ').toLowerCase().trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}${status ? ` (HTTP ${status})` : ''}.` : `Request failed${status ? ` (HTTP ${status})` : ''}.`;
}

export interface ReferencePhoto { id: string; name: string; role: 'face' | 'style' | 'other'; asset: string; width: number; height: number; createdAt: string }
export interface GrokContext { schemaVersion: 1; globalInstructions: string; useCase: string | null; speechLanguage: string; updatedAt: string; references: ReferencePhoto[] }

export interface GrokStatus { available: boolean; live: boolean; client: string; reason: string }
export interface GrokSubmission {
  id: string; projectId: string; createdAt: string; client: { name: string; live: boolean; model: string };
  baseVersionId: string; revision: number; candidateVersionId: string | null; targetRegions: string[]; skipped: string[];
  prompt: string; response: string; files: string[]; zip: string;
}

export class ApiError extends Error {
  code: string;
  status: number;

  constructor(message: string, code = 'request_failed', status = 0) {
    super(englishServerMessage(message, code, status));
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

function readPendingJobs(): PendingJobSubmission[] {
  const raw = sessionStorage.getItem(pendingJobsKey);
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new ApiError('The pending local task record is unreadable; new submissions blocked to avoid duplicate generation.', 'PENDING_JOB_RECORD_INVALID'); }
  if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item.projectId !== 'string' || !Number.isInteger(item.revision) || typeof item.regionId !== 'string' || typeof item.idempotencyKey !== 'string')) {
    throw new ApiError('The pending local task record is malformed; new submissions blocked to avoid duplicate generation.', 'PENDING_JOB_RECORD_INVALID');
  }
  return parsed as PendingJobSubmission[];
}

export function getPendingJobSubmissions(projectId?: string): PendingJobSubmission[] {
  const pending = readPendingJobs();
  return projectId ? pending.filter(item => item.projectId === projectId) : pending;
}

function writePendingJob(submission: PendingJobSubmission): void {
  const current = readPendingJobs();
  const next = [...current.filter(item => !(item.projectId === submission.projectId && item.revision === submission.revision && item.regionId === submission.regionId)), submission];
  try { sessionStorage.setItem(pendingJobsKey, JSON.stringify(next)); }
  catch { throw new ApiError('Couldn’t save the pending task record; submission blocked to avoid duplicate generation.', 'PENDING_JOB_STORAGE_UNAVAILABLE'); }
}

function clearPendingJob(submission: PendingJobSubmission): void {
  const current = readPendingJobs();
  const next = current.filter(item => !(item.projectId === submission.projectId && item.revision === submission.revision && item.regionId === submission.regionId && item.idempotencyKey === submission.idempotencyKey));
  if (next.length === current.length) return;
  try { sessionStorage.setItem(pendingJobsKey, JSON.stringify(next)); }
  catch { throw new ApiError('Couldn’t clear the local pending record; the server may already have confirmed or rejected it. Checking again still reuses the original idempotency key.', 'PENDING_JOB_STORAGE_UNAVAILABLE'); }
}

function readPendingPlanJobs(): PendingPlanJobSubmission[] {
  let raw: string | null;
  try { raw = localStorage.getItem(pendingPlanJobsKey); }
  catch { throw new ApiError('Couldn’t read the local plan task record; submission blocked to avoid duplicate runs.', 'PENDING_PLAN_JOB_STORAGE_UNAVAILABLE'); }
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new ApiError('Couldn’t parse the local plan task record; submission blocked to avoid duplicate runs.', 'PENDING_PLAN_JOB_RECORD_INVALID'); }
  if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item.projectId !== 'string' || typeof item.proposalId !== 'string' || typeof item.confirmationId !== 'string' || typeof item.idempotencyKey !== 'string' || item.jobId !== undefined && typeof item.jobId !== 'string' || item.grantId !== undefined && typeof item.grantId !== 'string')) {
    throw new ApiError('The local plan task record is malformed; submission blocked to avoid duplicate runs.', 'PENDING_PLAN_JOB_RECORD_INVALID');
  }
  return parsed as PendingPlanJobSubmission[];
}

function writePendingPlanJob(submission: PendingPlanJobSubmission): void {
  const current = readPendingPlanJobs();
  const next = [...current.filter(item => !(item.projectId === submission.projectId && item.proposalId === submission.proposalId && item.confirmationId === submission.confirmationId)), submission];
  try { localStorage.setItem(pendingPlanJobsKey, JSON.stringify(next)); }
  catch { throw new ApiError('Couldn’t save the plan task idempotency record; new submissions blocked to avoid duplicate runs.', 'PENDING_PLAN_JOB_STORAGE_UNAVAILABLE'); }
}

export function getPendingPlanJobSubmissions(projectId?: string): PendingPlanJobSubmission[] {
  const pending = readPendingPlanJobs();
  return projectId ? pending.filter(item => item.projectId === projectId) : pending;
}

class ApiClient {
  private token = '';

  async openSession(): Promise<void> {
    const response = await fetch('/api/session');
    const body = (await this.readJson(response)) as Session;
    if (!body?.token) throw new ApiError('The local session returned no access token.', 'invalid_session');
    this.token = body.token;
  }

  private async readJson(response: Response): Promise<unknown> {
    let body: unknown;
    try { body = await response.json(); }
    catch {
      if (response.ok) throw new ApiError('The local service returned an unreadable response.', 'INVALID_RESPONSE', response.status);
      throw new ApiError(`Request failed (HTTP ${response.status}), and the error response couldn’t be parsed.`, 'INVALID_ERROR_RESPONSE', response.status);
    }
    if (!response.ok) {
      const errorBody = body as ApiErrorBody;
      throw new ApiError(errorBody.error?.message || `Request failed (HTTP ${response.status})`, errorBody.error?.code, response.status);
    }
    return body;
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) headers.set('x-maskcanvas-token', this.token);
    if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');
    const response = await fetch(path, { ...init, headers });
    return (await this.readJson(response)) as T;
  }

  async getBlob(path: string): Promise<Blob> {
    const response = await fetch(path, { headers: { 'x-maskcanvas-token': this.token } });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
      throw new ApiError(body.error?.message || `Couldn’t read file (HTTP ${response.status})`, body.error?.code, response.status);
    }
    return response.blob();
  }

  getCapabilities() {
    return this.request<Capabilities>('/api/capabilities');
  }

  getProjects() {
    return this.request<ProjectSummary[]>('/api/projects');
  }

  getProject(id: string) {
    return this.request<Project>(`/api/projects/${encodeURIComponent(id)}`);
  }

  getProjectPermissions(projectId: string) {
    return this.request<ProjectPermissions>(`/api/projects/${encodeURIComponent(projectId)}/permissions`);
  }

  createProjectGrant(projectId: string, input: ProjectGrantInput) {
    return this.request<ProjectGrant>(`/api/projects/${encodeURIComponent(projectId)}/permissions`, {
      method: 'POST', body: JSON.stringify(input),
    });
  }

  revokeProjectGrant(projectId: string, grantId: string) {
    return this.request<ProjectGrant>(`/api/projects/${encodeURIComponent(projectId)}/permissions/${encodeURIComponent(grantId)}/revoke`, {
      method: 'POST', body: JSON.stringify({}),
    });
  }

  getAnnotations(id: string) {
    return this.request<AnnotationDocument>(`/api/projects/${encodeURIComponent(id)}/annotations`);
  }

  importAnnotations(document: AnnotationDocument) {
    return this.request<Project>(`/api/projects/${encodeURIComponent(document.projectId)}/annotations`, { method: 'POST', body: JSON.stringify({ document }) });
  }

  createProject(name: string, imageDataUrl: string) {
    return this.request<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ name, imageDataUrl }) });
  }

  saveRegions(id: string, revision: number, regions: Region[]) {
    return this.request<Project>(`/api/projects/${encodeURIComponent(id)}/regions`, {
      method: 'PUT',
      body: JSON.stringify({ revision, regions }),
    });
  }

  getProposals(projectId: string) {
    return this.request<EditProposal[]>(`/api/projects/${encodeURIComponent(projectId)}/proposals`);
  }

  createProposal(projectId: string, input: ProposalInput) {
    return this.request<EditProposal>(`/api/projects/${encodeURIComponent(projectId)}/proposals`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  getProposal(projectId: string, proposalId: string) {
    return this.request<EditProposal>(`/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}`);
  }

  getProposalDocument(projectId: string, proposalId: string) {
    return this.request<ProposalDocument>(`/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/document`);
  }

  importProposalDocument(document: ProposalDocument) {
    return this.request<EditProposal>(`/api/projects/${encodeURIComponent(document.projectId)}/proposal-documents`, {
      method: 'POST', body: JSON.stringify({ document }),
    });
  }

  rebindJson(targetProjectId: string, document: AnnotationDocument | ProposalDocument) {
    return this.request<RebindResult>(`/api/projects/${encodeURIComponent(targetProjectId)}/rebind-json`, {
      method: 'POST', body: JSON.stringify({ document }),
    });
  }

  patchProposal(projectId: string, proposalId: string, body: {
    revision: number;
    title?: string;
    goal?: string;
    backend?: EditProposal['backend'];
    regions?: Region[];
    suggestions?: ProposalSuggestion[];
  }) {
    return this.request<EditProposal>(`/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  confirmProposal(projectId: string, proposalId: string, revision: number, projectRevision: number) {
    return this.request<EditProposal>(`/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ revision, projectRevision }),
    });
  }

  cancelProposal(projectId: string, proposalId: string, revision: number) {
    return this.request<EditProposal>(`/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  }

  createCandidate(id: string, body: { revision: number; baseVersionId: string; regionId: string; imageDataUrl: string; name?: string }) {
    return this.request<Project>(`/api/projects/${encodeURIComponent(id)}/candidates`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  acceptVersion(id: string, revision: number, versionId: string) {
    return this.request<Project>(`/api/projects/${encodeURIComponent(id)}/accept`, {
      method: 'POST',
      body: JSON.stringify({ revision, versionId }),
    });
  }
  rejectVersion(id: string, revision: number, versionId: string) {
    return this.request<Project>(`/api/projects/${encodeURIComponent(id)}/reject`, {
      method: 'POST', body: JSON.stringify({ revision, versionId }),
    });
  }

  getJobs(projectId: string) {
    return this.request<PlanJob[]>(`/api/jobs?projectId=${encodeURIComponent(projectId)}`);
  }

  getJob(id: string) {
    return this.request<PlanJob>(`/api/jobs/${encodeURIComponent(id)}`);
  }

  async createPlanJob(projectId: string, proposalId: string, confirmationId: string, grantId?: string): Promise<PlanJob> {
    const current = readPendingPlanJobs().find(item => item.projectId === projectId && item.proposalId === proposalId && item.confirmationId === confirmationId);
    if (current && current.grantId !== grantId) throw new ApiError('This plan already has a pending submission; retries must use the original grant and can’t switch grantId.', 'PLAN_JOB_GRANT_CONFLICT', 409);
    if (current?.jobId) {
      const job = await this.getJob(current.jobId);
      if (job.proposalId !== proposalId || job.confirmationId !== confirmationId || job.grantId !== current.grantId) throw new ApiError('The local task record doesn’t match the server’s confirmed plan or grant; stopped submitting to avoid duplicate runs.', 'PLAN_JOB_RECORD_MISMATCH', 409);
      return job;
    }
    const submission = current ?? { projectId, proposalId, confirmationId, idempotencyKey: crypto.randomUUID(), ...(grantId ? { grantId } : {}) };
    if (!current) writePendingPlanJob(submission);
    const job = await this.request<PlanJob>(`/api/projects/${encodeURIComponent(projectId)}/plan-jobs`, {
      method: 'POST',
      body: JSON.stringify({ proposalId, confirmationId, idempotencyKey: submission.idempotencyKey, ...(submission.grantId ? { grantId: submission.grantId } : {}) }),
      signal: AbortSignal.timeout(45_000),
    });
    if (job.proposalId !== proposalId || job.confirmationId !== confirmationId || job.grantId !== submission.grantId) throw new ApiError('The task returned by the server doesn’t match the confirmed plan or grant; the original idempotency key is kept, check the task status.', 'PLAN_JOB_RESPONSE_MISMATCH', 502);
    writePendingPlanJob({ ...submission, jobId: job.id });
    return job;
  }

  async createJob(projectId: string, revision: number, regionId: string): Promise<Job> {
    const current = getPendingJobSubmissions().find(item => item.projectId === projectId && item.revision === revision && item.regionId === regionId);
    const submission = current ?? { projectId, revision, regionId, idempotencyKey: crypto.randomUUID() };
    if (!current) writePendingJob(submission);
    try {
      const job = await this.request<Job>(`/api/projects/${encodeURIComponent(projectId)}/jobs`, {
        method: 'POST',
        body: JSON.stringify({ revision, regionId, idempotencyKey: submission.idempotencyKey }),
        signal: AbortSignal.timeout(45_000),
      });
      clearPendingJob(submission);
      return job;
    } catch (error) {
      // A changed session/transport rejection says nothing about the original
      // ambiguous request. Retain that key until the job handler can reconcile it.
      const definitiveJobRejection = error instanceof ApiError && ['INVALID_JOB', 'REVISION_CONFLICT', 'INVALID_EDIT', 'EMPTY_EDIT', 'CROP_TOO_LARGE', 'QWEN_UNAVAILABLE', 'IDEMPOTENCY_CONFLICT'].includes(error.code);
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && (!current || definitiveJobRejection)) clearPendingJob(submission);
      throw error;
    }
  }

  async importPackage(dataBase64: string) {
    return this.request<Project>('/api/import-package', { method: 'POST', body: JSON.stringify({ dataBase64 }) });
  }

  getGrokContext(projectId: string) {
    return this.request<GrokContext>(`/api/projects/${encodeURIComponent(projectId)}/grok-context`);
  }

  updateGrokContext(projectId: string, body: Partial<Pick<GrokContext, 'globalInstructions' | 'useCase' | 'speechLanguage'>>) {
    return this.request<GrokContext>(`/api/projects/${encodeURIComponent(projectId)}/grok-context`, { method: 'PUT', body: JSON.stringify(body) });
  }

  uploadReference(projectId: string, body: { name: string; role: ReferencePhoto['role']; imageDataUrl: string }) {
    return this.request<GrokContext>(`/api/projects/${encodeURIComponent(projectId)}/references`, { method: 'POST', body: JSON.stringify(body) });
  }

  deleteReference(projectId: string, refId: string) {
    return this.request<GrokContext>(`/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}`, { method: 'DELETE' });
  }

  grokStatus() {
    return this.request<GrokStatus>('/api/grok/status');
  }

  submitGrok(projectId: string, revision: number) {
    return this.request<{ submission: GrokSubmission; project: Project }>(`/api/projects/${encodeURIComponent(projectId)}/grok/submit`, { method: 'POST', body: JSON.stringify({ revision }) });
  }

  listGrokSubmissions(projectId: string) {
    return this.request<GrokSubmission[]>(`/api/projects/${encodeURIComponent(projectId)}/grok/submissions`);
  }

  grokFileUrl(projectId: string, submissionId: string, file: string) {
    return `/api/projects/${encodeURIComponent(projectId)}/grok/submissions/${encodeURIComponent(submissionId)}/${file.split('/').map(encodeURIComponent).join('/')}`;
  }

  referenceUrl(projectId: string, refId: string) {
    return `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}`;
  }

  projectFile(id: string, endpoint: 'export' | 'package' | 'annotated.png') {
    return `/api/projects/${encodeURIComponent(id)}/${endpoint}`;
  }

  asset(id: string, asset: string) {
    return `/api/projects/${encodeURIComponent(id)}/assets/${encodeURIComponent(asset)}`;
  }
}

export const api = new ApiClient();

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Couldn’t read the selected file.'));
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Image encoding failed.')));
    reader.readAsDataURL(file);
  });
}

export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const stride = 0x8000;
  for (let i = 0; i < bytes.length; i += stride) {
    binary += String.fromCharCode(...bytes.subarray(i, i + stride));
  }
  return btoa(binary);
}

export async function downloadBlob(path: string, filename: string): Promise<void> {
  const blob = await api.getBlob(path);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
