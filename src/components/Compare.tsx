import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Before/after wipe. Drag anywhere (finger, Pencil, mouse) or use ←/→. Pinch/scroll to zoom in on edges.
 * Adapted from MaskCanvas `app/ReviewCompare.tsx` (MIT).
 */
interface CompareProps {
  before: CanvasImageSource;
  after: CanvasImageSource;
  width: number;
  height: number;
  beforeLabel?: string;
  afterLabel?: string;
}

export function Compare(props: CompareProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [wipe, setWipe] = useState(0.5);
  const wipeRef = useRef(wipe); wipeRef.current = wipe;
  const zoom = useRef({ k: 1, cx: 0.5, cy: 0.5 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; k: number } | null>(null);
  const propsRef = useRef(props); propsRef.current = props;

  const layout = useCallback(() => {
    const stage = stageRef.current!;
    const cssW = Math.max(1, stage.clientWidth), cssH = Math.max(1, stage.clientHeight);
    const { width, height } = propsRef.current;
    const fit = Math.min(cssW / width, cssH / height) * zoom.current.k;
    const dw = width * fit, dh = height * fit;
    // keep the zoom centre (in image fractions) in the middle of the stage, clamped so the image stays in view
    let ox = cssW / 2 - zoom.current.cx * dw, oy = cssH / 2 - zoom.current.cy * dh;
    if (dw <= cssW) ox = (cssW - dw) / 2; else ox = Math.min(0, Math.max(cssW - dw, ox));
    if (dh <= cssH) oy = (cssH - dh) / 2; else oy = Math.min(0, Math.max(cssH - dh, oy));
    return { cssW, cssH, dw, dh, ox, oy };
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current; if (!canvas || !stageRef.current) return;
    const { cssW, cssH, dw, dh, ox, oy } = layout();
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.imageSmoothingQuality = 'high';
    const split = Math.max(ox, Math.min(ox + dw, ox + dw * wipeRef.current));
    const { before, after } = propsRef.current;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, split, cssH); ctx.clip(); ctx.drawImage(before, ox, oy, dw, dh); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.rect(split, 0, cssW - split, cssH); ctx.clip(); ctx.drawImage(after, ox, oy, dw, dh); ctx.restore();
    const top = Math.max(0, oy), bottom = Math.min(cssH, oy + dh);
    ctx.fillStyle = '#fff'; ctx.fillRect(split - 1, top, 2, bottom - top);
    const hy = (top + bottom) / 2;
    ctx.beginPath(); ctx.arc(split, hy, 16, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(28,28,30,0.85)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.moveTo(split - 4, hy - 6); ctx.lineTo(split - 10, hy); ctx.lineTo(split - 4, hy + 6); ctx.fill();
    ctx.beginPath(); ctx.moveTo(split + 4, hy - 6); ctx.lineTo(split + 10, hy); ctx.lineTo(split + 4, hy + 6); ctx.fill();
  }, [layout]);

  useEffect(() => { draw(); }, [props.before, props.after, wipe, draw]);
  useEffect(() => {
    const stage = stageRef.current!;
    const ro = new ResizeObserver(() => draw());
    ro.observe(stage);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) setZoom(zoom.current.k * Math.exp(-e.deltaY * 0.01), e);
      else {
        const { dw, dh } = layout();
        zoom.current.cx += e.deltaX / dw; zoom.current.cy += e.deltaY / dh;
        clampCentre(); draw();
      }
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    const block = (e: Event) => e.preventDefault();
    stage.addEventListener('gesturestart', block);
    return () => { ro.disconnect(); stage.removeEventListener('wheel', onWheel); stage.removeEventListener('gesturestart', block); };
  }, [draw, layout]);

  const clampCentre = () => { zoom.current.cx = Math.max(0, Math.min(1, zoom.current.cx)); zoom.current.cy = Math.max(0, Math.min(1, zoom.current.cy)); };
  const setZoom = (k: number, at?: { clientX: number; clientY: number }) => {
    const before = layout();
    if (at) {
      const r = stageRef.current!.getBoundingClientRect();
      zoom.current.cx = (at.clientX - r.left - before.ox) / before.dw;
      zoom.current.cy = (at.clientY - r.top - before.oy) / before.dh;
      clampCentre();
    }
    zoom.current.k = Math.max(1, Math.min(12, k));
    draw();
  };

  const updateWipe = (clientX: number) => {
    const r = stageRef.current!.getBoundingClientRect();
    const { dw, ox } = layout();
    setWipe(Math.max(0, Math.min(1, (clientX - r.left - ox) / dw)));
  };

  return <div className="compare" ref={stageRef}>
    <canvas
      ref={canvasRef}
      tabIndex={0}
      aria-label="Before and after. Drag to compare, arrow keys to move the divider."
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId);
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.current.size === 2) {
          const [a, b] = [...pointers.current.values()];
          pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), k: zoom.current.k };
        } else updateWipe(e.clientX);
      }}
      onPointerMove={e => {
        if (!pointers.current.has(e.pointerId)) return;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch.current && pointers.current.size >= 2) {
          const [a, b] = [...pointers.current.values()];
          setZoom(pinch.current.k * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.current.dist), { clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
        } else if (!pinch.current) updateWipe(e.clientX);
      }}
      onPointerUp={e => { pointers.current.delete(e.pointerId); if (pointers.current.size < 2) pinch.current = null; }}
      onPointerCancel={e => { pointers.current.delete(e.pointerId); pinch.current = null; }}
      onDoubleClick={() => { zoom.current = { k: 1, cx: 0.5, cy: 0.5 }; draw(); }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); setWipe(w => Math.max(0, w - 0.02)); }
        if (e.key === 'ArrowRight') { e.preventDefault(); setWipe(w => Math.min(1, w + 0.02)); }
      }}
    />
    <span className="compare-label left">{props.beforeLabel ?? 'Before'}</span>
    <span className="compare-label right">{props.afterLabel ?? 'After'}</span>
  </div>;
}
