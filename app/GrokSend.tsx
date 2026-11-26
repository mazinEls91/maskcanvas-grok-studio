import { useEffect, useState } from 'react';
import { ArrowsLeftRight, CheckCircle, Copy, DownloadSimple, PaperPlaneTilt } from '@phosphor-icons/react';
import type { Project, Version } from '../packages/shared/types';
import { api, type GrokContext, type GrokStatus, type GrokSubmission } from './api';

export interface GrokSendProps {
  project: Project;
  context: GrokContext | null;
  disabledReason?: string;
  flushBrief: () => Promise<void>;
  /** Save unsaved region edits and return the saved project. */
  prepare: () => Promise<Project>;
  onResult: (project: Project, versionId: string | null) => void;
  onReview: (versionId: string) => void;
  onAccept: (version: Version) => void;
  notify: (type: 'success' | 'error' | 'info', message: string) => void;
}

export function GrokSend(props: GrokSendProps) {
  const { project } = props;
  const [status, setStatus] = useState<GrokStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<GrokSubmission[]>([]);
  const last = history[0];

  useEffect(() => { api.grokStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => {
    let live = true;
    setHistory([]);
    api.listGrokSubmissions(project.id).then(list => { if (live) setHistory(list); }).catch(() => undefined);
    return () => { live = false; };
  }, [project.id]);

  const send = async () => {
    setBusy(true);
    try {
      await props.flushBrief();
      const saved = await props.prepare();
      const { submission, project: updated } = await api.submitGrok(saved.id, saved.revision);
      setHistory(h => [submission, ...h.filter(item => item.id !== submission.id)]);
      props.onResult(updated, submission.candidateVersionId);
      const skipped = submission.skipped.length ? ` Skipped ${submission.skipped.join(', ')} (no instruction).` : '';
      props.notify('success', `${submission.client.live ? 'Grok' : 'Stub Grok'} returned a candidate for ${submission.targetRegions.join(' ')} — drag the slider to compare.${skipped}`);
    } catch (error) {
      props.notify('error', error instanceof Error ? error.message : 'Sending to Grok failed.');
    } finally { setBusy(false); }
  };

  const copyPrompt = async (text: string) => {
    try { await navigator.clipboard.writeText(text); props.notify('success', 'Prompt copied.'); }
    catch { props.notify('error', 'The browser blocked clipboard access.'); }
  };

  const candidate = last?.candidateVersionId ? project.versions.find(v => v.id === last.candidateVersionId) : undefined;
  const file = (sub: GrokSubmission, name: string) => api.grokFileUrl(project.id, sub.id, name);

  return <section className="grok-section grok-send" aria-label="Send to Grok">
    <div className="panel-label-row grok-send-head"><span>Send &amp; review</span>
      {status && <span className={status.live ? 'grok-client-chip live' : 'grok-client-chip'} title={status.reason}>{status.live ? 'Live Grok' : 'Stub mode'}</span>}
    </div>
    <p className="grok-hint">Sends the original photo, reference photo(s), the numbered annotated image, one mask per region and the JSON brief. The result comes back as a candidate you can compare before accepting.</p>
    <button type="button" className="button button-dark full-button grok-send-button" disabled={busy || Boolean(props.disabledReason)} title={props.disabledReason} onClick={() => void send()}>
      <PaperPlaneTilt size={17} />{busy ? 'Sending…' : status && !status.live ? 'Send to Grok (stub)' : 'Send to Grok'}
    </button>
    {props.disabledReason && <p className="grok-hint">{props.disabledReason}</p>}

    {last && <div className="grok-result">
      <div className="grok-result-images">
        <a href={file(last, 'annotated.png')} target="_blank" rel="noreferrer"><img src={file(last, 'annotated.png')} alt="Annotated photo sent" /><span>Sent</span></a>
        {last.files.includes('grok-candidate.png') && <a href={file(last, 'grok-candidate.png')} target="_blank" rel="noreferrer"><img src={file(last, 'grok-candidate.png')} alt="Grok result" /><span>Returned</span></a>}
      </div>
      <pre className="grok-response">{last.response}</pre>
      <div className="grok-result-actions">
        {candidate && candidate.status === 'candidate' && <button type="button" className="button" onClick={() => props.onReview(candidate.id)}><ArrowsLeftRight size={16} />Before / after</button>}
        {candidate && candidate.status === 'candidate' && <button type="button" className="button button-dark" disabled={!candidate.validation?.passed} title={candidate.validation?.passed ? '' : 'Validation did not pass'} onClick={() => props.onAccept(candidate)}><CheckCircle size={16} />Accept</button>}
        {candidate && candidate.status !== 'candidate' && <span className="grok-hint">Candidate {candidate.status}.</span>}
        <button type="button" className="button" onClick={() => void copyPrompt(last.prompt)}><Copy size={16} />Copy prompt</button>
        <a className="button" href={file(last, last.zip)} download><DownloadSimple size={16} />Package .zip</a>
      </div>
      <details className="grok-prompt-details"><summary>Prompt sent ({last.targetRegions.join(' ')})</summary><pre>{last.prompt}</pre></details>
    </div>}

    {history.length > 1 && <details className="grok-history"><summary>Earlier sends ({history.length - 1})</summary>
      <ul>{history.slice(1, 11).map(sub => <li key={sub.id}>
        <span>{new Date(sub.createdAt).toLocaleString()} · {sub.targetRegions.join(' ')}</span>
        <a href={file(sub, sub.zip)} download>zip</a>
        {sub.candidateVersionId && project.versions.some(v => v.id === sub.candidateVersionId && v.status === 'candidate') && <button type="button" className="link-button" onClick={() => props.onReview(sub.candidateVersionId!)}>compare</button>}
      </li>)}</ul>
    </details>}
  </section>;
}
