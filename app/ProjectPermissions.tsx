import { ArrowCounterClockwise, LockKey, ShieldCheck, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import type { ProjectGrant, ProjectGrantInput, ProjectPermissions as ProjectPermissionsSnapshot } from './api';

interface ProjectPermissionsProps {
  projectId: string;
  baseVersionId: string;
  permissions: ProjectPermissionsSnapshot | null;
  gptAvailable: boolean;
  gptReason: string;
  loading: boolean;
  error: string;
  busyGrantId: string | null;
  creating: boolean;
  onRefresh: () => void;
  onCreate: (input: ProjectGrantInput) => void;
  onRevoke: (grant: ProjectGrant) => void;
}

const agentClients = [
  { value: 'client:codex', label: 'Codex' },
  { value: 'client:workbuddy', label: 'WorkBuddy' },
  { value: 'client:qoder', label: 'Qoder' },
  { value: 'client:external-agent', label: 'Other agent' },
] as const;

function grantStatus(grant: ProjectGrant, currentBaseVersionId: string): { label: string; state: string } {
  if (grant.revokedAt) return { label: `Revoked · ${formatDate(grant.revokedAt)}`, state: 'revoked' };
  if (grant.baseVersionId !== currentBaseVersionId) return { label: 'Photo base changed', state: 'stale' };
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) return { label: `Expired · ${formatDate(grant.expiresAt)}`, state: 'expired' };
  if (grant.maxJobs !== undefined && grant.consumedJobs >= grant.maxJobs) return { label: 'Quota used up', state: 'exhausted' };
  return { label: 'Active', state: 'active' };
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time unknown';
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

function clientLabel(destination: string): string {
  return agentClients.find(client => client.value === destination)?.label ?? destination;
}

function expiresInOneHour(): string {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

export function ProjectPermissions({
  projectId,
  baseVersionId,
  permissions,
  gptAvailable: capabilityGptAvailable,
  gptReason,
  loading,
  error,
  busyGrantId,
  creating,
  onRefresh,
  onCreate,
  onRevoke,
}: ProjectPermissionsProps) {
  const [expanded, setExpanded] = useState(false);
  const [analysisClient, setAnalysisClient] = useState<(typeof agentClients)[number]['value']>('client:codex');
  const [analysisConsent, setAnalysisConsent] = useState(false);
  useEffect(() => { setAnalysisConsent(false); }, [projectId, baseVersionId]);
  const generationTarget = permissions?.processing.gpt;
  const gptAvailable = Boolean(permissions?.remoteGenerationEnabled && capabilityGptAvailable && generationTarget?.destination && generationTarget.modelId);
  const grants = permissions?.grants ?? [];

  const createAnalysisGrant = () => {
    onCreate({
      baseVersionId,
      purpose: 'analysis',
      backend: 'agent',
      destination: analysisClient,
      expiresAt: expiresInOneHour(),
    });
    setAnalysisConsent(false);
  };

  const createGptGrant = () => {
    if (!generationTarget?.destination || !generationTarget.modelId || !gptAvailable) return;
    onCreate({
      baseVersionId,
      purpose: 'generation',
      backend: 'gpt',
      destination: generationTarget.destination,
      maxJobs: 1,
      expiresAt: expiresInOneHour(),
    });
  };

  return (
    <section className="project-permissions" aria-labelledby="project-permissions-title">
      <button type="button" className="permissions-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <span className="permissions-title"><ShieldCheck size={17} /><span><strong id="project-permissions-title">Project image grants</strong><small>Only valid for the current base photo; every grant can be revoked</small></span></span>
        <span className="permissions-count">{grants.length} items</span>
      </button>
      {expanded && <div className="permissions-content">
        <div className="permissions-topline"><span>Current photo base <code>{baseVersionId}</code></span><button type="button" className="permissions-refresh" aria-label="Refresh project grants" onClick={onRefresh} disabled={loading}><ArrowCounterClockwise size={15} /></button></div>
        {error && <p className="permissions-error" role="alert"><WarningCircle size={15} />{error}</p>}
        {!permissions && !loading && !error && <p className="permissions-muted">Project grant status not loaded yet.</p>}

        <div className="permission-create-block">
          <h3>Allow an agent to analyse this image</h3>
          <p>This lets the selected client read this project’s image for analysis. The client may use a remote model; this grant doesn’t allow generation.</p>
          <label className="field-label">Analysis client<select value={analysisClient} onChange={event => { setAnalysisClient(event.target.value as typeof analysisClient); setAnalysisConsent(false); }}>
            {agentClients.map(client => <option key={client.value} value={client.value}>{client.label}</option>)}
          </select></label>
          <label className="permission-consent"><input type="checkbox" checked={analysisConsent} onChange={event => setAnalysisConsent(event.target.checked)} /><span>I allow {clientLabel(analysisClient)} client to analyse this project image</span></label>
          <button type="button" className="button button-outline full-button" onClick={createAnalysisGrant} disabled={!analysisConsent || creating || loading || !permissions}>{creating ? 'Creating grant…' : 'Grant image analysis · 1 hour'}</button>
        </div>

        <div className="permission-create-block generation-permission-block">
          <h3>Allow GPT Image generation</h3>
          {gptAvailable ? <>
            <p>The image is forwarded through the ComfyUI node below to the remote GPT service; the final cloud route is set by that node’s private config. This grant allows at most 1 confirmed plan job and expires after 1 hour. Multi-region plans may trigger several remote generations/API requests; quota is counted per plan job.</p>
            <div className="permission-target"><span>Destination</span><strong>{generationTarget?.destination}</strong><span>Model</span><strong>{generationTarget?.modelId}</strong></div>
            <button type="button" className="button button-dark full-button" onClick={createGptGrant} disabled={creating || loading}>{creating ? 'Creating grant…' : 'Grant GPT Image · 1 plan job'}</button>
          </> : <>
            <p className="permissions-unavailable">Remote GPT Image isn’t configured or enabled, so no grant can be created and no remote generation can run.</p>
            {gptReason && <small className="permissions-muted">{gptReason}</small>}
          </>}
        </div>

        <div className="permission-list-heading"><strong>Existing grants</strong><span>{grants.length}</span></div>
        {grants.length ? <div className="permission-grant-list">{grants.map(grant => {
          const status = grantStatus(grant, baseVersionId);
          return <article className={`permission-grant permission-${status.state}`} key={grant.id}>
            <div className="permission-grant-top"><span className={`permission-status permission-status-${status.state}`}>{status.label}</span><span>{grant.purpose === 'analysis' ? 'Image analysis' : 'Image generation'} · {grant.backend === 'agent' ? clientLabel(grant.destination) : grant.backend === 'gpt' ? 'GPT Image' : 'Qwen'}</span></div>
            <div className="permission-grant-destination">{grant.destination}</div>
            <div className="permission-grant-meta"><span>Created {formatDate(grant.createdAt)}</span><span>{grant.expiresAt ? `Expires ${formatDate(grant.expiresAt)}` : 'No expiry'}</span><span>{grant.backend === 'gpt' && grant.purpose === 'generation' ? `Plan jobs ${grant.consumedJobs}/${grant.maxJobs ?? 'unlimited'}` : `Grant uses ${grant.consumedJobs} times`}</span></div>
            <div className="permission-grant-base">Bound base:{grant.baseVersionId}</div>
            {!grant.revokedAt && <button type="button" className="text-button permission-revoke" onClick={() => onRevoke(grant)} disabled={busyGrantId === grant.id}><LockKey size={14} />{busyGrantId === grant.id ? 'Revoking…' : 'Revoke'}</button>}
          </article>;
        })}</div> : <p className="permissions-muted">This project has no grants. Nothing is granted until you tick the box and click a grant button.</p>}
      </div>}
      <span className="sr-only">Project {projectId} grant status</span>
    </section>
  );
}
