import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Editor, type EditorHandle, type Tool } from './components/Editor';
import { Compare } from './components/Compare';
import { Icon } from './components/Icon';
import { fromView, numberRegions, regionTags, swapSides, type Region, type Shape, type Side } from './lib/regions';
import { buildBrief, missingNotes, QUICK_NOTES, unplaced, type AttachMode } from './lib/prompt';
import { defaultFeather } from './lib/mask';
import { initialTransform, type Transform } from './lib/align';
import { alignResult, canvasToBlob, loadPicture, renderClean, renderComposite, renderMarked, renderPairMap, type Picture } from './lib/render';
import { canShareFiles, ClipboardError, copyImage, copyText, download, imageFromDataTransfer, readClipboardImage, shareFiles } from './lib/clipboard';
import { clearSession, loadSession, saveSession } from './lib/storage';

type Step = 'mark' | 'send' | 'result';
type Target = 'photo' | 'result' | 'second';
interface ResultState { picture: Picture; transform: Transform; how: 'auto' | 'fit' | 'manual' }
interface Toast { id: number; kind: 'ok' | 'error' | 'info'; text: string }
interface SendItem { key: string; label: string; sub: string; file: string; make: () => HTMLCanvasElement }

const uid = () => Math.random().toString(36).slice(2, 10);
const pref = <T,>(key: string, fallback: T): T => { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v) as T; } catch { return fallback; } };
const setPref = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };
const isTyping = (t: EventTarget | null) => t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement || (t instanceof HTMLElement && t.isContentEditable);
const baseName = (name: string) => (name.replace(/\.[a-z0-9]+$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'photo').slice(0, 40);
const hasShapes = (shapes?: Shape[]) => Boolean(shapes?.some(s => !s.erase));
const SIDE_NAME: Record<Side, string> = { from: 'Take from', edit: 'Edit this' };

/** Undo keeps notes as typed: restoring older shapes never throws away text written since. */
function mergeNotes(restored: Region[], current: Region[]): Region[] {
  const byId = new Map(current.map(r => [r.id, r]));
  return restored.map(r => { const c = byId.get(r.id); return c ? { ...r, note: c.note, useResult: c.useResult } : r; });
}

export function App() {
  const [photo, setPhoto] = useState<Picture | null>(null);
  const [photoName, setPhotoName] = useState('photo');
  const [fromPhoto, setFromPhoto] = useState<Picture | null>(null);
  const [regions, setRegionsState] = useState<Region[]>([]);
  const regionsRef = useRef(regions);
  const past = useRef<Region[][]>([]), future = useRef<Region[][]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pane, setPane] = useState<Side>('edit');
  const [splitPref, setSplitPref] = useState<boolean>(() => pref('pb.split', true));
  const [stageWidth, setStageWidth] = useState(0);
  const [tool, setTool] = useState<Tool>(() => pref('pb.tool', 'brush'));
  const [erase, setErase] = useState(false);
  const [brushSize, setBrushSize] = useState<number>(() => pref('pb.brush', 28));
  const [pencilOnly, setPencilOnly] = useState<boolean>(() => pref('pb.pencilOnly', false));
  const [overall, setOverall] = useState('');
  const [attach, setAttach] = useState<AttachMode>(() => pref('pb.attach', 'clean+marked'));
  const [step, setStep] = useState<Step>('mark');
  const [result, setResult] = useState<ResultState | null>(null);
  const [feather, setFeather] = useState(8);
  const [afterView, setAfterView] = useState<'final' | 'raw'>('final');
  const [finalCanvas, setFinalCanvas] = useState<HTMLCanvasElement | null>(null);
  const [rawCanvas, setRawCanvas] = useState<HTMLCanvasElement | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [incoming, setIncoming] = useState<{ blob: Blob; name: string; second: boolean } | null>(null);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  /** Pre-encoded so Share/Save open instantly: Safari drops the share sheet if encoding runs after the tap. */
  const [sendReady, setSendReady] = useState<File[] | null>(null);
  const [finalReady, setFinalReady] = useState<Blob | null>(null);
  const pencilAuto = useRef(false);
  const [, force] = useState(0);
  const editRef = useRef<EditorHandle>(null);
  const fromRef = useRef<EditorHandle>(null);
  const stageRef = useRef<HTMLElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileTarget = useRef<Target>('photo');

  const notify = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t.slice(-2), { id, kind, text }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), kind === 'error' ? 6000 : 4000);
  }, []);
  const fail = useCallback((error: unknown, fallback: string) => notify('error', error instanceof Error && error.message ? error.message : fallback), [notify]);

  // ---------- regions + history ----------
  const setRegions = (next: Region[]) => { regionsRef.current = next; setRegionsState(next); };
  const resetHistory = () => { past.current = []; future.current = []; };
  const commit = (next: Region[]) => {
    past.current.push(regionsRef.current);
    if (past.current.length > 150) past.current.shift();
    future.current = [];
    setRegions(next);
  };
  const undo = () => {
    const prev = past.current.pop(); if (!prev) return;
    future.current.push(regionsRef.current);
    const next = mergeNotes(prev, regionsRef.current);
    setRegions(next);
    if (activeId && !next.some(r => r.id === activeId)) setActiveId(null);
    force(x => x + 1);
  };
  const redo = () => {
    const nextState = future.current.pop(); if (!nextState) return;
    past.current.push(regionsRef.current);
    setRegions(mergeNotes(nextState, regionsRef.current));
    force(x => x + 1);
  };
  const patchRegion = (id: string, patch: Partial<Region>, history = true) => {
    const next = regionsRef.current.map(r => (r.id === id ? { ...r, ...patch } : r));
    if (history) commit(next); else setRegions(next);
  };

  const onShape = (shape: Shape, side: Side) => {
    const rs = regionsRef.current;
    const active = rs.find(r => r.id === activeId);
    if (side === 'from') {
      if (active?.kind === 'keep') { notify('info', 'Keep areas only protect the photo you edit. Tap New area to mark something to take.'); return; }
      if (active) { commit(rs.map(r => (r.id === active.id ? { ...r, fromShapes: [...(r.fromShapes ?? []), shape] } : r))); return; }
      if (shape.erase) { notify('info', 'Pick an area in the list first, then erase from it.'); return; }
      const region: Region = { id: uid(), kind: 'edit', note: '', shapes: [], fromShapes: [shape] };
      commit([...rs, region]); setActiveId(region.id);
      return;
    }
    if (active) { commit(rs.map(r => (r.id === active.id ? { ...r, shapes: [...r.shapes, shape] } : r))); return; }
    if (shape.erase) { notify('info', 'Pick an area in the list first, then erase from it.'); return; }
    const region: Region = { id: uid(), kind: 'edit', note: '', shapes: [shape] };
    commit([...rs, region]); setActiveId(region.id);
  };

  const two = Boolean(fromPhoto);
  const numbered = useMemo(() => (photo ? numberRegions(regions, photo.width, photo.height) : []), [regions, photo]);
  const fromNumbered = useMemo(() => (fromPhoto ? numberRegions(regions, fromPhoto.width, fromPhoto.height, 'from') : null), [regions, fromPhoto]);
  const fromRegions = useMemo(() => fromView(regions), [regions]);
  const tags = useMemo(() => regionTags(regions), [regions]);
  const editAreas = numbered.filter(n => n.kind === 'edit' && n.bbox);
  const brief = useMemo(() => (photo ? buildBrief({
    width: photo.width, height: photo.height, regions: numbered, overall, attach,
    from: fromPhoto && fromNumbered ? { width: fromPhoto.width, height: fromPhoto.height, regions: fromNumbered } : null,
  }) : ''), [photo, fromPhoto, numbered, fromNumbered, overall, attach]);
  const missing = missingNotes(numbered);
  const notPlaced = fromNumbered ? unplaced(numbered, fromNumbered) : [];
  const readyToSend = editAreas.some(n => n.note.trim());
  const split = two && splitPref && stageWidth >= 700;

  // ---------- loading pictures ----------
  const startWithPhoto = useCallback(async (blob: Blob, name = 'photo') => {
    setBusy('Opening photo…');
    try {
      const { picture, downscaled } = await loadPicture(blob);
      setPhoto(picture); setPhotoName(baseName(name)); setFromPhoto(null); setPane('edit');
      setRegions([]); resetHistory();
      setActiveId(null); setResult(null); setOverall(''); setDone({});
      setFeather(defaultFeather(picture.width, picture.height));
      setStep('mark');
      notify('ok', downscaled ? `Photo opened (scaled to ${picture.width}×${picture.height} to fit iPad Safari’s limit).` : 'Photo opened. Draw over the first area you want changed.');
    } catch (error) { fail(error, 'Couldn’t open that image.'); }
    finally { setBusy(null); }
  }, [notify, fail]);

  /** Add a second photo. role 'from': it's the one to take features from. role 'edit': it's the one to edit, and the current photo becomes the take-from photo. */
  const addSecond = useCallback(async (blob: Blob, name: string, role: Side) => {
    if (!photo) return;
    setBusy('Opening photo…');
    try {
      const { picture } = await loadPicture(blob);
      if (role === 'from') {
        setFromPhoto(picture);
        setPane('from');
        notify('ok', 'Two photos open. Mark what to take on “Take from”, and the same number where it goes on “Edit this”.');
      } else {
        const { regions: swapped, droppedKeeps } = swapSides(regionsRef.current);
        setFromPhoto(photo);
        setPhoto(picture); setPhotoName(baseName(name));
        setRegions(swapped); resetHistory();
        setFeather(defaultFeather(picture.width, picture.height));
        setPane('edit');
        notify('ok', `Two photos open. Your earlier marks are now on “Take from”${droppedKeeps ? '; Keep areas were removed (they only apply to the photo you edit)' : ''}. Mark the same numbers on “Edit this”.`);
      }
      setResult(null); setDone({}); setStep('mark');
    } catch (error) { fail(error, 'Couldn’t open that image.'); }
    finally { setBusy(null); }
  }, [photo, notify, fail]);

  const swapRoles = () => {
    if (!photo || !fromPhoto) return;
    if (result && !window.confirm('Swap the photos? The current result will be cleared.')) return;
    const { regions: swapped, droppedKeeps } = swapSides(regionsRef.current);
    setPhoto(fromPhoto); setFromPhoto(photo);
    setRegions(swapped); resetHistory();
    setFeather(defaultFeather(fromPhoto.width, fromPhoto.height));
    setResult(null); setDone({});
    setPane(p => (p === 'edit' ? 'from' : 'edit'));
    notify('ok', `Swapped. Numbers stay matched${droppedKeeps ? '; Keep areas were removed' : ''}.`);
  };

  const removeFrom = () => {
    if (!fromPhoto) return;
    if (regionsRef.current.some(r => hasShapes(r.fromShapes)) && !window.confirm('Remove the “Take from” photo and its marks?')) return;
    setFromPhoto(null); setPane('edit');
    setRegions(regionsRef.current.map(r => ({ ...r, fromShapes: undefined })).filter(r => hasShapes(r.shapes) || r.note.trim()));
    resetHistory();
  };

  const takeResult = useCallback(async (blob: Blob) => {
    if (!photo) return;
    setBusy('Lining up the result…');
    try {
      const { picture } = await loadPicture(blob);
      await new Promise(r => setTimeout(r, 30)); // let the busy state paint
      let transform = initialTransform(photo.width, photo.height, picture.width, picture.height);
      let how: ResultState['how'] = 'fit';
      try {
        const aligned = alignResult(photo, picture, regionsRef.current);
        if (Number.isFinite(aligned.error) && aligned.error < 0.75) { transform = aligned.transform; how = 'auto'; }
      } catch { /* keep the plain fit */ }
      setResult({ picture, transform, how });
      setAfterView('final');
      setRegions(regionsRef.current.map(r => ({ ...r, useResult: true })));
      setStep('result');
      notify(how === 'auto' ? 'ok' : 'info', how === 'auto'
        ? 'Result lined up. Only your numbered areas use it — drag to compare.'
        : 'Couldn’t line it up automatically. Check “Raw result” and nudge it under Alignment.');
    } catch (error) { fail(error, 'Couldn’t open that image.'); }
    finally { setBusy(null); }
  }, [photo, notify, fail]);

  /** One entry point for paste, drop and the file picker. */
  const receive = useCallback((blob: Blob, name = 'pasted', target?: Target) => {
    if (target === 'photo' || !photo) { void startWithPhoto(blob, name); return; }
    if (target === 'result') { void takeResult(blob); return; }
    if (target === 'second') { setIncoming({ blob, name, second: true }); return; }
    if (step !== 'mark') { void takeResult(blob); return; }
    setIncoming({ blob, name, second: false });
  }, [photo, step, startWithPhoto, takeResult]);

  const pasteButton = async (target: Target) => {
    try { receive(await readClipboardImage(), 'pasted', target); }
    catch (error) { notify(error instanceof ClipboardError ? 'info' : 'error', error instanceof Error ? error.message : 'Couldn’t paste.'); }
  };
  const chooseFile = (target: Target) => { fileTarget.current = target; fileRef.current?.click(); };

  // ⌘V / drag-and-drop anywhere
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = imageFromDataTransfer(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      receive(file, file.name || 'pasted');
    };
    const onDragOver = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      const file = imageFromDataTransfer(e.dataTransfer);
      if (!file) return;
      e.preventDefault();
      receive(file, file.name);
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => { window.removeEventListener('paste', onPaste); window.removeEventListener('dragover', onDragOver); window.removeEventListener('drop', onDrop); };
  }, [receive]);

  // stage width decides side-by-side vs tabs
  useEffect(() => {
    const el = stageRef.current; if (!el) return;
    const ro = new ResizeObserver(() => setStageWidth(el.clientWidth));
    ro.observe(el); setStageWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [photo, step]);

  const fitAll = () => { editRef.current?.fit(); fromRef.current?.fit(); };

  // ---------- keyboard (Mac) ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || !photo) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod || step !== 'mark') return;
      const k = e.key.toLowerCase();
      if (k === 'b') setTool('brush'); else if (k === 'l') setTool('lasso'); else if (k === 'r') setTool('box');
      else if (k === 'e') setErase(x => !x); else if (k === 'n') setActiveId(null); else if (k === '0') fitAll();
      else if (k === 't' && two) setPane(p => (p === 'edit' ? 'from' : 'edit'));
      else if (k === '[') setBrushSize(s => Math.max(4, Math.round(s / 1.25))); else if (k === ']') setBrushSize(s => Math.min(160, Math.round(s * 1.25)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => setPref('pb.tool', tool), [tool]);
  useEffect(() => setPref('pb.brush', brushSize), [brushSize]);
  useEffect(() => setPref('pb.pencilOnly', pencilOnly), [pencilOnly]);
  useEffect(() => setPref('pb.attach', attach), [attach]);
  useEffect(() => setPref('pb.split', splitPref), [splitPref]);

  // ---------- restore + autosave ----------
  useEffect(() => {
    let live = true;
    (async () => {
      const s = await loadSession();
      if (!s || !live) { setRestoring(false); return; }
      try {
        const { picture } = await loadPicture(s.photo);
        const from = s.fromPhoto ? (await loadPicture(s.fromPhoto)).picture : null;
        if (!live) return;
        setPhoto(picture); setFromPhoto(from); setPhotoName(s.photoName); setRegions(s.regions); setOverall(s.overall); setAttach(s.attach);
        setFeather(s.feather ?? defaultFeather(picture.width, picture.height));
        if (s.result && s.transform) {
          const r = await loadPicture(s.result);
          if (live) { setResult({ picture: r.picture, transform: s.transform, how: 'manual' }); setStep('result'); }
        }
      } catch { await clearSession(); }
      finally { if (live) setRestoring(false); }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (restoring || !photo) return;
    const t = setTimeout(() => void saveSession({
      photo: photo.blob, photoName, fromPhoto: fromPhoto?.blob ?? null, regions, overall, attach,
      result: result?.picture.blob ?? null, transform: result?.transform ?? null, feather, savedAt: Date.now(),
    }), 500);
    return () => clearTimeout(t);
  }, [restoring, photo, photoName, fromPhoto, regions, overall, attach, result, feather]);

  // ---------- composite (debounced; full resolution) ----------
  const releaseCanvas = (c: HTMLCanvasElement | null) => { if (c) { c.width = 0; c.height = 0; } }; // Safari frees canvas memory late otherwise
  useEffect(() => {
    if (!photo || !result || step !== 'result') return;
    const t = setTimeout(() => {
      const next = renderComposite(photo, result.picture, result.transform, regions, feather, 'final');
      setFinalCanvas(next);
      setFinalReady(null);
      void canvasToBlob(next).then(b => setFinalReady(b)).catch(() => undefined);
    }, 60);
    return () => clearTimeout(t);
  }, [photo, result, regions, feather, step]);
  useEffect(() => {
    if (!photo || !result || step !== 'result' || afterView !== 'raw') { setRawCanvas(null); return; }
    setRawCanvas(renderComposite(photo, result.picture, result.transform, [], 0, 'raw'));
  }, [photo, result, step, afterView]);
  useEffect(() => { if (!result) setFinalCanvas(null); }, [result]);
  // Free the previous full-size canvas once React has switched to the new one.
  useEffect(() => () => releaseCanvas(finalCanvas), [finalCanvas]);
  useEffect(() => () => releaseCanvas(rawCanvas), [rawCanvas]);

  // ---------- Send step: what gets attached, in order ----------
  const sendItems = useMemo((): SendItem[] => {
    if (!photo) return [];
    const n = photoName;
    if (fromPhoto) {
      return attach === 'clean+marked' ? [
        { key: 'from', label: 'Copy “take from” photo', sub: 'Image 1', file: `${n}-take-from.png`, make: () => renderClean(fromPhoto) },
        { key: 'edit', label: 'Copy photo to edit', sub: 'Image 2', file: `${n}.png`, make: () => renderClean(photo) },
        { key: 'map', label: 'Copy map', sub: 'Image 3 · both photos, matching numbers', file: `${n}-map.png`, make: () => renderPairMap(fromPhoto, photo, regions) },
      ] : [
        { key: 'from-map', label: 'Copy marked “take from” photo', sub: 'Image 1', file: `${n}-take-from-marked.png`, make: () => renderMarked(fromPhoto, regions, undefined, 'from') },
        { key: 'edit-map', label: 'Copy marked photo to edit', sub: 'Image 2', file: `${n}-marked.png`, make: () => renderMarked(photo, regions) },
      ];
    }
    return attach === 'clean+marked' ? [
      { key: 'edit', label: 'Copy photo', sub: 'The clean photo to edit', file: `${n}.png`, make: () => renderClean(photo) },
      { key: 'map', label: 'Copy map', sub: 'Numbered outlines show where', file: `${n}-map.png`, make: () => renderMarked(photo, regions) },
    ] : [
      { key: 'edit-map', label: 'Copy marked photo', sub: 'Numbered outlines show where', file: `${n}-marked.png`, make: () => renderMarked(photo, regions) },
    ];
  }, [photo, fromPhoto, regions, attach, photoName]);

  useEffect(() => {
    if (!photo || step !== 'send') return;
    let url: string | null = null, live = true;
    setSendReady(null);
    const t = setTimeout(async () => {
      try {
        const preview = fromPhoto ? renderPairMap(fromPhoto, photo, regions, 1800) : renderMarked(photo, regions, 1400);
        const pb = await canvasToBlob(preview, 'image/jpeg', 0.85);
        if (!live) return;
        url = URL.createObjectURL(pb); setPreviewUrl(url);
        const files: File[] = [];
        for (const item of sendItems) files.push(new File([await canvasToBlob(item.make())], item.file, { type: 'image/png' }));
        if (live) setSendReady(files);
      } catch { /* preview stays empty; copy buttons still render on demand */ }
    }, 80);
    return () => { live = false; clearTimeout(t); if (url) URL.revokeObjectURL(url); };
  }, [photo, fromPhoto, regions, step, sendItems]);

  // ---------- actions ----------
  const newPhoto = async () => {
    if (photo && (regions.length || result) && !window.confirm('Start over? Your photos, areas and result will be cleared.')) return;
    await clearSession();
    setPhoto(null); setFromPhoto(null); setRegions([]); resetHistory(); setResult(null); setActiveId(null); setStep('mark'); setOverall(''); setDone({}); setPane('edit');
  };

  const markDone = (key: string) => setDone(d => ({ ...d, [key]: true }));
  const doCopyItem = async (item: SendItem, index: number) => {
    try {
      const ready = sendReady?.[index];
      await copyImage(ready ? Promise.resolve(ready) : canvasToBlob(item.make()));
      markDone(item.key);
      notify('ok', `Copied ${item.sub.split(' · ')[0].replace(/^The /, 'the ')}. Paste it into your AI app.`);
    } catch (error) { fail(error, 'Couldn’t copy the image. Try Share instead.'); }
  };
  const doCopyBrief = async () => {
    try { await copyText(brief); markDone('brief'); notify('ok', 'Brief copied. Paste it as the message.'); }
    catch (error) { fail(error, 'Couldn’t copy the brief. Select the text below and copy it.'); }
  };
  const doShare = async () => {
    try {
      if (!sendReady) { notify('info', 'Still preparing the images — try again in a second.'); return; }
      void copyText(brief).then(() => markDone('brief')).catch(() => undefined);
      if (!canShareFiles(sendReady)) { notify('info', 'Sharing files isn’t available here. Use the copy buttons instead.'); return; }
      if (await shareFiles(sendReady, brief)) { markDone('share'); notify('ok', 'Shared. The brief is on your clipboard too — paste it as the message.'); }
    } catch (error) { fail(error, 'Couldn’t open the share sheet.'); }
  };

  const finalBlob = () => (finalReady ? Promise.resolve(finalReady) : canvasToBlob(finalCanvas ?? renderComposite(photo!, result!.picture, result!.transform, regions, feather)));
  const doCopyFinal = async () => {
    try { await copyImage(finalBlob()); notify('ok', 'Final image copied.'); }
    catch (error) { fail(error, 'Couldn’t copy. Use Save instead.'); }
  };
  const doSaveFinal = async () => {
    try {
      if (!finalReady) { notify('info', 'Still preparing the full-size image — try again in a second.'); return; }
      const file = new File([finalReady], `${photoName}-edited.png`, { type: 'image/png' });
      if (canShareFiles([file])) { if (await shareFiles([file])) notify('ok', 'Done.'); }
      else { download(file, file.name); notify('ok', 'Saved to your Downloads.'); }
    } catch (error) { fail(error, 'Couldn’t save the image.'); }
  };
  const keepEditing = async () => {
    if (!finalCanvas) return;
    setBusy('Preparing next round…');
    try {
      const { picture } = await loadPicture(await canvasToBlob(finalCanvas));
      setPhoto(picture); setResult(null);
      setRegions(regionsRef.current.map(r => ({ ...r, note: '', useResult: true }))); resetHistory();
      setDone({}); setStep('mark'); setPane('edit');
      notify('ok', 'The edited photo is your new starting point. Areas kept, notes cleared.');
    } catch (error) { fail(error, 'Couldn’t continue.'); }
    finally { setBusy(null); }
  };
  const nudge = (dx: number, dy: number, ds = 0) => {
    if (!result || !photo) return;
    const t = result.transform;
    const m = 1 + ds;
    const cx = photo.width / 2, cy = photo.height / 2;
    const unit = Math.max(1, Math.round(Math.max(photo.width, photo.height) / 1000));
    setResult({ ...result, how: 'manual', transform: { sx: t.sx * m, sy: t.sy * m, tx: cx - (cx - t.tx) * m + dx * unit, ty: cy - (cy - t.ty) * m + dy * unit } });
  };
  const realign = async () => {
    if (!result || !photo) return;
    setBusy('Lining up the result…');
    await new Promise(r => setTimeout(r, 30));
    try {
      const a = alignResult(photo, result.picture, regions);
      if (Number.isFinite(a.error)) { setResult({ ...result, transform: a.transform, how: 'auto' }); notify('ok', 'Re-aligned.'); }
      else notify('info', 'Couldn’t find a confident match. Nudge it by hand.');
    } finally { setBusy(null); }
  };

  // ---------- render helpers ----------
  const canSend = Boolean(photo) && readyToSend;
  const stepButton = (s: Step, n: number, label: string, disabled = false) =>
    <button type="button" className={`step ${step === s ? 'on' : ''}`} disabled={disabled} onClick={() => setStep(s)} aria-current={step === s ? 'step' : undefined}>
      <span className="step-n">{n}</span><span className="step-label">{label}</span>
    </button>;

  /** What the pill over a canvas says: which area you're drawing into, and what's still missing on the other photo. */
  const paneStatus = (side: Side) => {
    const active = regions.find(r => r.id === activeId);
    const tag = active ? tags.get(active.id) : null;
    if (erase) return active ? `Erasing from area ${tag?.tag}` : 'Pick an area to erase from';
    if (!active || !tag) return 'Next stroke starts a new area';
    if (side === 'from' && active.kind === 'keep') return `K${tag.number} is a Keep area — only on “Edit this”`;
    const here = hasShapes(side === 'edit' ? active.shapes : active.fromShapes);
    const there = hasShapes(side === 'edit' ? active.fromShapes : active.shapes);
    const num = <b style={{ color: tag.color }}>{tag.tag}</b>;
    if (two && active.kind === 'edit' && !here && there) return <>Area {num}: mark it here too</>;
    return <>Drawing into area {num}</>;
  };

  const editorFor = (side: Side) => {
    const pic = side === 'edit' ? photo! : fromPhoto!;
    return <Editor
      key={side}
      ref={side === 'edit' ? editRef : fromRef}
      photo={pic}
      regions={side === 'edit' ? regions : fromRegions}
      activeId={activeId} tool={tool} erase={erase} brushSize={brushSize} pencilOnly={pencilOnly}
      onPencilSeen={() => { if (pencilAuto.current) return; pencilAuto.current = true; setPencilOnly(true); notify('info', 'Apple Pencil detected: Pencil draws, fingers move and zoom. Turn off with “Pencil only”.'); }}
      onShape={shape => onShape(shape, side)}
      onSelect={id => setActiveId(id)}
      onActivate={() => setPane(side)}
    />;
  };

  return <div className="app">
    <header className="topbar">
      <div className="brand"><span className="brand-mark" aria-hidden="true">1</span><span className="brand-name">PhotoBrief</span></div>
      {photo && <nav className="steps" aria-label="Steps">
        {stepButton('mark', 1, 'Mark')}
        {stepButton('send', 2, 'Send', !canSend)}
        {stepButton('result', 3, 'Result', !canSend && !result)}
      </nav>}
      <div className="topbar-right">
        {photo && <button type="button" className="btn ghost" onClick={() => void newPhoto()}><Icon name="photo" />New</button>}
      </div>
    </header>

    {restoring ? <main className="empty"><p className="muted">Loading…</p></main>
      : !photo ? <Welcome onPaste={() => void pasteButton('photo')} onChoose={() => chooseFile('photo')} />
      : <main className={`workspace step-${step}`}>
        <section className="stage" aria-label="Photos" ref={stageRef}>
          {step === 'mark' && <>
            {split ? <div className="panes">
              {(['from', 'edit'] as Side[]).map(side => <div key={side} className={`pane ${pane === side ? 'on' : ''}`}>
                {editorFor(side)}
                <div className="pane-label"><span className={`role ${side}`}>{SIDE_NAME[side]}</span><span className="pane-status">{paneStatus(side)}</span></div>
              </div>)}
            </div> : <div className="panes single">
              <div className="pane on">
                {editorFor(two ? pane : 'edit')}
                <div className="pane-label">
                  {two ? <div className="seg" role="tablist" aria-label="Photo">
                    {(['from', 'edit'] as Side[]).map(side => <button key={side} type="button" role="tab" aria-selected={pane === side} className={pane === side ? 'on' : ''} onClick={() => setPane(side)}>{SIDE_NAME[side]}</button>)}
                  </div> : null}
                  <span className="pane-status">{paneStatus(two ? pane : 'edit')}</span>
                </div>
              </div>
            </div>}
            <div className="toolbar" role="toolbar" aria-label="Drawing tools">
              <div className="seg">
                <ToolButton icon="brush" label="Brush" on={tool === 'brush'} onClick={() => setTool('brush')} />
                <ToolButton icon="lasso" label="Lasso" on={tool === 'lasso'} onClick={() => setTool('lasso')} />
                <ToolButton icon="box" label="Box" on={tool === 'box'} onClick={() => setTool('box')} />
              </div>
              <ToolButton icon="erase" label="Erase" on={erase} onClick={() => setErase(x => !x)} />
              {tool === 'brush' && <label className="size" title="Brush size">
                <span className="dot" style={{ width: Math.max(6, Math.min(26, brushSize / 3)), height: Math.max(6, Math.min(26, brushSize / 3)) }} />
                <input type="range" min={4} max={160} value={brushSize} onChange={e => setBrushSize(Number(e.target.value))} aria-label="Brush size" />
              </label>}
              <span className="toolbar-gap" />
              <ToolButton icon="undo" label="Undo" onClick={undo} disabled={!past.current.length} />
              <ToolButton icon="redo" label="Redo" onClick={redo} disabled={!future.current.length} />
              <ToolButton icon="fit" label="Fit" onClick={fitAll} />
              <ToolButton icon="pencil" label="Pencil only" on={pencilOnly} onClick={() => setPencilOnly(x => !x)} />
              {two && stageWidth >= 700 && <ToolButton icon="split" label={splitPref ? 'One' : 'Both'} onClick={() => setSplitPref(x => !x)} />}
            </div>
          </>}
          {step === 'send' && <div className="preview">{previewUrl ? <img src={previewUrl} alt="Your photos with numbered areas" /> : <p className="muted">Preparing…</p>}</div>}
          {step === 'result' && (result && finalCanvas
            ? <Compare before={photo.img} after={afterView === 'raw' && rawCanvas ? rawCanvas : finalCanvas} width={photo.width} height={photo.height} beforeLabel="Before" afterLabel={afterView === 'final' ? 'After' : 'Raw result'} />
            : <div className="drop-result">
              <div className="drop-card">
                <h2>Paste the AI’s result</h2>
                <p className="muted">Copy the image your AI app returned, then paste it here. It gets lined up automatically and only your numbered areas are used.</p>
                <button type="button" className="btn primary big" onClick={() => void pasteButton('result')}><Icon name="paste" size={22} />Paste result</button>
                <button type="button" className="btn" onClick={() => chooseFile('result')}><Icon name="photo" />Choose file</button>
                <p className="hint">Or drop it here · ⌘V on Mac</p>
              </div>
            </div>)}
        </section>

        <aside className="panel">
          {step === 'mark' && <>
            {two ? <div className="pair-card">
              <div className="pair-row">
                <Thumb pic={fromPhoto!} label="Take from" on={pane === 'from'} onClick={() => setPane('from')} />
                <button type="button" className="icon-btn" aria-label="Swap the two photos" title="Swap roles" onClick={swapRoles}><Icon name="swap" /></button>
                <Thumb pic={photo} label="Edit this" on={pane === 'edit'} onClick={() => setPane('edit')} />
              </div>
              <p className="hint">Mark what to take on <b>Take from</b> and the same number where it goes on <b>Edit this</b>. Only <b>Edit this</b> changes.</p>
              <button type="button" className="link" onClick={removeFrom}>Remove the “Take from” photo</button>
            </div> : <div className="second-card">
              <div><b>Moving a face or features from another photo?</b><p className="hint">Add it, then number the same areas on both.</p></div>
              <div className="row">
                <button type="button" className="btn small grow" onClick={() => void pasteButton('second')}><Icon name="paste" size={18} />Paste 2nd photo</button>
                <button type="button" className="btn small" onClick={() => chooseFile('second')} aria-label="Choose 2nd photo"><Icon name="photo" size={18} /></button>
              </div>
            </div>}

            <div className="panel-head">
              <h2>Areas</h2>
              <button type="button" className="btn small" onClick={() => { setActiveId(null); setErase(false); }}><Icon name="plus" size={18} />New area</button>
            </div>
            {!regions.length && <p className="muted tip">{two
              ? <>Draw over what you want to take (e.g. her face) on <b>Take from</b>. It becomes area <b>1</b>. Then draw where it goes on <b>Edit this</b>.</>
              : <>Draw over something you want changed. It becomes area <b>1</b>. Tap <b>New area</b> before drawing the next one.</>}</p>}
            <ol className="areas">
              {regions.map((r, i) => {
                const t = tags.get(r.id)!;
                const n = numbered[i];
                const onFrom = hasShapes(r.fromShapes), onEdit = Boolean(n?.bbox);
                return <li key={r.id} className={`area ${r.id === activeId ? 'on' : ''}`} onClick={() => setActiveId(r.id)}>
                  <div className="area-top">
                    <span className={`chip ${r.kind}`} style={{ background: t.color }}>{t.tag}</span>
                    <div className="seg tiny" role="radiogroup" aria-label={`Area ${t.tag} type`}>
                      <button type="button" className={r.kind === 'edit' ? 'on' : ''} onClick={e => { e.stopPropagation(); if (r.kind !== 'edit') patchRegion(r.id, { kind: 'edit' }); }}>Change</button>
                      <button type="button" className={r.kind === 'keep' ? 'on' : ''} onClick={e => { e.stopPropagation(); if (r.kind !== 'keep') patchRegion(r.id, { kind: 'keep' }); }}><Icon name="shield" size={14} />Keep</button>
                    </div>
                    <span className="area-actions">
                      <button type="button" className="icon-btn" aria-label="Move up" disabled={i === 0} onClick={e => { e.stopPropagation(); const rs = [...regionsRef.current]; [rs[i - 1], rs[i]] = [rs[i], rs[i - 1]]; commit(rs); }}><Icon name="up" size={16} /></button>
                      <button type="button" className="icon-btn" aria-label="Move down" disabled={i === regions.length - 1} onClick={e => { e.stopPropagation(); const rs = [...regionsRef.current]; [rs[i + 1], rs[i]] = [rs[i], rs[i + 1]]; commit(rs); }}><Icon name="down" size={16} /></button>
                      <button type="button" className="icon-btn danger" aria-label={`Delete area ${t.tag}`} onClick={e => { e.stopPropagation(); commit(regionsRef.current.filter(x => x.id !== r.id)); if (activeId === r.id) setActiveId(null); }}><Icon name="trash" size={16} /></button>
                    </span>
                  </div>
                  {two && r.kind === 'edit' && <div className="sides">
                    <span className={onFrom ? 'side ok' : 'side'}>{onFrom ? <Icon name="check" size={13} /> : '–'} Take from</span>
                    <span className={onEdit ? 'side ok' : 'side'}>{onEdit ? <Icon name="check" size={13} /> : '–'} Edit this</span>
                  </div>}
                  <textarea
                    value={r.note} dir="auto" rows={2}
                    placeholder={r.kind === 'keep' ? 'Optional: what to protect, e.g. “her hair”'
                      : two && onFrom ? 'What to take and how, e.g. “her eyes, nose and smile, drawn in the cartoon’s style”'
                      : 'What should change here? (tap the mic on the keyboard to dictate)'}
                    onChange={e => patchRegion(r.id, { note: e.target.value }, false)}
                    onFocus={() => setActiveId(r.id)}
                    aria-label={`Note for area ${t.tag}`}
                  />
                  {two && onFrom && !onEdit && <p className="warn">Now mark where it goes on <b>Edit this</b>.</p>}
                  {!onEdit && !onFrom && <p className="warn">Empty — draw into it or delete it.</p>}
                </li>;
              })}
            </ol>
            <label className="field">
              <span>Overall note <span className="muted">(optional)</span></span>
              <textarea value={overall} dir="auto" rows={2} onChange={e => setOverall(e.target.value)} placeholder="Anything that applies to the whole edit" />
            </label>
            <div className="quick">{QUICK_NOTES.map(q => <button key={q.label} type="button" className="quick-chip" title={q.text} onClick={() => setOverall(o => (o.includes(q.text) ? o : `${o.trim()} ${q.text}`.trim()))}>+ {q.label}</button>)}</div>
            <div className="panel-foot">
              {missing.length > 0 && <p className="warn">Area {missing.join(', ')} {missing.length === 1 ? 'has' : 'have'} no note yet and will be left out.</p>}
              {notPlaced.length > 0 && <p className="warn">Area {notPlaced.join(', ')} {notPlaced.length === 1 ? 'is' : 'are'} only on “Take from” and will be left out.</p>}
              <button type="button" className="btn primary full" disabled={!canSend} onClick={() => setStep('send')}>Next: send to your AI<Icon name="arrow" /></button>
            </div>
          </>}

          {step === 'send' && <>
            <div className="panel-head"><h2>Send to your AI</h2></div>
            <div className="field">
              <span>What you’ll attach</span>
              <div className="seg wide">
                <button type="button" className={attach === 'clean+marked' ? 'on' : ''} onClick={() => setAttach('clean+marked')}>{two ? 'Photos + map' : 'Photo + map'} <span className="muted">· best</span></button>
                <button type="button" className={attach === 'marked-only' ? 'on' : ''} onClick={() => setAttach('marked-only')}>Marked only</button>
              </div>
            </div>

            <ol className="send-steps">
              {sendItems.map((item, i) => <SendStep key={item.key} n={i + 1} done={done[item.key]} label={item.label} sub={item.sub} onClick={() => void doCopyItem(item, i)} />)}
              <SendStep n={sendItems.length + 1} done={done.brief} label="Copy brief" sub="Paste as the message" onClick={() => void doCopyBrief()} />
            </ol>
            <button type="button" className="btn full" onClick={() => void doShare()}><Icon name="share" />Share {sendItems.length > 1 ? `all ${sendItems.length} images` : 'image'} to an app…</button>
            <p className="hint">On iPad, Share sends the images to Grok (or any app) in the right order and puts the brief on your clipboard.</p>
            {missing.length > 0 && <p className="warn">Area {missing.join(', ')} left out (no note).</p>}
            {notPlaced.length > 0 && <p className="warn">Area {notPlaced.join(', ')} left out (not marked on “Edit this”).</p>}
            <details className="brief" open>
              <summary>Brief</summary>
              <pre>{brief}</pre>
            </details>
            <div className="panel-foot">
              <button type="button" className="btn primary full" onClick={() => setStep('result')}>I have the result<Icon name="arrow" /></button>
              <button type="button" className="btn ghost full" onClick={() => setStep('mark')}><Icon name="back" />Back to marking</button>
            </div>
          </>}

          {step === 'result' && <>
            <div className="panel-head"><h2>Result</h2>
              {result && <button type="button" className="btn small" onClick={() => void pasteButton('result')}><Icon name="paste" size={18} />Paste new</button>}</div>
            {!result ? <p className="muted tip">After your AI app returns the image: long-press it → <b>Copy</b> (iPad), or right-click → <b>Copy Image</b> (Mac). Then tap <b>Paste result</b>.</p> : <>
              <div className="seg wide">
                <button type="button" className={afterView === 'final' ? 'on' : ''} onClick={() => setAfterView('final')}>Final</button>
                <button type="button" className={afterView === 'raw' ? 'on' : ''} onClick={() => setAfterView('raw')}>Raw result</button>
              </div>
              <p className="hint">{afterView === 'final' ? `Original${two ? ' “Edit this” photo' : ''} everywhere except the areas below.` : 'Exactly what the AI returned, lined up. Use it to check alignment.'}</p>

              <div className="field">
                <span>Use the result in</span>
                <div className="use-list">
                  {numbered.filter(n => n.kind === 'edit' && n.bbox).map(n => {
                    const r = regions.find(x => x.id === n.regionId)!;
                    const on = r.useResult !== false;
                    return <button key={n.regionId} type="button" className={`use ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => patchRegion(n.regionId, { useResult: !on }, false)}>
                      <span className="chip" style={{ background: n.color }}>{n.tag}</span>{on ? <Icon name="check" size={16} /> : <span className="muted">off</span>}
                    </button>;
                  })}
                </div>
                {numbered.some(n => n.kind === 'keep' && n.bbox) && <p className="hint">Keep areas always stay original.</p>}
              </div>

              <label className="field">
                <span>Edge softness <span className="muted">{feather}px</span></span>
                <input type="range" min={0} max={Math.max(40, Math.round(Math.max(photo.width, photo.height) * 0.05))} value={feather} onChange={e => setFeather(Number(e.target.value))} />
              </label>

              <details className="align">
                <summary>Alignment <span className={`badge ${result.how}`}>{result.how === 'auto' ? 'auto ✓' : result.how === 'fit' ? 'plain fit' : 'adjusted'}</span></summary>
                <div className="nudge">
                  <button type="button" className="icon-btn" aria-label="Nudge up" onClick={() => nudge(0, -1)}><Icon name="up" /></button>
                  <div>
                    <button type="button" className="icon-btn" aria-label="Nudge left" onClick={() => nudge(-1, 0)}><Icon name="back" /></button>
                    <button type="button" className="icon-btn" aria-label="Nudge right" onClick={() => nudge(1, 0)}><Icon name="arrow" /></button>
                  </div>
                  <button type="button" className="icon-btn" aria-label="Nudge down" onClick={() => nudge(0, 1)}><Icon name="down" /></button>
                </div>
                <div className="row">
                  <button type="button" className="btn small" onClick={() => nudge(0, 0, -0.0025)}><Icon name="zoomOut" size={18} />Smaller</button>
                  <button type="button" className="btn small" onClick={() => nudge(0, 0, 0.0025)}><Icon name="zoomIn" size={18} />Bigger</button>
                </div>
                <div className="row">
                  <button type="button" className="btn small" onClick={() => void realign()}><Icon name="wand" size={18} />Auto-align</button>
                  <button type="button" className="btn small" onClick={() => setResult({ ...result, how: 'fit', transform: initialTransform(photo.width, photo.height, result.picture.width, result.picture.height) })}><Icon name="refresh" size={18} />Plain fit</button>
                </div>
              </details>

              <div className="panel-foot">
                <button type="button" className="btn primary full" onClick={() => void doCopyFinal()} disabled={!finalCanvas}><Icon name="copy" />Copy final image</button>
                <div className="row">
                  <button type="button" className="btn grow" onClick={() => void doSaveFinal()} disabled={!finalCanvas}><Icon name="share" />Save / Share</button>
                  <button type="button" className="btn grow" onClick={() => void finalBlob().then(b => download(b, `${photoName}-edited.png`))} disabled={!finalCanvas}><Icon name="download" />Download</button>
                </div>
                <button type="button" className="btn ghost full" onClick={() => void keepEditing()} disabled={!finalCanvas}><Icon name="refresh" />Edit more from this result</button>
                <button type="button" className="btn ghost full" onClick={() => setStep('send')}><Icon name="back" />Back to send</button>
              </div>
            </>}
          </>}
        </aside>
      </main>}

    {incoming && <div className="modal" role="dialog" aria-modal="true" aria-label="What is this image?">
      <div className="modal-card">
        <h2>{incoming.second ? 'Which photo is this?' : 'What is this image?'}</h2>
        {!incoming.second && <button type="button" className="btn primary full" onClick={() => { const b = incoming.blob; setIncoming(null); void takeResult(b); }}>The AI’s result</button>}
        <button type="button" className={`btn full ${incoming.second ? 'primary' : ''}`} onClick={() => { const { blob, name } = incoming; setIncoming(null); void addSecond(blob, name, 'from'); }}>
          {fromPhoto ? 'Replace the “Take from” photo' : 'The photo to take features from'}</button>
        {!fromPhoto && <button type="button" className="btn full" onClick={() => { const { blob, name } = incoming; setIncoming(null); void addSecond(blob, name, 'edit'); }}>The photo to edit <span className="muted">(current one becomes “Take from”)</span></button>}
        {!incoming.second && <button type="button" className="btn full" onClick={() => { const { blob, name } = incoming; setIncoming(null); if (!regions.length || window.confirm('Start over with this photo? Current areas will be cleared.')) void startWithPhoto(blob, name); }}>Start over with this photo</button>}
        <button type="button" className="btn ghost full" onClick={() => setIncoming(null)}>Cancel</button>
      </div>
    </div>}

    {busy && <div className="busy" role="status"><span className="spinner" />{busy}</div>}
    <div className="toasts" aria-live="polite">{toasts.map(t => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) receive(f, f.name, fileTarget.current); }} />
  </div>;
}

function Welcome({ onPaste, onChoose }: { onPaste: () => void; onChoose: () => void }) {
  return <main className="empty">
    <div className="welcome">
      <h1>Tell the AI exactly where to edit.</h1>
      <p className="lead">Mark numbered areas on your photo, copy a precise brief to Grok (or any image AI), paste the result back — only the areas you marked change.</p>
      <div className="welcome-actions">
        <button type="button" className="btn primary big" onClick={onPaste}><Icon name="paste" size={22} />Paste photo</button>
        <button type="button" className="btn big" onClick={onChoose}><Icon name="photo" size={22} />Choose photo</button>
      </div>
      <p className="hint">Or drop an image anywhere · ⌘V on Mac · Everything stays on this device.</p>
      <ol className="how">
        <li><b>Mark</b> areas with Pencil, finger or mouse. Each gets a number.</li>
        <li><b>Two photos?</b> Add a second one and number the same areas on both: area 1 here goes to area 1 there.</li>
        <li><b>Send</b> the photos, the numbered map and the brief to your AI app.</li>
        <li><b>Paste</b> the result back. It’s lined up and blended into your areas only.</li>
      </ol>
    </div>
  </main>;
}

function Thumb({ pic, label, on, onClick }: { pic: Picture; label: string; on: boolean; onClick: () => void }) {
  return <button type="button" className={`thumb ${on ? 'on' : ''}`} onClick={onClick} aria-pressed={on}>
    <img src={pic.img.src} alt="" />
    <span>{label}</span>
  </button>;
}

function ToolButton({ icon, label, on, onClick, disabled }: { icon: string; label: string; on?: boolean; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className={`tool ${on ? 'on' : ''}`} onClick={onClick} disabled={disabled} aria-pressed={on} title={label} aria-label={label}>
    <Icon name={icon} size={22} /><span className="tool-label">{label}</span>
  </button>;
}

function SendStep({ n, label, sub, done, onClick }: { n: number; label: string; sub: string; done?: boolean; onClick: () => void }) {
  return <li><button type="button" className={`send-step ${done ? 'done' : ''}`} onClick={onClick}>
    <span className="send-n">{done ? <Icon name="check" size={16} /> : n}</span>
    <span className="send-text"><b>{label}</b><span>{sub}</span></span>
    <Icon name="copy" />
  </button></li>;
}
