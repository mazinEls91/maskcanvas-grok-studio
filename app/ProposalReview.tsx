import { ArrowCounterClockwise, CheckCircle, Clock, FileCode, Info, LockKey, PencilSimple, ShieldCheck, X } from '@phosphor-icons/react';
import type { EditProposal, ImageBackend, ProposalSuggestion, Region } from '../packages/shared/types';
import type { PlanJob, ProjectGrant, ProjectGrantInput, ProjectPermissions as ProjectPermissionsSnapshot } from './api';
import { ProjectPermissions } from './ProjectPermissions';
import { RegionContextControl } from './RegionContextControl';

export interface ProposalDraftFields {
  title: string;
  goal: string;
  backend: ImageBackend;
  suggestions: ProposalSuggestion[];
}

interface ProposalReviewProps {
  proposals: EditProposal[];
  selectedProposalId: string | null;
  selectedProposal: EditProposal | null;
  activeProposal: EditProposal | null;
  draft: ProposalDraftFields | null;
  regions: Region[];
  selectedRegion: Region | null;
  selectedRegionId: string | null;
  annotationKind: Region['kind'];
  tool: string;
  brushSize: number;
  projectRevision: number;
  loading: boolean;
  dirty: boolean;
  busy: string | null;
  error: string;
  qwenAvailable: boolean;
  qwenReason: string;
  gptAvailable: boolean;
  gptReason: string;
  gptExecutionAvailable: boolean;
  projectId: string;
  currentBaseVersionId: string;
  imageWidth: number;
  imageHeight: number;
  pendingPlanSubmission: boolean;
  executionStorageAvailable: boolean;
  executionBusy: boolean;
  executionError: string;
  executionJob: PlanJob | null;
  permissions: ProjectPermissionsSnapshot | null;
  permissionsLoading: boolean;
  permissionsError: string;
  permissionCreating: boolean;
  busyGrantId: string | null;
  selectedGrantId: string;
  matchingGptGrants: ProjectGrant[];
  onPermissionRefresh: () => void;
  onCreatePermission: (input: ProjectGrantInput) => void;
  onRevokePermission: (grant: ProjectGrant) => void;
  onSelectGrant: (grantId: string) => void;
  onRefresh: () => void;
  onSelect: (id: string) => void;
  onStartEditing: (proposal: EditProposal) => void;
  onCancel: (proposal: EditProposal) => void;
  onDraftChange: (update: Partial<ProposalDraftFields>) => void;
  onToggleSuggestion: (regionId: string) => void;
  onAnnotationKindChange: (kind: Region['kind']) => void;
  onRegionSelect: (region: Region) => void;
  onAddRegion: (kind: Region['kind']) => void;
  onUpdateRegion: (id: string, update: Partial<Region>) => void;
  onDeleteRegion: (id: string) => void;
  onBrushSizeChange: (size: number) => void;
  onSave: () => void;
  onConfirm: () => void;
  onExecute: () => void;
  onCopyDocument: () => void;
  onExit: () => void;
}

const statusLabel: Record<EditProposal['status'], string> = {
  draft: 'Awaiting review',
  confirmed: 'Confirmed',
  stale: 'Stale',
  cancelled: 'Cancelled',
};

function backendLabel(backend: ImageBackend): string {
  return backend === 'qwen' ? 'Qwen Image · local' : 'GPT Image · remote';
}

function dateLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time unknown';
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

function jobStatusLabel(status: PlanJob['status']): string {
  return { queued: 'Queued', running: 'Running', reconciling: 'Status pending verification', candidate: 'Merged candidate ready', failed: 'Run failed', cancelled: 'Cancelled' }[status];
}

export function ProposalReview({
  proposals,
  selectedProposalId,
  selectedProposal,
  activeProposal,
  draft,
  regions,
  selectedRegion,
  selectedRegionId,
  annotationKind,
  tool,
  brushSize,
  projectRevision,
  loading,
  dirty,
  busy,
  error,
  qwenAvailable,
  qwenReason,
  gptAvailable,
  gptReason,
  gptExecutionAvailable,
  projectId,
  currentBaseVersionId,
  imageWidth,
  imageHeight,
  pendingPlanSubmission,
  executionStorageAvailable,
  executionBusy,
  executionError,
  executionJob,
  permissions,
  permissionsLoading,
  permissionsError,
  permissionCreating,
  busyGrantId,
  selectedGrantId,
  matchingGptGrants,
  onPermissionRefresh,
  onCreatePermission,
  onRevokePermission,
  onSelectGrant,
  onRefresh,
  onSelect,
  onStartEditing,
  onCancel,
  onDraftChange,
  onToggleSuggestion,
  onAnnotationKindChange,
  onRegionSelect,
  onAddRegion,
  onUpdateRegion,
  onDeleteRegion,
  onBrushSizeChange,
  onSave,
  onConfirm,
  onExecute,
  onCopyDocument,
  onExit,
}: ProposalReviewProps) {
  const proposal = activeProposal ?? selectedProposal;
  const isEditing = Boolean(activeProposal);
  const isEditable = isEditing && proposal?.status === 'draft';
  const proposalRegions = activeProposal ? regions : proposal?.regions ?? regions;
  const suggestionRows = (draft?.suggestions ?? proposal?.suggestions ?? []).map(suggestion => ({
    suggestion,
    region: proposalRegions.find(item => item.id === suggestion.regionId),
  }));
  const enabledEdits = suggestionRows.filter(({ suggestion, region }) => suggestion.enabled && region?.kind === 'edit' && region.shapes.length > 0);
  const keepRegions = proposalRegions.filter(region => region.kind === 'keep');
  const confirmedTarget = proposal?.confirmation?.processing;
  const selectedGptGrant = matchingGptGrants.find(grant => grant.id === selectedGrantId);

  return (
    <div className="inspector-scroll proposal-inspector">
      <ProjectPermissions
        projectId={projectId}
        baseVersionId={currentBaseVersionId}
        permissions={permissions}
        gptAvailable={gptAvailable}
        gptReason={gptReason}
        loading={permissionsLoading}
        error={permissionsError}
        busyGrantId={busyGrantId}
        creating={permissionCreating}
        onRefresh={onPermissionRefresh}
        onCreate={onCreatePermission}
        onRevoke={onRevokePermission}
      />
      <div className="proposal-heading-row">
        <div className="inspector-heading"><div className="eyebrow">AGENT PROPOSALS</div><h2>Proposal review</h2><p>Proposals are kept as drafts; they only reach the main annotations once you confirm.</p></div>
        <button type="button" className="icon-button proposal-refresh" onClick={onRefresh} disabled={loading || busy === 'proposal-refresh'} aria-label="Refresh proposals" title="Refresh proposals"><ArrowCounterClockwise size={17} /></button>
      </div>

      {error && <div className="proposal-error" role="alert"><Info size={17} /><span>{error}</span></div>}

      <section className="proposal-list-section" aria-label="Project proposal list">
        <div className="panel-label-row"><span>Project proposals</span><span>{loading ? 'Loading…' : proposals.length}</span></div>
        {proposals.length ? <div className="proposal-list">{proposals.map(item => (
          <article className={item.id === selectedProposalId ? 'proposal-list-item selected' : 'proposal-list-item'} key={item.id}>
            <button type="button" className="proposal-list-select" onClick={() => onSelect(item.id)} aria-current={item.id === selectedProposalId ? 'true' : undefined}>
              <span className={`proposal-status-dot status-${item.status}`} />
              <span className="proposal-list-copy"><strong>{item.title || 'Untitled proposal'}</strong><small>{statusLabel[item.status]} · {dateLabel(item.updatedAt)}</small></span>
            </button>
            {item.status === 'draft' && <button type="button" className="proposal-cancel" aria-label={`Cancel proposal: ${item.title}`} title="Cancel proposal" onClick={() => onCancel(item)} disabled={busy === 'proposal-cancel' || activeProposal?.id === item.id && dirty}><X size={15} /></button>}
          </article>
        ))}</div> : <div className="proposal-empty"><Clock size={23} /><strong>{loading ? 'Loading proposals' : 'No agent proposals yet'}</strong><span>{loading ? 'The list loads from the local project service.' : 'External agents can create separate drafts for this project over MCP, then you review them here.'}</span></div>}
      </section>

      {proposal && (
        <section className="proposal-detail" aria-label="Proposal details">
          <div className="proposal-detail-head"><span className={`proposal-status-pill status-${proposal.status}`}>{statusLabel[proposal.status]}</span><span>Proposal revision {proposal.revision}</span></div>
          <button type="button" className="button button-outline full-button proposal-document-button" onClick={onCopyDocument} disabled={busy === 'proposal-document' || busy === 'proposal-save'}><FileCode size={16} />{busy === 'proposal-document' ? 'Preparing JSON…' : 'Copy plan JSON'}</button>
          {isEditable && draft ? (
            <>
              <label className="field-label">Proposal name<input value={draft.title} maxLength={120} onChange={event => onDraftChange({ title: event.target.value })} /></label>
              <label className="field-label">Editing goal<textarea value={draft.goal} maxLength={2000} onChange={event => onDraftChange({ goal: event.target.value })} /></label>
              <label className="field-label">Processing backend<select value={draft.backend} onChange={event => onDraftChange({ backend: event.target.value as ImageBackend })}><option value="qwen">Qwen Image · local</option><option value="gpt">GPT Image · remote</option></select></label>
            </>
          ) : (
            <>
              <h3>{proposal.title || 'Untitled proposal'}</h3>
              <p className="proposal-goal">{proposal.goal || 'No editing goal given.'}</p>
              <div className="proposal-meta"><span>Backend</span><strong>{backendLabel(proposal.backend)}</strong><span>Source</span><strong>{proposal.source === 'agent' ? 'Agent' : 'Human'}</strong><span>Based on project revision</span><strong>{proposal.confirmation?.projectRevision ?? proposal.projectRevision} {(proposal.confirmation?.projectRevision ?? proposal.projectRevision) === projectRevision ? '· current' : '· changed'}</strong></div>
            </>
          )}

          {isEditable && <>
            <div className="annotation-switch proposal-annotation-switch" role="group" aria-label="Proposal region type">
              <button type="button" className={annotationKind === 'edit' ? 'active edit-choice' : ''} onClick={() => { onAnnotationKindChange('edit'); if (selectedRegion && selectedRegion.kind !== 'edit') onUpdateRegion(selectedRegion.id, { kind: 'edit' }); }}>Edit area</button>
              <button type="button" className={annotationKind === 'keep' ? 'active keep-choice' : ''} onClick={() => { onAnnotationKindChange('keep'); if (selectedRegion && selectedRegion.kind !== 'keep') onUpdateRegion(selectedRegion.id, { kind: 'keep' }); }}><LockKey size={15} />Keep area</button>
            </div>
            <div className="proposal-region-editor">
              <div className="panel-label-row"><span>Canvas regions</span><span>{regions.length}</span></div>
              <div className="proposal-region-list">{regions.map(region => (
                <div className={selectedRegionId === region.id ? `proposal-region-row selected ${region.kind}` : `proposal-region-row ${region.kind}`} key={region.id}>
                  <button type="button" onClick={() => onRegionSelect(region)}><span className={`region-swatch ${region.kind}`}>{region.kind === 'keep' ? <LockKey size={12} /> : null}</span><span><strong>{region.name}</strong><small>{region.kind === 'edit' ? 'Edit' : 'Keep'} · {region.shapes.length} shapes</small></span></button>
                  {selectedRegionId === region.id && <button type="button" className="proposal-region-delete" onClick={() => onDeleteRegion(region.id)} aria-label={`Delete ${region.name}`}><X size={14} /></button>}
                </div>
              ))}</div>
              <div className="region-add-row"><button type="button" onClick={() => onAddRegion('edit')}>+ New edit region</button><button type="button" onClick={() => onAddRegion('keep')}><LockKey size={14} />New keep region</button></div>
              {selectedRegion ? <>
                <label className="field-label">Region name<input value={selectedRegion.name} maxLength={64} onChange={event => onUpdateRegion(selectedRegion.id, { name: event.target.value })} /></label>
                <label className="field-label">Region intent<textarea value={selectedRegion.intent} maxLength={2000} placeholder={selectedRegion.kind === 'edit' ? 'Describe what to change and which details to keep…' : 'Describe what this region should protect…'} onChange={event => onUpdateRegion(selectedRegion.id, { intent: event.target.value })} /></label>
                {selectedRegion.kind === 'edit' && <RegionContextControl region={selectedRegion} width={imageWidth} height={imageHeight} onChange={context => onUpdateRegion(selectedRegion.id, { context })} />}
                <div className="slider-field"><div className="slider-heading"><label htmlFor="proposal-feather">Inward feather</label><span>{selectedRegion.feather} px</span></div><input id="proposal-feather" type="range" min="0" max="64" value={selectedRegion.feather} onChange={event => onUpdateRegion(selectedRegion.id, { feather: Number(event.target.value) })} /><small>Feathering shrinks inward and never widens the edit area.</small></div>
                {(tool === 'brush' || tool === 'erase') && <div className="slider-field brush-setting"><div className="slider-heading"><label htmlFor="proposal-brush-size">{tool === 'erase' ? 'Eraser size' : 'Brush size'}</label><span>{brushSize} px</span></div><input id="proposal-brush-size" type="range" min="1" max="512" value={brushSize} onChange={event => onBrushSizeChange(Number(event.target.value))} /></div>}
              </> : <div className="proposal-no-region">Select an existing region, or create an edit / keep region first.</div>}
            </div>
          </>}

          {(isEditable ? draft?.suggestions : proposal.suggestions)?.length ? (
            <div className="proposal-suggestions">
              <div className="panel-label-row"><span>Edit suggestions</span><span>{enabledEdits.length} enabled</span></div>
              {(isEditable ? draft?.suggestions : proposal.suggestions)?.map(suggestion => {
                const region = proposalRegions.find(item => item.id === suggestion.regionId);
                return <div className="proposal-suggestion" key={suggestion.regionId}>
                  <div className="proposal-suggestion-head">
                    <strong>{region?.name ?? `Region ${suggestion.regionId.slice(0, 8)}`}</strong>
                    <button type="button" className={`switch ${suggestion.enabled ? 'on' : ''}`} role="switch" aria-checked={suggestion.enabled} aria-label={`${region?.name ?? 'Suggested region'}${suggestion.enabled ? 'Enabled' : 'Disabled'}`} disabled={!isEditable} onClick={() => onToggleSuggestion(suggestion.regionId)}><span /></button>
                  </div>
                  <p>{suggestion.reason || 'The agent gave no reason for this suggestion.'}</p>
                  <div className="proposal-suggestion-foot"><span>{region ? `${region.kind === 'edit' ? 'Edit' : 'Keep'} region · ${region.shapes.length} shapes` : 'Region not found'}</span>{suggestion.confidence !== undefined && <span>Confidence {Math.round(suggestion.confidence * 100)}%</span>}</div>
                </div>;
              })}
            </div>
          ) : <div className="proposal-empty compact"><strong>No edit suggestions</strong><span>This plan doesn’t specify any executable edit regions yet.</span></div>}

          <div className="proposal-protection">
            <div className="panel-label-row"><span><ShieldCheck size={15} />Protected objects</span><span>{keepRegions.length}</span></div>
            {keepRegions.length ? keepRegions.map(region => <div className="protection-item" key={region.id}><LockKey size={14} /><span><strong>{region.name}</strong><small>{region.intent || 'Keep this region unchanged'} · {region.shapes.length} shapes</small></span></div>) : <p className="helper-text">No extra keep regions; check the subject and the details that must stay.</p>}
          </div>

          {proposal.status === 'confirmed' && proposal.confirmation && <div className="proposal-confirmed" role="status"><CheckCircle size={18} /><span><strong>Confirmed, waiting for the agent to continue</strong><small>Confirmation ID {proposal.confirmation.id}</small></span></div>}
          {proposal.status === 'stale' && <p className="proposal-stale-note">The project base or annotations changed. This proposal can’t be confirmed against the old revision; ask the agent to create a new one from the current project.</p>}

          {proposal.status === 'confirmed' && proposal.confirmation && <div className="proposal-execution">
            {proposal.backend === 'gpt' ? <>
              <p className="proposal-execution-note">This plan uses GPT Image · remote{confirmedTarget ? ` · ${confirmedTarget.destination} · ${confirmedTarget.modelId}` : ''}. The image will be sent to that remote processing service.</p>
              {matchingGptGrants.length ? <label className="field-label permission-job-grant-select">Choose a valid grant for this plan<select value={selectedGrantId} onChange={event => onSelectGrant(event.target.value)} disabled={pendingPlanSubmission}><option value="">Choose a grant (never chosen automatically)</option>{matchingGptGrants.map(grant => <option key={grant.id} value={grant.id}>{grant.id.slice(0, 8)} · used {grant.consumedJobs}/{grant.maxJobs ?? 'unlimited'} plan jobs</option>)}</select></label> : <p className="helper-text">{pendingPlanSubmission ? 'This submission is pending verification; continuing reuses the locally saved grantId and idempotency key.' : 'No valid GPT generation grant matches this photo base and destination. Create one under “Project image grants” above.'}</p>}
              {permissions?.remoteGenerationEnabled === false && <p className="proposal-execution-note">Remote image generation is currently off.</p>}
            </> : <div className="proposal-execution-note">This plan uses local Qwen processing; no photo is sent remotely.</div>}
            <button type="button" className="button button-dark full-button" onClick={onExecute} disabled={dirty || proposal.backend === 'gpt' && !gptExecutionAvailable && !executionJob || proposal.backend === 'gpt' && !selectedGptGrant && !executionJob && !pendingPlanSubmission || proposal.backend === 'qwen' && !qwenAvailable && !executionJob && !pendingPlanSubmission || !executionStorageAvailable && !executionJob && !pendingPlanSubmission || executionBusy}><CheckCircle size={17} />{executionBusy ? 'Submitting / verifying…' : executionJob ? 'View progress' : pendingPlanSubmission ? 'Continue with the original grant and idempotency key' : 'Run confirmed plan'}</button>
            {proposal.backend === 'gpt' && !gptAvailable && gptReason && <p className="helper-text">{gptReason}</p>}
            {proposal.backend === 'qwen' && !qwenAvailable && <p className="helper-text">{qwenReason || 'Local Qwen is unavailable right now. Existing tasks can still be queried.'}</p>}
            {!executionStorageAvailable && !executionJob && <p className="helper-text">Local idempotency record unavailable; new runs are disabled to avoid duplicate tasks.</p>}
            {dirty && <p className="helper-text">There are unsaved local changes; save or discard them before running the confirmed snapshot.</p>}
            {executionError && <p className="proposal-execution-error" role="alert">{executionError}</p>}
            {executionJob && <div className={`proposal-job-summary state-${executionJob.status}`}>
              <strong>{jobStatusLabel(executionJob.status)}</strong>
              {executionJob.backend && <span>{executionJob.backend === 'gpt' ? 'GPT Image · remote' : 'Qwen · local'}</span>}
              {executionJob.grantId && <span>Grant {executionJob.grantId.slice(0, 8)}</span>}
              {executionJob.stepCount && <span>{executionJob.status === 'queued' ? `Waiting for step ${Math.max(1, (executionJob.stepIndex ?? 0) + 1)}/${executionJob.stepCount} step` : executionJob.status === 'candidate' ? `Step ${executionJob.stepCount}/${executionJob.stepCount} · all done` : `Step ${Math.max(1, (executionJob.stepIndex ?? 0) + 1)}/${executionJob.stepCount}`}</span>}
                {executionJob.waitReason && <small role="status">{executionJob.waitReason}</small>}
                {executionJob.error && <small>{executionJob.error}</small>}
            </div>}
          </div>}

          {isEditing ? <>
            <div className="proposal-editor-note"><PencilSimple size={16} /><span>{proposal.status === 'draft' ? 'The canvas is showing this proposal draft. Brush, erase, rectangle and magnetic-lasso changes only go into the proposal.' : 'The canvas is showing this proposal snapshot, read-only. Exit to see the latest annotations.'}</span></div>
            <div className="proposal-actions">
              <button type="button" className="button button-outline full-button" onClick={onSave} disabled={!dirty || !isEditable || busy === 'proposal-save' || busy === 'proposal-confirm'}>{busy === 'proposal-save' ? 'Saving…' : 'Save proposal changes'}</button>
              <button type="button" className="button button-dark full-button" onClick={onConfirm} disabled={!isEditable || enabledEdits.length === 0 || busy === 'proposal-save' || busy === 'proposal-confirm'}><CheckCircle size={17} />{busy === 'proposal-confirm' ? 'Confirming…' : dirty ? 'Save and confirm this plan' : 'Confirm this plan'}</button>
              {dirty && <span className="helper-text">Unsaved changes stay on this page only; on a save conflict the draft stays here.</span>}
              <button type="button" className="text-button proposal-exit-button" onClick={onExit}>Exit proposal and view annotations</button>
            </div>
          </> : proposal.status === 'draft' ? <button type="button" className="button button-dark full-button" onClick={() => onStartEditing(proposal)} disabled={busy === 'proposal-load'}><PencilSimple size={17} />Review and adjust on the canvas</button> : null}
        </section>
      )}
    </div>
  );
}
