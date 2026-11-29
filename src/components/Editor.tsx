import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { effectivePressure, pencilStrokeOutline, simplifyPoints, type PenSample } from '../lib/pencil';
import { numberRegions, rectShape, regionTags, type Point, type Region, type Shape } from '../lib/regions';
import { drawBadges, fillShapes, paintRegionLayer } from '../lib/badges';
import type { Picture } from '../lib/render';

export type Tool = 'brush' | 'lasso' | 'box';

export interface EditorProps {
  photo: Picture;
  regions: Region[];
  activeId: string | null;
  tool: Tool;
  erase: boolean;
  /** Brush diameter in screen points. */
  brushSize: number;
  pencilOnly: boolean;
  onPencilSeen: () => void;
  onShape: (shape: Shape) => void;
  onSelect: (regionId: string) => void;
  /** Called when this canvas is touched (two-photo split view tracks which photo you're working on). */
  onActivate?: () => void;
}

export interface EditorHandle { fit: () => void; zoomBy: (f: number) => void }

interface View { scale: number; ox: number; oy: number; fitted: boolean }

type Gesture =
  | { kind: 'draw'; pointerId: number; pointerType: string; samples: PenSample[]; start: Point; last: Point; startedAt: number; erase: boolean }
  | { kind: 'pan'; pointerId: number; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'pinch'; ids: [number, number]; startDist: number; startScale: number; anchor: Point; startMid: Point }
  | null;

export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(props, ref) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ scale: 1, ox: 0, oy: 0, fitted: false });
  const gesture = useRef<Gesture>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const hover = useRef<Point | null>(null);
  const layers = useRef(new Map<string, { key: string; look: string; shapes: Shape[]; view: View; canvas: HTMLCanvasElement }>());
  /** True while panning/zooming: reuse area layers with a transform instead of repainting each frame. */
  const navigating = useRef(false);
  const settle = useRef(0);
  const frame = useRef(0);
  const spaceDown = useRef(false);
  const latest = useRef(props); latest.current = props;

  const { photo, regions } = props;
  const numbered = useMemo(() => numberRegions(regions, photo.width, photo.height), [regions, photo.width, photo.height]);
  const numberedRef = useRef(numbered); numberedRef.current = numbered;

  const toImage = (sx: number, sy: number): Point => ({ x: (sx - view.current.ox) / view.current.scale, y: (sy - view.current.oy) / view.current.scale });
  const toScreen = (p: Point): Point => ({ x: p.x * view.current.scale + view.current.ox, y: p.y * view.current.scale + view.current.oy });
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const draw = useCallback(() => {
    frame.current = 0;
    const canvas = canvasRef.current, wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const p = latest.current;
    const dpr = window.devicePixelRatio || 1;
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
      canvas.style.width = `${cw}px`; canvas.style.height = `${ch}px`;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const v = view.current;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(p.photo.img, v.ox, v.oy, p.photo.width * v.scale, p.photo.height * v.scale);

    // Region layers, cached per region + view. While navigating, stale layers are drawn transformed (cheap);
    // they are repainted crisply once the gesture settles.
    const tags = regionTags(p.regions);
    const viewKey = `${cw}x${ch}:${v.scale.toFixed(5)}:${v.ox.toFixed(1)}:${v.oy.toFixed(1)}:${dpr}`;
    const live = new Set<string>();
    for (const region of p.regions) {
      live.add(region.id);
      const t = tags.get(region.id)!;
      const look = `${t.color}:${region.kind}:${region.id === p.activeId}`;
      let entry = layers.current.get(region.id);
      const fresh = entry && entry.shapes === region.shapes && entry.look === look;
      if (fresh && entry!.key !== viewKey && navigating.current) {
        const ev = entry!.view, k = v.scale / ev.scale;
        ctx.drawImage(entry!.canvas, v.ox - ev.ox * k, v.oy - ev.oy * k, cw * k, ch * k);
        continue;
      }
      if (!fresh || entry!.key !== viewKey) {
        const c = entry?.canvas ?? document.createElement('canvas');
        c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr);
        paintRegionLayer(c, t.color, region.kind, 2 * dpr, lc => fillShapes(lc, region.shapes, q => ({ x: (q.x * v.scale + v.ox) * dpr, y: (q.y * v.scale + v.oy) * dpr })), region.id === p.activeId ? 0.4 : 0.28);
        entry = { key: viewKey, look, shapes: region.shapes, view: { ...v }, canvas: c };
        layers.current.set(region.id, entry);
      }
      ctx.drawImage(entry!.canvas, 0, 0, cw, ch);
    }
    for (const id of [...layers.current.keys()]) if (!live.has(id)) layers.current.delete(id);

    // Live stroke preview
    const g = gesture.current;
    if (g?.kind === 'draw') {
      const active = p.regions.find(r => r.id === p.activeId);
      const color = g.erase ? '#ffffff' : active ? tags.get(active.id)!.color : nextColor(p.regions);
      ctx.save();
      ctx.fillStyle = color; ctx.strokeStyle = color;
      ctx.globalAlpha = g.erase ? 0.55 : 0.45;
      if (p.tool === 'brush') {
        const outline = pencilStrokeOutline(g.samples, p.brushSize / v.scale, undefined, false);
        if (outline.length >= 3) {
          ctx.beginPath();
          outline.forEach((q, i) => { const s = toScreen(q); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
          ctx.closePath(); ctx.fill('nonzero');
        }
      } else if (p.tool === 'lasso') {
        ctx.globalAlpha = 0.25;
        ctx.beginPath();
        g.samples.forEach((q, i) => { const s = toScreen(q); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
        ctx.closePath(); ctx.fill();
        ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.stroke();
      } else {
        const a = toScreen(g.start), b = toScreen(g.last);
        ctx.globalAlpha = 0.25; ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
        ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      }
      ctx.restore();
    }

    drawBadges(ctx, numberedRef.current, toScreen, v.scale, { radius: 14, activeId: p.activeId, box: true });

    // Brush cursor (mouse / pencil hover)
    if (hover.current && p.tool === 'brush' && !g) {
      ctx.save();
      ctx.beginPath(); ctx.arc(hover.current.x, hover.current.y, p.brushSize / 2, 0, Math.PI * 2);
      ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke();
      ctx.lineWidth = 1; ctx.strokeStyle = p.erase ? '#ff3b30' : '#fff'; ctx.stroke();
      ctx.restore();
    }
  }, []);

  const schedule = useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(draw); }, [draw]);
  /** Mark a pan/zoom step; repaint area layers crisply 140 ms after the last one. */
  const navStep = useCallback(() => {
    navigating.current = true;
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => { navigating.current = false; schedule(); }, 140);
    schedule();
  }, [schedule]);

  const fit = useCallback(() => {
    const wrap = wrapRef.current; if (!wrap) return;
    const p = latest.current.photo;
    const pad = 16;
    const s = Math.min((wrap.clientWidth - pad * 2) / p.width, (wrap.clientHeight - pad * 2) / p.height);
    view.current = { scale: s, ox: (wrap.clientWidth - p.width * s) / 2, oy: (wrap.clientHeight - p.height * s) / 2, fitted: true };
    schedule();
  }, [schedule]);

  const zoomAt = useCallback((f: number, at: Point) => {
    const v = view.current;
    const fitScale = Math.min(wrapRef.current!.clientWidth / latest.current.photo.width, wrapRef.current!.clientHeight / latest.current.photo.height);
    const next = Math.max(fitScale * 0.5, Math.min(fitScale * 40, v.scale * f));
    const k = next / v.scale;
    view.current = { scale: next, ox: at.x - (at.x - v.ox) * k, oy: at.y - (at.y - v.oy) * k, fitted: false };
    navStep();
  }, [navStep]);

  useImperativeHandle(ref, () => ({
    fit,
    zoomBy: (f: number) => { const w = wrapRef.current!; zoomAt(f, { x: w.clientWidth / 2, y: w.clientHeight / 2 }); },
  }), [fit, zoomAt]);

  useEffect(() => { fit(); }, [photo, fit]);
  useEffect(() => { schedule(); }, [props.regions, props.activeId, props.tool, props.brushSize, props.erase, schedule]);

  useEffect(() => {
    const wrap = wrapRef.current!;
    const ro = new ResizeObserver(() => { if (view.current.fitted) fit(); else schedule(); });
    ro.observe(wrap);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = local(e);
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), at);
      else { view.current = { ...view.current, ox: view.current.ox - e.deltaX, oy: view.current.oy - e.deltaY, fitted: false }; navStep(); }
    };
    // Safari trackpad pinch
    let gestureScale = 1;
    const onGestureStart = (e: Event) => { e.preventDefault(); gestureScale = 1; };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale: number; clientX: number; clientY: number };
      if (pointers.current.size) return; // touch pinch is handled by pointer events
      zoomAt(ge.scale / gestureScale, local(ge)); gestureScale = ge.scale;
    };
    const onKey = (e: KeyboardEvent) => { if (e.code === 'Space' && !(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)) { spaceDown.current = e.type === 'keydown'; if (e.type === 'keydown') e.preventDefault(); } };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    wrap.addEventListener('gesturestart', onGestureStart);
    wrap.addEventListener('gesturechange', onGestureChange);
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey);
    return () => {
      ro.disconnect(); wrap.removeEventListener('wheel', onWheel);
      wrap.removeEventListener('gesturestart', onGestureStart); wrap.removeEventListener('gesturechange', onGestureChange);
      window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey);
    };
  }, [fit, schedule, zoomAt, navStep]);

  const startPinch = () => {
    const ids = [...pointers.current.entries()].filter(([, v]) => v.type === 'touch').map(([id]) => id).slice(0, 2) as [number, number];
    const a = pointers.current.get(ids[0])!, b = pointers.current.get(ids[1])!;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    gesture.current = { kind: 'pinch', ids, startDist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), startScale: view.current.scale, anchor: toImage(mid.x, mid.y), startMid: mid };
  };

  const badgeHit = (pt: Point): string | null => {
    for (const item of numberedRef.current) {
      if (!item.anchor) continue;
      const s = toScreen(item.anchor);
      if (Math.hypot(s.x - pt.x, s.y - pt.y) <= 18) return item.regionId;
    }
    return null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = latest.current;
    const pt = local(e);
    p.onActivate?.();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { ...pt, type: e.pointerType });
    if (e.pointerType === 'pen' && !p.pencilOnly) p.onPencilSeen();

    if (e.pointerType === 'touch') {
      // A pencil stroke in progress owns the canvas: ignore palms.
      if (gesture.current?.kind === 'draw' && gesture.current.pointerType === 'pen') return;
      const touches = [...pointers.current.values()].filter(v => v.type === 'touch').length;
      if (touches >= 2) { startPinch(); schedule(); return; }
      if (p.pencilOnly) { gesture.current = { kind: 'pan', pointerId: e.pointerId, sx: pt.x, sy: pt.y, ox: view.current.ox, oy: view.current.oy }; return; }
    }
    if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2 || spaceDown.current)) {
      gesture.current = { kind: 'pan', pointerId: e.pointerId, sx: pt.x, sy: pt.y, ox: view.current.ox, oy: view.current.oy };
      return;
    }
    const hit = badgeHit(pt);
    if (hit) { p.onSelect(hit); return; }
    const ip = toImage(pt.x, pt.y);
    gesture.current = { kind: 'draw', pointerId: e.pointerId, pointerType: e.pointerType, samples: [{ ...ip, pressure: effectivePressure(e.nativeEvent) }], start: ip, last: ip, startedAt: performance.now(), erase: p.erase || e.altKey };
    schedule();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = local(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { ...pt, type: e.pointerType });
    const g = gesture.current;
    if (!g) {
      hover.current = e.pointerType === 'touch' ? null : pt;
      if (latest.current.tool === 'brush') schedule();
      return;
    }
    if (g.kind === 'draw' && g.pointerId === e.pointerId) {
      const events = typeof e.nativeEvent.getCoalescedEvents === 'function' ? e.nativeEvent.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const lp = local(ev);
        const ip = toImage(lp.x, lp.y);
        g.samples.push({ ...ip, pressure: effectivePressure(ev) });
        g.last = ip;
      }
      hover.current = pt;
      schedule();
    } else if (g.kind === 'pan' && g.pointerId === e.pointerId) {
      view.current = { ...view.current, ox: g.ox + pt.x - g.sx, oy: g.oy + pt.y - g.sy, fitted: false };
      navStep();
    } else if (g.kind === 'pinch') {
      const a = pointers.current.get(g.ids[0]), b = pointers.current.get(g.ids[1]);
      if (!a || !b) return;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const scale = g.startScale * Math.hypot(a.x - b.x, a.y - b.y) / g.startDist;
      view.current = { scale, ox: mid.x - g.anchor.x * scale, oy: mid.y - g.anchor.y * scale, fitted: false };
      navStep();
    }
  };

  const finish = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'draw' && g.pointerId === e.pointerId) {
      gesture.current = null;
      if (!cancelled) commit(g);
      schedule();
    } else if (g.kind === 'pan' && g.pointerId === e.pointerId) {
      gesture.current = null;
    } else if (g.kind === 'pinch' && g.ids.includes(e.pointerId)) {
      gesture.current = null;
    }
  };

  const commit = (g: Extract<Gesture, { kind: 'draw' }>) => {
    const p = latest.current;
    const v = view.current;
    const bounds = { width: p.photo.width, height: p.photo.height };
    const clamp = (q: Point) => ({ x: Math.max(0, Math.min(bounds.width, q.x)), y: Math.max(0, Math.min(bounds.height, q.y)) });
    let shape: Shape | null = null;
    if (p.tool === 'brush') {
      const outline = pencilStrokeOutline(g.samples, p.brushSize / v.scale, bounds, true);
      if (outline.length >= 3) shape = { points: outline, erase: g.erase };
    } else if (p.tool === 'lasso') {
      const pts = simplifyPoints(g.samples.map(clamp), 0.75 / v.scale);
      if (pts.length >= 3) shape = { points: pts, erase: g.erase };
    } else {
      const a = clamp(g.start), b = clamp(g.last);
      if (Math.abs(a.x - b.x) * v.scale > 4 && Math.abs(a.y - b.y) * v.scale > 4) shape = rectShape(a, b, g.erase);
    }
    if (shape) p.onShape(shape);
  };

  return <div className="editor" ref={wrapRef}>
    <canvas
      ref={canvasRef}
      className="editor-canvas"
      aria-label="Photo. Draw to mark an area."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={e => finish(e, false)}
      onPointerCancel={e => finish(e, true)}
      onPointerLeave={() => { hover.current = null; schedule(); }}
      onContextMenu={e => e.preventDefault()}
    />
  </div>;
});

function nextColor(regions: Region[]): string {
  const probe: Region = { id: '__next', kind: 'edit', note: '', shapes: [] };
  return regionTags([...regions, probe]).get('__next')!.color;
}
