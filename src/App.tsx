import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuildInfo, getMe, getServices, normalizeTraceId, searchTraces, type Me } from './api';
import { Results, toResult, type ResultTrace } from './components/Results';
import { SearchPanel } from './components/SearchPanel';
import { ServiceOverview, type Drill } from './components/ServiceOverview';
import { TraceView } from './components/TraceView';
import { lookbackRange, seedServiceColors } from './format';
import { formToParams, isRunnable, navigate, paramsToForm, useRoute } from './route';
import { buildTraceQL } from './traceql';
import type { SearchForm } from './types';

interface SearchState {
  key: string;
  loading: boolean;
  error?: string;
  traces: ResultTrace[];
  query: string;
  elapsedMs: number;
  limit: number;
  range: { start: number; end: number };
}

export function App() {
  const route = useRoute();
  const [tempo, setTempo] = useState<{ ok: boolean; version?: string; error?: string; label?: string }>();
  const [search, setSearch] = useState<SearchState | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [colorsReady, setColorsReady] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    const now = Date.now();
    getServices({ start: now - 7 * 86400e3, end: now })
      .then(seedServiceColors, () => {})
      .finally(() => setColorsReady(true));
    getMe().then(setMe, () => {});
    getBuildInfo().then(
      (b) => setTempo({ ok: true, version: b.version }),
      (e: Error & { status?: number }) =>
        setTempo({ ok: false, error: e.message, label: e.status === 401 ? 'Not signed in' : e.status === 403 ? 'No access' : 'Tempo unreachable' }),
    );
  }, []);

  // "view" picks the tab; it isn't part of the search itself
  const view = route.page === 'search' && route.params.get('view') === 'overview' ? 'overview' : 'traces';
  const searchKey = useMemo(() => {
    if (route.page !== 'search') return '';
    const p = new URLSearchParams(route.params);
    p.delete('view');
    return p.toString();
  }, [route]);
  const form = useMemo(() => paramsToForm(new URLSearchParams(searchKey)), [searchKey]);

  const run = (f: SearchForm, key: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const range = lookbackRange(f.lookback, f.start, f.end);
    const query = buildTraceQL(f);
    const t0 = performance.now();
    setSearch((prev) => ({ key, loading: true, traces: prev?.traces ?? [], query, elapsedMs: 0, limit: f.limit, range }));
    searchTraces(query, range, f.limit, ac.signal).then(
      (res) =>
        setSearch({ key, loading: false, traces: res.traces.map(toResult), query, elapsedMs: Math.round(performance.now() - t0), limit: f.limit, range }),
      (e: Error) => {
        if (e.name === 'AbortError') return;
        setSearch({ key, loading: false, error: e.message, traces: [], query, elapsedMs: 0, limit: f.limit, range });
      },
    );
  };

  // Run searches that arrive via URL (page load, back/forward, shared links)
  useEffect(() => {
    if (route.page !== 'search') return;
    if (isRunnable(route.params) && search?.key !== searchKey) run(form, searchKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.page, searchKey]);

  const onSubmit = (f: SearchForm) => {
    const p = formToParams(f);
    if (!f.service && f.rawQuery === undefined) p.set('run', '1');
    const key = p.toString();
    run(f, key);
    if (key !== searchKey) navigate(`/search?${key}`);
  };

  const backHref = search ? `#/search?${search.key}${view === 'overview' ? '&view=overview' : ''}` : '#/search';

  const setView = (v: 'traces' | 'overview') => navigate(`/search?${searchKey}${v === 'overview' ? `${searchKey ? '&' : ''}view=overview` : ''}`);

  const drill = (d: Drill) => {
    onSubmit({
      ...form,
      rawQuery: undefined,
      operation: d.operation ?? '',
      httpMethod: '',
      route: '',
      dbSystem: '',
      dbOperation: '',
      // The overview counts errors on the service's own spans, so filter at span level
      // (the "only traces with errors" checkbox is trace-level)
      errorsOnly: false,
      // The overview counts every span of the service, not only those in traces it started
      rootOnly: false,
      minDuration: d.minDuration ?? '',
      maxDuration: '',
      tags: [
        ...form.tags.filter((t) => t.key !== 'kind' && t.key !== 'status'),
        { key: 'kind', op: '=', value: d.kind },
        ...(d.errorsOnly ? [{ key: 'status', op: '=' as const, value: 'error' }] : []),
      ],
      ...(d.window ? { lookback: 'custom', start: d.window[0], end: d.window[1] } : {}),
    });
  };

  const showTabs = !!form.service && form.rawQuery === undefined;
  const overviewRange = search && search.key === searchKey ? search.range : null;

  if (!colorsReady) return null;

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href={backHref}>
          <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden>
            <rect x="1" y="3" width="9" height="2.5" rx="1" fill="#4f7cff" />
            <rect x="4" y="7" width="10" height="2.5" rx="1" fill="#00a99d" />
            <rect x="6" y="11" width="5" height="2.5" rx="1" fill="#f2994a" />
          </svg>
          Tempo Viewer
        </a>
        <TraceIdLookup />
        <span className={`tempo-status ${tempo ? (tempo.ok ? 'ok' : 'down') : ''}`} title={tempo?.error ?? 'Tempo connection'}>
          <span className="dot" />
          {tempo ? (tempo.ok ? `Tempo ${tempo.version}` : tempo.label) : 'Connecting…'}
        </span>
        {me?.email && (
          <span className="user-menu">
            <span title={me.user && me.user !== me.email ? me.user : undefined}>{me.email}</span>
            {/* oauth2-proxy's endpoint: clears its session cookie */}
            <a href="/oauth2/sign_out">Sign out</a>
          </span>
        )}
      </header>

      {route.page === 'trace' ? (
        <TraceView key={route.id} id={route.id} initialSpan={route.params.get('span') ?? undefined} backHref={backHref} />
      ) : (
        <div className="search-page">
          <aside>
            <SearchPanel form={form} onSubmit={onSubmit} searching={!!search?.loading} prefill={!isRunnable(route.params)} />
          </aside>
          <main>
            {showTabs && (
              <nav className="tabs main-tabs">
                <button className={view === 'traces' ? 'active' : ''} onClick={() => setView('traces')}>
                  Traces{search && !search.loading && search.key === searchKey ? ` (${search.traces.length})` : ''}
                </button>
                <button className={view === 'overview' ? 'active' : ''} onClick={() => setView('overview')}>
                  {form.service} overview
                </button>
              </nav>
            )}
            {showTabs && view === 'overview' ? (
              overviewRange ? <ServiceOverview service={form.service} range={overviewRange} onDrill={drill} /> : <div className="empty">Loading…</div>
            ) : (
              <>
            {search?.error && (
              <div className="banner error">
                <strong>Search failed:</strong> {search.error}
              </div>
            )}
            {search && !search.error && (search.traces.length > 0 || !search.loading) && (
              <div className={search.loading ? 'stale' : ''}>
                {search.traces.length === 0 ? (
                  <div className="empty">
                    No traces found.
                    <code className="results-query">{search.query}</code>
                    <span className="muted small">Try widening the lookback or removing filters.</span>
                  </div>
                ) : (
                  <Results traces={search.traces} query={search.query} elapsedMs={search.elapsedMs} limit={search.limit} range={search.range} />
                )}
              </div>
            )}
            {search?.loading && search.traces.length === 0 && <div className="empty">Searching…</div>}
            {!search && (
              <div className="empty intro">
                <h2>Find traces</h2>
                <p>Pick a service, optionally narrow it down by operation, tags and duration, and hit <strong>Find Traces</strong>.</p>
                <p className="muted">Or paste a trace ID in the box at the top.</p>
              </div>
            )}
              </>
            )}
          </main>
        </div>
      )}
    </div>
  );
}

function TraceIdLookup() {
  const [v, setV] = useState('');
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="trace-lookup"
      onSubmit={(e) => {
        e.preventDefault();
        const raw = v.trim();
        if (!raw) return;
        const id = normalizeTraceId(raw);
        // Only hex (plus separators like dashes) is a valid trace ID
        if (/^[0-9a-fA-F-\s]+$/.test(raw) && /^[0-9a-f]{16,32}$/.test(id)) {
          navigate(`/trace/${id}`);
          setV('');
        } else setInvalid(true);
      }}
    >
      <input
        className={invalid ? 'invalid' : ''}
        value={v}
        onChange={(e) => {
          setV(e.target.value);
          setInvalid(false);
        }}
        placeholder="Lookup by trace ID…"
        title={invalid ? 'A trace ID is 16 or 32 hex characters' : undefined}
        spellCheck={false}
      />
    </form>
  );
}
