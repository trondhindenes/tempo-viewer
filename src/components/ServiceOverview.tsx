import { useEffect, useMemo, useState } from 'react';
import type { TimeRange } from '../api';
import { fmtClock, fmtDuration } from '../format';
import { loadOverview, type OpStats, type Overview } from '../metrics';
import { TimeChart } from './TimeChart';

export interface Drill {
  operation?: string;
  kind: string;
  errorsOnly?: boolean;
  /** TraceQL duration literal */
  minDuration?: string;
  window?: [number, number];
}

interface Props {
  service: string;
  range: TimeRange;
  onDrill: (d: Drill) => void;
}

const COLORS = { req: 'var(--accent)', err: 'var(--err)', p50: '#2f9e5b', p95: '#d4a017', p99: '#e05a87' };
const fmtSec = (v: number) => fmtDuration(v * 1e6);
const fmtCount = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : String(Math.round(v)));
const fmtPct = (v: number) => (v === 0 ? '0%' : v < 0.1 ? '<0.1%' : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);

/** TraceQL duration literal at or below the value, e.g. 0.2345s -> "234ms" */
function durLiteral(sec: number) {
  if (sec >= 1) return `${Math.floor(sec * 10) / 10}s`;
  if (sec >= 0.001) return `${Math.floor(sec * 1000)}ms`;
  return `${Math.floor(sec * 1e6)}us`;
}

/** Stats over a bucket window. Percentiles can't be merged, so the worst bucket stands in. */
function windowStats(op: OpStats, from: number, to: number) {
  const sum = (a: number[]) => a.slice(from, to).reduce((x, y) => x + y, 0);
  const worst = (a: (number | null)[]) => {
    const v = a.slice(from, to).filter((x): x is number => x != null);
    return v.length ? Math.max(...v) : null;
  };
  return { total: sum(op.counts), errors: sum(op.errors), p50: worst(op.p50), p95: worst(op.p95), p99: worst(op.p99) };
}

type SortKey = 'name' | 'total' | 'rate' | 'err' | 'p50' | 'p95' | 'p99';

export function ServiceOverview({ service, range, onDrill }: Props) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<string | null>(null);
  const [selection, setSelection] = useState<[number, number] | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'total', desc: true });

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(undefined);
    setSelection(null);
    loadOverview(service, range, ac.signal).then(
      (d) => {
        setData(d);
        setLoading(false);
        setKind((k) => (k && d.kinds.has(k) ? k : (d.kindOrder[0] ?? null)));
      },
      (e: Error) => {
        if (e.name === 'AbortError') return;
        setError(e.message);
        setLoading(false);
      },
    );
    return () => ac.abort();
  }, [service, range.start, range.end]);

  const stepMs = (data?.stepSec ?? 60) * 1000;
  const k = data && kind ? data.kinds.get(kind) : undefined;
  const svc = k?.service;

  // Bucket index window for the current selection
  const win = useMemo(() => {
    if (!data || !selection) return null;
    const a = data.buckets.findIndex((b) => b >= selection[0]);
    const b = data.buckets.findIndex((t) => t >= selection[1]);
    return [Math.max(0, a), b === -1 ? data.buckets.length : b] as const;
  }, [data, selection]);

  const rows = useMemo(() => {
    if (!k || !data) return [];
    const [from, to] = win ?? [0, data.buckets.length];
    const windowSec = ((to - from) * stepMs) / 1000;
    const list = k.ops.map((op) => {
      const s = win ? windowStats(op, from, to) : { total: op.total, errors: op.totalErrors, ...op.summary };
      return { op, ...s, rate: (s.total / windowSec) * 60, err: s.total ? (s.errors / s.total) * 100 : 0 };
    });
    const { key, desc } = sort;
    list.sort((a, b) => {
      const av = key === 'name' ? a.op.name : (a[key] ?? -1);
      const bv = key === 'name' ? b.op.name : (b[key] ?? -1);
      const c = typeof av === 'string' ? av.localeCompare(bv as string) : (av as number) - (bv as number);
      return desc ? -c : c;
    });
    return win ? list.filter((r) => r.total > 0) : list;
  }, [k, data, win, sort, stepMs]);

  if (error) return <div className="banner error">Couldn't load metrics: {error}</div>;
  if (!data) return <div className="empty">{loading ? 'Loading metrics…' : ''}</div>;
  if (!data.kindOrder.length)
    return (
      <div className="empty">
        No metrics for {service} in this time range.
        <span className="muted small">TraceQL metrics only cover spans ingested since metrics were enabled in Tempo.</span>
      </div>
    );

  const windowMin = (data.range.end - data.range.start) / 60000;
  const errPct = (c: number[], e: number[]) => c.map((v, i) => (v ? (e[i] / v) * 100 : null));
  const selStats = svc && win ? windowStats(svc, win[0], win[1]) : null;
  const latestDataGap = data.firstDataMs && data.firstDataMs > data.range.start + stepMs;
  const drillWindow = selection ?? undefined;

  const head = (key: SortKey, label: string, cls = 'num') => (
    <th className={`${cls} ${sort.key === key ? 'sorted' : ''}`} onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }))}>
      {label}
      {sort.key === key && (sort.desc ? ' ↓' : ' ↑')}
    </th>
  );

  return (
    <div className={`overview ${loading ? 'stale' : ''}`}>
      <div className="ov-head">
        <div className="seg" role="tablist" aria-label="Span kind">
          {data.kindOrder.map((kd) => (
            <button key={kd} className={kd === kind ? 'active' : ''} onClick={() => setKind(kd)} title={`${kd} spans`}>
              {kd} <span className="muted">{fmtCount(data.kinds.get(kd)!.service.total)}</span>
            </button>
          ))}
        </div>
        <span className="muted small">
          {fmtClock(data.range.start, false).slice(0, 5)}–{fmtClock(data.range.end, false).slice(0, 5)} · {data.stepSec / 60}m buckets
          {data.clipped && ' · clipped to the last 24h'}
          {latestDataGap && ` · metrics start ${fmtClock(data.firstDataMs!, false).slice(0, 5)}`}
        </span>
        <span className="muted small ov-hint" title="Tempo computes percentiles from power-of-two duration buckets and reports the bucket's upper edge (e.g. 1.07s, 537ms). The real value is between half of that and the value shown.">
          Drag on a chart to select a window · percentiles ≈
        </span>
      </div>

      {svc && (
        <div className="ov-charts">
          <ChartCard title="Requests" value={fmtCount(selStats?.total ?? svc.total)} sub={`${(((selStats?.total ?? svc.total) / (win ? ((win[1] - win[0]) * stepMs) / 60000 : windowMin)) || 0).toFixed(1)}/min`}>
            <TimeChart buckets={data.buckets} stepMs={stepMs} height={130} fmt={fmtCount} selection={selection} onSelect={setSelection} series={[{ name: 'requests', color: COLORS.req, values: svc.counts, type: 'bar' }]} />
          </ChartCard>
          <ChartCard
            title="Error rate"
            value={fmtPct((selStats ? selStats.errors / (selStats.total || 1) : svc.totalErrors / (svc.total || 1)) * 100)}
            sub={`${selStats?.errors ?? svc.totalErrors} errors`}
            valueCls={(selStats?.errors ?? svc.totalErrors) > 0 ? 'err-text' : ''}
          >
            <TimeChart buckets={data.buckets} stepMs={stepMs} height={130} fmt={fmtPct} minMax={1} selection={selection} onSelect={setSelection} series={[{ name: 'error rate', color: COLORS.err, values: errPct(svc.counts, svc.errors), type: 'bar' }]} />
          </ChartCard>
          <ChartCard title="Latency (log)" value={(selStats?.p95 ?? svc.summary.p95) != null ? `≈${fmtSec((selStats?.p95 ?? svc.summary.p95)!)}` : '–'} sub="p95">
            <TimeChart
              buckets={data.buckets}
              stepMs={stepMs}
              height={130}
              fmt={fmtSec}
              selection={selection}
              onSelect={setSelection}
              exemplars={svc.exemplars}
              log
              series={[
                { name: 'p99', color: COLORS.p99, values: svc.p99, type: 'line' },
                { name: 'p95', color: COLORS.p95, values: svc.p95, type: 'line' },
                { name: 'p50', color: COLORS.p50, values: svc.p50, type: 'line' },
              ]}
            />
            <div className="legend-line">
              <span style={{ color: COLORS.p50 }}>━ p50</span> <span style={{ color: COLORS.p95 }}>━ p95</span> <span style={{ color: COLORS.p99 }}>━ p99</span> <span className="muted">● exemplar trace</span>
            </div>
          </ChartCard>
        </div>
      )}

      {selection && selStats && (
        <div className="ov-selection">
          <strong>
            {fmtClock(selection[0], false).slice(0, 5)}–{fmtClock(selection[1], false).slice(0, 5)}
          </strong>
          <span className="muted">
            {selStats.total} requests · {selStats.errors} errors
          </span>
          <button onClick={() => onDrill({ kind: kind!, window: selection })}>Show traces</button>
          {selStats.errors > 0 && (
            <button className="err-btn" onClick={() => onDrill({ kind: kind!, window: selection, errorsOnly: true })}>
              Errors only
            </button>
          )}
          {selStats.p95 != null && (
            <button
              onClick={() => onDrill({ kind: kind!, window: selection, minDuration: durLiteral(selStats.p95! / 2) })}
              title="Tempo reports the upper edge of a power-of-two bucket, so the real p95 lies between half that value and the value itself"
            >
              Slowest traces (≥ {fmtSec(selStats.p95 / 2)})
            </button>
          )}
          <button className="link-btn" onClick={() => setSelection(null)}>
            Clear selection
          </button>
        </div>
      )}

      <div className="ops-wrap">
      <table className="ops-table">
        <thead>
          <tr>
            {head('name', `Operations (${rows.length})${win ? ' in selected window' : ''}`, '')}
            {head('total', 'Requests')}
            <th className="spark-col">Volume</th>
            {head('rate', 'Per min')}
            {head('err', 'Errors')}
            {head('p50', 'p50')}
            {head('p95', 'p95')}
            {head('p99', 'p99')}
            <th className="spark-col">p95 trend</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.op.name} onClick={() => onDrill({ kind: kind!, operation: r.op.name, window: drillWindow })} title="Show traces for this operation">
              <td className="op-name" title={r.op.name}>{r.op.name || <span className="muted">(no name)</span>}</td>
              <td className="num mono">{fmtCount(r.total)}</td>
              <td className="spark-col">
                <TimeChart mini buckets={data.buckets} stepMs={stepMs} height={22} fmt={fmtCount} selection={selection} series={[{ name: 'requests', color: COLORS.req, values: r.op.counts, type: 'bar' }]} />
              </td>
              <td className="num mono">{r.rate < 0.1 ? r.rate.toFixed(2) : r.rate.toFixed(1)}</td>
              <td
                className={`num mono ${r.errors ? 'err-text clickable' : 'muted'}`}
                onClick={(e) => {
                  if (!r.errors) return;
                  e.stopPropagation();
                  onDrill({ kind: kind!, operation: r.op.name, errorsOnly: true, window: drillWindow });
                }}
                title={r.errors ? `${r.errors} errors · click for error traces` : undefined}
              >
                {fmtPct(r.err)}
              </td>
              <td className="num mono">{r.p50 != null ? fmtSec(r.p50) : '–'}</td>
              <td className="num mono">{r.p95 != null ? fmtSec(r.p95) : '–'}</td>
              <td className="num mono">{r.p99 != null ? fmtSec(r.p99) : '–'}</td>
              <td className="spark-col">
                <TimeChart mini buckets={data.buckets} stepMs={stepMs} height={22} fmt={fmtSec} selection={selection} series={[{ name: 'p95', color: COLORS.p95, values: r.op.p95, type: 'line' }]} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

function ChartCard({ title, value, sub, valueCls, children }: { title: string; value: string; sub: string; valueCls?: string; children: React.ReactNode }) {
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span className="ov-title">{title}</span>
        <span className={`ov-value ${valueCls ?? ''}`}>{value}</span>
        <span className="muted small">{sub}</span>
      </div>
      {children}
    </div>
  );
}
