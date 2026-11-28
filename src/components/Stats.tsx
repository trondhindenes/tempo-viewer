import { useMemo, useState } from 'react';
import { fmtDuration, serviceColor } from '../format';
import type { Trace } from '../types';

interface Row {
  service: string;
  name: string;
  count: number;
  errors: number;
  total: number;
  self: number;
  avg: number;
  min: number;
  max: number;
}

type Key = keyof Row;

const COLS: { key: Key; label: string; num?: boolean; fmt?: (v: number) => string }[] = [
  { key: 'service', label: 'Service' },
  { key: 'name', label: 'Operation' },
  { key: 'count', label: 'Count', num: true },
  { key: 'errors', label: 'Errors', num: true },
  { key: 'total', label: 'Total', num: true, fmt: fmtDuration },
  { key: 'self', label: 'Self total', num: true, fmt: fmtDuration },
  { key: 'avg', label: 'Avg', num: true, fmt: fmtDuration },
  { key: 'min', label: 'Min', num: true, fmt: fmtDuration },
  { key: 'max', label: 'Max', num: true, fmt: fmtDuration },
];

/** Aggregates spans by service + operation, like Jaeger's "Trace Statistics" */
export function Stats({ trace, onFind }: { trace: Trace; onFind: (name: string) => void }) {
  const [sort, setSort] = useState<{ key: Key; desc: boolean }>({ key: 'self', desc: true });
  const [groupByService, setGroupByService] = useState(false);

  const rows = useMemo(() => {
    const m = new Map<string, Row>();
    for (const s of trace.spans) {
      const k = groupByService ? s.service : `${s.service}\u0000${s.name}`;
      const r = m.get(k) ?? { service: s.service, name: groupByService ? '—' : s.name, count: 0, errors: 0, total: 0, self: 0, avg: 0, min: Infinity, max: 0 };
      r.count++;
      if (s.status.code === 'error') r.errors++;
      r.total += s.durationUs;
      r.self += s.selfUs;
      r.min = Math.min(r.min, s.durationUs);
      r.max = Math.max(r.max, s.durationUs);
      m.set(k, r);
    }
    const list = [...m.values()].map((r) => ({ ...r, avg: r.total / r.count }));
    const { key, desc } = sort;
    list.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      const c = typeof av === 'number' ? av - (bv as number) : String(av).localeCompare(String(bv));
      return desc ? -c : c;
    });
    return list;
  }, [trace, sort, groupByService]);

  const totalSelf = trace.spans.reduce((n, s) => n + s.selfUs, 0) || 1;

  return (
    <div className="stats">
      <div className="toolbar">
        <label className="check">
          <input type="checkbox" checked={groupByService} onChange={(e) => setGroupByService(e.target.checked)} /> Group by service only
        </label>
        <span className="muted small">Self time = time not covered by child spans. Shares are of total self time ({fmtDuration(totalSelf)}).</span>
      </div>
      <table className="stats-table">
        <thead>
          <tr>
            {COLS.map((c) => (
              <th
                key={c.key}
                className={`${c.num ? 'num' : ''} ${sort.key === c.key ? 'sorted' : ''}`}
                onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : !!c.num }))}
              >
                {c.label}
                {sort.key === c.key && (sort.desc ? ' ↓' : ' ↑')}
              </th>
            ))}
            <th className="share">Self share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.service}|${r.name}`} onClick={() => !groupByService && onFind(r.name)} title={groupByService ? undefined : 'Highlight in timeline'}>
              {COLS.map((c) => {
                const v = r[c.key];
                if (c.key === 'service')
                  return (
                    <td key={c.key}>
                      <span className="svc-dot" style={{ background: serviceColor(r.service) }} /> {r.service}
                    </td>
                  );
                return (
                  <td key={c.key} className={`${c.num ? 'num mono' : ''} ${c.key === 'errors' && r.errors ? 'err-text' : ''}`}>
                    {c.fmt ? c.fmt(v as number) : String(v)}
                  </td>
                );
              })}
              <td className="share">
                <div className="share-bar" style={{ width: `${(r.self / totalSelf) * 100}%`, background: serviceColor(r.service) }} />
                <span className="mono small">{((r.self / totalSelf) * 100).toFixed(1)}%</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
