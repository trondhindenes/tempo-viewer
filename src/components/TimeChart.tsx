import { useRef, useState } from 'react';
import { fmtClock } from '../format';
import { navigate } from '../route';
import type { Exemplar } from '../metrics';
import { useWidth } from './Scatter';

export interface ChartSeries {
  name: string;
  color: string;
  values: (number | null)[];
  type: 'bar' | 'line';
}

interface Props {
  buckets: number[];
  stepMs: number;
  series: ChartSeries[];
  height: number;
  fmt: (v: number) => string;
  exemplars?: Exemplar[];
  /** Selected window, unix ms */
  selection?: [number, number] | null;
  onSelect?: (sel: [number, number] | null) => void;
  /** Sparkline mode: no axes, no tooltip text */
  mini?: boolean;
  /** Minimum y-axis top, e.g. 1 for percentages so a 0.1% blip isn't full height */
  minMax?: number;
  /** Log y-axis (for latency, where one outlier would flatten everything else) */
  log?: boolean;
}

const PAD_FULL = { l: 48, r: 8, t: 8, b: 18 };
const PAD_MINI = { l: 1, r: 1, t: 2, b: 1 };

export function TimeChart({ buckets, stepMs, series, height, fmt, exemplars, selection, onSelect, mini, minMax = 0, log }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const pad = mini ? PAD_MINI : PAD_FULL;
  const n = buckets.length;

  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  const exMax = exemplars?.length ? Math.max(...exemplars.map((e) => e.v)) : 0;
  const yMax = Math.max(minMax, ...all, exMax, 1e-9) * 1.08;
  const plotW = Math.max(1, width - pad.l - pad.r);
  const plotH = height - pad.t - pad.b;
  const t0 = buckets[0] ?? 0;
  const t1 = (buckets[n - 1] ?? 0) + stepMs;
  const x = (t: number) => pad.l + ((t - t0) / (t1 - t0 || 1)) * plotW;
  const positives = [...all, ...(exemplars ?? []).map((e) => e.v)].filter((v) => v > 0);
  const lo = log && positives.length ? Math.log10(Math.min(...positives)) - 0.15 : 0;
  const hi = log && positives.length ? Math.log10(Math.max(...positives)) + 0.15 : 1;
  const y = log
    ? (v: number) => pad.t + plotH - ((Math.log10(Math.max(v, 10 ** lo)) - lo) / (hi - lo || 1)) * plotH
    : (v: number) => pad.t + plotH - (v / yMax) * plotH;
  const yTicks = log
    ? (() => {
        const t: number[] = [];
        for (let e = Math.ceil(lo); e <= Math.floor(hi); e++) t.push(10 ** e);
        return t.length >= 2 ? t : [10 ** lo, 10 ** ((lo + hi) / 2), 10 ** hi];
      })()
    : [0, 0.5, 1].map((f) => (yMax * f) / 1.08);
  const bw = plotW / Math.max(n, 1);

  const bucketAt = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    const i = Math.floor((clientX - r.left - pad.l) / bw);
    return Math.max(0, Math.min(n - 1, i));
  };

  const sel = drag ? ([Math.min(...drag), Math.max(...drag)] as const) : null;
  const shownSel = sel ? [buckets[sel[0]], buckets[sel[1]] + stepMs] : selection;

  return (
    <div className={`timechart ${mini ? 'mini' : ''}`} ref={ref} style={{ height }}>
      {width > 0 && n > 0 && (
        <svg
          ref={svgRef}
          width={width}
          height={height}
          className={onSelect ? 'selectable' : ''}
          onPointerDown={(e) => {
            if (!onSelect || (e.target as Element).classList.contains('exemplar')) return;
            (e.currentTarget as Element).setPointerCapture(e.pointerId);
            const i = bucketAt(e.clientX);
            setDrag([i, i]);
          }}
          onPointerMove={(e) => {
            const i = bucketAt(e.clientX);
            setHover(i);
            if (drag) setDrag([drag[0], i]);
          }}
          onPointerUp={(e) => {
            if (!drag || !onSelect) return;
            const endIdx = bucketAt(e.clientX);
            const a = Math.min(drag[0], endIdx);
            const b = Math.max(drag[0], endIdx);
            setDrag(null);
            const win: [number, number] = [buckets[a], buckets[b] + stepMs];
            // Clicking the selected window again clears it
            onSelect(selection && selection[0] === win[0] && selection[1] === win[1] ? null : win);
          }}
          onPointerLeave={() => setHover(null)}
        >
          {!mini &&
            yTicks.map((v) => (
              <g key={v}>
                <line className="grid" x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} />
                <text className="axis" x={pad.l - 5} y={y(v) + 3.5} textAnchor="end">
                  {fmt(v)}
                </text>
              </g>
            ))}
          {!mini &&
            [0, Math.floor(n / 2), n - 1].map((i) => (
              <text key={i} className="axis" x={x(buckets[i] + stepMs / 2)} y={height - 4} textAnchor="middle">
                {fmtClock(buckets[i], false).slice(0, 5)}
              </text>
            ))}

          {shownSel && <rect className="tc-sel" x={x(shownSel[0])} y={pad.t} width={Math.max(2, x(shownSel[1]) - x(shownSel[0]))} height={plotH} />}
          {hover !== null && !mini && <rect className="tc-hover" x={x(buckets[hover])} y={pad.t} width={bw} height={plotH} />}

          {series.map((s) =>
            s.type === 'bar' ? (
              <g key={s.name} fill={s.color}>
                {s.values.map((v, i) =>
                  v ? <rect key={i} x={x(buckets[i]) + bw * 0.12} width={Math.max(1, bw * 0.76)} y={y(v)} height={Math.max(1, plotH + pad.t - y(v))} rx={mini ? 0.5 : 1.5} /> : null,
                )}
              </g>
            ) : (
              <g key={s.name}>
                <path className="tc-line" stroke={s.color} d={linePath(s.values, (i) => x(buckets[i] + stepMs / 2), y)} />
                {/* Dots for points without neighbours, otherwise sparse data is invisible */}
                {s.values.map((v, i) =>
                  v != null && s.values[i - 1] == null && s.values[i + 1] == null ? <circle key={i} cx={x(buckets[i] + stepMs / 2)} cy={y(v)} r={mini ? 1.5 : 2.5} fill={s.color} /> : null,
                )}
              </g>
            ),
          )}

          {exemplars?.map((e) => (
            <circle key={e.traceId} className="exemplar" cx={x(e.t)} cy={y(e.v)} r={3.5} onClick={() => navigate(`/trace/${e.traceId}`)}>
              <title>{`${fmt(e.v)} · ${fmtClock(e.t)} · click to open trace`}</title>
            </circle>
          ))}

          {hover !== null && !mini && <Tip x={x(buckets[hover]) + bw} width={width} lines={[`${fmtClock(buckets[hover], false).slice(0, 5)}–${fmtClock(buckets[hover] + stepMs, false).slice(0, 5)}`, ...series.map((s) => `${s.name}: ${s.values[hover] == null ? '–' : fmt(s.values[hover]!)}`)]} colors={['', ...series.map((s) => s.color)]} />}
        </svg>
      )}
    </div>
  );
}

function linePath(values: (number | null)[], x: (i: number) => number, y: (v: number) => number) {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

function Tip({ x, width, lines, colors }: { x: number; width: number; lines: string[]; colors: string[] }) {
  const w = Math.max(...lines.map((l) => l.length)) * 6.4 + 16;
  const h = lines.length * 15 + 8;
  const tx = x + 6 + w > width ? x - w - 12 : x + 6;
  return (
    <g className="tooltip" transform={`translate(${tx},4)`} pointerEvents="none">
      <rect width={w} height={h} rx={5} />
      {lines.map((l, i) => (
        <text key={i} x={8} y={16 + i * 15} className={i === 0 ? 'strong' : ''} style={colors[i] ? { fill: colors[i] } : undefined}>
          {l}
        </text>
      ))}
    </g>
  );
}
