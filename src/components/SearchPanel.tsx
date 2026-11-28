import { useEffect, useMemo, useRef, useState } from 'react';
import { getServices, getTagKeys, getTagValues, serviceQuery, type TimeRange } from '../api';
import { LOOKBACKS, lookbackRange } from '../format';
import { buildTraceQL, isValidDuration } from '../traceql';
import type { SearchForm, TagFilter, TagOp } from '../types';
import { Combobox } from './Combobox';

const OPS: TagOp[] = ['=', '!=', '=~', '!~', '>', '>=', '<', '<='];
const LIMITS = [20, 50, 100, 200, 500, 1000];
const ENUM_VALUES: Record<string, string[]> = {
  status: ['error', 'ok', 'unset'],
  kind: ['server', 'client', 'producer', 'consumer', 'internal'],
};
const LAST_SERVICE_KEY = 'tempo-viewer:lastService';
const HTTP_NAME = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)(\s|$)/;
const HTTP_PREFIX = 'HTTP ';

/**
 * HTTP span names embed the route ("GET api/orders/{id}"), which makes the list
 * explode. Collapse them to one entry per method (from span.http.request.method)
 * and keep every non-HTTP span name as is.
 */
async function loadOperations(service: string, range: TimeRange, signal: AbortSignal) {
  const q = serviceQuery(service);
  const [names, methods] = await Promise.all([
    getTagValues('name', range, q, signal),
    getTagValues('span.http.request.method', range, q, signal).catch(() => [] as string[]),
  ]);
  if (!methods.length) return { options: names, methods };
  return { options: [...methods.map((m) => HTTP_PREFIX + m), ...names.filter((n) => !HTTP_NAME.test(n))], methods };
}

function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[], initial: T) {
  const [state, setState] = useState<{ data: T; loading: boolean; error?: string }>({ data: initial, loading: true });
  useEffect(() => {
    const ac = new AbortController();
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fn(ac.signal).then(
      (data) => setState({ data, loading: false }),
      (e: Error) => {
        if (e.name !== 'AbortError') setState({ data: initial, loading: false, error: e.message });
      },
    );
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

const toLocalInput = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};

interface Props {
  form: SearchForm;
  onSubmit: (f: SearchForm) => void;
  searching: boolean;
  /** Prefill the last-used service (only when the URL doesn't already describe a search) */
  prefill: boolean;
}

export function SearchPanel({ form, onSubmit, searching, prefill }: Props) {
  const [f, setF] = useState<SearchForm>(() => {
    if (!prefill || form.service || form.rawQuery !== undefined) return form;
    try {
      const last = localStorage.getItem(LAST_SERVICE_KEY);
      if (last) return { ...form, service: last };
    } catch {
      /* storage unavailable */
    }
    return form;
  });
  const initialForm = useRef(form);
  useEffect(() => {
    if (form !== initialForm.current) setF(form);
  }, [form]);

  const set = <K extends keyof SearchForm>(k: K, v: SearchForm[K]) => setF((p) => ({ ...p, [k]: v }));

  // Round the range used for suggestions to the minute so it doesn't refetch constantly
  const range: TimeRange = useMemo(() => {
    const r = lookbackRange(f.lookback, f.start, f.end);
    return { start: Math.floor(r.start / 60000) * 60000, end: Math.ceil(r.end / 60000) * 60000 };
  }, [f.lookback, f.start, f.end]);

  const services = useAsync((s) => getServices(range, s), [range.start, range.end], [] as string[]);
  const operations = useAsync((s) => loadOperations(f.service, range, s), [f.service, range.start, range.end], { options: [] as string[], methods: [] as string[] });
  const routes = useAsync(
    (s) =>
      f.httpMethod
        ? getTagValues('span.http.route', range, `{${f.service ? `resource.service.name=${JSON.stringify(f.service)} && ` : ''}span.http.request.method=${JSON.stringify(f.httpMethod)}}`, s)
        : Promise.resolve([] as string[]),
    [f.service, f.httpMethod, range.start, range.end],
    [] as string[],
  );
  const tagKeys = useAsync((s) => getTagKeys(f.service, range, s), [f.service, range.start], [] as string[]);

  const raw = f.rawQuery !== undefined;
  const query = buildTraceQL(f);
  const durOk = isValidDuration(f.minDuration) && isValidDuration(f.maxDuration);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!durOk) return;
    try {
      if (f.service) localStorage.setItem(LAST_SERVICE_KEY, f.service);
    } catch {
      /* ignore */
    }
    onSubmit({ ...f, tags: f.tags.filter((t) => t.key.trim()) });
  };

  const updateTag = (i: number, patch: Partial<TagFilter>) => set('tags', f.tags.map((t, j) => (j === i ? { ...t, ...patch } : t)));

  return (
    <form className="search-panel" onSubmit={submit}>
      <h2>Search</h2>
      {services.error && <div className="banner error small">Couldn't load services: {services.error}</div>}

      <fieldset disabled={raw} className={raw ? 'dimmed' : ''}>
        <label className="field">
          <span>Service</span>
          <Combobox
            value={f.service}
            onChange={(v) => setF((p) => ({ ...p, service: v, operation: '', httpMethod: '', route: '' }))}
            options={services.data}
            loading={services.loading}
            placeholder={services.loading ? 'Loading…' : `Any service (${services.data.length})`}
            emptyLabel="Any service"
            ariaLabel="Service"
          />
        </label>

        <label className="field">
          <span>Operation</span>
          <Combobox
            value={f.httpMethod ? HTTP_PREFIX + f.httpMethod : f.operation}
            onChange={(v) => {
              const m = v.startsWith(HTTP_PREFIX) ? v.slice(HTTP_PREFIX.length) : '';
              if (m && operations.data.methods.includes(m)) setF((p) => ({ ...p, httpMethod: m, operation: '', route: '' }));
              else setF((p) => ({ ...p, operation: v, httpMethod: '', route: '' }));
            }}
            options={operations.data.options}
            loading={operations.loading}
            placeholder={operations.loading ? 'Loading…' : `All operations (${operations.data.options.length})`}
            emptyLabel="All operations"
            allowCustom
            ariaLabel="Operation"
          />
        </label>

        {f.httpMethod && (
          <label className="field">
            <span>Route</span>
            <Combobox
              value={f.route}
              onChange={(v) => set('route', v)}
              options={routes.data}
              loading={routes.loading}
              placeholder={routes.loading ? 'Loading…' : `All ${f.httpMethod} routes (${routes.data.length})`}
              emptyLabel={`All ${f.httpMethod} routes`}
              allowCustom
              ariaLabel="Route"
            />
          </label>
        )}

        <div className="field">
          <span>Tags</span>
          {f.tags.map((t, i) => (
            <TagRow
              key={i}
              tag={t}
              keys={tagKeys.data}
              keysLoading={tagKeys.loading}
              service={f.service}
              range={range}
              onChange={(p) => updateTag(i, p)}
              onRemove={() => set('tags', f.tags.filter((_, j) => j !== i))}
            />
          ))}
          <button type="button" className="link-btn" onClick={() => set('tags', [...f.tags, { key: '', op: '=', value: '' }])}>
            + Add tag filter
          </button>
        </div>

        <div className="field-row">
          <label className="field">
            <span>Min duration</span>
            <input className={isValidDuration(f.minDuration) ? '' : 'invalid'} value={f.minDuration} placeholder="e.g. 100ms" onChange={(e) => set('minDuration', e.target.value)} />
          </label>
          <label className="field">
            <span>Max duration</span>
            <input className={isValidDuration(f.maxDuration) ? '' : 'invalid'} value={f.maxDuration} placeholder="e.g. 2s" onChange={(e) => set('maxDuration', e.target.value)} />
          </label>
        </div>
        {!durOk && <div className="hint error-text">Use a number with a unit: ns, us, ms, s, m, h</div>}

        <label className="check">
          <input type="checkbox" checked={f.errorsOnly} onChange={(e) => set('errorsOnly', e.target.checked)} />
          Only traces with errors
        </label>
        <label className="check" title="Skip traces where this service was only called by another service">
          <input type="checkbox" checked={f.rootOnly} disabled={!f.service} onChange={(e) => set('rootOnly', e.target.checked)} />
          Only traces started by this service
        </label>
      </fieldset>

      <label className="field">
        <span>Lookback</span>
        <select
          value={f.lookback}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'custom') {
              const r = lookbackRange(f.lookback, f.start, f.end);
              setF((p) => ({ ...p, lookback: v, start: r.start, end: r.end }));
            } else set('lookback', v);
          }}
        >
          {LOOKBACKS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
          <option value="custom">Custom range…</option>
        </select>
      </label>
      {f.lookback === 'custom' && (
        <div className="field-row">
          <label className="field">
            <span>From</span>
            <input type="datetime-local" value={f.start ? toLocalInput(f.start) : ''} onChange={(e) => set('start', new Date(e.target.value).getTime())} />
          </label>
          <label className="field">
            <span>To</span>
            <input type="datetime-local" value={f.end ? toLocalInput(f.end) : ''} onChange={(e) => set('end', new Date(e.target.value).getTime())} />
          </label>
        </div>
      )}

      <label className="field">
        <span>Limit results</span>
        <select value={f.limit} onChange={(e) => set('limit', Number(e.target.value))}>
          {LIMITS.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </label>

      <div className="field">
        <span className="traceql-head">
          TraceQL
          {raw ? (
            <button type="button" className="link-btn" onClick={() => set('rawQuery', undefined)}>
              Back to builder
            </button>
          ) : (
            <button type="button" className="link-btn" onClick={() => set('rawQuery', query)}>
              Edit
            </button>
          )}
        </span>
        {raw ? (
          <textarea
            className="traceql-edit"
            value={f.rawQuery}
            rows={4}
            spellCheck={false}
            autoFocus
            onChange={(e) => set('rawQuery', e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
            }}
          />
        ) : (
          <code className="traceql-preview">{query}</code>
        )}
      </div>

      <button type="submit" className="primary" disabled={searching || !durOk}>
        {searching ? 'Searching…' : 'Find Traces'}
      </button>
    </form>
  );
}

function TagRow({
  tag,
  keys,
  keysLoading,
  service,
  range,
  onChange,
  onRemove,
}: {
  tag: TagFilter;
  keys: string[];
  keysLoading: boolean;
  service: string;
  range: TimeRange;
  onChange: (p: Partial<TagFilter>) => void;
  onRemove: () => void;
}) {
  const [values, setValues] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const loadedFor = useRef('');

  const loadValues = () => {
    const key = tag.key.trim();
    if (!key || loadedFor.current === `${key}|${service}`) return;
    loadedFor.current = `${key}|${service}`;
    if (ENUM_VALUES[key]) return setValues(ENUM_VALUES[key]);
    if (key === 'duration' || key === 'traceDuration') return setValues([]);
    setLoading(true);
    // The v2 values endpoint wants scoped names; unscoped keys are tried as span attributes
    const scoped = /^(span|resource|event|link|instrumentation)\./.test(key) || key === 'name' || key === 'statusMessage' ? key : `span.${key.replace(/^\./, '')}`;
    getTagValues(scoped, range, serviceQuery(service))
      .then(setValues, () => setValues([]))
      .finally(() => setLoading(false));
  };

  return (
    <div className="tag-row">
      <Combobox value={tag.key} onChange={(v) => onChange({ key: v, value: '' })} options={keys} loading={keysLoading} allowCustom placeholder="attribute" className="tag-key" ariaLabel="Tag key" />
      <select value={tag.op} onChange={(e) => onChange({ op: e.target.value as TagOp })} aria-label="Operator">
        {OPS.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
      <Combobox value={tag.value} onChange={(v) => onChange({ value: v })} options={values} loading={loading} onOpen={loadValues} allowCustom placeholder="value" className="tag-val" ariaLabel="Tag value" />
      <button type="button" className="icon-btn" onClick={onRemove} aria-label="Remove tag filter" title="Remove">
        ×
      </button>
    </div>
  );
}
