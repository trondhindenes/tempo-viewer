import type { SearchTrace } from './types';

/** Our backend serves the Tempo API paths as-is (see server/index.ts) */
const BASE = '';

export class TempoError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

async function get<T>(path: string, params: Record<string, string | number | undefined> = {}, signal?: AbortSignal): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const url = `${BASE}${path}${qs.size ? `?${qs}` : ''}`;
  let res: Response;
  try {
    res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new TempoError(`Could not reach Tempo (${(e as Error).message})`);
  }
  if (res.status === 401) handleSignedOut();
  if (!res.ok) {
    const body = (await res.text()).trim();
    // Tempo sends plain-text errors; our backend sends {"error": "..."}
    let msg = body;
    try {
      msg = (JSON.parse(body) as { error?: string }).error ?? body;
    } catch {
      /* plain text */
    }
    throw new TempoError(msg || `${res.status} ${res.statusText}`, res.status);
  }
  return res.json() as Promise<T>;
}

const RELOAD_KEY = 'tempo-viewer:authReloadAt';

/**
 * The auth proxy answers 401 (rather than redirecting to the login page) when the session has
 * expired. Reloading the page goes through the proxy's login. Only once a minute, so a
 * misconfigured setup shows an error instead of reloading forever.
 */
function handleSignedOut() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
}

export interface Me {
  email: string | null;
  user: string | null;
  authEnabled: boolean;
}

export function getMe(): Promise<Me> {
  return get('/api/me');
}

const sec = (ms: number) => Math.floor(ms / 1000);

/** Tempo rejects search/tag ranges over 168h; rounding can push "last 7 days" just past it */
const MAX_SEARCH_MS = 168 * 3600e3;
const clampRange = (r: TimeRange): TimeRange => (r.end - r.start > MAX_SEARCH_MS ? { start: r.end - MAX_SEARCH_MS, end: r.end } : r);

export interface TimeRange {
  start: number; // unix ms
  end: number;
}

export function serviceQuery(service: string) {
  return service ? `{resource.service.name=${JSON.stringify(service)}}` : undefined;
}

export async function getBuildInfo(): Promise<{ version: string }> {
  return get('/api/status/buildinfo');
}

interface TagValuesResponse {
  tagValues?: { type: string; value: string }[];
}

export async function getTagValues(tag: string, range?: TimeRange, q?: string, signal?: AbortSignal): Promise<string[]> {
  const res = await get<TagValuesResponse>(
    `/api/v2/search/tag/${encodeURIComponent(tag)}/values`,
    { q, start: range && sec(clampRange(range).start), end: range && sec(range.end) },
    signal,
  );
  return [...new Set((res.tagValues ?? []).map((v) => v.value))].sort((a, b) => a.localeCompare(b));
}

export function getServices(range?: TimeRange, signal?: AbortSignal) {
  return getTagValues('resource.service.name', range, undefined, signal);
}

const INTRINSICS = ['status', 'kind', 'name', 'duration', 'statusMessage', 'event:name', 'rootName', 'rootServiceName', 'traceDuration'];

/** Returns scoped tag names, e.g. "span.http.route", "resource.k8s.namespace.name", "status" */
export async function getTagKeys(service: string, range?: TimeRange, signal?: AbortSignal): Promise<string[]> {
  const res = await get<{ scopes?: { name: string; tags: string[] }[] }>(
    '/api/v2/search/tags',
    { q: serviceQuery(service), start: range && sec(clampRange(range).start), end: range && sec(range.end) },
    signal,
  );
  const keys = new Set<string>();
  for (const scope of res.scopes ?? []) {
    for (const tag of scope.tags) {
      if (scope.name === 'intrinsic') continue;
      keys.add(`${scope.name}.${tag}`);
    }
  }
  return [...INTRINSICS, ...[...keys].sort()];
}

export interface SearchResponse {
  traces: SearchTrace[];
  metrics?: Record<string, unknown>;
}

/**
 * Without the most_recent hint Tempo returns the first `limit` traces it happens to find,
 * not the newest ones, so a "last hour" search could miss the last 20 minutes entirely.
 */
export function withMostRecent(q: string) {
  return /\bwith\s*\(/.test(q) ? q : `${q.trim()} with (most_recent=true)`;
}

export async function searchTraces(q: string, range: TimeRange, limit: number, signal?: AbortSignal): Promise<SearchResponse> {
  const res = await get<SearchResponse>(
    '/api/search',
    { q: withMostRecent(q), start: Math.ceil(clampRange(range).start / 1000), end: Math.floor(range.end / 1000), limit, spss: 10 },
    signal,
  );
  return { ...res, traces: (res.traces ?? []).map((t) => ({ ...t, traceID: normalizeTraceId(t.traceID) })) };
}

/* ---------- TraceQL metrics ---------- */

type LabelValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean };
interface RawSeries {
  labels?: { key: string; value: LabelValue }[];
  samples?: { timestampMs: string; value?: number }[];
  exemplars?: { labels?: { key: string; value: LabelValue }[]; value?: number; timestampMs: string }[];
}

export interface MetricSeries {
  labels: Record<string, string | number | boolean>;
  points: { t: number; v: number | null }[];
  exemplars: { t: number; v: number; traceId: string }[];
}

const labelValue = (v: LabelValue) => v.stringValue ?? (v.intValue !== undefined ? Number(v.intValue) : undefined) ?? v.doubleValue ?? v.boolValue ?? '';

export async function metricsQueryRange(q: string, range: TimeRange, stepSec: number, exemplars = 0, signal?: AbortSignal): Promise<MetricSeries[]> {
  const res = await get<{ series?: RawSeries[] }>(
    '/api/metrics/query_range',
    { q, start: sec(range.start), end: sec(range.end), step: `${stepSec}s`, exemplars },
    signal,
  );
  return (res.series ?? []).map((s) => {
    const labels: MetricSeries['labels'] = {};
    for (const l of s.labels ?? []) labels[l.key] = labelValue(l.value);
    return {
      labels,
      points: (s.samples ?? []).map((p) => ({ t: Number(p.timestampMs), v: p.value ?? null })),
      exemplars: (s.exemplars ?? []).flatMap((e) => {
        const id = e.labels?.find((l) => l.key === 'trace:id')?.value.stringValue;
        return id && e.value != null ? [{ t: Number(e.timestampMs), v: e.value, traceId: normalizeTraceId(id) }] : [];
      }),
    };
  });
}

/** Tempo strips leading zeros from trace ids in search results */
export function normalizeTraceId(id: string) {
  const clean = id.trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  return clean.length <= 32 ? clean.padStart(32, '0') : clean;
}

export async function getTrace(traceId: string, signal?: AbortSignal): Promise<unknown> {
  const res = await get<{ trace?: unknown }>(`/api/v2/traces/${normalizeTraceId(traceId)}`, {}, signal);
  return res.trace ?? res;
}
