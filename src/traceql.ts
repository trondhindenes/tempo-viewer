import type { SearchForm, TagFilter } from './types';

const INTRINSIC_ENUMS: Record<string, string[]> = {
  status: ['error', 'ok', 'unset'],
  kind: ['server', 'client', 'producer', 'consumer', 'internal', 'unspecified'],
};
const DURATION_KEYS = new Set(['duration', 'traceDuration']);
const BARE_INTRINSICS = new Set(['status', 'kind', 'name', 'duration', 'statusMessage', 'rootName', 'rootServiceName', 'traceDuration', 'event:name']);

export const DURATION_RE = /^\d+(\.\d+)?(ns|us|µs|ms|s|m|h)$/;

export function isValidDuration(s: string) {
  return s === '' || DURATION_RE.test(s.trim());
}

/** Turn a user-typed key into a TraceQL attribute reference. Unscoped keys match span or resource. */
export function attrRef(key: string) {
  const k = key.trim();
  if (BARE_INTRINSICS.has(k)) return k;
  if (/^(span|resource|event|link|instrumentation)\./.test(k) || k.startsWith('.')) return quoteAttrPath(k);
  return quoteAttrPath(`.${k}`);
}

function quoteAttrPath(k: string) {
  // Attribute names with spaces or odd characters need quoting: span."my attr"
  const m = /^(span|resource|event|link|instrumentation)?\.(.*)$/.exec(k);
  if (!m) return k;
  const [, scope = '', name] = m;
  return /^[\w.\-/]+$/.test(name) ? k : `${scope}.${JSON.stringify(name)}`;
}

function literal(key: string, value: string, op: string) {
  const v = value.trim();
  if (INTRINSIC_ENUMS[key]?.includes(v)) return v;
  if (DURATION_KEYS.has(key) && DURATION_RE.test(v)) return v;
  if (op === '=~' || op === '!~') return JSON.stringify(v);
  if (/^-?\d+(\.\d+)?$/.test(v)) return v;
  if (v === 'true' || v === 'false' || v === 'nil') return v;
  // Allow explicitly quoted strings to force string comparison: "200"
  if (/^".*"$/.test(v)) return v;
  return JSON.stringify(v);
}

export function tagCondition(t: TagFilter) {
  if (!t.key.trim()) return null;
  if (t.value.trim() === '' && t.op !== '=' && t.op !== '!=') return null;
  if (t.value.trim() === '') return t.op === '!=' ? `${attrRef(t.key)} = nil` : `${attrRef(t.key)} != nil`;
  return `${attrRef(t.key)} ${t.op} ${literal(t.key.trim(), t.value, t.op)}`;
}

export function buildTraceQL(f: SearchForm): string {
  if (f.rawQuery !== undefined) return f.rawQuery;
  const conds: string[] = [];
  if (f.service) conds.push(`resource.service.name = ${JSON.stringify(f.service)}`);
  if (f.service && f.rootOnly) conds.push(`rootServiceName = ${JSON.stringify(f.service)}`);
  if (f.operation) conds.push(`name = ${JSON.stringify(f.operation)}`);
  if (f.httpMethod) conds.push(`span.http.request.method = ${JSON.stringify(f.httpMethod)}`);
  if (f.route) conds.push(`span.http.route = ${JSON.stringify(f.route)}`);
  if (f.dbSystem && f.dbOperation) {
    conds.push(`span.db.system.name = ${JSON.stringify(f.dbSystem)}`);
    conds.push(`span.db.operation.name = ${JSON.stringify(f.dbOperation)}`);
  }
  for (const t of f.tags) {
    const c = tagCondition(t);
    if (c) conds.push(c);
  }
  if (f.minDuration.trim() && isValidDuration(f.minDuration)) conds.push(`duration >= ${f.minDuration.trim()}`);
  if (f.maxDuration.trim() && isValidDuration(f.maxDuration)) conds.push(`duration <= ${f.maxDuration.trim()}`);
  const spans = conds.length ? `{ ${conds.join(' && ')} }` : '{ }';
  // Trace-level: some span in the trace failed, not necessarily one matching the filters above.
  // This matches the error markers in the trace list, which count errors across the whole trace.
  if (f.errorsOnly) return conds.length ? `${spans} && { status = error }` : '{ status = error }';
  return spans;
}
