import { useEffect, useRef, useState } from 'react';
import { ImageSquare, Plus, Sparkle, Trash, UserFocus } from '@phosphor-icons/react';
import type { Project, Region } from '../packages/shared/types';
import type { NumberedRegion } from '../packages/shared/region-numbers';
import { GROK_PRESETS, presetById } from '../packages/shared/grok-prompt';
import { api, fileToDataUrl, type GrokContext, type ReferencePhoto } from './api';
import { MicButton } from './MicButton';
import { SPEECH_LANGUAGES } from './speech';
import { useSpeechLanguage } from './useSpeechLanguage';

export interface GrokPanelProps {
  project: Project;
  regions: Region[];
  numbered: NumberedRegion[];
  selectedRegionId: string | null;
  readOnly: boolean;
  onSelectRegion: (id: string) => void;
  onIntentChange: (id: string, intent: string) => void;
  notify: (kind: 'success' | 'error' | 'info', message: string) => void;
  /** Extra controls rendered under an instruction textarea (voice dictation). */
  renderMic?: (target: { id: string; value: string; onChange: (value: string) => void; label: string }) => React.ReactNode;
  /** Footer (send to Grok + result). */
  footer?: (context: GrokContext | null, flush: () => Promise<void>) => React.ReactNode;
  onContextChange?: (context: GrokContext | null) => void;
}

const ROLE_LABEL: Record<ReferencePhoto['role'], string> = { face: 'Face', style: 'Style', other: 'Other' };

export function GrokPanel(props: GrokPanelProps) {
  const { project } = props;
  const [context, setContext] = useState<GrokContext | null>(null);
  const [globalText, setGlobalText] = useState('');
  const [role, setRole] = useState<ReferencePhoto['role']>('face');
  const [uploading, setUploading] = useState(false);
  const [speechLang, setSpeechLang] = useSpeechLanguage();
  const fileRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<number | null>(null);
  const onContextChange = useRef(props.onContextChange); onContextChange.current = props.onContextChange;

  useEffect(() => {
    let live = true;
    setContext(null);
    api.getGrokContext(project.id).then(ctx => { if (!live) return; setContext(ctx); setGlobalText(ctx.globalInstructions); onContextChange.current?.(ctx); })
      .catch(error => props.notify('error', error instanceof Error ? error.message : 'Could not load the Grok brief.'));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const pending = useRef<Parameters<typeof api.updateGrokContext>[1]>({});
  const save = async () => {
    if (saveTimer.current !== null) { window.clearTimeout(saveTimer.current); saveTimer.current = null; }
    const patch = pending.current; pending.current = {};
    if (!Object.keys(patch).length) return;
    try { const ctx = await api.updateGrokContext(project.id, patch); setContext(ctx); onContextChange.current?.(ctx); }
    catch (error) { props.notify('error', error instanceof Error ? error.message : 'Could not save the Grok brief.'); throw error; }
  };
  const persist = (patch: Parameters<typeof api.updateGrokContext>[1], delay = 600) => {
    pending.current = { ...pending.current, ...patch };
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void save().catch(() => undefined); }, delay);
  };
  const setGlobal = (value: string) => { setGlobalText(value); setContext(c => c ? { ...c, globalInstructions: value } : c); persist({ globalInstructions: value }); };

  const applyPreset = (id: string) => {
    const preset = presetById(id)!;
    const current = globalText.trim();
    const next = !current || GROK_PRESETS.some(p => p.text === current) ? preset.text : `${current}\n\n${preset.text}`;
    setGlobalText(next);
    setContext(c => c ? { ...c, useCase: id, globalInstructions: next } : c);
    persist({ useCase: id, globalInstructions: next }, 0);
  };

  const upload = async (files: FileList | null) => {
    const file = files?.[0]; if (!file) return;
    if (!/^image\/(png|jpeg|webp|heic|heif)$/i.test(file.type) && !/\.(png|jpe?g|webp)$/i.test(file.name)) { props.notify('error', 'Choose a JPEG, PNG or WebP reference photo.'); return; }
    setUploading(true);
    try {
      const imageDataUrl = await fileToDataUrl(file);
      const ctx = await api.uploadReference(project.id, { name: file.name.replace(/\.[^.]+$/, '').slice(0, 120) || 'Reference', role, imageDataUrl });
      setContext(ctx); onContextChange.current?.(ctx);
      props.notify('success', `${ROLE_LABEL[role]} reference added. It will be sent to Grok with the numbered photo.`);
    } catch (error) { props.notify('error', error instanceof Error ? error.message : 'Reference upload failed.'); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  const remove = async (ref: ReferencePhoto) => {
    try { const ctx = await api.deleteReference(project.id, ref.id); setContext(ctx); onContextChange.current?.(ctx); }
    catch (error) { props.notify('error', error instanceof Error ? error.message : 'Could not remove the reference.'); }
  };

  const mic = (target: { id: string; value: string; onChange: (value: string) => void; label: string }) =>
    props.renderMic ? props.renderMic(target) : <MicButton value={target.value} onChange={target.onChange} lang={speechLang} label={target.label} disabled={props.readOnly} compact={target.id !== 'global'} />;
  const regionsById = new Map(props.regions.map(r => [r.id, r]));
  const refs = context?.references ?? [];
  return <div className="inspector-scroll grok-panel">
    <div className="inspector-heading"><div className="eyebrow">GROK EDIT BRIEF</div><h2>Send to Grok</h2><p>Mark regions with the Pencil, say or type what to do with each number, add a reference face, then send the package.</p></div>

    <section className="grok-section" aria-label="Reference photos">
      <div className="panel-label-row"><span>Reference photos</span><span>{refs.length}/6</span></div>
      {refs.length ? <div className="grok-ref-grid">
        {refs.map(ref => <figure key={ref.id} className="grok-ref">
          <img src={api.referenceUrl(project.id, ref.id)} alt={`${ROLE_LABEL[ref.role]} reference ${ref.name}`} />
          <figcaption><span className={`grok-role ${ref.role}`}>{ROLE_LABEL[ref.role]}</span><span className="grok-ref-name">{ref.name}</span></figcaption>
          <button type="button" className="grok-ref-remove" aria-label={`Remove reference ${ref.name}`} onClick={() => void remove(ref)} disabled={props.readOnly}><Trash size={14} /></button>
        </figure>)}
      </div> : <button type="button" className="grok-ref-empty" onClick={() => fileRef.current?.click()} disabled={props.readOnly || uploading}>
        <UserFocus size={26} /><strong>Add a reference face</strong><span>The real person for a face swap or feature transfer onto a cartoon.</span>
      </button>}
      <div className="grok-ref-actions">
        <select aria-label="Reference role" value={role} onChange={e => setRole(e.target.value as ReferencePhoto['role'])}>
          <option value="face">Face (real person)</option><option value="style">Style (cartoon / art)</option><option value="other">Other</option>
        </select>
        <button type="button" className="button button-outline" onClick={() => fileRef.current?.click()} disabled={props.readOnly || uploading || refs.length >= 6}><Plus size={15} />{uploading ? 'Uploading…' : 'Upload reference'}</button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => void upload(e.target.files)} />
      </div>
    </section>

    <section className="grok-section" aria-label="Use case">
      <div className="panel-label-row"><span>Use case</span><span>{presetById(context?.useCase)?.short ?? 'Custom'}</span></div>
      <div className="grok-presets">
        {GROK_PRESETS.map(p => <button type="button" key={p.id} className={context?.useCase === p.id ? 'grok-chip active' : 'grok-chip'} title={p.text} onClick={() => applyPreset(p.id)} disabled={props.readOnly}><Sparkle size={13} />{p.title}</button>)}
      </div>
    </section>

    <section className="grok-section" aria-label="Global instructions">
      <div className="grok-global-head">
        <label className="field-label" htmlFor="grok-global">Global instructions</label>
        <select className="speech-lang" aria-label="Dictation language" value={speechLang} onChange={e => { setSpeechLang(e.target.value); persist({ speechLanguage: e.target.value }, 0); }}>
          {SPEECH_LANGUAGES.map(l => <option key={l.code} value={l.code}>🎤 {l.label}</option>)}
        </select>
      </div>
      <textarea id="grok-global" dir="auto" rows={5} value={globalText} maxLength={20000} placeholder="Type or dictate what Grok should do overall… (English or العربية)" onChange={e => setGlobal(e.target.value)} disabled={props.readOnly} />
      {mic({ id: 'global', value: globalText, onChange: setGlobal, label: 'global instructions' })}
    </section>

    <section className="grok-section" aria-label="Numbered region instructions">
      <div className="panel-label-row"><span>Numbered regions</span><span>{props.numbered.length}</span></div>
      {props.numbered.length ? props.numbered.map(item => {
        const region = regionsById.get(item.regionId);
        if (!region) return null;
        const onChange = (value: string) => props.onIntentChange(region.id, value);
        return <div key={item.regionId} className={props.selectedRegionId === item.regionId ? 'grok-region selected' : 'grok-region'} onFocusCapture={() => props.onSelectRegion(item.regionId)}>
          <div className="grok-region-head">
            <span className={`region-number-chip ${item.kind}`} style={{ background: item.color }}>{item.tag}</span>
            <strong>{region.name}</strong>
            <small>{item.kind === 'edit' ? 'Edit' : 'Keep'}{item.bbox ? ` · ${Math.round(item.bbox.width)}×${Math.round(item.bbox.height)} px` : ' · empty'}</small>
          </div>
          <textarea dir="auto" rows={2} value={region.intent} maxLength={2000} aria-label={`Instruction for ${item.tag} ${region.name}`} placeholder={item.kind === 'edit' ? `What should happen in ${item.tag}? e.g. “use the reference face here”` : `What must stay unchanged in ${item.tag}?`} onChange={e => onChange(e.target.value)} disabled={props.readOnly} />
          {mic({ id: item.regionId, value: region.intent, onChange, label: `${item.tag} ${region.name}` })}
        </div>;
      }) : <div className="empty-inline"><ImageSquare size={22} /><strong>No regions yet</strong><span>Use Brush, Lasso, Rectangle or Suggest to mark areas; each gets a number (#1, #2…).</span></div>}
    </section>
    {props.footer?.(context, save)}
  </div>;
}
