import { useCallback, useEffect, useRef, useState } from 'react';
import type { Point, Region, Shape } from '../packages/shared/types';
import { imageGeometry, sourcePoint, screenPoint, type View } from './canvas-geometry';
import { renderMasks, drawContextRect, EDIT_COLOR } from './canvas-render';
import { buildEdgeMap, snapToEdge, didSnapToEdge, traceEdge, type EdgeMap } from './magnetic-lasso';
import { suggestRegionFromImageData, suggestBoxFromImageData, suggestPromptsFromImageData, type PromptPoint } from './region-suggest';
import { ensureMobileSam, getMobileSamState, resetMobileSamEmbedding, suggestWithMobileSam } from './mobilesam';
import { effectivePressure, pencilStrokeOutline, pointerRole, tiltDegrees, type PenSample } from './pencil';

export type Tool = 'select' | 'brush' | 'erase' | 'rect' | 'polygon' | 'magnetic' | 'lasso' | 'move' | 'suggest';
export type AnnotationKind = 'edit' | 'keep';
interface CanvasEditorProps {
  imageUrl: string; width: number; height: number; regions: Region[];
  activeRegionId: string | null; annotationKind: AnnotationKind; tool: Tool;
  brushSize: number; showMasks: boolean;
  onShape: (regionId: string | null, kind: AnnotationKind, shape: Shape, options?: { replaceLast?: boolean }) => void;
  onRegionSelect?: (id: string) => void;
  onToolChange?: (tool: Tool) => void;
  onBrushSizeChange?: (size: number) => void;
  /** Palm rejection: only Apple Pencil / stylus draws; fingers pan and pinch-zoom. */
  pencilOnly?: boolean;
  /** Called once when the first Apple Pencil / stylus event is seen. */
  onPenDetected?: () => void;
  /** Extra overlay drawn in screen space after masks (e.g. numbered region badges). */
  overlay?: (ctx: CanvasRenderingContext2D, g: { x: number; y: number; scale: number; width: number; height: number }) => void;
}
interface Draft {
  tool: Tool; start: Point; end: Point; points: Point[]; radius: number;
  regionId: string | null; kind: AnnotationKind;
  /** Pressure samples when the stroke comes from an Apple Pencil / stylus. */
  pen?: PenSample[];
  imageWidth?: number; imageHeight?: number;
}
interface Lasso {
  tool: 'magnetic' | 'polygon'; points: Point[]; preview: Point[]; anchors: number[];
  regionId: string | null; kind: AnnotationKind;
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function containsShape(shape: Shape, point: Point): boolean {
  if (shape.type === 'rect') {
    const left = Math.min(shape.x, shape.x + shape.width);
    const top = Math.min(shape.y, shape.y + shape.height);
    return point.x >= left && point.x <= left + Math.abs(shape.width) && point.y >= top && point.y <= top + Math.abs(shape.height);
  }
  if (shape.type === 'polygon') {
    let inside = false;
    for (let i = 0, j = shape.points.length - 1; i < shape.points.length; j = i++) {
      const a = shape.points[i];
      const b = shape.points[j];
      const crosses = (a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
      if (crosses) inside = !inside;
    }
    return inside;
  }
  if (shape.points.length === 1) return Math.hypot(point.x - shape.points[0].x, point.y - shape.points[0].y) <= shape.radius;
  for (let i = 1; i < shape.points.length; i++) {
    const a = shape.points[i - 1];
    const b = shape.points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0;
    if (Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy)) <= shape.radius) return true;
  }
  return false;
}

function containsRegion(region: Region, point: Point): boolean {
  let inside = false;
  for (const shape of region.shapes) {
    if (containsShape(shape, point)) inside = !shape.subtract;
  }
  return inside;
}


function draftShape(draft: Draft): Shape | null {
  if (draft.tool === 'rect') {
    const width = Math.abs(draft.end.x - draft.start.x), height = Math.abs(draft.end.y - draft.start.y);
    return width >= 1 && height >= 1 ? { type: 'rect', x: Math.min(draft.start.x, draft.end.x), y: Math.min(draft.start.y, draft.end.y), width, height } : null;
  }
  if (draft.tool === 'lasso') return draft.points.length >= 3 ? { type: 'polygon', points: draft.points } : null;
  if (draft.pen?.length && (draft.tool === 'brush' || draft.tool === 'erase')) {
    // Apple Pencil: pressure-sensitive perfect-freehand outline stored as an original-pixel polygon.
    const bounds = draft.imageWidth && draft.imageHeight ? { width: draft.imageWidth, height: draft.imageHeight } : undefined;
    const points = pencilStrokeOutline(draft.pen, draft.radius * 2, bounds);
    if (points.length >= 3) return { type: 'polygon', points, ...(draft.tool === 'erase' ? { subtract: true } : {}) };
  }
  return { type: 'brush', points: draft.points, radius: draft.radius, ...(draft.tool === 'erase' ? { subtract: true } : {}) };
}

export function CanvasEditor(props: CanvasEditorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const tintRef = useRef<HTMLCanvasElement | null>(null);
  const edgeRef = useRef<EdgeMap | null>(null);
  const viewRef = useRef<View>({ scale: null, panX: 0, panY: 0 });
  const viewportRef = useRef({ width: 0, height: 0, dpr: 1 });
  const draftRef = useRef<Draft | null>(null);
  const suggestBoxRef = useRef<{ start: Point; end: Point } | null>(null);
  const lassoRef = useRef<Lasso | null>(null);
  const pointerRef = useRef<Point | null>(null);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const spaceRef = useRef(false);
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; scale: number; source: Point } | null>(null);
  const penActiveRef = useRef(false);
  const penSeenRef = useRef(false);
  const hudRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props); propsRef.current = props;
  const rafRef = useRef<number | null>(null);
  const [zoomLabel, setZoomLabel] = useState('Fit');
  const [fitLabel, setFitLabel] = useState('…');
  const [lassoCount, setLassoCount] = useState(0);
  const [edgeError, setEdgeError] = useState('');
  const [snapRadius, setSnapRadius] = useState(9);
  const [contrast, setContrast] = useState(32);
  // Higher strength = more magnetic pull (lower stickiness / margin). Default mild.
  const [snapStrength, setSnapStrength] = useState(32);
  const [suggestStatus, setSuggestStatus] = useState('');
  const [suggestPrompts, setSuggestPrompts] = useState<PromptPoint[]>([]);
  const suggestPromptsRef = useRef<PromptPoint[]>([]);
  suggestPromptsRef.current = suggestPrompts;
  const [useSam, setUseSam] = useState(false);
  const useSamRef = useRef(false); useSamRef.current = useSam;

  useEffect(() => { resetMobileSamEmbedding(); }, [props.imageUrl]);
  const optionsRef = useRef({ snapRadius, contrast, snapStrength }); optionsRef.current = { snapRadius, contrast, snapStrength };
  const snapOpts = () => {
    const strength = optionsRef.current.snapStrength / 100;
    return {
      stickiness: 2.0 - strength * 1.5, // 0% → 2.0 (free), 100% → 0.5 (sticky)
      margin: 0.16 - strength * 0.1,     // stronger pull tolerates weaker edges slightly
    };
  };


  const geometry = useCallback(() => {
    const v = viewportRef.current, p = propsRef.current;
    return imageGeometry(v.width, v.height, p.width, p.height, viewRef.current);
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const canvas = canvasRef.current, image = imageRef.current, p = propsRef.current;
      if (!canvas || !image?.complete || !image.naturalWidth) return;
      const g = geometry(), { dpr } = viewportRef.current;
      if (!g.width || !g.height) return;
      const ctx = canvas.getContext('2d')!;
      const sx = canvas.width / g.width, sy = canvas.height / g.height;
      ctx.setTransform(sx, 0, 0, sy, 0, 0);
      ctx.clearRect(0, 0, g.width, g.height);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, g.x, g.y, p.width * g.scale, p.height * g.scale);
      const context = p.regions.find(region => region.id === p.activeRegionId)?.context;
      if (p.showMasks && context) drawContextRect(ctx, g, context);
      const draft = draftRef.current;
      const shape = draft ? draftShape(draft) : null;
      let displayRegions = p.regions;
      if (shape && draft) {
        // Preview is the exact same add/subtract operation as the committed stroke.
        // In particular erasing modifies the temporary active-region mask now.
        const active = p.regions.find(r => r.id === draft.regionId);
        displayRegions = active ? p.regions.map(r => r.id === active.id ? { ...r, shapes: [...r.shapes, shape] } : r)
          : [...p.regions, { id: 'preview', name: '', kind: draft.kind, intent: '', feather: 0, shapes: [shape] }];
      }
      if (p.showMasks || draft) {
        maskRef.current ??= document.createElement('canvas'); tintRef.current ??= document.createElement('canvas');
        renderMasks(ctx, maskRef.current, tintRef.current, displayRegions, g, dpr, p.width, p.height, { activeRegionId: p.activeRegionId, previewFeather: true });
      }
      const suggestBox = suggestBoxRef.current;
      if (suggestBox) {
        const x = Math.min(suggestBox.start.x, suggestBox.end.x), y = Math.min(suggestBox.start.y, suggestBox.end.y);
        const w = Math.abs(suggestBox.end.x - suggestBox.start.x), h = Math.abs(suggestBox.end.y - suggestBox.start.y);
        ctx.save(); ctx.translate(g.x, g.y); ctx.scale(g.scale, g.scale);
        ctx.strokeStyle = '#222'; ctx.lineWidth = 2 / g.scale; ctx.setLineDash([6 / g.scale, 4 / g.scale]);
        ctx.strokeRect(x, y, w, h);
        ctx.strokeStyle = '#c9973f'; ctx.lineWidth = 1 / g.scale; ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]); ctx.restore();
      }

      for (const prompt of suggestPromptsRef.current) {
        const sp = screenPoint(prompt, g);
        ctx.save();
        ctx.beginPath(); ctx.arc(sp.x, sp.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = prompt.label === 1 ? '#3d8f5a' : '#b85a4a';
        ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath();
        if (prompt.label === 1) {
          ctx.moveTo(sp.x - 3, sp.y); ctx.lineTo(sp.x + 3, sp.y);
          ctx.moveTo(sp.x, sp.y - 3); ctx.lineTo(sp.x, sp.y + 3);
        } else {
          ctx.moveTo(sp.x - 3, sp.y - 3); ctx.lineTo(sp.x + 3, sp.y + 3);
          ctx.moveTo(sp.x + 3, sp.y - 3); ctx.lineTo(sp.x - 3, sp.y + 3);
        }
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.restore();
      }

      const lasso = lassoRef.current;
      const rawLine = lasso ? [...lasso.points, ...lasso.preview.slice(1)] : draft?.tool === 'lasso' ? draft.points : [];
      // Decimate dense live-wire previews so the rubber-band stays smooth while dragging.
      const line = rawLine.length > 240 ? rawLine.filter((_, i) => i === 0 || i === rawLine.length - 1 || i % Math.ceil(rawLine.length / 200) === 0) : rawLine;
      if (line.length) {
        ctx.save(); ctx.translate(g.x, g.y); ctx.scale(g.scale, g.scale);
        ctx.beginPath(); ctx.moveTo(line[0].x, line[0].y);
        for (const point of line.slice(1)) ctx.lineTo(point.x, point.y);
        ctx.strokeStyle = '#222'; ctx.lineWidth = 3 / g.scale; ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 / g.scale; ctx.setLineDash([5 / g.scale, 4 / g.scale]); ctx.stroke(); ctx.setLineDash([]);
        if (lasso) for (const index of lasso.anchors) {
          const a = lasso.points[index]; if (!a) continue;
          ctx.fillStyle = '#fff'; ctx.strokeStyle = EDIT_COLOR; ctx.lineWidth = 1 / g.scale;
          ctx.beginPath(); ctx.arc(a.x, a.y, 3 / g.scale, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      }
      if (p.overlay) { ctx.save(); p.overlay(ctx, g); ctx.restore(); }
      const pointer = pointerRef.current;
      if (pointer && (p.tool === 'brush' || p.tool === 'erase' || p.tool === 'magnetic' || p.tool === 'suggest')) {
        const point = screenPoint(pointer, g);
        const radius = p.tool === 'magnetic' ? optionsRef.current.snapRadius : p.tool === 'suggest' ? 7 : (draft?.radius ?? p.brushSize / 2) * g.scale;
        ctx.save();
        ctx.beginPath(); ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = '#000c'; ctx.lineWidth = 3; ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(point.x - 3, point.y); ctx.lineTo(point.x + 3, point.y);
        ctx.moveTo(point.x, point.y - 3); ctx.lineTo(point.x, point.y + 3);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
        ctx.restore();
      }
    });
  }, [geometry]);

  useEffect(() => {
    const stage = stageRef.current; if (!stage) return;
    const resize = () => {
      const canvas = canvasRef.current; if (!canvas) return;
      const rect = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      viewportRef.current = { width: rect.width, height: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr)); canvas.height = Math.max(1, Math.round(rect.height * dpr));
      if (rect.width && rect.height) setFitLabel(`${Math.round(imageGeometry(rect.width, rect.height, propsRef.current.width, propsRef.current.height, { scale: null, panX: 0, panY: 0 }).scale * 100)}%`);
      scheduleDraw();
    };
    const observer = new ResizeObserver(resize); observer.observe(stage);
    window.addEventListener('resize', resize);
    let media: MediaQueryList;
    const watchDpr = () => { media?.removeEventListener('change', watchDpr); resize(); media = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`); media.addEventListener('change', watchDpr); };
    watchDpr();
    return () => { observer.disconnect(); window.removeEventListener('resize', resize); media?.removeEventListener('change', watchDpr); };
  }, [props.imageUrl, scheduleDraw]);

  useEffect(() => {
    let live = true;
    const image = new Image(); edgeRef.current = null; imageRef.current = null;
    image.onload = () => { if (live) { imageRef.current = image; setEdgeError(''); scheduleDraw(); } };
    image.onerror = () => { if (live) setEdgeError('The photo couldn’t load; reopen the project.'); };
    image.src = props.imageUrl;
    return () => { live = false; image.onload = null; image.onerror = null; };
  }, [props.imageUrl, scheduleDraw]);

  useEffect(() => { scheduleDraw(); }, [props.regions, props.activeRegionId, props.showMasks, props.tool, props.brushSize, snapRadius, contrast, snapStrength, suggestPrompts, scheduleDraw]);
  useEffect(() => {
    draftRef.current = null; suggestBoxRef.current = null; lassoRef.current = null; dragRef.current = null; setLassoCount(0); setSuggestStatus(''); setSuggestPrompts([]); scheduleDraw();
  }, [props.tool, props.activeRegionId, props.imageUrl, scheduleDraw]);
  useEffect(() => () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); rafRef.current = null; }, []);

  const ensureEdges = () => {
    if (edgeRef.current) return edgeRef.current;
    const image = imageRef.current; if (!image) return null;
    try {
      const factor = Math.min(1, 2048 / Math.max(props.width, props.height));
      const width = Math.max(1, Math.round(props.width * factor)), height = Math.max(1, Math.round(props.height * factor));
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(image, 0, 0, width, height);
      edgeRef.current = buildEdgeMap(ctx.getImageData(0, 0, width, height).data, width, height, props.width, props.height);
      return edgeRef.current;
    } catch { setEdgeError('Edge analysis unavailable; switch to the freehand lasso to keep annotating.'); return null; }
  };
  const clampPoint = (point: Point) => ({ x: Math.max(0, Math.min(props.width, point.x)), y: Math.max(0, Math.min(props.height, point.y)) });
  const eventPoint = (event: { clientX: number; clientY: number }) => sourcePoint(event.clientX, event.clientY, canvasRef.current!.getBoundingClientRect(), geometry());
  const commitPath = (lasso: Lasso, path: Point[]) => {
    const points = [...lasso.points, ...path.slice(1)];
    if (points.length > 9000) { setEdgeError('The lasso is too long; select in parts or refine with the brush.'); return false; }
    lasso.points = points; lasso.anchors.push(points.length - 1); lasso.preview = [];
    setLassoCount(lasso.anchors.length); return true;
  };
  const updateLasso = (raw: Point, freehand: boolean, anchor = false) => {
    const lasso = lassoRef.current; if (!lasso) return;
    const start = lasso.points.at(-1)!;
    // Alt / freehand: cursor leads freely — no magnetic pull, no auto anchors.
    const map = lasso.tool === 'magnetic' && !freehand ? ensureEdges() : null;
    const scale = geometry().scale;
    // snapRadius is screen px; convert to source px so the ring matches the search.
    const radius = optionsRef.current.snapRadius / Math.max(0.001, scale);
    const contrast = optionsRef.current.contrast / 100;
    const end = map ? snapToEdge(map, raw, radius, contrast, snapOpts()) : raw;
    const snapped = Boolean(map && didSnapToEdge(raw, end));
    // Only live-wire when actually on an edge; otherwise rubber-band follows the cursor.
    lasso.preview = map && snapped ? traceEdge(map, start, end, radius, contrast) : [start, end];
    // Auto-fasteners only along a confident snapped edge, and less often than before (was 16px).
    const travel = distance(start, end) * scale;
    const autoAnchor = lasso.tool === 'magnetic' && snapped && !freehand && travel >= 64;
    if (anchor || autoAnchor) commitPath(lasso, lasso.preview);
    scheduleDraw();
  };
  const finishLasso = () => {
    const lasso = lassoRef.current; if (!lasso) return;
    let points = [...lasso.points, ...lasso.preview.slice(1)];
    if (lasso.tool === 'magnetic' && points.length > 2) {
      const map = ensureEdges();
      if (map) {
        const closeRadius = optionsRef.current.snapRadius / Math.max(0.001, geometry().scale);
        points.push(...traceEdge(map, points.at(-1)!, points[0], closeRadius, optionsRef.current.contrast / 100).slice(1));
      }
    }
    lassoRef.current = null; setLassoCount(0);
    if (points.length >= 3 && points.length <= 10000) propsRef.current.onShape(lasso.regionId, lasso.kind, { type: 'polygon', points });
    else if (points.length > 10000) setEdgeError('The lasso is too long; select in parts.');
    scheduleDraw();
  };
  const cancel = () => { draftRef.current = null; suggestBoxRef.current = null; lassoRef.current = null; dragRef.current = null; setLassoCount(0); scheduleDraw(); };

  const applyZoom = useCallback((scale: number | null, anchor?: Point) => {
    const g = geometry(), p = propsRef.current;
    if (scale === null) { viewRef.current = { scale: null, panX: 0, panY: 0 }; setZoomLabel('Fit'); }
    else {
      const next = Math.min(8, Math.max(0.02, scale));
      const at = anchor ?? { x: g.width / 2, y: g.height / 2 };
      const source = { x: (at.x - g.x) / g.scale, y: (at.y - g.y) / g.scale };
      viewRef.current = { scale: next, panX: at.x - (g.width - p.width * next) / 2 - source.x * next, panY: at.y - (g.height - p.height * next) / 2 - source.y * next };
      setZoomLabel(`${Math.round(next * 100)}%`);
    }
    scheduleDraw();
  }, [geometry, scheduleDraw]);

  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const tool = propsRef.current.tool;
      // Brush/erase: scroll changes diameter; hold Ctrl/Cmd to zoom instead.
      if ((tool === 'brush' || tool === 'erase') && !event.ctrlKey && !event.metaKey && !draftRef.current) {
        const delta = event.deltaY > 0 ? -4 : 4;
        propsRef.current.onBrushSizeChange?.(Math.max(1, Math.min(512, propsRef.current.brushSize + delta)));
        return;
      }
      if (draftRef.current || lassoRef.current || suggestBoxRef.current) return;
      const r = canvas.getBoundingClientRect();
      applyZoom(geometry().scale * Math.exp(-event.deltaY * 0.0015), { x: event.clientX - r.left, y: event.clientY - r.top });
    };
    canvas.addEventListener('wheel', wheel, { passive: false });
    return () => canvas.removeEventListener('wheel', wheel);
  }, [props.imageUrl, applyZoom, geometry]);


  const runSuggest = (seed: Point, box?: { x: number; y: number; width: number; height: number }, promptsOverride?: PromptPoint[]) => {
    const p = propsRef.current;
    const image = imageRef.current;
    if (!image) { setSuggestStatus('The photo hasn’t loaded yet.'); return; }
    const prompts = promptsOverride ?? suggestPromptsRef.current;
    const wantSam = useSamRef.current && prompts.some(pt => pt.label === 1) && !(box && Math.abs(box.width) >= 6 && Math.abs(box.height) >= 6);
    setSuggestStatus(wantSam ? 'MobileSAM (experimental) analysing…' : 'Analysing edges and colours…');

    const applyHeuristic = () => {
      const maxSide = 1280;
      const factor = Math.min(1, maxSide / Math.max(p.width, p.height));
      const w = Math.max(1, Math.round(p.width * factor)), h = Math.max(1, Math.round(p.height * factor));
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(image, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const strength = optionsRef.current.snapStrength / 100;
      const opts = {
        edgeBarrier: 0.16 + (1 - strength) * 0.14,
        colourTolerance: box ? 54 : 42,
        maxFraction: box ? 1 : 0.4,
        closeRadius: 1,
        negativeRadius: Math.max(6, Math.round(10 / Math.max(0.001, geometry().scale))),
      };
      let result = null as ReturnType<typeof suggestPromptsFromImageData>;
      if (prompts.length >= 1 && !(box && Math.abs(box.width) >= 6 && Math.abs(box.height) >= 6)) {
        result = suggestPromptsFromImageData(imageData, prompts, p.width, p.height, opts);
      } else if (box && Math.abs(box.width) >= 6 && Math.abs(box.height) >= 6) {
        result = suggestBoxFromImageData(imageData, box, p.width, p.height, opts);
      } else {
        result = suggestRegionFromImageData(imageData, seed, p.width, p.height, opts);
      }
      return result;
    };

    const finish = (result: NonNullable<ReturnType<typeof suggestPromptsFromImageData>>, engine: string) => {
      const replaceLast = prompts.length > 1 || Boolean(box);
      p.onShape(p.activeRegionId, p.annotationKind, result.shape, { replaceLast });
      const pos = prompts.filter((pt: PromptPoint) => pt.label === 1).length;
      const neg = prompts.filter((pt: PromptPoint) => pt.label === 0).length;
      const bounds = [result.boundedByEdge && 'edge', result.boundedByColour && 'colour', result.boundedBySize && 'area', result.boundedByBox && 'box'].filter(Boolean).join(' · ');
      setSuggestStatus(`${engine} · ${result.pixels.toLocaleString()} px · incl ${pos}/excl ${neg}${bounds ? ` · stopped at ${bounds}` : ''} · click again to refine`);
    };

    void (async () => {
      try {
        if (wantSam) {
          const maxSide = 1024;
          const factor = Math.min(1, maxSide / Math.max(p.width, p.height));
          const w = Math.max(1, Math.round(p.width * factor)), h = Math.max(1, Math.round(p.height * factor));
          const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(image, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          const scaledPrompts = prompts.map(pt => ({ x: pt.x * factor, y: pt.y * factor, label: pt.label }));
          const sam = await suggestWithMobileSam(imageData.data, w, h, scaledPrompts, p.imageUrl);
          if (sam && sam.shape.type === 'polygon') {
            const outX = p.width / w, outY = p.height / h;
            const mapped = {
              ...sam,
              shape: { type: 'polygon' as const, points: sam.shape.points.map(pt => ({ x: pt.x * outX, y: pt.y * outY })) },
            };
            finish(mapped, 'MobileSAM');
            return;
          }
          const st = getMobileSamState();
          setSuggestStatus(`${st.detail || 'MobileSAM unavailable'} · falling back to local multi-point…`);
        }
        const result = applyHeuristic();
        if (!result) { setSuggestStatus('No usable region found. Add points (include) or Alt+click (exclude) and try again.'); return; }
        finish(result, wantSam ? 'Local multi-point (fallback)' : 'Local multi-point');
      } catch {
        setSuggestStatus('Suggestion failed; use the lasso or brush instead.');
      }
    })();
  };

  const touchCentre = () => {
    const list = [...touchesRef.current.values()];
    const rect = canvasRef.current!.getBoundingClientRect();
    const mid = list.reduce((acc, t) => ({ x: acc.x + t.x / list.length, y: acc.y + t.y / list.length }), { x: 0, y: 0 });
    const dist = list.length >= 2 ? Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y) : 0;
    return { mid: { x: mid.x - rect.left, y: mid.y - rect.top }, client: mid, dist };
  };
  const startTouchGesture = () => {
    const { mid, client, dist } = touchCentre();
    if (touchesRef.current.size >= 2) {
      const g = geometry();
      pinchRef.current = { dist: Math.max(1, dist), scale: g.scale, source: { x: (mid.x - g.x) / g.scale, y: (mid.y - g.y) / g.scale } };
      dragRef.current = null;
    } else {
      pinchRef.current = null;
      dragRef.current = { x: client.x, y: client.y, panX: viewRef.current.panX, panY: viewRef.current.panY };
    }
  };
  const updateTouchGesture = () => {
    const pinch = pinchRef.current;
    if (pinch && touchesRef.current.size >= 2) {
      const { mid, dist } = touchCentre();
      const g = geometry(), p = propsRef.current;
      const next = Math.min(8, Math.max(0.02, pinch.scale * (dist / pinch.dist)));
      viewRef.current = { scale: next, panX: mid.x - (g.width - p.width * next) / 2 - pinch.source.x * next, panY: mid.y - (g.height - p.height * next) / 2 - pinch.source.y * next };
      setZoomLabel(`${Math.round(next * 100)}%`);
      scheduleDraw();
      return true;
    }
    const drag = dragRef.current;
    if (drag) {
      const { client } = touchCentre();
      viewRef.current.panX = drag.panX + client.x - drag.x; viewRef.current.panY = drag.panY + client.y - drag.y; scheduleDraw();
      return true;
    }
    return false;
  };
  const showPenHud = (event: PointerEvent | React.PointerEvent) => {
    const hud = hudRef.current; if (!hud) return;
    const native = 'nativeEvent' in event ? event.nativeEvent : event;
    hud.textContent = `✎ Pencil · pressure ${native.pressure.toFixed(2)} · tilt ${Math.round(tiltDegrees(native))}°`;
    hud.hidden = false;
  };
  const isGestureTouch = (event: React.PointerEvent) => event.pointerType === 'touch' && (touchesRef.current.has(event.pointerId) && (pinchRef.current !== null || dragRef.current !== null || propsRef.current.pencilOnly));

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    const p = propsRef.current;
    if (event.pointerType === 'pen' && !penSeenRef.current) { penSeenRef.current = true; p.onPenDetected?.(); }
    if (event.pointerType === 'touch') {
      // Palm rejection: ignore resting fingers/palm while the Pencil is drawing.
      if (penActiveRef.current) return;
      touchesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointerRole('touch', Boolean(p.pencilOnly), touchesRef.current.size) === 'gesture') {
        if (draftRef.current) { draftRef.current = null; }
        event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault();
        startTouchGesture(); scheduleDraw(); return;
      }
    }
    const raw = eventPoint(event);
    event.currentTarget.focus();
    if (p.tool === 'move' || spaceRef.current || event.button === 1) {
      dragRef.current = { x: event.clientX, y: event.clientY, panX: viewRef.current.panX, panY: viewRef.current.panY };
      event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); return;
    }
    if (raw.x < 0 || raw.y < 0 || raw.x > p.width || raw.y > p.height || !imageRef.current) return;
    const point = clampPoint(raw); pointerRef.current = point;
    if (p.tool === 'select') {
      const hit = [...p.regions].reverse().find(r => containsRegion(r, point)); if (hit) p.onRegionSelect?.(hit.id); return;
    }
    if (p.tool === 'suggest') {
      // Alt+click = negative exclude; plain click starts possible drag-box / positive.
      if (event.altKey) {
        const prompts = [...suggestPromptsRef.current, { x: point.x, y: point.y, label: 0 as const }];
        setSuggestPrompts(prompts);
        runSuggest(point, undefined, prompts);
        scheduleDraw();
        return;
      }
      suggestBoxRef.current = { start: point, end: point };
      event.currentTarget.setPointerCapture(event.pointerId);
      setSuggestStatus('Drag a box to constrain · release to generate · Alt+click to exclude · click again to add include points');
      scheduleDraw();
      return;
    }
    if (p.tool === 'erase' && !p.regions.some(r => r.id === p.activeRegionId)) { setEdgeError('Select a region to erase from before using the eraser.'); return; }
    setEdgeError('');
    if (p.tool === 'magnetic' || p.tool === 'polygon') {
      const lasso = lassoRef.current;
      if (lasso && (event.detail >= 2 || lasso.points.length >= 3 && distance(lasso.points[0], point) * geometry().scale < 7)) { finishLasso(); return; }
      if (lasso) updateLasso(point, event.altKey, true);
      else {
        const map = p.tool === 'magnetic' && !event.altKey ? ensureEdges() : null;
        const startRadius = optionsRef.current.snapRadius / Math.max(0.001, geometry().scale);
        const start = map ? snapToEdge(map, point, startRadius, optionsRef.current.contrast / 100, snapOpts()) : point;
        lassoRef.current = { tool: p.tool, points: [start], preview: [], anchors: [0], regionId: p.activeRegionId, kind: p.annotationKind }; setLassoCount(1);
      }
      scheduleDraw(); return;
    }
    if (['brush', 'erase', 'rect', 'lasso'].includes(p.tool)) {
      // Alt while brushing temporarily erases (does not switch the rail tool).
      const draftTool = p.tool === 'brush' && event.altKey ? 'erase' : p.tool;
      const isPen = event.pointerType === 'pen' && (draftTool === 'brush' || draftTool === 'erase');
      draftRef.current = { tool: draftTool, start: point, end: point, points: [point], radius: p.brushSize / 2, regionId: p.activeRegionId, kind: p.annotationKind,
        ...(isPen ? { pen: [{ ...point, pressure: effectivePressure(event.nativeEvent) }], imageWidth: p.width, imageHeight: p.height } : {}) };
      if (event.pointerType === 'pen') { penActiveRef.current = true; showPenHud(event); }
      event.currentTarget.setPointerCapture(event.pointerId); scheduleDraw();
    }
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'touch' && touchesRef.current.has(event.pointerId)) {
      touchesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (isGestureTouch(event) && updateTouchGesture()) return;
    }
    if (event.pointerType === 'pen') showPenHud(event);
    const drag = dragRef.current;
    if (drag) { viewRef.current.panX = drag.panX + event.clientX - drag.x; viewRef.current.panY = drag.panY + event.clientY - drag.y; scheduleDraw(); return; }
    // Space held during an open lasso: wait for pan drag; do not drop anchors or extend the path.
    if (spaceRef.current && lassoRef.current) { scheduleDraw(); return; }
    const raw = eventPoint(event);
    pointerRef.current = raw.x >= 0 && raw.y >= 0 && raw.x <= props.width && raw.y <= props.height ? raw : null;
    const point = clampPoint(raw), draft = draftRef.current;
    if (suggestBoxRef.current) { suggestBoxRef.current.end = point; scheduleDraw(); return; }
    if (lassoRef.current) { updateLasso(point, event.altKey); return; }
    if (draft) {
      // Live Alt toggles temporary erase while a brush stroke is in progress.
      if ((draft.tool === 'brush' || draft.tool === 'erase') && (propsRef.current.tool === 'brush' || propsRef.current.tool === 'erase')) {
        draft.tool = propsRef.current.tool === 'erase' || event.altKey ? 'erase' : 'brush';
      }
      const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const sample of samples.length ? samples : [event.nativeEvent]) {
        const next = clampPoint(eventPoint(sample)); draft.end = next;
        if (draft.tool !== 'rect' && distance(draft.points.at(-1)!, next) >= Math.max(0.35, Math.min(2, draft.radius / 8))) {
          if (draft.points.length < 9500) { draft.points.push(next); draft.pen?.push({ ...next, pressure: effectivePressure(sample) }); }
        }
      }
    }
    scheduleDraw();
  };
  const endTouch = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType !== 'touch' || !touchesRef.current.has(event.pointerId)) return false;
    const wasGesture = isGestureTouch(event);
    touchesRef.current.delete(event.pointerId);
    if (!wasGesture) return false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    pinchRef.current = null; dragRef.current = null;
    // One finger left after a pinch keeps panning in Pencil-only mode.
    if (touchesRef.current.size === 1 && propsRef.current.pencilOnly) startTouchGesture();
    scheduleDraw();
    return true;
  };
  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (endTouch(event)) return;
    if (event.pointerType === 'pen') { penActiveRef.current = false; if (hudRef.current) hudRef.current.hidden = true; }
    dragRef.current = null;
    const box = suggestBoxRef.current;
    if (box) {
      const point = clampPoint(eventPoint(event)); box.end = point;
      suggestBoxRef.current = null;
      const x = Math.min(box.start.x, box.end.x), y = Math.min(box.start.y, box.end.y);
      const w = Math.abs(box.end.x - box.start.x), h = Math.abs(box.end.y - box.start.y);
      if (w >= 6 && h >= 6) {
        setSuggestPrompts([]);
        runSuggest({ x: x + w / 2, y: y + h / 2 }, { x, y, width: w, height: h }, []);
      } else {
        const prompts = [...suggestPromptsRef.current, { x: box.start.x, y: box.start.y, label: 1 as const }];
        setSuggestPrompts(prompts);
        runSuggest(box.start, undefined, prompts);
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      scheduleDraw(); return;
    }
    const draft = draftRef.current; if (!draft) return;
    const point = clampPoint(eventPoint(event)); draft.end = point;
    if (draft.tool !== 'rect' && distance(draft.points.at(-1)!, point) > 0.05) draft.points.push(point);
    draftRef.current = null;
    const shape = draftShape(draft); if (shape) propsRef.current.onShape(draft.regionId, draft.kind, shape);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    scheduleDraw();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (event.key === ' ') { event.preventDefault(); spaceRef.current = true; }
    if (event.key === 'Enter' && lassoRef.current) { event.preventDefault(); finishLasso(); }
    if (event.key === 'Escape') { event.preventDefault(); cancel(); setSuggestStatus(''); setSuggestPrompts([]); }
    if (event.key === '0' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); applyZoom(null); }
    if (event.key === '1' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); applyZoom(1); }
    if ((event.key === '=' || event.key === '+') && !event.metaKey && !event.ctrlKey) { event.preventDefault(); applyZoom(geometry().scale * 1.2); }
    if (event.key === '-' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); applyZoom(geometry().scale / 1.2); }
    if (event.key === 'Backspace' && lassoRef.current) {
      event.preventDefault(); const lasso = lassoRef.current;
      if (lasso.anchors.length <= 1) cancel();
      else { lasso.anchors.pop(); lasso.points = lasso.points.slice(0, lasso.anchors.at(-1)! + 1); lasso.preview = []; setLassoCount(lasso.anchors.length); scheduleDraw(); }
    }
    if ((event.key === '[' || event.key === ']') && (props.tool === 'brush' || props.tool === 'erase')) {
      event.preventDefault(); props.onBrushSizeChange?.(Math.max(1, Math.min(512, props.brushSize + (event.key === '[' ? -4 : 4))));
    }
  };
  const isLasso = ['magnetic', 'polygon', 'lasso'].includes(props.tool);
  const isSuggest = props.tool === 'suggest';
  return <div className={`canvas-stage tool-${props.tool}`} ref={stageRef}>
    {props.imageUrl ? <canvas ref={canvasRef} className="stage-canvas" aria-label="Photo annotation canvas" tabIndex={0}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerCancel={e => { if (endTouch(e)) return; if (e.pointerType === 'pen') penActiveRef.current = false; cancel(); }} onLostPointerCapture={e => { if (e.pointerType === 'touch' && touchesRef.current.has(e.pointerId)) return; if (draftRef.current) cancel(); }}
      onPointerLeave={() => { pointerRef.current = null; scheduleDraw(); }}
      onKeyDown={onKeyDown} onKeyUp={e => { if (e.key === ' ') spaceRef.current = false; }} onBlur={() => { spaceRef.current = false; }}
      onDoubleClick={e => { if (lassoRef.current) { e.preventDefault(); finishLasso(); } }} />
      : <div className="canvas-empty"><strong>Canvas waiting for a photo</strong><span>Import a photo or choose a project from the projects page</span></div>}
    {props.imageUrl && <div className="pencil-hud" ref={hudRef} hidden aria-live="off" />}
    {props.imageUrl && props.pencilOnly && <div className="pencil-only-chip" title="Palm rejection on: Apple Pencil draws, fingers pan and pinch-zoom">✎ Pencil only · fingers pan/zoom</div>}
    {props.imageUrl && (props.tool === 'brush' || props.tool === 'erase') && <div className="canvas-tool-options" aria-label="Brush options">
      <strong>{props.tool === 'erase' ? 'Eraser' : 'Brush'}</strong><label>Size <input aria-label="Brush size" type="range" min="1" max="512" value={props.brushSize} onChange={e => props.onBrushSizeChange?.(Number(e.target.value))} /></label><span>{props.brushSize} px</span><small>Wheel / [ ] to resize · Ctrl+wheel to zoom{props.tool === 'brush' ? ' · Alt for temporary eraser' : ''}</small>
    </div>}
    {props.imageUrl && isLasso && <div className="canvas-tool-options lasso-options" aria-label="Lasso options">
      <select aria-label="Lasso mode" value={props.tool} onChange={e => props.onToolChange?.(e.target.value as Tool)}><option value="magnetic">Magnetic lasso</option><option value="lasso">Freehand lasso</option><option value="polygon">Polygon lasso</option></select>
      {props.tool === 'magnetic' && <><label>Snap radius <input aria-label="Magnetic snap radius" type="range" min="4" max="32" value={snapRadius} onChange={e => setSnapRadius(Number(e.target.value))} /></label><span>{snapRadius} px</span><label>Edge threshold <input aria-label="Edge strength threshold" type="range" min="10" max="80" value={contrast} onChange={e => setContrast(Number(e.target.value))} /></label><span>{contrast}%</span><label>Snap strength <input aria-label="Snap strength" type="range" min="0" max="100" value={snapStrength} onChange={e => setSnapStrength(Number(e.target.value))} /></label><span>{snapStrength}%</span><small>Low = freer · high = hugs edges · Alt to disable temporarily</small></>}
    </div>}
    {props.imageUrl && <div className="canvas-active-tool" aria-live="polite">{({
      select: 'Select V', brush: 'Brush B', erase: 'Erase E', rect: 'Rectangle R', magnetic: 'Magnetic lasso L', lasso: 'Freehand lasso', polygon: 'Polygon lasso', suggest: 'Suggest G', move: 'Pan H',
    } as Record<string, string>)[props.tool] || props.tool}</div>}
    {props.imageUrl && <div className="zoom-dock" aria-label="Canvas zoom">
      <button type="button" aria-label="Zoom out" onClick={() => applyZoom(geometry().scale / 1.2)}>−</button><button type="button" className={zoomLabel === 'Fit' ? 'zoom-fit is-current' : 'zoom-fit'} onClick={() => applyZoom(null)}>Fit</button>
      <span className="zoom-value">{zoomLabel === 'Fit' ? fitLabel : zoomLabel}</span>
      <button type="button" className={zoomLabel === '100%' ? 'zoom-fit is-current' : 'zoom-fit'} onClick={() => applyZoom(1)}>100%</button><button type="button" aria-label="Zoom in" onClick={() => applyZoom(geometry().scale * 1.2)}>+</button>
    </div>}
    {props.imageUrl && isSuggest && <div className="canvas-tool-options" aria-label="Point suggestions"><strong>Multi-point suggest</strong><span>Incl {suggestPrompts.filter((p: PromptPoint) => p.label === 1).length} · Excl {suggestPrompts.filter((p: PromptPoint) => p.label === 0).length}</span><label><input type="checkbox" checked={useSam} onChange={async (e) => { const on = e.target.checked; setUseSam(on); if (on) { setSuggestStatus('Preparing MobileSAM…'); const ok = await ensureMobileSam(); const st = getMobileSamState(); setSuggestStatus(ok ? 'MobileSAM enabled (experimental) · first click will encode' : (st.detail || 'MobileSAM unavailable; still using local multi-point')); if (!ok) setUseSam(false); } else { setSuggestStatus('MobileSAM off · local multi-point'); } }} /> SAM (experimental)</label><button type="button" className="text-button" onClick={() => { setSuggestPrompts([]); setSuggestStatus('Prompt points cleared'); }}>Clear points</button><small>Click = include · Alt+click = exclude · drag = box · falls back automatically if SAM fails</small></div>}
    {(edgeError || suggestStatus || isLasso || isSuggest) && <div className="canvas-hint" role="status">{edgeError || suggestStatus || (isSuggest ? 'Click or drag a box for a suggested selection · refine with brush/morphology · Esc to cancel' : props.tool === 'lasso' ? 'Hold and draw, release to close · Space to pan · Esc to cancel' : props.tool === 'polygon' ? (lassoCount ? `${lassoCount} anchors · click to add · Backspace to undo · Enter/double-click to close · Space to pan` : 'Click to place anchors · Enter / double-click to close · Space to pan') : lassoCount ? `${lassoCount} anchors · snaps only near strong edges · click to lock · Alt for free · Backspace to undo · Enter/double-click to close · Space to pan` : 'Click a start point · snaps only near clear edges · Alt disables snapping · Enter/double-click to close')}</div>}
  </div>;
}
