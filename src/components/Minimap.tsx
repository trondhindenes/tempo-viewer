import { useEffect, useRef, useState } from 'react';
import { serviceColor } from '../format';
import type { Trace } from '../types';
import { useWidth } from './Scatter';

const H = 56;

interface Props {
  trace: Trace;
  view: [number, number];
  onView: (v: [number, number]) => void;
}

/** Overview of the whole trace. Drag to zoom the waterfall into a time window. */
export function Minimap({ trace, view, onView }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dur = trace.durationUs || 1;
  const n = trace.spans.length;
  const rowH = Math.max(1.5, Math.min(4, H / n));
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Spans are drawn on a canvas: a 10k-span trace would otherwise be 10k SVG nodes,
  // re-rendered on every drag move. The SVG on top only holds the zoom window.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !width) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(H * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, H);
    ctx.globalAlpha = 0.85;
    const errColor = getComputedStyle(c).getPropertyValue('--err').trim() || '#e5484d';
    trace.spans.forEach((s, i) => {
      ctx.fillStyle = s.status.code === 'error' ? errColor : serviceColor(s.service);
      ctx.fillRect((s.startUs / dur) * width, (i / n) * (H - rowH), Math.max(1.5, (s.durationUs / dur) * width), rowH);
    });
  }, [trace, width, dur, n, rowH]);

  const frac = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };

  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    const f = frac(e.clientX);
    setDrag([f, f]);
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag) setDrag([drag[0], frac(e.clientX)]);
  };
  const onUp = () => {
    if (!drag) return;
    const a = Math.min(...drag);
    const b = Math.max(...drag);
    setDrag(null);
    if (b - a > 0.002) onView([a, b]);
    else {
      // Click: centre the current window on that point
      const w = view[1] - view[0];
      if (w < 1) {
        const s = Math.min(1 - w, Math.max(0, a - w / 2));
        onView([s, s + w]);
      }
    }
  };

  const sel = drag ? [Math.min(...drag), Math.max(...drag)] : null;
  const zoomed = view[0] > 0 || view[1] < 1;

  return (
    <div className="minimap" ref={ref}>
      {width > 0 && <canvas ref={canvasRef} style={{ width, height: H }} aria-hidden />}
      {width > 0 && (
        <svg ref={svgRef} width={width} height={H} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onDoubleClick={() => onView([0, 1])}>
          {zoomed && (
            <>
              <rect className="mm-shade" x={0} y={0} width={view[0] * width} height={H} />
              <rect className="mm-shade" x={view[1] * width} y={0} width={(1 - view[1]) * width} height={H} />
              <rect className="mm-window" x={view[0] * width} y={0.5} width={(view[1] - view[0]) * width} height={H - 1} />
            </>
          )}
          {sel && <rect className="mm-select" x={sel[0] * width} y={0} width={(sel[1] - sel[0]) * width} height={H} />}
        </svg>
      )}
    </div>
  );
}
