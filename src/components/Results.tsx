import { useMemo, useState } from 'react';
import { fmtClock, fmtDateTime, fmtDuration, fmtRelative, serviceColor } from '../format';
import { traceHref } from '../route';
import type { SearchTrace } from '../types';
import { Scatter } from './Scatter';

export interface ResultTrace {
  id: string;
  rootService: string;
  rootName: string;
  startMs: number;
  durationMs: number;
  spanCount: number;
  errorCount: number;
  matched: number;
  services: { name: string; count: number; errors: number }[];
}

export function toResult(t: SearchTrace): ResultTrace {
  const stats = Object.entries(t.serviceStats ?? {}).map(([name, s]) => ({ name, count: s.spanCount, errors: s.errorCount ?? 0 }));
  stats.sort((a, b) => b.count - a.count);
  const sets = t.spanSets ?? (t.spanSet ? [t.spanSet] : []);
  return {
    id: t.traceID,
    rootService: t.rootServiceName ?? '<root span not yet received>',
    rootName: t.rootTraceName ?? '',
    startMs: Number(BigInt(t.startTimeUnixNano) / 1000000n),
    durationMs: t.durationMs ?? 0,
    spanCount: stats.reduce((n, s) => n + s.count, 0),
    errorCount: stats.reduce((n, s) => n + s.errors, 0),
    matched: sets.reduce((n, s) => n + (s.matched ?? 0), 0),
    services: stats,
  };
}

type Sort = 'recent' | 'longest' | 'shortest' | 'spans' | 'errors';

const SORTS: { value: Sort; label: string; cmp: (a: ResultTrace, b: ResultTrace) => number }[] = [
  { value: 'recent', label: 'Most recent', cmp: (a, b) => b.startMs - a.startMs },
  { value: 'longest', label: 'Longest first', cmp: (a, b) => b.durationMs - a.durationMs },
  { value: 'shortest', label: 'Shortest first', cmp: (a, b) => a.durationMs - b.durationMs },
  { value: 'spans', label: 'Most spans', cmp: (a, b) => b.spanCount - a.spanCount },
  { value: 'errors', label: 'Most errors', cmp: (a, b) => b.errorCount - a.errorCount || b.startMs - a.startMs },
];

interface Props {
  traces: ResultTrace[];
  query: string;
  elapsedMs: number;
  limit: number;
  range: { start: number; end: number };
}

export function Results({ traces, query, elapsedMs, limit, range }: Props) {
  const [sort, setSort] = useState<Sort>('recent');
  const [filter, setFilter] = useState('');
  const [hovered, setHovered] = useState<string | null>(null);

  const shown = useMemo(() => {
    const n = filter.trim().toLowerCase();
    const list = n
      ? traces.filter((t) => t.id.includes(n) || t.rootName.toLowerCase().includes(n) || t.services.some((s) => s.name.toLowerCase().includes(n)))
      : traces;
    return [...list].sort(SORTS.find((s) => s.value === sort)!.cmp);
  }, [traces, sort, filter]);

  const maxDur = Math.max(1, ...traces.map((t) => t.durationMs));
  const errTraces = traces.filter((t) => t.errorCount > 0).length;

  return (
    <div className="results">
      <Scatter traces={traces} range={range} hovered={hovered} onHover={setHovered} />
      <div className="results-head">
        <div className="results-count">
          <strong>{traces.length}</strong> trace{traces.length === 1 ? '' : 's'}
          {traces.length >= limit && <span className="muted"> (limit reached)</span>}
          {errTraces > 0 && <span className="pill err">{errTraces} with errors</span>}
          <span className="muted small"> · {elapsedMs}ms</span>
        </div>
        <input className="results-filter" placeholder="Filter results…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="sort">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <code className="results-query" title="Query that produced these results">
        {query}
      </code>
      <div className="trace-table" role="table">
        <div className="trace-row trace-row-head" role="row">
          <span>Root span</span>
          <span>Services</span>
          <span className="num">Spans</span>
          <span className="num">Duration</span>
          <span className="num">Started</span>
        </div>
        {shown.map((t) => (
          <a
            key={t.id}
            role="row"
            className={`trace-row ${hovered === t.id ? 'hovered' : ''} ${t.errorCount ? 'has-err' : ''}`}
            href={traceHref(t.id)}
            onMouseEnter={() => setHovered(t.id)}
            onMouseLeave={() => setHovered(null)}
            title={`Trace ${t.id}${t.matched ? ` · ${t.matched} matching spans` : ''}`}
          >
            <span className="trace-title">
              <span className="svc-dot" style={{ background: serviceColor(t.rootService) }} />
              <strong>{t.rootService}</strong>
              {t.rootName && <span className="op"> {t.rootName}</span>}
            </span>
            <span className="trace-svcs">
              {t.services.map((s) => (
                <span key={s.name} className="svc-chip" title={`${s.name}: ${s.count} spans${s.errors ? `, ${s.errors} errors` : ''}`}>
                  <span className="svc-dot" style={{ background: s.errors ? 'var(--err)' : serviceColor(s.name) }} />
                  {s.name}
                  <span className="muted chip-count">{s.count}</span>
                </span>
              ))}
            </span>
            <span className="num trace-spans">
              {t.spanCount}
              {t.errorCount > 0 && <span className="err-count">{t.errorCount}●</span>}
            </span>
            <span className="num trace-dur">
              <span className="dur-track">
                <span className={`dur-bar ${t.errorCount ? 'err' : ''}`} style={{ width: `${Math.max(2, (t.durationMs / maxDur) * 100)}%` }} />
              </span>
              <span className="dur-val">{fmtDuration(t.durationMs * 1000)}</span>
            </span>
            <span className="num trace-time" title={fmtDateTime(t.startMs)}>
              {fmtClock(t.startMs, false)} <span className="muted">{fmtRelative(t.startMs)}</span>
            </span>
          </a>
        ))}
      </div>
      {traces.length > 0 && shown.length === 0 && <div className="empty">No results match “{filter}”.</div>}
    </div>
  );
}
