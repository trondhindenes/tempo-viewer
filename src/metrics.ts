import { metricsQueryRange, type MetricSeries, type TimeRange } from './api';

/** Buckets per chart we aim for; the step is rounded up to a "nice" value */
const TARGET_BUCKETS = 40;
const NICE_STEPS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600];
export const MAX_RANGE_MS = 24 * 3600e3;

export interface Exemplar {
  t: number;
  /** seconds */
  v: number;
  traceId: string;
}

export interface OpStats {
  name: string;
  /** spans per bucket */
  counts: number[];
  errors: number[];
  /** seconds, null when the bucket had no spans */
  p50: (number | null)[];
  p95: (number | null)[];
  p99: (number | null)[];
  total: number;
  totalErrors: number;
  /** whole-window percentiles, seconds */
  summary: { p50: number | null; p95: number | null; p99: number | null };
  exemplars: Exemplar[];
}

export interface Overview {
  service: string;
  range: TimeRange;
  stepSec: number;
  /** bucket start times, unix ms */
  buckets: number[];
  /** kind -> service-level stats (name = kind) and per-operation stats */
  kinds: Map<string, { service: OpStats; ops: OpStats[] }>;
  /** kinds sorted by volume */
  kindOrder: string[];
  /** first bucket with any data, unix ms */
  firstDataMs: number | null;
  clipped: boolean;
}

export function chooseStep(range: TimeRange) {
  const sec = (range.end - range.start) / 1000;
  return NICE_STEPS.find((s) => sec / s <= TARGET_BUCKETS) ?? NICE_STEPS[NICE_STEPS.length - 1];
}

const emptyOp = (name: string, n: number): OpStats => ({
  name,
  counts: new Array(n).fill(0),
  errors: new Array(n).fill(0),
  p50: new Array(n).fill(null),
  p95: new Array(n).fill(null),
  p99: new Array(n).fill(null),
  total: 0,
  totalErrors: 0,
  summary: { p50: null, p95: null, p99: null },
  exemplars: [],
});

const pKey = (p: unknown) => (Number(p) === 0.5 ? 'p50' : Number(p) === 0.95 ? 'p95' : Number(p) === 0.99 ? 'p99' : null);

export async function loadOverview(service: string, wanted: TimeRange, signal?: AbortSignal): Promise<Overview> {
  const clipped = wanted.end - wanted.start > MAX_RANGE_MS;
  const rawStart = clipped ? wanted.end - MAX_RANGE_MS : wanted.start;
  const stepSec = chooseStep({ start: rawStart, end: wanted.end });
  const stepMs = stepSec * 1000;
  // Align to the step so buckets line up across queries. Align the end first: clipping
  // from the start side would drop the newest (current) bucket.
  const end = Math.ceil(wanted.end / stepMs) * stepMs;
  const start = Math.max(Math.floor(rawStart / stepMs) * stepMs, end - MAX_RANGE_MS);
  const range = { start, end };
  const wholeStep = Math.round((end - start) / 1000);

  const sel = `resource.service.name=${JSON.stringify(service)}`;
  const base = `{${sel}}`;
  const errs = `{${sel} && status=error}`;
  const q = 'quantile_over_time(duration, .5, .95, .99)';

  const [rate, errRate, quant, quantAll, svcQuant, svcQuantAll] = await Promise.all([
    metricsQueryRange(`${base} | rate() by (kind, name)`, range, stepSec, 0, signal),
    metricsQueryRange(`${errs} | rate() by (kind, name)`, range, stepSec, 0, signal),
    metricsQueryRange(`${base} | ${q} by (kind, name)`, range, stepSec, 0, signal),
    metricsQueryRange(`${base} | ${q} by (kind, name)`, range, wholeStep, 0, signal),
    metricsQueryRange(`${base} | ${q} by (kind)`, range, stepSec, 100, signal),
    metricsQueryRange(`${base} | ${q} by (kind)`, range, wholeStep, 0, signal),
  ]);

  const n = Math.round((end - start) / stepMs);
  const buckets = Array.from({ length: n }, (_, i) => start + i * stepMs);
  // Tempo stamps each sample with the END of its bucket: a sample at T covers [T - step, T).
  // (Verified by comparing per-minute counts against span start times from search.)
  const idx = (t: number) => {
    const i = Math.floor((t - stepMs - start) / stepMs);
    return i >= 0 && i < n ? i : -1;
  };

  const kinds = new Map<string, { service: OpStats; ops: Map<string, OpStats> }>();
  const kindEntry = (kind: string) => {
    let k = kinds.get(kind);
    if (!k) {
      k = { service: emptyOp(kind, n), ops: new Map() };
      kinds.set(kind, k);
    }
    return k;
  };
  const opEntry = (s: MetricSeries) => {
    const k = kindEntry(String(s.labels.kind ?? 'unspecified'));
    const name = String(s.labels.name ?? '');
    let op = k.ops.get(name);
    if (!op) {
      op = emptyOp(name, n);
      k.ops.set(name, op);
    }
    return op;
  };

  // rate() is per second
  for (const s of rate) {
    const op = opEntry(s);
    for (const p of s.points) {
      const i = idx(p.t);
      if (i >= 0 && p.v) op.counts[i] += Math.round(p.v * stepSec);
    }
  }
  for (const s of errRate) {
    const op = opEntry(s);
    for (const p of s.points) {
      const i = idx(p.t);
      if (i >= 0 && p.v) op.errors[i] += Math.round(p.v * stepSec);
    }
  }
  for (const s of quant) {
    const key = pKey(s.labels.p);
    if (!key) continue;
    const op = opEntry(s);
    for (const p of s.points) {
      const i = idx(p.t);
      if (i >= 0 && p.v != null) op[key][i] = p.v;
    }
  }
  for (const s of quantAll) {
    const key = pKey(s.labels.p);
    if (!key) continue;
    const vals = s.points.map((p) => p.v).filter((v): v is number => v != null);
    if (vals.length) opEntry(s).summary[key] = Math.max(...vals);
  }
  for (const s of svcQuant) {
    const key = pKey(s.labels.p);
    if (!key) continue;
    const svc = kindEntry(String(s.labels.kind ?? 'unspecified')).service;
    for (const p of s.points) {
      const i = idx(p.t);
      if (i >= 0 && p.v != null) svc[key][i] = p.v;
    }
    for (const e of s.exemplars) if (!svc.exemplars.some((x) => x.traceId === e.traceId)) svc.exemplars.push(e);
  }
  for (const s of svcQuantAll) {
    const key = pKey(s.labels.p);
    if (!key) continue;
    const vals = s.points.map((p) => p.v).filter((v): v is number => v != null);
    if (vals.length) kindEntry(String(s.labels.kind ?? 'unspecified')).service.summary[key] = Math.max(...vals);
  }

  let firstDataMs: number | null = null;
  const out = new Map<string, { service: OpStats; ops: OpStats[] }>();
  for (const [kind, k] of kinds) {
    const ops = [...k.ops.values()];
    for (const op of ops) {
      op.total = op.counts.reduce((a, b) => a + b, 0);
      op.totalErrors = op.errors.reduce((a, b) => a + b, 0);
      for (let i = 0; i < n; i++) {
        k.service.counts[i] += op.counts[i];
        k.service.errors[i] += op.errors[i];
      }
    }
    k.service.total = k.service.counts.reduce((a, b) => a + b, 0);
    k.service.totalErrors = k.service.errors.reduce((a, b) => a + b, 0);
    const first = k.service.counts.findIndex((c) => c > 0);
    if (first >= 0 && (firstDataMs === null || buckets[first] < firstDataMs)) firstDataMs = buckets[first];
    if (k.service.total > 0) out.set(kind, { service: k.service, ops: ops.filter((o) => o.total > 0) });
  }
  const kindOrder = [...out.keys()].sort((a, b) => out.get(b)!.service.total - out.get(a)!.service.total);
  // Prefer "server" first when it exists: it's what a service's callers experience
  if (kindOrder.includes('server')) kindOrder.splice(kindOrder.indexOf('server'), 1), kindOrder.unshift('server');

  return { service, range, stepSec, buckets, kinds: out, kindOrder, firstDataMs, clipped };
}
