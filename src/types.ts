export type AttrValue = string | number | boolean | null | AttrValue[] | { [k: string]: AttrValue };

export interface Attr {
  key: string;
  value: AttrValue;
}

export interface SpanEvent {
  name: string;
  /** Microseconds relative to trace start */
  timeUs: number;
  attributes: Attr[];
}

export interface SpanLink {
  traceId: string;
  spanId: string;
  attributes: Attr[];
}

export type StatusCode = 'unset' | 'ok' | 'error';

export interface Span {
  spanId: string;
  parentSpanId: string | null;
  traceId: string;
  name: string;
  kind: string;
  service: string;
  /** Microseconds relative to trace start */
  startUs: number;
  durationUs: number;
  endUs: number;
  attributes: Attr[];
  resource: Attr[];
  scope: { name?: string; version?: string };
  events: SpanEvent[];
  links: SpanLink[];
  status: { code: StatusCode; message?: string };
  depth: number;
  children: Span[];
  /** Time not covered by any child span */
  selfUs: number;
  /** Parent id was set but the parent span isn't in the trace */
  orphan: boolean;
  /** Number of descendants (for collapsed-row labels) */
  descendants: number;
}

export interface Trace {
  traceId: string;
  /** Absolute start in unix nanoseconds */
  startNs: bigint;
  durationUs: number;
  /** Depth-first order, children sorted by start */
  spans: Span[];
  roots: Span[];
  byId: Map<string, Span>;
  services: { name: string; count: number; errors: number }[];
  maxDepth: number;
  errorCount: number;
  raw: unknown;
}

/** One trace as returned by Tempo's /api/search */
export interface SearchTrace {
  traceID: string;
  rootServiceName?: string;
  rootTraceName?: string;
  startTimeUnixNano: string;
  durationMs?: number;
  spanSets?: { spans: unknown[]; matched: number }[];
  spanSet?: { spans: unknown[]; matched: number };
  serviceStats?: Record<string, { spanCount: number; errorCount?: number }>;
}

export type TagOp = '=' | '!=' | '=~' | '!~' | '>' | '>=' | '<' | '<=';

export interface TagFilter {
  key: string;
  op: TagOp;
  value: string;
}

export interface SearchForm {
  service: string;
  /** Exact span name */
  operation: string;
  /** span.http.request.method, e.g. GET */
  httpMethod: string;
  /** span.http.route, only offered once a method is picked */
  route: string;
  /** span.db.system.name, e.g. mongodb; set together with dbOperation */
  dbSystem: string;
  /** span.db.operation.name, e.g. find. A pick in the collection list narrows it via `operation` (the exact span name) */
  dbOperation: string;
  tags: TagFilter[];
  /** e.g. "1h", or "custom" */
  lookback: string;
  /** unix ms, only when lookback === "custom" */
  start?: number;
  end?: number;
  minDuration: string;
  maxDuration: string;
  errorsOnly: boolean;
  /** Only traces whose root span belongs to the selected service */
  rootOnly: boolean;
  limit: number;
  /** When set, used verbatim instead of the generated query */
  rawQuery?: string;
}
