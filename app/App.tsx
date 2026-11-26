import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUUpLeft,
  CaretDown,
  Check,
  CheckCircle,
  Clock,
  CloudArrowDown,
  Cursor,
  DotsThree,
  DownloadSimple,
  Eraser,
  Eye,
  EyeSlash,
  FileCode,
  FolderSimplePlus,
  GearSix,
  Hand,
  ImageSquare,
  Info,
  LockKey,
  PaintBrush,
  Magnet,
  MagicWand,
  Keyboard,
  Plus,
  Rectangle,
  ShieldCheck,
  Sparkle,
  UploadSimple,
  WarningCircle,
  X,
  ArrowsLeftRight,
  ArrowsOut,
  ArrowsIn,
  CircleHalf,
  Path,
  PencilSimpleLine,
} from '@phosphor-icons/react';
import type { AnnotationDocument, Capabilities, EditProposal, Job, Project, ProjectSummary, Region, Shape, Version } from '../packages/shared/types';
import { api, ApiError, downloadBlob, fileToDataUrl, getPendingJobSubmissions, getPendingPlanJobSubmissions, type PendingJobSubmission, type PendingPlanJobSubmission, type PlanJob, type ProjectGrant, type ProjectGrantInput, type ProjectPermissions as ProjectPermissionsSnapshot, type ProposalDocument, type RebindResult } from './api';
import { CanvasEditor, type AnnotationKind, type Tool } from './CanvasEditor';
import { ProposalReview, type ProposalDraftFields } from './ProposalReview';
import { RegionContextControl } from './RegionContextControl';
import { ReviewCompare } from './ReviewCompare';
import { morphRegionShapes, type MorphOp } from './mask-morphology';
import { AnnotateHistory, type AnnotateSnapshot } from './annotate-history';
import type { ReviewCompareMode } from './canvas-diff';
import { numberRegions, regionTags } from '../packages/shared/region-numbers';
import { drawRegionBadges } from './region-badges';
import { GrokPanel } from './GrokPanel';
import { GrokSend } from './GrokSend';
import { MicButton } from './MicButton';
import { useSpeechLanguage } from './useSpeechLanguage';
import './styles.css';

type Page = 'projects' | 'packages' | 'settings' | 'editor';
type EditorTab = 'retouch' | 'annotate' | 'grok' | 'collab' | 'jobs';
type Flash = { kind: 'success' | 'error' | 'info'; message: string } | null;

function makeId(): string {
  return crypto.randomUUID();
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time unknown';
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

function formatDimensions(width: number, height: number): string {
  return `${width.toLocaleString()} × ${height.toLocaleString()}`;
}

function regionRoughBounds(region: Region) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const shape of region.shapes) {
    if (shape.type === 'rect') {
      x0 = Math.min(x0, shape.x); y0 = Math.min(y0, shape.y);
      x1 = Math.max(x1, shape.x + shape.width); y1 = Math.max(y1, shape.y + shape.height);
    } else for (const point of shape.points) {
      const r = shape.type === 'brush' ? shape.radius : 0;
      x0 = Math.min(x0, point.x - r); y0 = Math.min(y0, point.y - r);
      x1 = Math.max(x1, point.x + r); y1 = Math.max(y1, point.y + r);
    }
  }
  if (!Number.isFinite(x0)) return null;
  return { x0, y0, x1, y1 };
}

function overlappingEditNames(regions: Region[]): string[] {
  const edits = regions.filter(region => region.kind === 'edit' && region.shapes.length);
  const hits: string[] = [];
  for (let i = 0; i < edits.length; i++) for (let j = i + 1; j < edits.length; j++) {
    const a = regionRoughBounds(edits[i]), b = regionRoughBounds(edits[j]);
    if (!a || !b) continue;
    if (a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0) hits.push(`${edits[i].name} ↔ ${edits[j].name}`);
  }
  return hits;
}


function safeFilename(value: string): string {
  return value.trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80) || 'MaskCanvas';
}

function assetThumb(id: string, asset: string, label: string) {
  return <AssetThumb projectId={id} asset={asset} label={label} />;
}

function AssetThumb({ projectId, asset, label }: { projectId: string; asset: string; label: string }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let objectUrl = '';
    setUrl('');
    setFailed(false);
    api.getBlob(api.asset(projectId, asset)).then(blob => {
      objectUrl = URL.createObjectURL(blob);
      if (live) setUrl(objectUrl);
      else URL.revokeObjectURL(objectUrl);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [projectId, asset]);
  return url ? <img src={url} alt={label} /> : <span className="thumb-placeholder" title={failed ? `Could not read ${label}` : `Reading ${label}`} aria-label={failed ? `Could not read ${label}` : `Reading ${label}`}>{failed ? <><WarningCircle size={20} /><small>Read failed</small></> : <ImageSquare size={22} />}</span>;
}

function RegionPreview({ imageUrl, region, width, height }: { imageUrl: string; region: Region; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!imageUrl || !region.shapes.length) return;
    let active = true;
    const image = new Image();
    image.onload = () => {
      if (!active || !canvas.current) return;
      let x0 = width, y0 = height, x1 = 0, y1 = 0;
      for (const shape of region.shapes.filter(shape => !shape.subtract)) {
        if (shape.type === 'rect') {
          x0 = Math.min(x0, shape.x); y0 = Math.min(y0, shape.y);
          x1 = Math.max(x1, shape.x + shape.width); y1 = Math.max(y1, shape.y + shape.height);
        } else for (const point of shape.points) {
          const r = shape.type === 'brush' ? shape.radius : 0;
          x0 = Math.min(x0, point.x - r); y0 = Math.min(y0, point.y - r);
          x1 = Math.max(x1, point.x + r); y1 = Math.max(y1, point.y + r);
        }
      }
      x0 = Math.max(0, x0 - 24); y0 = Math.max(0, y0 - 24);
      x1 = Math.min(width, x1 + 24); y1 = Math.min(height, y1 + 24);
      if (x1 <= x0 || y1 <= y0) return;
      canvas.current.getContext('2d')?.drawImage(image, x0, y0, x1 - x0, y1 - y0, 0, 0, 240, 144);
    };
    image.src = imageUrl;
    return () => { active = false; image.onload = null; };
  }, [imageUrl, region, width, height]);
  return <canvas className="region-preview" ref={canvas} width={240} height={144} aria-label={`${region.name} local preview`} />;
}

function CapabilityLine({ label, available, reason, loading = false }: { label: string; available: boolean | null; reason?: string; loading?: boolean }) {
  return (
    <div className="capability-line">
      <span className={`capability-dot ${available ? 'is-ready' : ''} ${loading ? 'is-loading' : ''}`} />
      <span className="capability-label">{label}</span>
      <span className={`capability-state ${available ? 'is-ready' : ''}`}>{loading ? 'Checking' : available === null ? 'Read failed' : available ? 'Available' : 'Not configured'}</span>
      {reason && <small>{reason}</small>}
    </div>
  );
}

function jobLabel(status: Job['status']): string {
  return {
    queued: 'Queued',
    running: 'Running',
    reconciling: 'Checking result',
    candidate: 'Candidate awaiting review',
    failed: 'Run failed',
    cancelled: 'Cancelled',
  }[status];
}

function validateImageSize(dataUrl: string, expectedWidth: number, expectedHeight: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth !== expectedWidth || image.naturalHeight !== expectedHeight) {
        reject(new Error(`The candidate image is ${image.naturalWidth} × ${image.naturalHeight}, but the project base is ${expectedWidth} × ${expectedHeight}. Export a PNG at the same size and import it again.`));
      } else resolve();
    };
    image.onerror = () => reject(new Error('Couldn’t decode this candidate image; check the file format.'));
    image.src = dataUrl;
  });
}

export default function App() {
  const [sessionReady, setSessionReady] = useState(false);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(true);
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [page, setPage] = useState<Page>('projects');
  const [tab, setTab] = useState<EditorTab>('retouch');
  const [regions, setRegions] = useState<Region[]>([]);
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [proposals, setProposals] = useState<EditProposal[]>([]);
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [activeProposal, setActiveProposal] = useState<EditProposal | null>(null);
  const [proposalDraft, setProposalDraft] = useState<ProposalDraftFields | null>(null);
  const [proposalsLoading, setProposalsLoading] = useState(false);
  const [proposalError, setProposalError] = useState('');
  const [isComparing, setIsComparing] = useState(false);
  const [compareMode, setCompareMode] = useState<ReviewCompareMode>('side');
  const [morphRadius, setMorphRadius] = useState(4);
  const [showCheatSheet, setShowCheatSheet] = useState(false);
  // Palm rejection (Apple Pencil only draws; fingers pan/zoom). null = never chosen, so the first Pencil touch can turn it on.
  const [pencilOnlyPref, setPencilOnlyPref] = useState<boolean | null>(() => {
    try { const v = localStorage.getItem('grokstudio.pencilOnly'); return v === null ? null : v === '1'; } catch { return null; }
  });
  const pencilOnly = pencilOnlyPref === true;
  const setPencilOnly = useCallback((value: boolean) => {
    setPencilOnlyPref(value);
    try { localStorage.setItem('grokstudio.pencilOnly', value ? '1' : '0'); } catch { /* private mode */ }
  }, []);
  const [showMasks, setShowMasks] = useState(true);
  const [tool, setTool] = useState<Tool>('select');
  const [annotationKind, setAnnotationKind] = useState<AnnotationKind>('edit');
  const [brushSize, setBrushSize] = useState(24);
  const [jobs, setJobs] = useState<PlanJob[]>([]);
  const [pendingJobs, setPendingJobs] = useState<PendingJobSubmission[]>([]);
  const [pendingJobsError, setPendingJobsError] = useState('');
  const [pendingPlanJobs, setPendingPlanJobs] = useState<PendingPlanJobSubmission[]>([]);
  const [pendingPlanJobsError, setPendingPlanJobsError] = useState('');
  const [projectPermissions, setProjectPermissions] = useState<ProjectPermissionsSnapshot | null>(null);
  const [permissionsLoading, setPermissionsLoading] = useState(false);
  const [permissionsError, setPermissionsError] = useState('');
  const [busyGrantId, setBusyGrantId] = useState<string | null>(null);
  const [permissionCreating, setPermissionCreating] = useState(false);
  const [selectedExecutionGrant, setSelectedExecutionGrant] = useState<{ proposalId: string; grantId: string } | null>(null);
  const [planExecutionError, setPlanExecutionError] = useState('');
  const [flash, setFlash] = useState<Flash>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonDialog, setJsonDialog] = useState(false);
  const [jsonDialogType, setJsonDialogType] = useState<'annotations' | 'proposal'>('annotations');
  const [jsonImportText, setJsonImportText] = useState('');
  const [rebindJsonToCurrentPhoto, setRebindJsonToCurrentPhoto] = useState(false);
  const [leavePrompt, setLeavePrompt] = useState(false);
  const [proposalExitPrompt, setProposalExitPrompt] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState('');
  const photoInputRef = useRef<HTMLInputElement>(null);
  const packageInputRef = useRef<HTMLInputElement>(null);
  const candidateInputRef = useRef<HTMLInputElement>(null);
  const savedRegionsRef = useRef('[]');
  const annotateHistoryRef = useRef<AnnotateHistory | null>(null);
  const skipHistoryRef = useRef(false);
  const [historyTick, setHistoryTick] = useState(0);
  const savedProposalDraftRef = useRef('');
  const proposalDirtyRef = useRef(false);
  const draftDirtyRef = useRef(false);
  const currentProjectIdRef = useRef<string | null>(null);
  const activeProposalRef = useRef<EditProposal | null>(null);
  const surfacedPlanCandidatesRef = useRef(new Set<string>());
  const surfacingPlanCandidatesRef = useRef(new Set<string>());
  const flashTimerRef = useRef<number | null>(null);
  const selectedRegion = regions.find(region => region.id === selectedRegionId) ?? null;
  const [showBadges, setShowBadges] = useState(true);
  const [speechLang] = useSpeechLanguage();
  const numberedRegions = useMemo(() => currentProject ? numberRegions(regions, currentProject.width, currentProject.height) : [], [regions, currentProject?.width, currentProject?.height]);
  const tagById = useMemo(() => regionTags(regions), [regions]);
  const badgeOverlay = useCallback((ctx: CanvasRenderingContext2D, g: { x: number; y: number; scale: number }) => {
    if (!showBadges) return;
    drawRegionBadges(ctx, numberedRegions, p => ({ x: g.x + p.x * g.scale, y: g.y + p.y * g.scale }), g.scale, { radius: 13, font: 13, showNames: true, activeId: selectedRegionId });
  }, [numberedRegions, selectedRegionId, showBadges]);
  const selectedProposal = proposals.find(proposal => proposal.id === selectedProposalId) ?? null;
  const reviewProposal = activeProposal ?? selectedProposal;
  const watchedConfirmedProposalId = (activeProposal ?? selectedProposal)?.status === 'confirmed' ? (activeProposal ?? selectedProposal)?.id ?? null : null;
  const proposalSnapshot = proposalDraft ? JSON.stringify({ ...proposalDraft, regions }) : '';
  const dirty = activeProposal ? Boolean(proposalSnapshot && proposalSnapshot !== savedProposalDraftRef.current) : JSON.stringify(regions) !== savedRegionsRef.current;
  proposalDirtyRef.current = dirty && Boolean(activeProposal);
  draftDirtyRef.current = dirty;
  activeProposalRef.current = activeProposal;
  const selectedVersion = currentProject?.versions.find(version => version.id === selectedVersionId) ?? null;
  const selectedCandidateStale = selectedVersion?.status === 'candidate' && Boolean(currentProject) && (
    selectedVersion.stale ||
    selectedVersion.annotationRevision !== currentProject?.revision || selectedVersion.baseVersionId !== currentProject?.baseVersionId
  );
  const sourceVersion = currentProject?.versions.find(version => version.status === 'source') ?? null;
  const comparisonVersion = sourceVersion ?? currentProject?.versions.find(version => version.id === currentProject.baseVersionId) ?? null;
  const comparisonLabel = sourceVersion ? 'Original' : 'Current base';
  const displayUrl = currentProject && selectedVersion ? api.asset(currentProject.id, selectedVersion.asset) : '';
  const baseUrl = currentProject && comparisonVersion ? api.asset(currentProject.id, comparisonVersion.asset) : '';
  const hasActiveJobs = jobs.some(job => ['queued', 'running', 'reconciling'].includes(job.status));
  const hasPendingJob = pendingJobs.length > 0;

  const notify = useCallback((kind: NonNullable<Flash>['kind'], message: string) => {
    setFlash({ kind, message });
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), kind === 'error' ? 8000 : 4200);
  }, []);

  const refreshProjects = useCallback(async () => {
    const list = await api.getProjects();
    setProjects(list);
  }, []);

  const refreshPendingJobs = useCallback((projectId?: string) => {
    if (!projectId) { setPendingJobs([]); setPendingJobsError(''); return; }
    try {
      setPendingJobs(getPendingJobSubmissions(projectId));
      setPendingJobsError('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Pending task record unreadable.';
      setPendingJobsError(message);
      notify('error', message);
    }
  }, [notify]);

  const refreshPendingPlanJobs = useCallback((projectId?: string) => {
    if (!projectId) { setPendingPlanJobs([]); setPendingPlanJobsError(''); return; }
    try {
      setPendingPlanJobs(getPendingPlanJobSubmissions(projectId));
      setPendingPlanJobsError('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Plan task idempotency record unreadable.';
      setPendingPlanJobsError(message);
      notify('error', message);
    }
  }, [notify]);

  const refreshProjectPermissions = useCallback(async (projectId = currentProject?.id) => {
    if (!projectId) return;
    setPermissionsLoading(true);
    setPermissionsError('');
    try {
      const snapshot = await api.getProjectPermissions(projectId);
      if (currentProjectIdRef.current === projectId) setProjectPermissions(snapshot);
      return snapshot;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to read project grants.';
      if (currentProjectIdRef.current === projectId) setPermissionsError(message);
      throw error;
    } finally {
      if (currentProjectIdRef.current === projectId) setPermissionsLoading(false);
    }
  }, [currentProject?.id]);

  const createProjectPermission = async (input: ProjectGrantInput) => {
    if (!currentProject) return;
    setPermissionCreating(true);
    setPermissionsError('');
    try {
      await api.createProjectGrant(currentProject.id, input);
      await refreshProjectPermissions(currentProject.id);
      notify('success', input.purpose === 'analysis' ? 'Created an agent analysis grant for this photo.' : 'Created a one-time GPT Image generation grant.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create project grant.';
      setPermissionsError(message);
      notify('error', `Failed to create grant: ${message}`);
    } finally {
      setPermissionCreating(false);
    }
  };

  const revokeProjectPermission = async (grant: ProjectGrant) => {
    if (!currentProject) return;
    setBusyGrantId(grant.id);
    setPermissionsError('');
    try {
      await api.revokeProjectGrant(currentProject.id, grant.id);
      await refreshProjectPermissions(currentProject.id);
      if (selectedExecutionGrant?.grantId === grant.id) setSelectedExecutionGrant(null);
      notify('success', 'Project grant revoked.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to revoke project grant.';
      setPermissionsError(message);
      notify('error', `Failed to revoke grant: ${message}`);
    } finally {
      setBusyGrantId(null);
    }
  };

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        await api.openSession();
        if (!live) return;
        setSessionReady(true);
        setLoading(false);
        void api.getProjects().then(list => {
          if (live) setProjects(list);
        }).catch(error => {
          if (live) notify('error', `Failed to read project list: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }).finally(() => { if (live) setProjectsLoading(false); });
        void api.getCapabilities().then(caps => {
          if (live) { setCapabilities(caps); setCapabilitiesError(''); }
        }).catch(error => {
          if (live) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            setCapabilitiesError(message);
            notify('error', `Failed to read local capabilities: ${message}`);
          }
        }).finally(() => { if (live) setCapabilitiesLoading(false); });
      } catch (error) {
        if (live) setSessionError(error instanceof Error ? error.message : 'Can’t connect to the local service.');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [notify]);

  const replaceProject = useCallback((project: Project, versionId?: string) => {
    const projectChanged = currentProjectIdRef.current !== project.id;
    currentProjectIdRef.current = project.id;
    setCurrentProject(project);
    setRegions(project.regions); resetHistory(project.regions, project.regions[0]?.id ?? null);
    savedRegionsRef.current = JSON.stringify(project.regions);
    setProposals([]);
    if (projectChanged) setProjectPermissions(null);
    setPermissionsError('');
    setSelectedProposalId(null);
    setActiveProposal(null);
    setProposalDraft(null);
    savedProposalDraftRef.current = '';
    setProposalError('');
    setSelectedRegionId(project.regions[0]?.id ?? null);
    setSelectedVersionId(versionId ?? project.baseVersionId);
    setPage('editor');
  }, []);

  const rememberProposal = (proposal: EditProposal) => {
    setProposals(current => [proposal, ...current.filter(item => item.id !== proposal.id)]);
    setSelectedProposalId(proposal.id);
  };

  const proposalPayload = (proposal: EditProposal): ProposalDraftFields => ({
    title: proposal.title,
    goal: proposal.goal,
    backend: proposal.backend,
    suggestions: proposal.suggestions.map(item => ({ ...item })),
  });

  const proposalSnapshotFor = (fields: ProposalDraftFields, proposalRegions: Region[]) => JSON.stringify({ ...fields, regions: proposalRegions });

  const enterProposalEditor = (proposal: EditProposal) => {
    setSelectedProposalId(proposal.id);
    if (proposal.status !== 'draft') return;
    const fields = proposalPayload(proposal);
    setActiveProposal(proposal);
    setProposalDraft(fields);
    setRegions(proposal.regions); resetHistory(proposal.regions, proposal.regions[0]?.id ?? null);
    savedProposalDraftRef.current = proposalSnapshotFor(fields, proposal.regions);
    setSelectedRegionId(proposal.regions.find(region => region.kind === 'edit')?.id ?? proposal.regions[0]?.id ?? null);
    setAnnotationKind('edit');
    setShowMasks(true);
    setIsComparing(false);
    setTab('collab');
    setPage('editor');
    setProposalError('');
  };

  const loadProposal = async (projectId: string, proposalId: string) => {
    const proposal = await api.getProposal(projectId, proposalId);
    if (proposal.projectId !== projectId) throw new Error('This proposal doesn’t belong to the current project.');
    rememberProposal(proposal);
    if (proposal.status === 'draft') enterProposalEditor(proposal);
    else setTab('collab');
    return proposal;
  };

  const refreshProposals = useCallback(async (projectId = currentProject?.id) => {
    if (!projectId) return;
    setProposalsLoading(true);
    try {
      const list = await api.getProposals(projectId);
      if (currentProjectIdRef.current !== projectId) return;
      setProposals(list);
      setSelectedProposalId(current => current && list.some(item => item.id === current) ? current : list[0]?.id ?? null);
      const active = activeProposalRef.current;
      const remote = active ? list.find(item => item.id === active.id) : undefined;
      if (active && remote) {
        if (!proposalDirtyRef.current) {
          const fields = proposalPayload(remote);
          setActiveProposal(remote);
          setProposalDraft(fields);
          setRegions(remote.regions);
          savedProposalDraftRef.current = proposalSnapshotFor(fields, remote.regions);
          setProposalError('');
        } else if (remote.revision !== active.revision || remote.status !== active.status) {
          setProposalError(remote.status === 'stale'
            ? 'The project base or annotations have changed. Your local draft is kept, but this proposal can’t be confirmed.'
            : 'The server has a newer revision of this proposal. Your local draft is kept; check the revision conflict before saving.');
          setActiveProposal(current => current?.id === remote.id
            ? { ...current, status: remote.status, ...(remote.confirmation ? { confirmation: remote.confirmation } : {}) }
            : current);
        }
      }
      if (!active) setProposalError('');
    } catch (error) {
      if (currentProjectIdRef.current === projectId) setProposalError(`Failed to read proposal: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      if (currentProjectIdRef.current === projectId) setProposalsLoading(false);
    }
  }, [currentProject?.id]);

  const openedLink = useRef(false);
  useEffect(() => {
    if (!sessionReady || openedLink.current) return;
    openedLink.current = true;
    const params = new URLSearchParams(window.location.search);
    const id = params.get('project');
    const proposalId = params.get('proposal');
    if (!id) return;
    if (!/^[0-9a-f-]{36}$/i.test(id)) { notify('error', 'Invalid project link.'); return; }
    void api.getProject(id).then(async project => {
      replaceProject(project);
      if (proposalId) {
        if (!/^[0-9a-f-]{36}$/i.test(proposalId)) throw new Error('Invalid proposal link.');
        await loadProposal(id, proposalId);
      }
    }).catch(error => notify('error', `Can’t open project link: ${error instanceof Error ? error.message : 'Unknown error'}`));
  }, [sessionReady, replaceProject, notify]);

  useEffect(() => {
    refreshPendingJobs(currentProject?.id);
    refreshPendingPlanJobs(currentProject?.id);
  }, [currentProject?.id, refreshPendingJobs, refreshPendingPlanJobs]);

  useEffect(() => {
    if (!currentProject) return;
    void refreshProjectPermissions(currentProject.id).catch(() => { /* The permissions panel displays the read error. */ });
  }, [currentProject?.id, currentProject?.baseVersionId, refreshProjectPermissions]);

  useEffect(() => {
    if (page !== 'packages') setRebindJsonToCurrentPhoto(false);
  }, [page]);

  useEffect(() => {
    if (!currentProject || tab !== 'collab') return;
    void refreshProposals(currentProject.id);
    if (!activeProposal && !selectedProposalId) return;
    const interval = window.setInterval(() => { void refreshProposals(currentProject.id); }, 3000);
    return () => window.clearInterval(interval);
  }, [currentProject?.id, tab, activeProposal?.id, selectedProposalId, refreshProposals]);

  const openProject = async (id: string) => {
    setBusy('open');
    setFlash(null);
    try {
      const project = await api.getProject(id);
      replaceProject(project);
      setTab('retouch');
      setJobs([]);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : 'Can’t open the project.');
    } finally {
      setBusy(null);
    }
  };

  const createFromPhoto = async (file: File, name?: string) => {
    if (!file.type.startsWith('image/')) throw new Error('Please choose a JPEG or PNG photo.');
    if (!['image/jpeg', 'image/png'].includes(file.type)) throw new Error('This version only accepts JPEG and PNG.');
    const imageDataUrl = await fileToDataUrl(file);
    const projectName = (name ?? file.name.replace(/\.[^.]+$/, '')).trim().slice(0, 120) || 'Untitled photo';
    const project = await api.createProject(projectName, imageDataUrl);
    replaceProject(project);
    setTab('retouch');
    await refreshProjects();
  };

  const onPhotoInput = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy('import-photo');
    setFlash(null);
    try {
      await createFromPhoto(file);
      notify('success', 'Photo imported as a local project.');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : 'Photo import failed.');
    } finally {
      setBusy(null);
    }
  };

  const applyAnnotationJson = async (text: string) => {
    if (dirty) throw new Error('There are unsaved annotations. Save or discard them before importing JSON.');
    if (activeProposal) throw new Error('Exit the proposal review before loading another JSON.');
    let document: AnnotationDocument | ProposalDocument;
    try { document = JSON.parse(text); } catch { throw new Error('Invalid JSON syntax; check commas and quotes.'); }
    if (!document || typeof document.projectId !== 'string') throw new Error('Choose a MaskCanvas annotation or plan JSON; the photo must already be in this workspace.');
    if (rebindJsonToCurrentPhoto && page === 'packages') {
      if (!currentProject) throw new Error('Import or open the target photo project before binding outside JSON.');
      if (document.format !== 'maskcanvas.annotations' && document.format !== 'maskcanvas.proposal') throw new Error('Only maskcanvas.annotations or maskcanvas.proposal JSON is supported.');
      const result = await api.rebindJson(currentProject.id, document);
      await openReboundProposal(result);
      setRebindJsonToCurrentPhoto(false);
      const summary = `Binding done; needs re-confirmation. Source project ${result.source.projectId.slice(0, 8)} / base ${result.source.baseVersionId} / revision ${result.source.revision}; target project ${result.target.projectId.slice(0, 8)} / base ${result.target.baseVersionId} / revision ${result.target.revision}.`;
      try {
        await refreshProjects();
        notify('success', summary);
      } catch (error) {
        notify('info', `${summary} Failed to refresh recent projects: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
      return;
    }
    if (document.format === 'maskcanvas.proposal') {
      const proposal = await api.importProposalDocument(document);
      const project = await api.getProject(document.projectId);
      replaceProject(project);
      rememberProposal(proposal);
      enterProposalEditor(proposal);
      await refreshProjects();
      notify('success', 'Plan JSON loaded as a new draft; it needs re-confirmation and no generation was triggered.');
      return;
    }
    if (document.format !== 'maskcanvas.annotations') throw new Error('Only maskcanvas.annotations or maskcanvas.proposal JSON is supported.');
    const project = await api.importAnnotations(document);
    replaceProject(project); setTab('annotate'); await refreshProjects();
    notify('success', 'JSON annotations loaded; confirm or adjust them. No image generation was triggered.');
  };

  const openReboundProposal = async (result: RebindResult) => {
    if (!currentProject || result.imageMatched !== true || result.target.projectId !== currentProject.id || result.target.baseVersionId !== currentProject.baseVersionId) {
      throw new Error('The target project returned by the server doesn’t match this photo’s state. Loading stopped; refresh the project and try again.');
    }
    const project = await api.getProject(result.target.projectId);
    if (project.baseVersionId !== result.target.baseVersionId || project.revision !== result.target.revision) {
      throw new Error('The target photo or project revision changed during rebinding. The server created a draft but this page didn’t load it; refresh the project and reopen the proposal.');
    }
    replaceProject(project);
    rememberProposal(result.proposal);
    enterProposalEditor(result.proposal);
  };

  const onPackageInput = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file) return;
    setBusy('import-annotations');
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error('Annotation JSON exceeds the 16 MB limit.');
      await applyAnnotationJson(await file.text());
    } catch (error) { notify('error', error instanceof Error ? error.message : 'JSON import failed.'); }
    finally { setBusy(null); }
  };

  const pasteAnnotationJson = async () => {
    setBusy('import-annotations');
    try { await applyAnnotationJson(jsonImportText); }
    catch (error) { notify('error', error instanceof Error ? error.message : 'JSON import failed.'); }
    finally { setBusy(null); }
  };

  const loadDemo = async () => {
    setBusy('demo');
    setFlash(null);
    try {
      const response = await fetch('/demo-portrait.png');
      if (!response.ok) throw new Error('The demo photo isn’t ready yet; import your own JPEG or PNG instead.');
      const blob = await response.blob();
      const file = new File([blob], 'demo-portrait.png', { type: 'image/png' });
      await createFromPhoto(file, 'Demo portrait · sample project');
      notify('success', 'Demo photo created as a project via the import API.');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : 'Demo photo import failed.');
    } finally {
      setBusy(null);
    }
  };

  const saveAnnotations = async (): Promise<Project> => {
    if (activeProposal) throw new Error('You’re reviewing a proposal draft; use “Save proposal changes” so the main annotations aren’t overwritten.');
    if (!currentProject) throw new Error('Open a project first.');
    if (!dirty) return currentProject;
    setBusy('save');
    try {
      const project = await api.saveRegions(currentProject.id, currentProject.revision, regions);
      setCurrentProject(project);
      setRegions(project.regions); resetHistory(project.regions, project.regions[0]?.id ?? null);
      savedRegionsRef.current = JSON.stringify(project.regions);
      setSelectedRegionId(id => project.regions.some(region => region.id === id) ? id : project.regions[0]?.id ?? null);
      notify('success', 'Annotations saved to the project.');
      return project;
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      const message = apiError?.code.toLowerCase().includes('conflict') || apiError?.code.toLowerCase().includes('revision')
        ? `Save conflict: ${error instanceof Error ? error.message : 'The project revision has changed.'} Your local changes are still on this page; reload the latest project before continuing.`
        : error instanceof Error ? error.message : 'Failed to save annotations.';
      notify('error', message);
      throw error;
    } finally {
      setBusy(null);
    }
  };

  const updateRegion = (id: string, update: Partial<Region>, options?: { recordHistory?: boolean }) => {
    const nextRegions = regions.map(region => region.id === id ? { ...region, ...update } : region);
    setRegions(nextRegions);
    const keys = Object.keys(update);
    const structural = keys.some(key => key === 'shapes' || key === 'kind' || key === 'feather' || key === 'context');
    if (options?.recordHistory ?? structural) {
      pushHistory(nextRegions, selectedRegionId);
    }
    if (activeProposal && update.kind) {
      setProposalDraft(current => {
        if (!current) return current;
        const existing = current.suggestions.some(item => item.regionId === id);
        if (update.kind === 'edit' && !existing) return { ...current, suggestions: [...current.suggestions, { regionId: id, reason: 'User-added edit region', enabled: true }] };
        if (update.kind === 'keep' && existing) return { ...current, suggestions: current.suggestions.filter(item => item.regionId !== id) };
        return current;
      });
    }
  };

  const deleteRegion = (id: string) => {
    const nextRegions = regions.filter(region => region.id !== id);
    const nextSelected = selectedRegionId === id ? null : selectedRegionId;
    setRegions(nextRegions);
    if (activeProposal) setProposalDraft(current => current ? { ...current, suggestions: current.suggestions.filter(item => item.regionId !== id) } : current);
    if (selectedRegionId === id) setSelectedRegionId(null);
    pushHistory(nextRegions, nextSelected);
  };

  const moveRegion = (id: string, delta: -1 | 1) => {
    const index = regions.findIndex(region => region.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= regions.length) return;
    const nextRegions = regions.slice();
    [nextRegions[index], nextRegions[target]] = [nextRegions[target], nextRegions[index]];
    setRegions(nextRegions);
    pushHistory(nextRegions, selectedRegionId);
  };
  const addRegion = (kind: AnnotationKind) => {
    const next: Region = {
      id: makeId(),
      name: kind === 'edit' ? `Edit region ${regions.filter(region => region.kind === 'edit').length + 1}` : `Keep region ${regions.filter(region => region.kind === 'keep').length + 1}`,
      kind,
      intent: '',
      feather: 0,
      shapes: [],
    };
    const nextRegions = [...regions, next];
    setRegions(nextRegions);
    if (activeProposal && kind === 'edit') setProposalDraft(current => current ? { ...current, suggestions: [...current.suggestions, { regionId: next.id, reason: 'User-added edit region', enabled: true }] } : current);
    setSelectedRegionId(next.id);
    setAnnotationKind(kind);
    setTool('brush');
    setTab('annotate');
    pushHistory(nextRegions, next.id);
  };

  const pushHistory = (nextRegions: Region[], nextSelected: string | null = selectedRegionId) => {
    if (!annotateHistoryRef.current) annotateHistoryRef.current = new AnnotateHistory({ regions: nextRegions, selectedRegionId: nextSelected });
    else annotateHistoryRef.current.push({ regions: nextRegions, selectedRegionId: nextSelected });
    setHistoryTick(value => value + 1);
  };

  const resetHistory = (nextRegions: Region[], nextSelected: string | null) => {
    if (!annotateHistoryRef.current) annotateHistoryRef.current = new AnnotateHistory({ regions: nextRegions, selectedRegionId: nextSelected });
    else annotateHistoryRef.current.replacePresent({ regions: nextRegions, selectedRegionId: nextSelected });
    setHistoryTick(value => value + 1);
  };

  const applyHistorySnapshot = (snapshot: AnnotateSnapshot) => {
    skipHistoryRef.current = true;
    setRegions(snapshot.regions);
    setSelectedRegionId(snapshot.selectedRegionId);
    const region = snapshot.regions.find(item => item.id === snapshot.selectedRegionId);
    if (region) setAnnotationKind(region.kind);
    setHistoryTick(value => value + 1);
  };

  const undoAnnotate = () => {
    const snapshot = annotateHistoryRef.current?.undo();
    if (!snapshot) { notify('info', 'Nothing to undo.'); return; }
    applyHistorySnapshot(snapshot);
  };

  const redoAnnotate = () => {
    const snapshot = annotateHistoryRef.current?.redo();
    if (!snapshot) { notify('info', 'Nothing to redo.'); return; }
    applyHistorySnapshot(snapshot);
  };

  const addShape = (regionId: string | null, kind: AnnotationKind, shape: Shape, options?: { replaceLast?: boolean }) => {
    setShowMasks(true);
    if (regionId && regions.some(region => region.id === regionId)) {
      const nextRegions = regions.map(region => {
        if (region.id !== regionId) return region;
        if (options?.replaceLast && region.shapes.length) {
          return { ...region, shapes: [...region.shapes.slice(0, -1), shape] };
        }
        return { ...region, shapes: [...region.shapes, shape] };
      });
      setRegions(nextRegions);
      setSelectedRegionId(regionId);
      pushHistory(nextRegions, regionId);
      return;
    }
    const next: Region = {
      id: makeId(),
      name: `${kind === 'edit' ? 'Edit' : 'Keep'} region ${regions.filter(region => region.kind === kind).length + 1}`,
      kind,
      intent: '',
      feather: 0,
      shapes: [shape],
    };
    const nextRegions = [...regions, next];
    setRegions(nextRegions);
    if (activeProposal && kind === 'edit') setProposalDraft(current => current ? { ...current, suggestions: [...current.suggestions, { regionId: next.id, reason: 'User-added edit region', enabled: true }] } : current);
    setSelectedRegionId(next.id);
    setAnnotationKind(kind);
    pushHistory(nextRegions, next.id);
  };

  const undoShape = () => {
    if (!selectedRegion) return;
    const nextShapes = selectedRegion.shapes.slice(0, -1);
    const nextRegions = regions.map(region => region.id === selectedRegion.id ? { ...region, shapes: nextShapes } : region);
    setRegions(nextRegions);
    pushHistory(nextRegions, selectedRegion.id);
  };

  const applyMorphology = (op: MorphOp) => {
    if (!currentProject || !selectedRegion || proposalReadOnly) return;
    if (!selectedRegion.shapes.length && op !== 'invert') {
      notify('info', 'This region has no shape yet, so it can’t grow or shrink.');
      return;
    }
    const result = morphRegionShapes(selectedRegion, currentProject.width, currentProject.height, op, morphRadius);
    updateRegion(selectedRegion.id, { shapes: result.shapes });
    setShowMasks(true);
    if (result.empty) {
      notify('info', op === 'contract' ? 'The selection is empty after shrinking.' : 'The morphology result is empty.');
      return;
    }
    const label = op === 'expand' ? 'Grow' : op === 'contract' ? 'Shrink' : 'Invert';
    notify('success', `${label} done: ${result.beforePixels.toLocaleString()} → ${result.afterPixels.toLocaleString()} px (radius ${morphRadius}).`);
  };

  const importCandidate = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !currentProject || !selectedRegion || activeProposal) return;
    setBusy('candidate');
    setFlash(null);
    try {
      if (!['image/jpeg', 'image/png'].includes(file.type)) throw new Error('The candidate image must be JPEG or PNG.');
      const imageDataUrl = await fileToDataUrl(file);
      await validateImageSize(imageDataUrl, currentProject.width, currentProject.height);
      const saved = dirty ? await saveAnnotations() : currentProject;
      const project = await api.createCandidate(currentProject.id, {
        revision: saved.revision,
        baseVersionId: currentProject.baseVersionId,
        regionId: selectedRegion.id,
        imageDataUrl,
        name: file.name.replace(/\.[^.]+$/, ''),
      });
      const created = project.versions.filter(version => version.status === 'candidate').at(-1);
      setCurrentProject(project);
      setRegions(project.regions); resetHistory(project.regions, project.regions[0]?.id ?? null);
      savedRegionsRef.current = JSON.stringify(project.regions);
      if (created) setSelectedVersionId(created.id);
      setIsComparing(false);
      await refreshProjects();
      if (created?.validation) {
        notify(created.validation.passed ? 'success' : 'error', `Candidate scope check ${created.validation.passed ? 'passed' : 'failed'}. This is a pixel-scope report, not a visual quality pass.`);
      } else {
        notify('info', 'Candidate imported; the server hasn’t returned a pixel scope report yet.');
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : 'Candidate import failed.');
    } finally {
      setBusy(null);
    }
  };

  const rejectCandidate = async (version: Version) => {
    if (!currentProject || activeProposal || dirty) return;
    setBusy('reject');
    try {
      const project = await api.rejectVersion(currentProject.id, currentProject.revision, version.id);
      setCurrentProject(project);
      notify('success', 'Candidate rejected; the image and history are kept and the base is unchanged.');
    } catch (error) { notify('error', error instanceof Error ? error.message : 'Failed to reject candidate.'); }
    finally { setBusy(null); }
  };

  const acceptCandidate = async (version: Version) => {
    if (!currentProject || activeProposal) return;
    if (dirty) {
      notify('error', 'There are unsaved annotations. Saving bumps the revision so this candidate no longer matches; discard local changes, or re-import the candidate, before accepting.');
      return;
    }
    if (version.annotationRevision !== currentProject.revision || version.baseVersionId !== currentProject.baseVersionId) {
      notify('error', 'The candidate’s base or annotation revision is out of date; re-import it against the current annotations.');
      return;
    }
    setBusy('accept');
    setFlash(null);
    try {
      const project = await api.acceptVersion(currentProject.id, currentProject.revision, version.id);
      replaceProject(project, version.id);
      setTab('retouch');
      setIsComparing(false);
      await refreshProjects();
      notify('success', 'Candidate set as the accepted version.');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : 'Failed to accept candidate.');
    } finally {
      setBusy(null);
    }
  };

  const showMergedPlanCandidate = useCallback(async (items: PlanJob[]) => {
    const projectId = currentProject?.id;
    const active = activeProposalRef.current;
    const candidateJob = [...items].reverse().find(job => job.proposalId && job.status === 'candidate' && job.versionId && !surfacedPlanCandidatesRef.current.has(job.id)
      && (!active || active.status === 'confirmed' && active.id === job.proposalId && active.confirmation?.id === job.confirmationId));
    const reviewingSameConfirmedPlan = active?.status === 'confirmed' && active.id === candidateJob?.proposalId && active.confirmation?.id === candidateJob?.confirmationId;
    if (!projectId || !candidateJob || surfacingPlanCandidatesRef.current.has(candidateJob.id) || active && !reviewingSameConfirmedPlan || draftDirtyRef.current) return;
    surfacingPlanCandidatesRef.current.add(candidateJob.id);
    try {
      const project = await api.getProject(projectId);
      const currentActive = activeProposalRef.current;
      const stillSameConfirmedPlan = currentActive?.status === 'confirmed' && currentActive.id === candidateJob.proposalId && currentActive.confirmation?.id === candidateJob.confirmationId;
      if (currentProjectIdRef.current !== projectId || currentActive && !stillSameConfirmedPlan || draftDirtyRef.current) return;
      if (!project.versions.some(version => version.id === candidateJob.versionId)) throw new Error('The plan task reported a candidate version, but the project doesn’t include that asset yet.');
      surfacedPlanCandidatesRef.current.add(candidateJob.id);
      setCurrentProject(project);
      setRegions(project.regions); resetHistory(project.regions, project.regions[0]?.id ?? null);
      savedRegionsRef.current = JSON.stringify(project.regions);
      setSelectedRegionId(project.regions[0]?.id ?? null);
      setSelectedVersionId(candidateJob.versionId ?? null);
      setIsComparing(false);
      if (stillSameConfirmedPlan) {
        setActiveProposal(null);
        setProposalDraft(null);
        savedProposalDraftRef.current = '';
      }
      setTab('retouch');
      let projectListNotice = '';
      try { await refreshProjects(); }
      catch (listError) { projectListNotice = `Recent projects list couldn’t be refreshed: ${listError instanceof Error ? listError.message : 'Unknown error'}.`; }
      notify(projectListNotice ? 'info' : 'success', `Loaded the merged candidate from the plan. Check the scope report and the photo before accepting. ${projectListNotice}`);
    } catch (error) {
      notify('error', `Failed to read the plan’s merged candidate: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      surfacingPlanCandidatesRef.current.delete(candidateJob.id);
    }
  }, [currentProject?.id, notify, refreshProjects]);

  const refreshJobs = useCallback(async () => {
    if (!currentProject) return;
    try {
      const result = await api.getJobs(currentProject.id);
      setJobs(result);
      await showMergedPlanCandidate(result);
    } catch (error) {
      notify('error', `Failed to read local tasks: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [currentProject, notify, showMergedPlanCandidate]);

  useEffect(() => {
    if (!currentProject || tab !== 'collab' || !watchedConfirmedProposalId) return;
    let live = true;
    const loadPlanJobs = async () => {
      try {
        const result = await api.getJobs(currentProject.id);
        if (!live) return;
        setJobs(result);
        await showMergedPlanCandidate(result);
      } catch (error) {
        if (live) notify('error', `Failed to read confirmed plan tasks: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    };
    void loadPlanJobs();
    const interval = window.setInterval(() => { void loadPlanJobs(); }, 3000);
    return () => { live = false; window.clearInterval(interval); };
  }, [currentProject?.id, tab, watchedConfirmedProposalId, showMergedPlanCandidate, notify]);

  useEffect(() => {
    if (!currentProject || tab !== 'jobs') return;
    let live = true;
    const load = async () => {
      try {
        const result = await api.getJobs(currentProject.id);
        if (live) {
          setJobs(result);
          await showMergedPlanCandidate(result);
        }
      } catch (error) {
        if (live) notify('error', `Failed to read local tasks: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    };
    void load();
    const interval = window.setInterval(() => { void load(); }, hasActiveJobs ? 3000 : 15000);
    return () => { live = false; window.clearInterval(interval); };
  }, [currentProject?.id, tab, hasActiveJobs, notify, showMergedPlanCandidate]);

  const startLocalJob = async () => {
    if (activeProposal) {
      notify('error', 'A proposal draft can’t be submitted for generation; confirm the plan first and the agent continues from the confirmation record.');
      return;
    }
    if (!currentProject || !selectedRegion || selectedRegion.kind !== 'edit' || !selectedRegion.shapes.length) return;
    if (!capabilities?.qwen.available) return;
    setBusy('job');
    setFlash(null);
    try {
      const unresolved = getPendingJobSubmissions(currentProject.id);
      setPendingJobs(unresolved);
      if (unresolved.length) {
        setTab('jobs');
        notify('info', 'A task submission is pending verification. Verify it with the original idempotency key on the Tasks tab to avoid duplicate generation.');
        return;
      }
      const saved = dirty ? await saveAnnotations() : currentProject;
      const job = await api.createJob(saved.id, saved.revision, selectedRegion.id);
      refreshPendingJobs(saved.id);
      setJobs(current => [job, ...current.filter(item => item.id !== job.id)]);
      setTab('jobs');
      notify('success', 'Local task submitted; status will be fetched from the server.');
    } catch (error) {
      let pending: PendingJobSubmission[] = [];
      try {
        pending = getPendingJobSubmissions(currentProject.id);
        setPendingJobs(pending);
        setPendingJobsError('');
      } catch (storageError) {
        const message = storageError instanceof Error ? storageError.message : 'Pending task record unreadable.';
        setPendingJobsError(message);
        notify('error', message);
        return;
      }
      if (pending.length) {
        setTab('jobs');
        notify('error', `Task submission pending verification: ${error instanceof Error ? error.message : 'connection interrupted'}. The original idempotency key is saved for this browser session; verification reuses it and never switches keys or creates a second task.`);
      } else {
        notify('error', error instanceof Error ? error.message : 'Local task submission failed.');
      }
    } finally {
      setBusy(null);
    }
  };

  const verifyPendingJob = async (submission: PendingJobSubmission) => {
    setBusy('job-check');
    try {
      const job = await api.createJob(submission.projectId, submission.revision, submission.regionId);
      setPendingJobs(getPendingJobSubmissions(currentProject?.id));
      setPendingJobsError('');
      if (currentProject?.id === submission.projectId) {
        setJobs(current => [job, ...current.filter(item => item.id !== job.id)]);
        setTab('jobs');
      }
      notify('success', `The server confirmed the same idempotent request (task ${job.id.slice(0, 8)}); no duplicate task will be created.`);
    } catch (error) {
      let stillPending = false;
      try {
        const pending = getPendingJobSubmissions(currentProject?.id);
        setPendingJobs(pending);
        stillPending = pending.some(item => item.idempotencyKey === submission.idempotencyKey);
      } catch (storageError) {
        const message = storageError instanceof Error ? storageError.message : 'Pending task record unreadable.';
        setPendingJobsError(message);
        notify('error', message);
        return;
      }
      if (stillPending) notify('error', `Task still pending verification: ${error instanceof Error ? error.message : 'not yet confirmed by the server'}. The next check will reuse the original idempotency key.`);
      else notify('error', `The server explicitly rejected this task: ${error instanceof Error ? error.message : 'task not submitted'}. The pending record has been cleared.`);
    } finally {
      setBusy(null);
    }
  };

  const selectProposal = async (proposalId: string) => {
    if (!currentProject) return;
    if (activeProposal && activeProposal.id !== proposalId) {
      notify('error', 'Exit the current proposal review before opening another proposal, so the canvas and list selection stay in sync.');
      return;
    }
    setBusy('proposal-load');
    setProposalError('');
    try {
      const proposal = await api.getProposal(currentProject.id, proposalId);
      if (proposal.projectId !== currentProject.id) throw new Error('This proposal doesn’t belong to the current project.');
      rememberProposal(proposal);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not read the proposal.';
      setProposalError(`Failed to read proposal: ${message}`);
      notify('error', `Failed to read proposal: ${message}`);
    } finally {
      setBusy(null);
    }
  };

  const startProposalEditing = (proposal: EditProposal) => {
    if (dirty && !activeProposal) {
      notify('error', 'The annotations have unsaved changes. Save or discard them before reviewing a proposal.');
      return;
    }
    if (activeProposal && activeProposal.id !== proposal.id && dirty) {
      notify('error', 'This proposal has unsaved changes. Save, or exit and discard, before switching.');
      return;
    }
    enterProposalEditor(proposal);
  };

  const saveProposalChanges = async (quiet = false): Promise<EditProposal> => {
    if (!currentProject || !activeProposal || !proposalDraft) throw new Error('Load an editable proposal first.');
    if (activeProposal.status !== 'draft') throw new Error('This proposal is stale or already confirmed and can’t be edited.');
    const body = {
      revision: activeProposal.revision,
      title: proposalDraft.title,
      goal: proposalDraft.goal,
      backend: proposalDraft.backend,
      regions,
      suggestions: proposalDraft.suggestions,
    };
    setBusy('proposal-save');
    try {
      const updated = await api.patchProposal(currentProject.id, activeProposal.id, body);
      const fields = proposalPayload(updated);
      setActiveProposal(updated);
      setProposalDraft(fields);
      setRegions(updated.regions);
      savedProposalDraftRef.current = proposalSnapshotFor(fields, updated.regions);
      rememberProposal(updated);
      setProposalError('');
      if (!quiet) notify('success', 'Proposal changes saved as a draft; the main annotations are unchanged.');
      return updated;
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      const conflict = apiError?.code.toLowerCase().includes('conflict') || apiError?.code.toLowerCase().includes('revision');
      const message = error instanceof Error ? error.message : 'Failed to save the proposal.';
      const detail = conflict ? `Save conflict: ${message} The canvas draft is kept; refresh the proposal to check the server revision.` : `Failed to save the proposal: ${message} The canvas draft is kept.`;
      setProposalError(detail);
      if (!quiet) notify('error', detail);
      throw error;
    } finally {
      setBusy(null);
    }
  };

  const cancelProposal = async (proposal: EditProposal) => {
    if (!currentProject) return;
    if (activeProposal?.id === proposal.id && dirty) {
      notify('error', 'This proposal has unsaved changes. Save or discard them before cancelling it.');
      return;
    }
    setBusy('proposal-cancel');
    setProposalError('');
    try {
      const cancelled = await api.cancelProposal(currentProject.id, proposal.id, proposal.revision);
      rememberProposal(cancelled);
      if (activeProposal?.id === proposal.id) {
        setActiveProposal(null);
        setProposalDraft(null);
        savedProposalDraftRef.current = '';
        setRegions(currentProject.regions); resetHistory(currentProject.regions, currentProject.regions[0]?.id ?? selectedRegionId);
        savedRegionsRef.current = JSON.stringify(currentProject.regions);
        setSelectedRegionId(currentProject.regions[0]?.id ?? null);
      }
      notify('success', 'Proposal cancelled; the main annotations are unchanged.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to cancel the proposal.';
      setProposalError(`Failed to cancel the proposal: ${message}`);
      notify('error', `Failed to cancel the proposal: ${message}`);
    } finally {
      setBusy(null);
    }
  };

  const toggleProposalSuggestion = (regionId: string) => {
    setProposalDraft(current => current ? {
      ...current,
      suggestions: current.suggestions.map(item => item.regionId === regionId ? { ...item, enabled: !item.enabled } : item),
    } : current);
  };

  const updateProposalDraft = (update: Partial<ProposalDraftFields>) => {
    setProposalDraft(current => current ? { ...current, ...update } : current);
  };

  const exitProposal = async (discard = false) => {
    if (!currentProject || !activeProposal) return;
    const projectId = currentProject.id;
    setBusy('proposal-exit');
    setProposalError('');
    try {
      if (!discard && dirty) {
        await saveProposalChanges(true);
        setBusy('proposal-exit');
      }
      const freshProject = await api.getProject(projectId);
      if (currentProjectIdRef.current !== projectId) return;
      setCurrentProject(freshProject);
      setRegions(freshProject.regions); resetHistory(freshProject.regions, freshProject.regions[0]?.id ?? null);
      savedRegionsRef.current = JSON.stringify(freshProject.regions);
      setSelectedRegionId(freshProject.regions[0]?.id ?? null);
      setSelectedProposalId(activeProposal.id);
      setActiveProposal(null);
      setProposalDraft(null);
      savedProposalDraftRef.current = '';
      setAnnotationKind('edit');
      setShowMasks(true);
      setTab('annotate');
      setProposalExitPrompt(false);
      notify(discard ? 'info' : 'success', discard ? 'Discarded the unsaved proposal changes on this page; the main annotations are unchanged.' : 'Exited the proposal and loaded the latest annotations.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not exit the proposal.';
      setProposalError(`Failed to exit the proposal: ${message} The proposal draft is still on the page.`);
      notify('error', `Failed to exit the proposal: ${message} The proposal draft is still on the page.`);
    } finally {
      setBusy(null);
    }
  };

  const requestProposalExit = () => {
    if (dirty) setProposalExitPrompt(true);
    else void exitProposal(false);
  };

  const confirmProposal = async () => {
    if (!currentProject || !activeProposal || !proposalDraft) return;
    if (activeProposal.status !== 'draft') {
      notify('error', 'This proposal is stale or already handled and can’t be confirmed.');
      return;
    }
    setBusy('proposal-confirm');
    setProposalError('');
    let saved = activeProposal;
    try {
      if (dirty) saved = await saveProposalChanges(true);
      setBusy('proposal-confirm');
      const freshProject = await api.getProject(currentProject.id);
      setCurrentProject(freshProject);
      if (freshProject.revision !== saved.projectRevision || freshProject.baseVersionId !== saved.baseVersionId) {
        setActiveProposal(current => current?.id === saved.id ? { ...current, status: 'stale' } : current);
        const stale = { ...saved, status: 'stale' as const };
        rememberProposal(stale);
        throw new Error('The project has changed, so this proposal is out of date. Ask the agent to recreate it from the current revision.');
      }
      const confirmed = await api.confirmProposal(currentProject.id, saved.id, saved.revision, freshProject.revision);
      const fields = proposalPayload(confirmed);
      setActiveProposal(confirmed);
      setProposalDraft(fields);
      setRegions(confirmed.regions);
      savedProposalDraftRef.current = proposalSnapshotFor(fields, confirmed.regions);
      rememberProposal(confirmed);
      let updatedProject: Project;
      try {
        updatedProject = await api.getProject(currentProject.id);
      } catch (readbackError) {
        setProposalError(`Plan confirmed (${confirmed.confirmation?.id ?? 'recorded'}), but the updated project could not be read: ${readbackError instanceof Error ? readbackError.message : 'Unknown error'}. The canvas keeps the confirmed snapshot; exit the proposal and try reloading.`);
        notify('error', `Plan confirmed, but the project could not be read. Confirmation ID: ${confirmed.confirmation?.id ?? 'no ID returned by the server'}.`);
        return;
      }
      setCurrentProject(updatedProject);
      setRegions(updatedProject.regions); resetHistory(updatedProject.regions, updatedProject.regions[0]?.id ?? null);
      savedRegionsRef.current = JSON.stringify(updatedProject.regions);
      setSelectedRegionId(updatedProject.regions[0]?.id ?? null);
      setActiveProposal(null);
      setProposalDraft(null);
      savedProposalDraftRef.current = '';
      setProposalError('');
      let projectListNotice = '';
      try { await refreshProjects(); }
      catch (listError) { projectListNotice = `Project list could not be refreshed: ${listError instanceof Error ? listError.message : 'Unknown error'}.`; }
      notify(projectListNotice ? 'info' : 'success', `Plan confirmed; the agent can continue. Confirmation ID: ${confirmed.confirmation?.id ?? 'no ID returned by the server'}. ${projectListNotice}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Plan confirmation failed.';
      setProposalError(`Failed to confirm the plan: ${message} The draft is kept.`);
      notify('error', `Failed to confirm the plan: ${message} The draft is kept.`);
    } finally {
      setBusy(null);
    }
  };

  const executeConfirmedPlan = async () => {
    if (!currentProject) return;
    const proposal = activeProposal ?? proposals.find(item => item.id === selectedProposalId) ?? null;
    if (!proposal || proposal.status !== 'confirmed' || !proposal.confirmation) {
      setPlanExecutionError('Only proposals the server has recorded as confirmed can be executed.');
      return;
    }
    if (dirty) {
      setPlanExecutionError('There are unsaved changes. Save or discard them before running the confirmed snapshot.');
      return;
    }
    setBusy('plan-job');
    setPlanExecutionError('');
    try {
      const latestProposal = await api.getProposal(currentProject.id, proposal.id);
      rememberProposal(latestProposal);
      if (latestProposal.status !== 'confirmed' || !latestProposal.confirmation || latestProposal.confirmation.id !== proposal.confirmation.id) {
        throw new Error(latestProposal.status === 'stale' ? 'The proposal is stale and can’t be executed.' : 'The server’s confirmation status or ID has changed; refresh and review before running.');
      }
      if (latestProposal.backend !== proposal.backend) throw new Error('The processing backend for this confirmed plan has changed; refresh and review again.');

      const freshProject = await api.getProject(currentProject.id);
      if (freshProject.revision !== latestProposal.confirmation.projectRevision) throw new Error('The project revision changed, so this confirmation can no longer be executed.');
      if (draftDirtyRef.current) throw new Error('Local changes detected before running; save or discard them and try again.');

      // Return the canvas to the formal, confirmed annotation snapshot before
      // showing jobs or refreshing a completed candidate.
      setCurrentProject(freshProject);
      setRegions(freshProject.regions); resetHistory(freshProject.regions, freshProject.regions[0]?.id ?? null);
      savedRegionsRef.current = JSON.stringify(freshProject.regions);
      setSelectedRegionId(freshProject.regions[0]?.id ?? null);
      setActiveProposal(null);
      setProposalDraft(null);
      savedProposalDraftRef.current = '';

      const knownJobs = await api.getJobs(currentProject.id);
      const existing = knownJobs.find(job => job.proposalId === latestProposal.id && job.confirmationId === latestProposal.confirmation?.id);
      const hasPendingSubmission = pendingPlanJobs.some(item => item.projectId === currentProject.id && item.proposalId === latestProposal.id && item.confirmationId === latestProposal.confirmation?.id);
      let grantId: string | undefined;
      if (latestProposal.backend === 'gpt' && !existing) {
        grantId = pendingPlanJobs.find(item => item.projectId === currentProject.id && item.proposalId === latestProposal.id && item.confirmationId === latestProposal.confirmation?.id)?.grantId
          ?? (selectedExecutionGrant?.proposalId === latestProposal.id ? selectedExecutionGrant.grantId : undefined);
        if (!hasPendingSubmission && !gptTargetMatchesConfirmation) throw new Error(capabilities?.gpt.reason || 'The remote destination or model for this confirmed plan changed, so it can’t run.');
        if (!grantId) throw new Error('Choose a valid GPT generation grant that matches this confirmed plan.');
        if (!hasPendingSubmission && !matchingGptGrants.some(grant => grant.id === grantId)) throw new Error('The selected GPT grant is revoked, expired, used up, or doesn’t match this photo/destination. Refresh grants and choose again.');
      }
      if (!existing && latestProposal.backend === 'qwen' && !capabilities?.qwen.available && !hasPendingSubmission) throw new Error(capabilities?.qwen.reason || capabilitiesError || 'Local Qwen is currently unavailable.');
      const job = existing ?? await api.createPlanJob(currentProject.id, latestProposal.id, latestProposal.confirmation.id, grantId);
      if (selectedExecutionGrant?.proposalId === latestProposal.id) setSelectedExecutionGrant(null);
      setJobs(current => [job, ...current.filter(item => item.id !== job.id)]);
      refreshPendingPlanJobs(currentProject.id);
      setPlanExecutionError('');
      setTab('jobs');
      notify('success', existing ? 'Loaded the existing task for this confirmed plan; it won’t be resubmitted.' : 'Plan task submitted; retries will reuse the same idempotency key.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Plan task submission failed.';
      let retryNote = '';
      try {
        const pending = getPendingPlanJobSubmissions(currentProject.id).find(item => item.proposalId === proposal.id && item.confirmationId === proposal.confirmation?.id);
        if (pending) retryNote = ` You can keep verifying with the original idempotency key ${pending.grantId ? 'and the original grant' : ''}; nothing will be replaced.`;
      } catch { /* The storage error is already surfaced by the original request. */ }
      setPlanExecutionError(`${message}${retryNote}`);
      refreshPendingPlanJobs(currentProject.id);
      notify('error', `Plan execution could not be confirmed: ${message}${retryNote}`);
    } finally {
      setBusy(null);
    }
  };

  const saveCurrentChanges = async () => {
    if (activeProposal) { await saveProposalChanges(); return; }
    await saveAnnotations();
  };

  const annotationText = async () => {
    if (!currentProject) throw new Error('Open a photo project first.');
    const saved = dirty ? await saveAnnotations() : currentProject;
    return JSON.stringify(await api.getAnnotations(saved.id), null, 2);
  };

  const showAnnotationJson = async () => {
    setMenuOpen(false); setBusy('annotations');
    try { setJsonText(await annotationText()); setJsonDialogType('annotations'); setJsonDialog(true); }
    catch (error) { notify('error', error instanceof Error ? error.message : 'Failed to read JSON.'); }
    finally { setBusy(null); }
  };

  const copyAnnotationJson = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      notify('success', jsonDialogType === 'proposal' ? 'Plan JSON copied. Confirmation info is for lookup only and grants no execution rights.' : 'Annotation JSON copied; you can hand it straight to an agent.');
    } catch { notify('error', 'The browser blocked clipboard access; select all in the text box and copy.'); }
  };

  const copyProposalDocument = async () => {
    if (!currentProject) return;
    let proposal = activeProposal ?? proposals.find(item => item.id === selectedProposalId) ?? null;
    if (!proposal) { notify('error', 'Select a proposal first.'); return; }
    setBusy('proposal-document');
    try {
      if (activeProposal && dirty) {
        if (activeProposal.status !== 'draft') throw new Error('This proposal has already been handled; local changes can’t be saved before export.');
        proposal = await saveProposalChanges(true);
        setBusy('proposal-document');
      }
      const document = await api.getProposalDocument(currentProject.id, proposal.id);
      const text = JSON.stringify(document, null, 2);
      setJsonText(text);
      setJsonDialogType('proposal');
      try {
        await navigator.clipboard.writeText(text);
        notify('success', 'Plan JSON copied. Confirmation info is for lookup only and never authorises execution on import.');
      } catch {
        setJsonDialog(true);
        notify('info', 'Clipboard unavailable; the plan JSON is open, select all in the text box to copy.');
      }
    } catch (error) {
      notify('error', `Failed to prepare plan JSON: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setBusy(null);
    }
  };

  const exportFile = async (kind: 'export' | 'annotations' | 'annotated') => {
    if (!currentProject) return;
    setMenuOpen(false); setBusy(kind);
    try {
      if (kind === 'export') await downloadBlob(api.projectFile(currentProject.id, 'export'), `${safeFilename(currentProject.name)}.png`);
      else if (kind === 'annotated') {
        if (dirty) await saveCurrentChanges();
        await downloadBlob(api.projectFile(currentProject.id, 'annotated.png'), `${safeFilename(currentProject.name)}-annotated.png`);
      }
      else {
        const blob = new Blob([await annotationText()], { type: 'application/json' });
        const url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url; link.download = `${safeFilename(currentProject.name)}.maskcanvas.json`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      notify('success', kind === 'export' ? 'PNG exported.' : kind === 'annotated' ? 'Annotated PNG exported with numbered regions.' : 'Annotation JSON exported (no image bytes included).');
    } catch (error) { notify('error', error instanceof Error ? error.message : 'Export failed.'); }
    finally { setBusy(null); }
  };

  const currentToolButtons = [
    { id: 'select' as Tool, label: 'Select', shortcut: 'V', icon: Cursor },
    { id: 'brush' as Tool, label: 'Brush', shortcut: 'B', icon: PaintBrush },
    { id: 'erase' as Tool, label: 'Erase', shortcut: 'E', icon: Eraser },
    { id: 'rect' as Tool, label: 'Rectangle', shortcut: 'R', icon: Rectangle },
    { id: 'magnetic' as Tool, label: 'Lasso', shortcut: 'L', icon: Magnet },
    { id: 'suggest' as Tool, label: 'Suggest', shortcut: 'G', icon: MagicWand },
    { id: 'move' as Tool, label: 'Move', shortcut: 'H', icon: Hand },
  ];

  useEffect(() => {
    const saveShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || page !== 'editor') return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        if (dirty && busy !== 'save' && busy !== 'proposal-save') void saveCurrentChanges().catch(() => { /* Save handlers report the error and preserve the draft. */ });
        return;
      }
      if (key === 'z' && !proposalReadOnly) {
        event.preventDefault();
        if (event.shiftKey) redoAnnotate();
        else undoAnnotate();
      }
    };
    window.addEventListener('keydown', saveShortcut);
    return () => window.removeEventListener('keydown', saveShortcut);
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement;
      if (target.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key.toLowerCase() === 'm' && page === 'editor') { setShowMasks(value => !value); return; }
      if ((event.key === '?' || (event.shiftKey && event.key === '/')) && page === 'editor') { event.preventDefault(); setShowCheatSheet(value => !value); return; }
      const keys: Record<string, Tool> = { v: 'select', b: 'brush', e: 'erase', r: 'rect', l: 'magnetic', g: 'suggest', h: 'move' };
      const next = keys[event.key.toLowerCase()];
      if (next && page === 'editor') { setTool(next); if (['brush', 'erase', 'magnetic', 'suggest'].includes(next)) setShowMasks(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page]);

  const saveStateLabel = busy === 'save' || busy === 'proposal-save' ? 'Saving…' : dirty ? activeProposal ? 'Proposal has unsaved changes' : 'Unsaved annotations' : activeProposal ? 'Proposal draft saved' : 'Saved';
  const executionJob = reviewProposal?.confirmation ? jobs.find(job => job.proposalId === reviewProposal.id && job.confirmationId === reviewProposal.confirmation?.id) ?? null : null;
  const pendingPlanSubmissionRecord = reviewProposal?.confirmation ? pendingPlanJobs.find(item => item.projectId === currentProject?.id && item.proposalId === reviewProposal.id && item.confirmationId === reviewProposal.confirmation?.id) ?? null : null;
  const pendingPlanSubmission = Boolean(pendingPlanSubmissionRecord);
  const confirmedGptTarget = reviewProposal?.confirmation?.processing;
  const configuredGptTarget = projectPermissions?.processing.gpt;
  const gptTargetMatchesConfirmation = Boolean(reviewProposal?.backend === 'gpt' && confirmedGptTarget
    && configuredGptTarget?.destination === confirmedGptTarget.destination
    && configuredGptTarget.modelId === confirmedGptTarget.modelId
    && capabilities?.gpt.available
    && capabilities.gpt.destination === confirmedGptTarget.destination
    && capabilities.gpt.modelId === confirmedGptTarget.modelId
    && projectPermissions?.remoteGenerationEnabled
    && currentProject?.baseVersionId === reviewProposal?.confirmation?.baseVersionId);
  const matchingGptGrants = gptTargetMatchesConfirmation && reviewProposal?.confirmation
    ? (projectPermissions?.grants ?? []).filter(grant => grant.purpose === 'generation'
      && grant.backend === 'gpt'
      && grant.destination === confirmedGptTarget?.destination
      && grant.baseVersionId === reviewProposal.confirmation?.baseVersionId
      && !grant.revokedAt
      && (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now())
      && (grant.maxJobs === undefined || grant.consumedJobs < grant.maxJobs))
    : [];
  const selectedGrantId = reviewProposal
    ? selectedExecutionGrant?.proposalId === reviewProposal.id ? selectedExecutionGrant.grantId : pendingPlanSubmissionRecord?.grantId ?? executionJob?.grantId ?? ''
    : '';
  const proposalReadOnly = Boolean(activeProposal && activeProposal.status !== 'draft');

  const requestHome = () => {
    if (dirty) setLeavePrompt(true);
    else { setPage('projects'); setTab('retouch'); }
  };

  const discardAndLeave = () => {
    if (currentProject) {
      setRegions(currentProject.regions); resetHistory(currentProject.regions, currentProject.regions[0]?.id ?? selectedRegionId);
      savedRegionsRef.current = JSON.stringify(currentProject.regions);
      setSelectedRegionId(currentProject.regions[0]?.id ?? null);
    }
    setActiveProposal(null);
    setProposalDraft(null);
    savedProposalDraftRef.current = '';
    setLeavePrompt(false);
    setPage('projects');
    setTab('retouch');
  };

  const saveAndLeave = async () => {
    try {
      await saveCurrentChanges();
      setLeavePrompt(false);
      setPage('projects');
      setTab('retouch');
    } catch { /* The current draft stays open and the save error is shown in the toast. */ }
  };

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (loading) {
    return <main className="boot-screen"><div className="brand-mark">M</div><span>Connecting to local workspace</span></main>;
  }

  if (!sessionReady) {
    return (
      <main className="boot-screen boot-error">
        <div className="boot-error-card">
          <WarningCircle size={36} />
          <h1>Can’t connect to Grok Studio</h1>
          <p>{sessionError || 'The local service is currently unavailable.'}</p>
          <button type="button" className="button button-dark" onClick={() => window.location.reload()}>Reconnect</button>
        </div>
      </main>
    );
  }

  const showProjects = page === 'projects';

  return (
    <div className="app-shell">
      {page !== 'editor' ? (
        <div className="home-layout">
          <aside className="home-sidebar">
            <button className="brand-lockup" type="button" onClick={() => setPage('projects')} aria-label="Grok Studio projects">
              <span className="brand-mark">G</span><span>Grok Studio</span>
            </button>
            <div className="side-nav">
              <button type="button" className={page === 'projects' ? 'side-nav-item active' : 'side-nav-item'} onClick={() => setPage('projects')}><ImageSquare size={20} />Photo projects</button>
              <button type="button" className={page === 'packages' ? 'side-nav-item active' : 'side-nav-item'} onClick={() => setPage('packages')}><FileCode size={20} />JSON handoff</button>
              <button type="button" className={page === 'settings' ? 'side-nav-item active' : 'side-nav-item'} onClick={() => setPage('settings')}><GearSix size={20} />Connections & settings</button>
            </div>
            <div className="side-bottom"><span className="local-indicator"><span />Local projects · originals always kept</span></div>
          </aside>

          <main className="home-main">
            {showProjects ? (
              <>
                <header className="home-header">
                  <div><div className="eyebrow">LOCAL PHOTO WORKSPACE</div><h1>Photo projects</h1><p>Start from a photo, or continue where you left off.</p></div>
                  <div className="home-actions">
                    <button type="button" className="button button-dark" onClick={() => photoInputRef.current?.click()} disabled={busy === 'import-photo'}><FolderSimplePlus size={18} />{busy === 'import-photo' ? 'Importing…' : 'Import photo'}</button>
                    <button type="button" className="button button-soft" onClick={loadDemo} disabled={busy === 'demo'}><Sparkle size={17} />{busy === 'demo' ? 'Loading demo…' : 'Try the demo photo'}</button>
                  </div>
                </header>
                <div className="mode-row" aria-label="How it works">
                  <div className="mode-item mode-selected"><span className="mode-icon amber"><PaintBrush size={22} /></span><div><strong>Manual markup</strong><span>Draw edit and keep regions by hand</span></div><span className="mode-note">Available now</span></div>
                  <div className="mode-item"><span className="mode-icon sage"><ArrowsLeftRight size={22} /></span><div><strong>Collaborative editing</strong><span>Share regions and candidates once an agent is connected</span></div><span className="mode-note">Needs an external agent</span></div>
                  <div className="mode-item"><span className="mode-icon gray"><Sparkle size={22} /></span><div><strong>Autonomous editing</strong><span>Vision features depend on this machine’s setup</span></div><span className="mode-note">See Settings for capability status</span></div>
                </div>
                <section className="project-section">
                  <div className="section-heading"><h2>Recent edits</h2><span className="section-rule" /><button type="button" className="text-button" onClick={() => packageInputRef.current?.click()}><UploadSimple size={16} />Import annotation JSON</button></div>
                  {projects.length ? (
                    <div className="project-grid">
                      {projects.map(project => (
                        <button type="button" className="project-card" key={project.id} onClick={() => void openProject(project.id)} disabled={busy === 'open'}>
                          <div className="project-thumb">{assetThumb(project.id, project.baseAsset, `${project.name} original`)}</div>
                          <div className="project-card-meta"><div><strong>{project.name}</strong><span>{project.versionCount} versions · {project.regionCount} annotations</span></div><DotsThree size={22} /></div>
                          <div className="project-card-foot"><span>{formatDimensions(project.width, project.height)}</span><span>{formatDate(project.updatedAt)}</span></div>
                        </button>
                      ))}
                      <button type="button" className="new-project-card" onClick={() => photoInputRef.current?.click()}><Plus size={22} /><strong>Import another photo</strong><span>JPEG or PNG</span></button>
                    </div>
                  ) : projectsLoading ? (
                    <div className="empty-projects project-loading"><div className="empty-project-art"><Clock size={28} /></div><h2>Loading local projects</h2><p>Projects will appear here once the list loads.</p></div>
                  ) : (
                    <div className="empty-projects" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) { setBusy('import-photo'); void createFromPhoto(file).then(() => notify('success', 'Photo imported as a local project.')).catch(error => notify('error', error instanceof Error ? error.message : 'Photo import failed.')).finally(() => setBusy(null)); } }}>
                      <div className="empty-project-art"><ImageSquare size={36} weight="light" /></div>
                      <h2>No photo projects yet</h2>
                      <p>Drop in a JPEG or PNG, or start with the demo photo.</p>
                      <div className="empty-actions"><button type="button" className="button button-dark" onClick={() => photoInputRef.current?.click()}><FolderSimplePlus size={17} />Import photo</button><button type="button" className="button button-soft" onClick={loadDemo}><Sparkle size={17} />Try the demo photo</button></div>
                      <span className="drop-hint">Photos are stored in the local workspace · originals are never overwritten</span>
                    </div>
                  )}
                </section>
                <footer className="home-footer"><span>Grok Studio</span><span>Local editing core connected · unconfigured capabilities are never shown as available</span></footer>
              </>
            ) : page === 'packages' ? (
              <section className="home-subpage">
                <div className="eyebrow">JSON WORKFLOW</div><h1>JSON handoff</h1><p>Exchange regions, intents, keep areas and image references as one JSON document. Photos stay in the workspace; no ZIP needed.</p>
                <div className="package-actions">
                  <button type="button" className="package-drop" onClick={() => packageInputRef.current?.click()}><FileCode size={34} /><strong>Import annotation or plan JSON</strong><span>Loaded after checking the image and version. Plans always arrive as a new draft and never generate directly.</span><em><UploadSimple size={16} />Choose JSON file</em></button>
                  {currentProject && <button type="button" className="package-drop package-export" onClick={() => void showAnnotationJson()} disabled={busy === 'annotations'}><CloudArrowDown size={34} /><strong>View / copy current JSON</strong><span>{currentProject.name} · image reference, original-pixel regions and intents</span><em><FileCode size={16} />View JSON</em></button>}
                </div>
                <label className="field-label json-paste-label">Paste JSON returned by an agent<textarea className="json-paste" value={jsonImportText} onChange={e => setJsonImportText(e.target.value)} placeholder="Paste maskcanvas.annotations or maskcanvas.proposal JSON…" spellCheck={false} /></label>
                <div className={`json-rebind-option ${currentProject ? '' : 'unavailable'}`}>
                  <label><input type="checkbox" checked={rebindJsonToCurrentPhoto} disabled={!currentProject || busy === 'import-annotations'} onChange={event => setRebindJsonToCurrentPhoto(event.target.checked)} /><span><strong>Bind this JSON to the current photo</strong><small>Creates a new proposal after checking the canonical image pixel hash; imported confirmation status is never carried over. This must be ticked for every JSON separately.</small></span></label>
                  {currentProject ? <div className="json-rebind-target">Target photo:<strong>{currentProject.name}</strong> · {formatDimensions(currentProject.width, currentProject.height)} · base {currentProject.baseVersionId}</div> : <div className="json-rebind-target">Import or open the target photo project first; there’s no photo to bind to yet.</div>}
                </div>
                <button type="button" className="button button-dark" disabled={!jsonImportText.trim() || busy === 'import-annotations'} onClick={() => void pasteAnnotationJson()}>Load for review</button>
                <div className="privacy-note"><ShieldCheck size={20} /><span>JSON is not the photo itself. By default an import requires the same workspace, image hash and version. To bind across devices, import the target photo first and then tick the option above. The server verifies the canonical base image hash; it never assumes photos match by size, never reads files by JSON path, and never uploads images.</span></div>
              </section>
            ) : (
              <section className="home-subpage settings-page">
                <div className="eyebrow">CAPABILITY STATUS</div><h1>Connections & settings</h1><p>These statuses come straight from this machine’s capability API; unconfigured services are never shown as online.</p>
                <div className="settings-card"><div className="settings-card-head"><div><strong>Processing capabilities</strong><span>Devices and services are checked separately; remote privacy boundaries are not inferred.</span></div><span className="settings-tag">Local report</span></div>
                  <CapabilityLine label="Local editing core" available={capabilities?.localCore ?? null} loading={capabilitiesLoading} reason={capabilitiesError || undefined} />
                  <CapabilityLine label="Qwen Image · local candidate generation" available={capabilities?.qwen.available ?? null} loading={capabilitiesLoading} reason={capabilities?.qwen.reason ?? (capabilitiesError || undefined)} />
                  <CapabilityLine label="GPT Image · candidate generation" available={capabilities?.gpt.available ?? null} loading={capabilitiesLoading} reason={capabilities?.gpt.reason ?? (capabilitiesError || undefined)} />
                  <CapabilityLine label="Vision recognition" available={capabilities?.vision.available ?? null} loading={capabilitiesLoading} reason={capabilities?.vision.reason ?? (capabilitiesError || undefined)} />
                </div>
                <div className="settings-note"><Info size={19} /><p>Agent connections (Codex, WorkBuddy, Qoder, etc.) are managed by each client. This version has no built-in account or connection detection, so it never shows fake connect buttons or success states.</p></div>
              </section>
            )}
          </main>
        </div>
      ) : currentProject ? (
        <div className="editor-layout">
          <header className="editor-topbar">
            <button type="button" className="editor-brand" aria-label="Back to projects" onClick={requestHome}><span className="brand-mark">G</span><span>Grok Studio</span></button>
            <span className="header-divider" />
            <button type="button" className="project-crumb" onClick={requestHome}>{currentProject.name}<CaretDown size={14} /></button>
            <nav className="editor-tabs" aria-label="Workspace">
              <button type="button" className={tab === 'retouch' ? 'editor-tab active' : 'editor-tab'} onClick={() => setTab('retouch')} disabled={Boolean(activeProposal)}>Edit</button>
              <button type="button" className={tab === 'annotate' ? 'editor-tab active' : 'editor-tab'} onClick={() => setTab('annotate')} disabled={Boolean(activeProposal)}>Annotate</button>
              <button type="button" className={tab === 'grok' ? 'editor-tab active grok-tab' : 'editor-tab grok-tab'} onClick={() => setTab('grok')} disabled={Boolean(activeProposal)}>Grok</button>
              <button type="button" className={tab === 'collab' ? 'editor-tab active' : 'editor-tab'} onClick={() => setTab('collab')}>Collaborate</button>
              <button type="button" className={tab === 'jobs' ? 'editor-tab active' : 'editor-tab'} onClick={() => setTab('jobs')} disabled={Boolean(activeProposal)}>Tasks{(hasPendingJob || jobs.some(job => ['queued', 'running', 'reconciling'].includes(job.status))) && <span className="tab-live-dot" />}</button>
            </nav>
            <div className="save-state"><span className={`save-dot ${dirty ? 'is-dirty' : ''}`} />{saveStateLabel}</div>
            <button type="button" className={`cheat-toggle pencil-toggle ${pencilOnly ? 'active' : ''}`} aria-pressed={pencilOnly} title="Palm rejection: when on, only Apple Pencil draws and fingers pan / pinch-zoom" onClick={() => setPencilOnly(!pencilOnly)}><PencilSimpleLine size={17} /><span>Pencil only</span></button>
            <button type="button" className={`cheat-toggle ${showCheatSheet ? 'active' : ''}`} aria-expanded={showCheatSheet} aria-controls="cheat-sheet" title="Shortcuts (?)" onClick={() => setShowCheatSheet(v => !v)}><Keyboard size={17} /><span>Shortcuts</span></button>
            {dirty && <button type="button" className="save-top-button" onClick={() => void saveCurrentChanges().catch(() => { /* Save handlers report the conflict or request error. */ })} disabled={busy === 'save' || busy === 'proposal-save'}>{activeProposal ? 'Save proposal changes' : 'Save annotations'}</button>}
            {!activeProposal && <div className="export-menu-wrap">
              <button type="button" className="button button-dark export-trigger" onClick={() => setMenuOpen(open => !open)}><span>Export</span><CaretDown size={15} /></button>
              {menuOpen && <div className="export-menu"><button type="button" onClick={() => void exportFile('export')}><ImageSquare size={17} />Export accepted PNG</button><button type="button" onClick={() => void exportFile('annotated')}><ImageSquare size={17} />Export annotated PNG (numbered #1, #2…)</button><button type="button" onClick={() => void showAnnotationJson()}><FileCode size={17} />View / copy annotation JSON</button><button type="button" onClick={() => void exportFile('annotations')}><DownloadSimple size={17} />Export annotation JSON</button><button type="button" onClick={() => packageInputRef.current?.click()}><UploadSimple size={17} />Import annotation JSON</button></div>}
            </div>}
          </header>

          <div className="editor-body">
            <aside className="tool-rail" aria-label="Canvas tools">
              <div className="rail-tools">
                {currentToolButtons.map(item => {
                  const Icon = item.icon;
                  return <button type="button" key={item.id} className={tool === item.id || item.id === 'magnetic' && ['polygon', 'lasso'].includes(tool) ? 'rail-tool active' : 'rail-tool'} onClick={() => { setTool(item.id); if (['brush', 'erase', 'magnetic', 'suggest'].includes(item.id)) setShowMasks(true); }} title={`${item.label} (${item.shortcut})`} aria-label={`${item.label} tool, shortcut ${item.shortcut}`} disabled={proposalReadOnly}><Icon size={20} /><span>{item.label}</span><small>{item.shortcut}</small></button>;
                })}
              </div>
              <div className="rail-bottom">
                <button type="button" className="rail-tool" disabled={proposalReadOnly || !annotateHistoryRef.current?.canUndo} onClick={undoAnnotate} title="Undo annotation (⌘Z)" aria-label="Undo annotation"><ArrowUUpLeft size={19} /><span>Undo</span><small>⌘Z</small></button>
                <button type="button" className="rail-tool" disabled={proposalReadOnly || !annotateHistoryRef.current?.canRedo} onClick={redoAnnotate} title="Redo annotation (⇧⌘Z)" aria-label="Redo annotation"><ArrowUUpLeft size={19} style={{ transform: 'scaleX(-1)' }} /><span>Redo</span><small>⇧⌘Z</small></button>
                <span className="history-tick" hidden>{historyTick}</span>
              </div>
            </aside>

            <main className="workspace">
              {activeProposal && <div className="proposal-mode-banner" role="status"><span><strong>{activeProposal.status === 'draft' ? 'Reviewing a proposal draft' : activeProposal.status === 'confirmed' ? 'Confirmed proposal snapshot' : activeProposal.status === 'stale' ? 'Stale proposal snapshot' : 'Cancelled proposal snapshot'}</strong><small>{activeProposal.title} · {activeProposal.status === 'draft' ? 'Canvas edits only go into this proposal, not the main annotations' : 'This is a read-only proposal snapshot'}</small></span><button type="button" className="button button-outline" onClick={requestProposalExit} disabled={busy === 'proposal-exit'}>Exit proposal and view annotations</button></div>}
              <div className={isComparing ? (compareMode === 'side' ? 'canvas-compare' : 'canvas-wrap review-wrap') : 'canvas-wrap'}>
                {isComparing && compareMode === 'side' ? (
                  <>
                    <div className="compare-pane"><span className="compare-label">{comparisonLabel}</span><CanvasEditor imageUrl={baseUrl} width={currentProject.width} height={currentProject.height} regions={[]} activeRegionId={null} annotationKind="edit" tool="select" brushSize={brushSize} showMasks={false} onShape={() => {}} /></div>
                    <div className="compare-pane"><span className="compare-label">{selectedVersion?.name || 'Current version'}</span><CanvasEditor imageUrl={displayUrl} width={currentProject.width} height={currentProject.height} regions={regions} activeRegionId={selectedRegionId} annotationKind={annotationKind} tool="select" brushSize={brushSize} showMasks={showMasks} onShape={() => {}} /></div>
                    <button type="button" className="compare-close" onClick={() => setIsComparing(false)}><X size={16} />Exit comparison</button>
                  </>
                ) : isComparing ? (
                  <ReviewCompare
                    baseUrl={baseUrl}
                    candidateUrl={displayUrl}
                    width={currentProject.width}
                    height={currentProject.height}
                    mode={compareMode}
                    validation={selectedVersion?.validation}
                    baseLabel={comparisonLabel}
                    candidateLabel={selectedVersion?.name || 'Current version'}
                    onExit={() => setIsComparing(false)}
                  />
                ) : (
                  <CanvasEditor imageUrl={displayUrl} width={currentProject.width} height={currentProject.height} regions={regions} activeRegionId={selectedRegionId} annotationKind={annotationKind} tool={tool} brushSize={brushSize} showMasks={showMasks} onShape={proposalReadOnly ? () => {} : addShape} pencilOnly={pencilOnly} overlay={showMasks ? badgeOverlay : undefined} onPenDetected={() => { if (pencilOnlyPref === null) { setPencilOnly(true); notify('success', 'Apple Pencil detected: palm rejection is on. Fingers now pan and pinch-zoom; toggle “Pencil only” in the top bar.'); } }} onToolChange={setTool} onBrushSizeChange={setBrushSize} onRegionSelect={id => { const region = regions.find(item => item.id === id); setSelectedRegionId(id); if (region) setAnnotationKind(region.kind); }} />
                )}
              </div>
              <div className="canvas-statusbar"><span>{formatDimensions(currentProject.width, currentProject.height)} · sRGB / 8 bit</span><span>{dirty ? 'Annotations have unsaved changes' : 'Saved locally'} · original always kept</span></div>
              <section className="version-strip" aria-label="Version history">
                <div className="version-strip-head"><span>Version</span><span className="version-count">{currentProject.versions.length}</span></div>
                <div className="version-items">
                  {currentProject.versions.map(version => (
                    <button type="button" className={version.id === selectedVersionId ? 'version-card selected' : 'version-card'} key={version.id} onClick={() => { setSelectedVersionId(version.id); setIsComparing(false); }}>
                      <span className="version-image">{assetThumb(currentProject.id, version.asset, version.name)}</span>
                      <strong>{version.status === 'source' ? 'Original' : version.name || (version.status === 'accepted' ? 'Accepted' : 'Candidate')}</strong>
                      <small>{version.status === 'accepted' ? 'Accepted' : version.status === 'candidate' ? 'Candidate awaiting review' : version.status === 'rejected' ? 'Rejected' : 'Base'}</small>
                    </button>
                  ))}
                  <div className="compare-controls">
                    <button type="button" className="compare-button" disabled={!baseUrl || selectedVersionId === comparisonVersion?.id} onClick={() => { setIsComparing(value => !value); setShowMasks(false); if (!isComparing) setCompareMode('side'); }}><ArrowsLeftRight size={17} />{isComparing ? 'Exit comparison' : `Compare ${comparisonLabel}`}</button>
                    {isComparing && (
                      <div className="compare-mode-switch" role="group" aria-label="Compare mode">
                        <button type="button" className={compareMode === 'side' ? 'active' : ''} onClick={() => setCompareMode('side')} title="Side by side"><ArrowsLeftRight size={14} />Side by side</button>
                        <button type="button" className={compareMode === 'wipe' ? 'active' : ''} onClick={() => setCompareMode('wipe')} title="Wipe slider"><CircleHalf size={14} />Wipe</button>
                        <button type="button" className={compareMode === 'diff' ? 'active' : ''} onClick={() => setCompareMode('diff')} title="Difference heatmap"><Path size={14} />Difference</button>
                      </div>
                    )}
                  </div>
                </div>
              </section>
            </main>

            <aside className="inspector">
              {activeProposal || tab === 'collab' ? (
                <ProposalReview
                  proposals={proposals}
                  selectedProposalId={selectedProposalId}
                  selectedProposal={selectedProposal}
                  activeProposal={activeProposal}
                  draft={proposalDraft}
                  regions={regions}
                  selectedRegion={selectedRegion}
                  selectedRegionId={selectedRegionId}
                  annotationKind={annotationKind}
                  tool={tool}
                  brushSize={brushSize}
                  projectRevision={currentProject.revision}
                  loading={proposalsLoading}
                  dirty={dirty}
                  busy={busy}
                  error={proposalError}
                  qwenAvailable={Boolean(capabilities?.qwen.available)}
                  qwenReason={capabilities?.qwen.reason || capabilitiesError}
                  gptAvailable={Boolean(projectPermissions?.remoteGenerationEnabled && capabilities?.gpt.available && capabilities.gpt.destination && capabilities.gpt.modelId && projectPermissions.processing.gpt?.destination === capabilities.gpt.destination && projectPermissions.processing.gpt.modelId === capabilities.gpt.modelId)}
                  gptReason={capabilities?.gpt.reason || capabilitiesError}
                  gptExecutionAvailable={gptTargetMatchesConfirmation}
                  projectId={currentProject.id}
                  currentBaseVersionId={currentProject.baseVersionId}
                  imageWidth={currentProject.width}
                  imageHeight={currentProject.height}
                  pendingPlanSubmission={pendingPlanSubmission}
                  executionStorageAvailable={!pendingPlanJobsError}
                  executionBusy={busy === 'plan-job'}
                  executionError={planExecutionError || pendingPlanJobsError}
                  executionJob={executionJob}
                  permissions={projectPermissions}
                  permissionsLoading={permissionsLoading}
                  permissionsError={permissionsError}
                  permissionCreating={permissionCreating}
                  busyGrantId={busyGrantId}
                  selectedGrantId={selectedGrantId}
                  matchingGptGrants={matchingGptGrants}
                  onRefresh={() => { void refreshProposals(currentProject.id); }}
                  onSelect={id => { void selectProposal(id); }}
                  onStartEditing={startProposalEditing}
                  onCancel={proposal => { void cancelProposal(proposal); }}
                  onDraftChange={updateProposalDraft}
                  onToggleSuggestion={toggleProposalSuggestion}
                  onAnnotationKindChange={setAnnotationKind}
                  onRegionSelect={region => { setSelectedRegionId(region.id); setAnnotationKind(region.kind); }}
                  onAddRegion={addRegion}
                  onUpdateRegion={updateRegion}
                  onDeleteRegion={deleteRegion}
                  onBrushSizeChange={setBrushSize}
                  onSave={() => { void saveProposalChanges().catch(() => { /* The proposal editor reports and preserves conflicts. */ }); }}
                  onConfirm={() => { void confirmProposal(); }}
                  onExecute={() => { void executeConfirmedPlan(); }}
                  onCopyDocument={() => { void copyProposalDocument(); }}
                  onPermissionRefresh={() => { void refreshProjectPermissions(currentProject.id).catch(() => { /* The permission panel displays the error. */ }); }}
                  onCreatePermission={input => { void createProjectPermission(input); }}
                  onRevokePermission={grant => { void revokeProjectPermission(grant); }}
                  onSelectGrant={grantId => { if (reviewProposal) setSelectedExecutionGrant({ proposalId: reviewProposal.id, grantId }); }}
                  onExit={requestProposalExit}
                />
              ) : tab === 'grok' ? (
                <GrokPanel
                  project={currentProject}
                  regions={regions}
                  numbered={numberedRegions}
                  selectedRegionId={selectedRegionId}
                  readOnly={proposalReadOnly}
                  onSelectRegion={id => { const region = regions.find(item => item.id === id); setSelectedRegionId(id); if (region) setAnnotationKind(region.kind); }}
                  onIntentChange={(id, intent) => updateRegion(id, { intent: intent.slice(0, 2000) }, { recordHistory: false })}
                  notify={notify}
                  footer={(context, flush) => <GrokSend
                    project={currentProject}
                    context={context}
                    disabledReason={activeProposal ? 'Finish or leave the collaboration plan first.' : undefined}
                    flushBrief={flush}
                    prepare={async () => (dirty ? await saveAnnotations() : currentProject)}
                    onResult={(project, versionId) => { replaceProject(project, versionId ?? undefined); if (versionId) { setShowMasks(false); setCompareMode('wipe'); setIsComparing(true); } }}
                    onReview={versionId => { setSelectedVersionId(versionId); setShowMasks(false); setCompareMode('wipe'); setIsComparing(true); }}
                    onAccept={version => void acceptCandidate(version)}
                    notify={notify}
                  />}
                />
              ) : tab === 'jobs' ? (
                <div className="inspector-scroll jobs-inspector">
                  <div className="inspector-heading"><div className="eyebrow">PROJECT JOBS</div><h2>Local tasks</h2><p>Statuses come from this project’s real server tasks.</p></div>
                  <button type="button" className="button button-outline full-button" onClick={() => { void refreshJobs(); refreshPendingJobs(currentProject.id); }}><Clock size={17} />Refresh tasks</button>
                  {pendingJobsError && <p className="job-error">Pending record unreadable:{pendingJobsError}</p>}
                  {pendingPlanJobsError && <p className="job-error">Plan task idempotency record unreadable:{pendingPlanJobsError}</p>}
                  {pendingPlanJobs.filter(item => !item.jobId || !jobs.some(job => job.id === item.jobId)).map(submission => (
                    <article className="job-card pending-job-card" key={`${submission.projectId}:${submission.proposalId}:${submission.confirmationId}`}>
                      <div className="job-card-head"><span className="job-state state-reconciling"><span />Plan submission pending verification</span><small>Confirmed</small></div>
                      <strong>Suggest {submission.proposalId.slice(0, 8)}</strong>
                      <div className="job-meta">Confirmation {submission.confirmationId.slice(0, 8)} · original idempotency key {submission.idempotencyKey.slice(0, 8)}…</div>
                      <button type="button" className="button button-outline full-button" onClick={() => { void selectProposal(submission.proposalId); setTab('collab'); }}>Return to the plan and verify with the original idempotency key</button>
                    </article>
                  ))}
                  {pendingJobs.map(submission => (
                    <article className="job-card pending-job-card" key={`${submission.projectId}:${submission.revision}:${submission.regionId}`}>
                      <div className="job-card-head"><span className="job-state state-reconciling"><span />Submission pending verification</span><small>Revision {submission.revision}</small></div>
                      <strong>{regions.find(region => region.id === submission.regionId)?.name ?? `Region ${submission.regionId.slice(0, 7)}`}</strong>
                      <div className="job-meta">Original idempotency key {submission.idempotencyKey.slice(0, 8)}… · key won’t change until confirmed</div>
                      <button type="button" className="button button-outline full-button" onClick={() => void verifyPendingJob(submission)} disabled={busy === 'job-check' || busy === 'job'}>{busy === 'job-check' ? 'Verifying…' : 'Verify with original request'}</button>
                    </article>
                  ))}
                  {jobs.length ? <div className="job-list">{jobs.map(job => (
                    <article className="job-card" key={job.id}>
                      <div className="job-card-head"><span className={`job-state state-${job.status}`}><span />{jobLabel(job.status)}</span><small>{formatDate(job.updatedAt)}</small></div>
                      <strong>{job.proposalId ? `Confirmed plan · ${job.regionIds?.length ?? 0} edit regions` : regions.find(region => region.id === job.regionId)?.name ?? `Region ${job.regionId.slice(0, 7)}`}</strong>
                      <div className="job-meta">Tasks {job.id.slice(0, 8)}{job.proposalId ? ` · proposal ${job.proposalId.slice(0, 8)}` : ` · revision ${job.annotationRevision}`}</div>
                      {job.proposalId && job.stepCount && <div className="plan-job-progress"><div className="plan-job-progress-track" role="progressbar" aria-label="Plan generation progress" aria-valuemin={0} aria-valuemax={job.stepCount} aria-valuenow={job.completedStepCount ?? 0}><span style={{ width: `${Math.round(Math.min(job.completedStepCount ?? 0, job.stepCount) / job.stepCount * 100)}%` }} /></div><small>{job.status === 'candidate' ? `Step ${job.stepCount}/${job.stepCount} · all done` : job.status === 'queued' ? `Waiting for step ${Math.max(1, (job.stepIndex ?? 0) + 1)}/${job.stepCount} step` : `Step ${Math.max(1, (job.stepIndex ?? 0) + 1)}/${job.stepCount}`}</small></div>}
                      {job.waitReason && <p className="helper-text" role="status">{job.waitReason}</p>}
                      {job.error && <p className="job-error">{job.error}</p>}
                      {job.versionId && <button type="button" className="text-button" onClick={() => { setSelectedVersionId(job.versionId ?? null); if (job.proposalId) setTab('retouch'); }}>View linked version</button>}
                    </article>
                  ))}</div> : <div className="empty-inline"><Clock size={24} /><strong>No tasks for this project yet</strong><span>After you submit a local candidate task, its real status shows here.</span></div>}
                  <div className="panel-separator" />
                  <CapabilityLine label="Qwen Image · local" available={capabilities?.qwen.available ?? null} loading={capabilitiesLoading} reason={capabilities?.qwen.reason ?? (capabilitiesError || undefined)} />
                  <button type="button" className="button button-dark full-button" disabled={!capabilities?.qwen.available || hasPendingJob || Boolean(pendingJobsError) || busy === 'job' || !selectedRegion || selectedRegion.kind !== 'edit' || !selectedRegion.shapes.length} onClick={() => void startLocalJob()}><Sparkle size={17} />{hasPendingJob ? 'Verify the pending task first' : busy === 'job' ? 'Submitting…' : 'Save and generate a candidate for this region'}</button>
                  {capabilitiesLoading && <p className="helper-text">Reading local capability status; task submission is temporarily unavailable.</p>}
                  {!capabilitiesLoading && !capabilities?.qwen.available && <p className="helper-text">Local Qwen is unavailable. You can import an external candidate image and the local service will check its scope.</p>}
                  {selectedRegion?.kind === 'edit' && !selectedRegion.shapes.length && <p className="helper-text">Draw an edit region on the canvas first.</p>}
                </div>
              ) : (
                <div className="inspector-scroll">
                  <div className="inspector-heading"><h2>{tab === 'annotate' ? 'Fine annotation' : selectedRegion?.name ?? 'Current edit'}</h2><p>{tab === 'annotate' ? 'Mark the areas to edit and the areas to protect separately.' : 'Only the selected regions are changed; the photo keeps its natural look.'}</p></div>
                  {tab === 'annotate' && <div className="annotation-switch" role="group" aria-label="Annotation type">
                    <button type="button" className={annotationKind === 'edit' ? 'active edit-choice' : ''} onClick={() => { setAnnotationKind('edit'); if (selectedRegion && selectedRegion.kind !== 'edit') updateRegion(selectedRegion.id, { kind: 'edit' }); }}>Edit area</button>
                    <button type="button" className={annotationKind === 'keep' ? 'active keep-choice' : ''} onClick={() => { setAnnotationKind('keep'); if (selectedRegion && selectedRegion.kind !== 'keep') updateRegion(selectedRegion.id, { kind: 'keep' }); }}><LockKey size={15} />Keep area</button>
                  </div>}
                  <div className="region-section">
                    <div className="panel-label-row"><span>Regions</span><span>{regions.length}</span></div>
                    <div className="region-list">
                      {regions.map(region => (
                        <div className={selectedRegionId === region.id ? `region-item selected ${region.kind}` : `region-item ${region.kind}`} key={region.id}>
                          <button type="button" className="region-select" onClick={() => { setSelectedRegionId(region.id); setAnnotationKind(region.kind); }}>
                            <span className={`region-number-chip ${region.kind}`} style={{ background: tagById.get(region.id)?.color }} aria-label={`Region ${tagById.get(region.id)?.tag}`}>{tagById.get(region.id)?.tag}</span>
                            <span className="region-main"><strong>{region.name}</strong><small>{region.kind === 'edit' ? 'Edit region' : 'Keep region'} · {region.shapes.length} shapes</small></span>
                            {selectedRegionId === region.id && <Check size={16} />}
                          </button>
                          {selectedRegionId === region.id && <span className="region-order"><button type="button" aria-label={`Move ${region.name} up (renumber)`} title="Move up / renumber" disabled={regions[0]?.id === region.id} onClick={() => moveRegion(region.id, -1)}>▲</button><button type="button" aria-label={`Move ${region.name} down (renumber)`} title="Move down / renumber" disabled={regions.at(-1)?.id === region.id} onClick={() => moveRegion(region.id, 1)}>▼</button></span>}
                          {selectedRegionId === region.id && <button type="button" className="region-delete" aria-label={`Delete ${region.name}`} onClick={() => deleteRegion(region.id)}><X size={14} /></button>}
                        </div>
                      ))}
                    </div>
                    <div className="region-add-row"><button type="button" onClick={() => addRegion('edit')}><Plus size={15} />New edit region</button><button type="button" onClick={() => addRegion('keep')}><LockKey size={14} />New keep region</button></div>
                    {overlappingEditNames(regions).length > 0 && <p className="overlap-hint" role="status">Edit region bounding boxes overlap:{overlappingEditNames(regions).slice(0, 3).join('; ')}. Run multiple intents step by step rather than blindly merging prompts.</p>}
                  </div>
                  {selectedRegion ? (
                    <>
                      <div className="panel-separator" />
                      {tab === 'annotate' && <label className="field-label">Region name<input value={selectedRegion.name} maxLength={64} onChange={event => updateRegion(selectedRegion.id, { name: event.target.value })} /></label>}
                      <label className="field-label intent-label">Region intent<textarea value={selectedRegion.intent} maxLength={2000} placeholder={selectedRegion.kind === 'edit' ? 'Describe what to change and which details to keep…' : 'Describe what this region should protect…'} onChange={event => updateRegion(selectedRegion.id, { intent: event.target.value })} dir="auto" /><span className="field-count">{selectedRegion.intent.length}/2000</span></label>
                      <MicButton value={selectedRegion.intent} onChange={value => updateRegion(selectedRegion.id, { intent: value.slice(0, 2000) })} lang={speechLang} label={`intent for ${tagById.get(selectedRegion.id)?.tag ?? ''} ${selectedRegion.name}`} disabled={proposalReadOnly} compact />
                      {tab === 'annotate' && selectedRegion.kind === 'edit' && <RegionContextControl region={selectedRegion} width={currentProject.width} height={currentProject.height} onChange={context => updateRegion(selectedRegion.id, { context })} />}
                      {tab === 'annotate' && <div className="slider-field"><div className="slider-heading"><label htmlFor="feather-range">Inward feather</label><span>{selectedRegion.feather} px</span></div><input id="feather-range" type="range" min="0" max="64" value={selectedRegion.feather} onChange={event => updateRegion(selectedRegion.id, { feather: Number(event.target.value) })} /><small>The canvas previews the real soft edge live; server compositing also feathers inward and never widens the authorised area.</small></div>}
                      {tab === 'annotate' && <div className="morph-tools" aria-label="Selection morphology">
                        <div className="slider-heading"><span>Refine selection</span><span>Radius {morphRadius} px</span></div>
                        <input aria-label="Grow/shrink radius" type="range" min="1" max="32" value={morphRadius} onChange={event => setMorphRadius(Number(event.target.value))} />
                        <div className="morph-actions">
                          <button type="button" className="button button-outline morph-button" disabled={proposalReadOnly || !selectedRegion.shapes.length} onClick={() => applyMorphology('expand')} title="Grow selection"><ArrowsOut size={15} />Grow</button>
                          <button type="button" className="button button-outline morph-button" disabled={proposalReadOnly || !selectedRegion.shapes.length} onClick={() => applyMorphology('contract')} title="Shrink selection"><ArrowsIn size={15} />Shrink</button>
                          <button type="button" className="button button-outline morph-button" disabled={proposalReadOnly} onClick={() => applyMorphology('invert')} title="Invert"><Path size={15} />Invert</button>
                        </div>
                        <small>Grow / shrink / invert only change the current region’s shape; they never touch the photo’s pixels or the E/K hard-protection rules.</small>
                      </div>}
                      {(tool === 'brush' || tool === 'erase') && <div className="slider-field brush-setting"><div className="slider-heading"><label htmlFor="brush-range">{tool === 'erase' ? 'Eraser size' : 'Brush size'}</label><span>{brushSize} px</span></div><input id="brush-range" type="range" min="1" max="512" value={brushSize} onChange={event => setBrushSize(Number(event.target.value))} /></div>}
                      {tab === 'retouch' ? <div className="local-preview-section"><h3>Local preview</h3><div className="local-preview-pair"><div><RegionPreview imageUrl={baseUrl} region={selectedRegion} width={currentProject.width} height={currentProject.height} /><span>Original</span></div><div><RegionPreview imageUrl={displayUrl} region={selectedRegion} width={currentProject.width} height={currentProject.height} /><span>{selectedVersion?.status === 'source' ? 'Current version' : selectedVersion?.status === 'candidate' ? 'Candidate' : selectedVersion?.status === 'rejected' ? 'Rejected' : 'Accepted'}</span></div></div><button type="button" className="text-button" onClick={() => setTab('annotate')}>Fine-tune selection</button></div> : <div className="mask-legend"><div><span className="region-swatch edit" /> <span><strong>E · Edit area</strong><small>Amber areas may change; feathering only goes inward</small></span></div><div><span className="region-swatch keep"><LockKey size={12} /></span><span><strong>K · Keep area</strong><small>Blue hatched areas stay unchanged</small></span></div><div><span className="region-swatch context" /> <span><strong>C · Context area</strong><small>Dashed box is for the model to look at only; it doesn’t authorise edits</small></span></div></div>}
                    </>
                  ) : <div className="empty-inline empty-region"><PaintBrush size={24} /><strong>No regions yet</strong><span>Draw on the photo with the brush, rectangle or lasso, or press G for a suggested selection and refine it.</span><div className="empty-actions"><button type="button" className="button button-outline" onClick={() => { addRegion(annotationKind); setTool('suggest'); }}>Suggested selection</button><button type="button" className="text-button" onClick={() => addRegion(annotationKind)}>Empty {annotationKind === 'edit' ? 'edit' : 'keep'} region</button></div></div>}
                  <div className="panel-separator" />
                  <div className="display-row"><span>Show annotation masks <small className="shortcut-inline">M</small></span><button type="button" className={`switch ${showMasks ? 'on' : ''}`} role="switch" aria-checked={showMasks} onClick={() => setShowMasks(value => !value)} aria-label="Show annotation masks, shortcut M"> <span /></button></div>
                  <div className="annotation-actions">
                    <button type="button" className="button button-dark full-button" onClick={() => void saveAnnotations().catch(() => { /* saveAnnotations reports the conflict or request error. */ })} disabled={!dirty || busy === 'save'}>{busy === 'save' ? 'Saving…' : 'Save annotations'}<span className="button-shortcut">⌘ S</span></button>
                    {dirty && <div className="dirty-explain"><Info size={15} />Annotations aren’t saved yet; they’ll be saved and the revision frozen before a task is submitted.</div>}
                    {currentProject && dirty && <div className="conflict-help">If the server reports a revision conflict, your local changes stay on this page and never silently overwrite the server’s annotations.</div>}
                  </div>
                </div>
              )}
              {tab !== 'jobs' && tab !== 'collab' && tab !== 'grok' && <div className="inspector-bottom">
                {selectedVersion?.status === 'candidate' ? (
                  <div className="candidate-validation">
                    <div className="validation-heading"><span>Candidate scope check</span><span className={selectedVersion.validation?.passed ? 'validation-result passed' : selectedVersion.validation ? 'validation-result failed' : 'validation-result unknown'}>{selectedVersion.validation ? selectedVersion.validation.passed ? 'passed' : 'failed' : 'not returned'}</span></div>
                    {selectedVersion.validation ? (
                      <>
                        <div className={`protect-zero-chip ${selectedVersion.validation.protectedChangedPixels === 0 ? 'ok' : 'bad'}`} role="status">
                          Keep-area changes <strong>{selectedVersion.validation.protectedChangedPixels.toLocaleString()} px</strong>
                          {selectedVersion.validation.protectedChangedPixels === 0 ? ' · hard limits 0 px' : ' · hard limits failed'}
                        </div>
                        <div className="validation-stats"><span>Keep-area changes<strong>{selectedVersion.validation.protectedChangedPixels.toLocaleString()}</strong></span><span>Changes outside edit area<strong>{selectedVersion.validation.outsideEditChangedPixels.toLocaleString()}</strong></span><span>Changed pixels<strong>{selectedVersion.validation.changedPixels.toLocaleString()}</strong></span><span>Max channel delta<strong>{selectedVersion.validation.maxChannelDelta}</strong></span></div>
                        <div className="compare-mode-switch validation-compare-switch" role="group" aria-label="Open review comparison">
                          <button type="button" onClick={() => { setCompareMode('wipe'); setIsComparing(true); setShowMasks(false); }} disabled={!baseUrl || selectedVersionId === comparisonVersion?.id}><CircleHalf size={14} />Wipe compare</button>
                          <button type="button" onClick={() => { setCompareMode('diff'); setIsComparing(true); setShowMasks(false); }} disabled={!baseUrl || selectedVersionId === comparisonVersion?.id}><Path size={14} />Difference heatmap</button>
                        </div>
                      </>
                    ) : <p>The server returned no pixel report, so the scope can’t be claimed safe.</p>}
                    <div className="staging-actions" role="group" aria-label="Candidate decision">
                      <button type="button" className="button button-dark full-button" disabled={!selectedVersion.validation?.passed || busy === 'accept' || dirty || selectedCandidateStale} onClick={() => void acceptCandidate(selectedVersion)}><CheckCircle size={17} />{busy === 'accept' ? 'Accepting…' : 'Accept as new base'}</button>
                      <button type="button" className="button button-outline full-button" disabled={Boolean(busy) || dirty} onClick={() => void rejectCandidate(selectedVersion)}><X size={17} />{busy === 'reject' ? 'Rejecting…' : 'Reject and keep history'}</button>
                    </div>
                    <p className="staging-help">Accepting advances the base; rejecting only marks the candidate and never deletes images or changes annotations. Scope pass ≠ visual pass.</p>
                    {dirty && <span className="helper-text">There are unsaved annotations. Accepting would bind the candidate to the old revision; discard local changes or re-import the candidate first.</span>}
                    {!dirty && selectedCandidateStale && <span className="helper-text">This candidate belongs to an older annotation revision and can’t be accepted. Re-import it against the current annotations.</span>}
                    {selectedVersion.validation && !selectedVersion.validation.passed && <span className="helper-text">Check failed; this candidate can’t be accepted.</span>}
                  </div>
                ) : (
                  <>
                    <div className="backend-row"><span>Candidate generation</span><span className={`inline-status ${capabilities?.qwen.available ? 'ready' : ''}`}><i />{capabilitiesLoading ? 'Reading Qwen status…' : capabilities?.qwen.available ? 'Qwen Image · available locally' : capabilitiesError ? 'Failed to read capability status' : 'Qwen Image · not configured'}</span></div>
                    <button type="button" className="button button-dark full-button" disabled={!capabilities?.qwen.available || hasPendingJob || Boolean(pendingJobsError) || !selectedRegion || selectedRegion.kind !== 'edit' || !selectedRegion.shapes.length || busy === 'job'} onClick={() => void startLocalJob()}><Sparkle size={17} />{hasPendingJob ? 'Verify the pending task first' : busy === 'job' ? 'Submitting local task…' : 'Generate candidate for this region'}</button>
                    {capabilitiesLoading && <p className="helper-text">Reading local capability status; generation is temporarily unavailable.</p>}
                    {!capabilitiesLoading && !capabilities?.qwen.available && <p className="helper-text">{capabilities?.qwen.reason || capabilitiesError || 'Local Qwen isn’t configured. Importing an external candidate still runs the local scope check.'}</p>}
                    {hasPendingJob && <p className="helper-text">A task submission is pending verification. Verify it on the Tasks tab with the original idempotency key; no new task will be created automatically.</p>}
                    {pendingJobsError && <p className="helper-text">{pendingJobsError} Submission is disabled to avoid duplicate generation; you can reload the pending record on the Tasks tab.</p>}
                    {selectedRegion?.kind === 'edit' && !selectedRegion.shapes.length && <p className="helper-text">Draw an edit region on the canvas first.</p>}
                    <button type="button" className="button button-outline full-button" disabled={!selectedRegion || selectedRegion.kind !== 'edit' || !selectedRegion.shapes.length || busy === 'candidate'} onClick={() => candidateInputRef.current?.click()}><UploadSimple size={17} />{busy === 'candidate' ? 'Checking candidate…' : 'Import external candidate'}</button>
                    <span className="helper-text">The candidate must be the same size as the project base; the local service returns the check.</span>
                  </>
                )}
              </div>}
            </aside>
          </div>
        </div>
      ) : null}

      {showCheatSheet && page === 'editor' && <aside id="cheat-sheet" className="cheat-sheet" role="dialog" aria-label="Shortcut list">
        <div className="cheat-sheet-head"><strong>Canvas shortcuts</strong><button type="button" aria-label="Close" onClick={() => setShowCheatSheet(false)}><X size={15} /></button></div>
        <ul>
          <li><kbd>V</kbd> Select · <kbd>B</kbd> Brush · <kbd>E</kbd> Erase · <kbd>R</kbd> Rectangle</li>
          <li><kbd>L</kbd> Lasso · <kbd>G</kbd> Suggest · <kbd>H</kbd>/<kbd>Space</kbd> Pan</li>
          <li><kbd>M</kbd> Toggle masks · <kbd>[</kbd><kbd>]</kbd>/wheel brush size</li>
          <li><kbd>0</kbd> Fit · <kbd>1</kbd> 100% · <kbd>+</kbd>/<kbd>-</kbd> Zoom</li>
          <li>Lasso:<kbd>Enter</kbd>/double-click to close · <kbd>Backspace</kbd> undo anchor · <kbd>Alt</kbd> free follow</li>
          <li>Suggest: click to grow · drag a box to constrain · refine with brush / grow / shrink</li>
          <li><kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Z</kbd> Undo · <kbd>⇧⌘Z</kbd> Redo</li>
          <li><kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>S</kbd> Save · <kbd>?</kbd> toggle this panel</li>
          <li>Suggest: click to include · <kbd>Alt</kbd>+click to exclude · drag box for range (local multi-point, not SAM2)</li>
        </ul>
      </aside>}

      {flash && <div className={`toast toast-${flash.kind}`} role={flash.kind === 'error' ? 'alert' : 'status'}><span className="toast-icon">{flash.kind === 'success' ? <CheckCircle size={19} /> : flash.kind === 'error' ? <WarningCircle size={19} /> : <Info size={19} />}</span><span>{flash.message}</span><button type="button" aria-label="Dismiss notification" onClick={() => setFlash(null)}><X size={16} /></button></div>}

      {jsonDialog && <div className="modal-scrim" role="presentation"><section className="leave-modal json-dialog" role="dialog" aria-modal="true" aria-labelledby="json-title"><button type="button" className="modal-close" aria-label="Close JSON" onClick={() => setJsonDialog(false)}><X size={17} /></button><h2 id="json-title">{jsonDialogType === 'proposal' ? 'Plan JSON for an agent' : 'Annotation JSON for an agent'}</h2><p>{jsonDialogType === 'proposal' ? 'Includes the image hash, the current proposal and any confirmation. Import only creates a new draft; outside confirmations grant no execution rights.' : 'Regions, intents and the photo reference; no image bytes or keys. Copy it and hand it to an agent on the same workspace.'}</p><textarea aria-label={jsonDialogType === 'proposal' ? 'Plan JSON' : 'Annotation JSON'} value={jsonText} readOnly onFocus={e => e.target.select()} spellCheck={false} /><div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setJsonDialog(false)}>Close</button><button type="button" className="button button-dark" onClick={() => void copyAnnotationJson()}>Copy JSON</button></div></section></div>}

      {proposalExitPrompt && <div className="modal-scrim" role="presentation"><section className="leave-modal" role="dialog" aria-modal="true" aria-labelledby="proposal-exit-title"><button type="button" className="modal-close" aria-label="Keep reviewing the proposal" onClick={() => setProposalExitPrompt(false)}><X size={17} /></button><div className="modal-icon"><WarningCircle size={22} /></div><h2 id="proposal-exit-title">Proposal changes not saved</h2><p>{activeProposal?.status === 'draft' ? 'Saving updates this proposal draft; the main annotations stay the same. You can also discard this page’s changes and load the latest annotations.' : 'The server marked this proposal as handled, and this page still has local changes that can’t be saved to it. Discard them to see the latest annotations.'}</p><div className="modal-actions"><button type="button" className="button button-soft" onClick={() => setProposalExitPrompt(false)}>Keep reviewing</button><button type="button" className="button button-outline" onClick={() => void exitProposal(true)} disabled={busy === 'proposal-exit'}>Discard and view annotations</button><button type="button" className="button button-dark" onClick={() => void exitProposal(false)} disabled={busy === 'proposal-exit' || busy === 'proposal-save' || activeProposal?.status !== 'draft'}>{busy === 'proposal-exit' || busy === 'proposal-save' ? 'Working…' : activeProposal?.status === 'draft' ? 'Save draft and exit' : 'Can’t save a handled proposal'}</button></div></section></div>}

      {leavePrompt && <div className="modal-scrim" role="presentation"><section className="leave-modal" role="dialog" aria-modal="true" aria-labelledby="leave-title"><button type="button" className="modal-close" aria-label="Keep editing" onClick={() => setLeavePrompt(false)}><X size={17} /></button><div className="modal-icon"><WarningCircle size={22} /></div><h2 id="leave-title">{activeProposal ? 'Proposal changes not saved' : 'Annotations not saved'}</h2><p>{activeProposal ? 'Saving updates the proposal draft; the main annotations won’t change. Save and then go back, or explicitly discard these changes.' : 'Your edits are only on this page. Save and then go back, or explicitly discard these changes.'}</p><div className="modal-actions"><button type="button" className="button button-soft" onClick={() => setLeavePrompt(false)}>Keep editing</button><button type="button" className="button button-outline" onClick={discardAndLeave}>Discard and go back</button><button type="button" className="button button-dark" onClick={() => void saveAndLeave()} disabled={busy === 'save' || busy === 'proposal-save'}>{busy === 'save' || busy === 'proposal-save' ? 'Saving…' : 'Save and go back'}</button></div></section></div>}

      <input ref={photoInputRef} type="file" accept="image/jpeg,image/png" hidden onChange={event => void onPhotoInput(event)} />
      <input ref={packageInputRef} type="file" accept=".json,application/json" hidden onChange={event => void onPackageInput(event)} />
      <input ref={candidateInputRef} type="file" accept="image/jpeg,image/png" hidden onChange={event => void importCandidate(event)} />
    </div>
  );
}
