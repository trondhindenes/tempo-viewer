import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtClock, fmtDuration, niceTicks } from '../format';
import { navigate } from '../route';
import type { ResultTrace } from './Results';

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

const H = 170;
const PAD = { l: 56, r: 16, t: 12, b: 26 };

interface Props {
  traces: ResultTrace[];
  range: { start: number; end: number };
  hovered: string | null;
  onHover: (id: string | null) => void;
}

export function Scatter({ traces, range, hovered, onHover }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [logScale, setLogScale] = useState<boolean | null>(null);

  const geo = useMemo(() => {
    if (!traces.length || width < 100) return null;
    const starts = traces.map((t) => t.startMs);
    let x0 = Math.min(...starts);
    let x1 = Math.max(...starts);
    if (x1 - x0 < 1000) {
      x0 = range.start;
      x1 = range.end;
    }
    const padX = (x1 - x0) * 0.02;
    x0 -= padX;
    x1 += padX;
    const durs = traces.map((t) => Math.max(t.durationMs, 0.01));
    const dMax = Math.max(...durs);
    const dMin = Math.min(...durs);
    const useLog = logScale ?? dMax / Math.max(dMin, 0.01) > 200;
    const plotW = width - PAD.l - PAD.r;
    const plotH = H - PAD.t - PAD.b;
    const x = (ms: number) => PAD.l + ((ms - x0) / (x1 - x0)) * plotW;
    let y: (d: number) => number;
    let yTicks: number[];
    if (useLog) {
      const l0 = Math.floor(Math.log10(Math.max(dMin, 0.01)));
      const l1 = Math.ceil(Math.log10(dMax * 1.05));
      const top = l1 === l0 ? l0 + 1 : l1;
      y = (d) => PAD.t + plotH - ((Math.log10(Math.max(d, 0.01)) - l0) / (top - l0)) * plotH;
      yTicks = [];
      for (let p = l0; p <= top; p++) yTicks.push(10 ** p);
    } else {
      const top = dMax * 1.1;
      y = (d) => PAD.t + plotH - (d / top) * plotH;
      yTicks = niceTicks(0, top, 4);
    }
    const maxSpans = Math.max(...traces.map((t) => t.spanCount), 1);
    const r = (n: number) => 3 + Math.sqrt(n / maxSpans) * 7;
    const xTicks = niceTicks(x0, x1, Math.max(2, Math.floor(plotW / 110)));
    return { x, y, r, xTicks, yTicks, useLog, x1, x0 };
  }, [traces, width, range.start, range.end, logScale]);

  const hoveredTrace = hovered ? traces.find((t) => t.id === hovered) : undefined;

  return (
    <div className="scatter" ref={ref}>
      <button type="button" className="scatter-scale link-btn" onClick={() => setLogScale(!(geo?.useLog ?? false))} title="Toggle y-axis scale">
        {geo?.useLog ? 'log' : 'linear'} scale
      </button>
      {geo && (
        <svg width={width} height={H} role="img" aria-label="Trace durations over time">
          {geo.yTicks.map((v) => (
            <g key={`y${v}`}>
              <line className="grid" x1={PAD.l} x2={width - PAD.r} y1={geo.y(v)} y2={geo.y(v)} />
              <text className="axis" x={PAD.l - 6} y={geo.y(v) + 4} textAnchor="end">
                {fmtDuration(v * 1000)}
              </text>
            </g>
          ))}
          {geo.xTicks.map((v) => (
            <text key={`x${v}`} className="axis" x={geo.x(v)} y={H - 8} textAnchor="middle">
              {fmtClock(v, geo.x1 - geo.x0 < 10000)}
            </text>
          ))}
          {traces.map((t) => (
            <circle
              key={t.id}
              className={`dot ${t.errorCount ? 'err' : ''} ${hovered === t.id ? 'hovered' : ''}`}
              cx={geo.x(t.startMs)}
              cy={geo.y(Math.max(t.durationMs, 0.01))}
              r={geo.r(t.spanCount)}
              onMouseEnter={() => onHover(t.id)}
              onMouseLeave={() => onHover(null)}
              onClick={() => navigate(`/trace/${t.id}`)}
            />
          ))}
          {hoveredTrace && (
            <Tooltip
              x={geo.x(hoveredTrace.startMs)}
              y={geo.y(Math.max(hoveredTrace.durationMs, 0.01))}
              width={width}
              lines={[`${hoveredTrace.rootService}: ${hoveredTrace.rootName}`, `${fmtDuration(hoveredTrace.durationMs * 1000)} · ${hoveredTrace.spanCount} spans${hoveredTrace.errorCount ? ` · ${hoveredTrace.errorCount} errors` : ''}`, fmtClock(hoveredTrace.startMs)]}
            />
          )}
        </svg>
      )}
    </div>
  );
}

function Tooltip({ x, y, width, lines }: { x: number; y: number; width: number; lines: string[] }) {
  const w = Math.min(320, Math.max(...lines.map((l) => l.length)) * 6.6 + 16);
  const h = lines.length * 16 + 10;
  const tx = Math.min(Math.max(x + 12, 4), width - w - 4);
  const ty = y - h - 8 < 0 ? y + 12 : y - h - 8;
  return (
    <g className="tooltip" transform={`translate(${tx},${ty})`} pointerEvents="none">
      <rect width={w} height={h} rx={6} />
      {lines.map((l, i) => (
        <text key={i} x={8} y={18 + i * 16} className={i === 0 ? 'strong' : ''}>
          {l.length > 48 ? `${l.slice(0, 47)}…` : l}
        </text>
      ))}
    </g>
  );
}
