import type { Attr, AttrValue, Span, StatusCode, Trace } from './types';

/* ---------- OTLP JSON → Trace ---------- */

interface OtlpAnyValue {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  bytesValue?: string;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: { key: string; value: OtlpAnyValue }[] };
}
interface OtlpKV {
  key: string;
  value: OtlpAnyValue;
}
interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: string | number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: OtlpKV[];
  events?: { timeUnixNano: string; name: string; attributes?: OtlpKV[] }[];
  links?: { traceId: string; spanId: string; attributes?: OtlpKV[] }[];
  status?: { code?: string | number; message?: string };
}
interface OtlpTrace {
  resourceSpans?: {
    resource?: { attributes?: OtlpKV[] };
    scopeSpans?: { scope?: { name?: string; version?: string }; spans?: OtlpSpan[] }[];
    instrumentationLibrarySpans?: { instrumentationLibrary?: { name?: string; version?: string }; spans?: OtlpSpan[] }[];
  }[];
  batches?: OtlpTrace['resourceSpans'];
}

export function idToHex(id: string | undefined): string {
  if (!id) return '';
  if (/^[0-9a-f]+$/i.test(id) && (id.length === 16 || id.length === 32)) return id.toLowerCase();
  try {
    const bin = atob(id);
    let hex = '';
    for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
    return hex;
  } catch {
    return id;
  }
}

function anyValue(v: OtlpAnyValue | undefined): AttrValue {
  if (!v) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.bytesValue !== undefined) return v.bytesValue;
  if (v.arrayValue) return (v.arrayValue.values ?? []).map(anyValue);
  if (v.kvlistValue) {
    const o: Record<string, AttrValue> = {};
    for (const kv of v.kvlistValue.values ?? []) o[kv.key] = anyValue(kv.value);
    return o;
  }
  return null;
}

const attrs = (kvs: OtlpKV[] | undefined): Attr[] => (kvs ?? []).map((kv) => ({ key: kv.key, value: anyValue(kv.value) }));

const KINDS = ['unspecified', 'internal', 'server', 'client', 'producer', 'consumer'];
function kindName(k: string | number | undefined) {
  if (k === undefined) return 'unspecified';
  if (typeof k === 'number') return KINDS[k] ?? 'unspecified';
  return k.replace(/^SPAN_KIND_/, '').toLowerCase();
}

function statusCode(c: string | number | undefined): StatusCode {
  if (c === 2 || c === 'STATUS_CODE_ERROR') return 'error';
  if (c === 1 || c === 'STATUS_CODE_OK') return 'ok';
  return 'unset';
}

export function parseTrace(raw: unknown, requestedId: string): Trace {
  const t = raw as OtlpTrace;
  const batches = t.resourceSpans ?? t.batches ?? [];

  type Pending = { s: OtlpSpan; resource: Attr[]; service: string; scope: { name?: string; version?: string } };
  const pending: Pending[] = [];
  let minStart: bigint | null = null;
  let maxEnd: bigint | null = null;

  for (const rs of batches) {
    const resource = attrs(rs.resource?.attributes);
    const service = String(resource.find((a) => a.key === 'service.name')?.value ?? 'unknown');
    const scopes = rs.scopeSpans ?? rs.instrumentationLibrarySpans?.map((x) => ({ scope: x.instrumentationLibrary, spans: x.spans })) ?? [];
    for (const ss of scopes) {
      for (const s of ss.spans ?? []) {
        pending.push({ s, resource, service, scope: ss.scope ?? {} });
        const st = BigInt(s.startTimeUnixNano);
        const en = BigInt(s.endTimeUnixNano);
        if (minStart === null || st < minStart) minStart = st;
        if (maxEnd === null || en > maxEnd) maxEnd = en;
      }
    }
  }

  const startNs = minStart ?? 0n;
  const rel = (ns: string) => Number(BigInt(ns) - startNs) / 1000;

  const byId = new Map<string, Span>();
  for (const { s, resource, service, scope } of pending) {
    const startUs = rel(s.startTimeUnixNano);
    const endUs = Math.max(startUs, rel(s.endTimeUnixNano));
    const span: Span = {
      spanId: idToHex(s.spanId),
      parentSpanId: s.parentSpanId ? idToHex(s.parentSpanId) : null,
      traceId: idToHex(s.traceId),
      name: s.name,
      kind: kindName(s.kind),
      service,
      startUs,
      endUs,
      durationUs: endUs - startUs,
      attributes: attrs(s.attributes),
      resource,
      scope,
      events: (s.events ?? []).map((e) => ({ name: e.name, timeUs: rel(e.timeUnixNano), attributes: attrs(e.attributes) })),
      links: (s.links ?? []).map((l) => ({ traceId: idToHex(l.traceId), spanId: idToHex(l.spanId), attributes: attrs(l.attributes) })),
      status: { code: statusCode(s.status?.code), message: s.status?.message || undefined },
      depth: 0,
      children: [],
      selfUs: 0,
      orphan: false,
      descendants: 0,
    };
    byId.set(span.spanId, span);
  }

  const roots: Span[] = [];
  for (const span of byId.values()) {
    const parent = span.parentSpanId ? byId.get(span.parentSpanId) : undefined;
    if (parent && parent !== span) parent.children.push(span);
    else {
      span.orphan = !!span.parentSpanId;
      roots.push(span);
    }
  }
  const byStart = (a: Span, b: Span) => a.startUs - b.startUs || a.name.localeCompare(b.name);
  roots.sort(byStart);

  // Iterative DFS so deep traces don't blow the stack
  const ordered: Span[] = [];
  const stack: { span: Span; depth: number }[] = roots.map((span) => ({ span, depth: 0 })).reverse();
  let maxDepth = 0;
  while (stack.length) {
    const { span, depth } = stack.pop()!;
    span.depth = depth;
    maxDepth = Math.max(maxDepth, depth);
    ordered.push(span);
    span.children.sort(byStart);
    for (let i = span.children.length - 1; i >= 0; i--) stack.push({ span: span.children[i], depth: depth + 1 });
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const s = ordered[i];
    s.descendants = s.children.reduce((n, c) => n + 1 + c.descendants, 0);
    s.selfUs = selfTime(s);
  }

  const svc = new Map<string, { name: string; count: number; errors: number }>();
  let errorCount = 0;
  for (const s of ordered) {
    const e = svc.get(s.service) ?? { name: s.service, count: 0, errors: 0 };
    e.count++;
    if (s.status.code === 'error') {
      e.errors++;
      errorCount++;
    }
    svc.set(s.service, e);
  }

  return {
    traceId: ordered[0]?.traceId || requestedId,
    startNs,
    durationUs: minStart !== null && maxEnd !== null ? Number(maxEnd - minStart) / 1000 : 0,
    spans: ordered,
    roots,
    byId,
    services: [...svc.values()].sort((a, b) => b.count - a.count),
    maxDepth,
    errorCount,
    raw,
  };
}

/** Span duration minus the union of its children's intervals (clipped to the span) */
function selfTime(s: Span) {
  if (!s.children.length) return s.durationUs;
  const iv = s.children
    .map((c) => [Math.max(c.startUs, s.startUs), Math.min(c.endUs, s.endUs)] as const)
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let curS = -1;
  let curE = -1;
  for (const [a, b] of iv) {
    if (a > curE) {
      if (curE > curS) covered += curE - curS;
      curS = a;
      curE = b;
    } else curE = Math.max(curE, b);
  }
  if (curE > curS) covered += curE - curS;
  return Math.max(0, s.durationUs - covered);
}

/* ---------- Critical path ---------- */

export type Segments = Map<string, [number, number][]>;

/**
 * Walks backwards from the end of each span, following the child that finished
 * last before the current point in time. What remains is the span's own work.
 * Async children (e.g. a message consumer outliving its producer) are followed
 * past their parent's end, so messaging traces still get a path.
 */
export function criticalPath(trace: Trace): Segments {
  const segs: Segments = new Map();
  const add = (s: Span, a: number, b: number) => {
    const lo = Math.max(a, s.startUs);
    const hi = Math.min(b, s.endUs);
    if (hi <= lo) return;
    const list = segs.get(s.spanId) ?? [];
    list.push([lo, hi]);
    segs.set(s.spanId, list);
  };
  // Latest end time in each subtree (spans are in DFS order, so walk backwards)
  const effEnd = new Map<string, number>();
  for (let i = trace.spans.length - 1; i >= 0; i--) {
    const s = trace.spans[i];
    effEnd.set(s.spanId, Math.max(s.endUs, ...s.children.map((c) => effEnd.get(c.spanId)!)));
  }
  const work = trace.roots.map((r) => ({ span: r, upTo: effEnd.get(r.spanId)! }));
  while (work.length) {
    const { span, upTo } = work.pop()!;
    let t = Math.min(effEnd.get(span.spanId)!, upTo);
    const kids = [...span.children].sort((a, b) => effEnd.get(b.spanId)! - effEnd.get(a.spanId)!);
    for (const k of kids) {
      if (t <= span.startUs) break;
      if (k.startUs >= t) continue;
      const kEnd = Math.min(effEnd.get(k.spanId)!, t);
      add(span, kEnd, t);
      work.push({ span: k, upTo: kEnd });
      t = Math.max(k.startUs, span.startUs);
    }
    add(span, span.startUs, t);
  }
  return segs;
}

/* ---------- helpers ---------- */

export function attrString(v: AttrValue): string {
  if (v === null) return 'null';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function spanMatches(s: Span, needle: string): boolean {
  if (!needle) return false;
  // "quoted" = exact span name or service name
  const exact = /^"(.*)"$/.exec(needle.trim());
  if (exact) return s.name === exact[1] || s.service === exact[1];
  const n = needle.toLowerCase();
  if (s.name.toLowerCase().includes(n) || s.service.toLowerCase().includes(n) || s.spanId.startsWith(n)) return true;
  for (const a of s.attributes) {
    if (a.key.toLowerCase().includes(n) || attrString(a.value).toLowerCase().includes(n)) return true;
  }
  for (const e of s.events) if (e.name.toLowerCase().includes(n)) return true;
  return false;
}

export function getAttr(s: Span, key: string): AttrValue | undefined {
  return s.attributes.find((a) => a.key === key)?.value;
}

export interface SpanTarget {
  text: string;
  /** "→" for where a call or message went, "←" for where a consumed message came from */
  arrow: '→' | '←';
  /** Attribute(s) it was read from, for the tooltip */
  source: string;
}

const attrStr = (s: Span, ...keys: string[]) => {
  for (const k of keys) {
    const v = getAttr(s, k);
    if (v != null && v !== '') return String(v);
  }
  return undefined;
};

/**
 * What a span talked to, shown after names like "GET" or "rabbitmq.publish" that don't say:
 * - HTTP client: server.address (plus the port unless 80/443)
 * - message publish: the exchange (RabbitMQ) or destination
 * - message consume: the queue (RabbitMQ) or destination
 * Undefined for other spans, or when the name already contains it.
 */
export function spanTarget(s: Span): SpanTarget | undefined {
  let t: SpanTarget | undefined;
  if (s.kind === 'client' && attrStr(s, 'http.request.method', 'http.method')) {
    const host = attrStr(s, 'server.address', 'net.peer.name');
    const port = attrStr(s, 'server.port', 'net.peer.port');
    if (host) t = { text: port && port !== '80' && port !== '443' ? `${host}:${port}` : host, arrow: '→', source: 'server.address' };
  } else if (attrStr(s, 'messaging.system')) {
    const op = attrStr(s, 'messaging.operation.type', 'messaging.operation.name', 'messaging.operation');
    const consuming = s.kind === 'consumer' || op === 'receive' || op === 'process' || op === 'consume' || op === 'deliver';
    const publishing = s.kind === 'producer' || op === 'publish' || op === 'send' || op === 'create';
    if (consuming) {
      const q = attrStr(s, 'messaging.rabbitmq.queue');
      const d = q ?? attrStr(s, 'messaging.destination.name');
      if (d) t = { text: d, arrow: '←', source: q ? 'messaging.rabbitmq.queue' : 'messaging.destination.name' };
    } else if (publishing) {
      const x = attrStr(s, 'messaging.rabbitmq.exchange');
      const d = x ?? attrStr(s, 'messaging.destination.name');
      if (d) t = { text: d, arrow: '→', source: x ? 'messaging.rabbitmq.exchange' : 'messaging.destination.name' };
    }
  }
  return t && !s.name.includes(t.text) ? t : undefined;
}
