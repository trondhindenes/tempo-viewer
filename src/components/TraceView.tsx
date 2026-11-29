import { SpanIcon } from './SpanIcon';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getTrace, normalizeTraceId } from '../api';
import { fmtDateTime, fmtDuration, niceTicks, serviceColor } from '../format';
import { criticalPath, spanTarget, parseTrace, spanMatches } from '../model';
import type { Span, Trace } from '../types';
import { Minimap } from './Minimap';
import { useWidth } from './Scatter';
import { CopyBtn, SpanDetail } from './SpanDetail';
import { Stats } from './Stats';

const cache = new Map<string, Trace>();
const NAME_W_KEY = 'tempo-viewer:nameColWidth';
/** Must match --row-h in styles.css */
const ROW_H = 26;
/** Guess for an open detail panel until it has been measured */
const DETAIL_H_GUESS = 320;
/** Extra pixels rendered above and below the viewport */
const OVERSCAN = 600;
/** Sticky app top bar height */
const TOPBAR_H = 48;
const WF_HEADER_H = 30;

/** First index i with arr[i] > x (arr ascending) */
function upperBound(arr: Float64Array, x: number) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

type Tab = 'timeline' | 'stats' | 'json';

export function TraceView({ id, initialSpan, backHref }: { id: string; initialSpan?: string; backHref: string }) {
  const traceId = normalizeTraceId(id);
  const [state, setState] = useState<{ trace?: Trace; error?: string; loading: boolean }>(() => {
    const t = cache.get(traceId);
    return t ? { trace: t, loading: false } : { loading: true };
  });
  const [tab, setTabState] = useState<Tab>('timeline');
  /** Each tab keeps its own scroll position */
  const tabScroll = useRef<Partial<Record<Tab, number>>>({});
  const restoreScroll = useRef<number | null>(null);
  const setTab = (t: Tab) => {
    if (t === tab) return;
    tabScroll.current[tab] = window.scrollY;
    restoreScroll.current = tabScroll.current[t] ?? 0;
    setTabState(t);
  };
  useLayoutEffect(() => {
    if (restoreScroll.current === null) return;
    window.scrollTo({ top: restoreScroll.current });
    restoreScroll.current = null;
  }, [tab]);
  const [timelineKey, setTimelineKey] = useState(0);
  const [findTerm, setFindTerm] = useState('');

  useEffect(() => {
    if (cache.has(traceId)) {
      setState({ trace: cache.get(traceId), loading: false });
      return;
    }
    const ac = new AbortController();
    setState({ loading: true });
    getTrace(traceId, ac.signal).then(
      (raw) => {
        const t = parseTrace(raw, traceId);
        // Tempo answers 200 with an empty trace for unknown IDs
        if (!t.spans.length) return setState({ loading: false, error: `Trace ${traceId} was not found. It may be older than Tempo's retention, or not ingested yet.` });
        cache.set(traceId, t);
        setState({ trace: t, loading: false });
      },
      (e: Error & { status?: number }) => {
        if (e.name === 'AbortError') return;
        setState({ loading: false, error: e.status === 404 ? `Trace ${traceId} was not found.` : e.message });
      },
    );
    return () => ac.abort();
  }, [traceId]);

  const { trace } = state;
  const root = trace?.roots[0];

  useEffect(() => {
    if (root) document.title = `${root.service}: ${root.name} · Tempo Viewer`;
    return () => {
      document.title = 'Tempo Viewer';
    };
  }, [root]);

  return (
    <div className="trace-view">
      <div className="trace-header">
        <a className="back" href={backHref}>
          ← Search
        </a>
        {trace && root ? (
          <>
            <h1>
              <span className="svc-dot lg" style={{ background: serviceColor(root.service) }} />
              {root.service}: <span className="op">{root.name}</span>
              {root.orphan && <span className="pill warn" title="The root span's parent is missing from this trace">partial</span>}
            </h1>
            <div className="trace-meta">
              <span className="mono">
                {trace.traceId} <CopyBtn text={trace.traceId} />
              </span>
              <span>
                <span className="meta-label">Started</span> {fmtDateTime(Number(trace.startNs / 1000000n))}
              </span>
              <span>
                <span className="meta-label">Duration</span> {fmtDuration(trace.durationUs)}
              </span>
              <span>
                <span className="meta-label">Services</span> {trace.services.length}
              </span>
              <span>
                <span className="meta-label">Depth</span> {trace.maxDepth + 1}
              </span>
              <span>
                <span className="meta-label">Spans</span> {trace.spans.length}
              </span>
              {trace.errorCount > 0 && (
                <span className="err-text">
                  <span className="meta-label">Errors</span> {trace.errorCount}
                </span>
              )}
              {trace.roots.length > 1 && (
                <span className="warn-text" title="Spans whose parent isn't in the trace are shown as extra roots">
                  {trace.roots.length} roots
                </span>
              )}
            </div>
          </>
        ) : (
          <h1 className="mono">{traceId}</h1>
        )}
        <nav className="tabs" hidden={!trace}>
          {(['timeline', 'stats', 'json'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t === 'timeline' ? 'Timeline' : t === 'stats' ? 'Statistics' : 'JSON'}
            </button>
          ))}
        </nav>
      </div>

      {state.loading && <div className="empty">Loading trace…</div>}
      {state.error && <div className="banner error">{state.error}</div>}
      {/* Kept mounted while hidden so its state (open spans, zoom, focus) survives tab switches */}
      {trace && (
        <div hidden={tab !== 'timeline'}>
          <Timeline key={timelineKey} trace={trace} initialSpan={initialSpan} initialSearch={findTerm} active={tab === 'timeline'} />
        </div>
      )}
      {trace && tab === 'stats' && (
        <Stats
          trace={trace}
          onFind={(name) => {
            // Remount the timeline so it picks up the search term
            setFindTerm(`"${name}"`);
            setTimelineKey((k) => k + 1);
            tabScroll.current.timeline = 0;
            setTab('timeline');
          }}
        />
      )}
      {trace && tab === 'json' && <JsonView trace={trace} />}
    </div>
  );
}

function JsonView({ trace }: { trace: Trace }) {
  const text = useMemo(() => JSON.stringify(trace.raw, null, 2), [trace]);
  const LIMIT = 2_000_000;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `trace-${trace.traceId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="json-view">
      <div className="toolbar">
        <button onClick={download}>Download JSON</button>
        <CopyBtn text={text} label="Copy" />
        <span className="muted small">OTLP JSON as returned by Tempo · {(text.length / 1024).toFixed(0)} KB</span>
      </div>
      <pre>{text.length > LIMIT ? `${text.slice(0, LIMIT)}\n… truncated, download for the full document` : text}</pre>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Timeline({ trace, initialSpan, initialSearch = '', active }: { trace: Trace; initialSpan?: string; initialSearch?: string; active: boolean }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState<Set<string>>(() => new Set(initialSpan && trace.byId.has(initialSpan) ? [initialSpan] : []));
  const [focused, setFocused] = useState<string | null>(initialSpan && trace.byId.has(initialSpan) ? initialSpan : null);
  const [view, setView] = useState<[number, number]>([0, 1]);
  const [search, setSearch] = useState(initialSearch);
  const [matchIdx, setMatchIdx] = useState(0);
  const [showCritical, setShowCritical] = useState(false);
  const [nameW, setNameW] = useState(() => {
    try {
      return Number(localStorage.getItem(NAME_W_KEY)) || 380;
    } catch {
      return 380;
    }
  });
  const [wfRef, wfWidth] = useWidth<HTMLDivElement>();
  // Never let the name column squeeze the timeline below ~55% on narrow screens
  const nameColW = wfWidth ? Math.min(nameW, Math.max(160, Math.round(wfWidth * 0.45))) : nameW;
  const searchRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [toolbarH, setToolbarH] = useState(46);
  /** Measured heights of open detail panels */
  const detailH = useRef(new Map<string, number>());
  const [measureTick, setMeasureTick] = useState(0);
  /** Visible part of the waterfall body, in px from its top */
  const [vp, setVp] = useState<[number, number]>([0, typeof window === 'undefined' ? 1000 : window.innerHeight]);
  /** Jumps (search, errors, links) centre the row; keyboard moves just keep it visible */
  const centerNext = useRef(!!initialSpan);

  const critical = useMemo(() => (showCritical ? criticalPath(trace) : null), [trace, showCritical]);

  const visible = useMemo(() => {
    const out: Span[] = [];
    let skipBelow = Infinity;
    for (const s of trace.spans) {
      if (s.depth > skipBelow) continue;
      skipBelow = Infinity;
      out.push(s);
      if (collapsed.has(s.spanId)) skipBelow = s.depth;
    }
    return out;
  }, [trace, collapsed]);

  /** offsets[i] = top of visible[i] (row plus its detail panel, if open); offsets[n] = total height */
  const offsets = useMemo(() => {
    const out = new Float64Array(visible.length + 1);
    for (let i = 0; i < visible.length; i++) {
      const id = visible[i].spanId;
      out[i + 1] = out[i] + ROW_H + (open.has(id) ? (detailH.current.get(id) ?? DETAIL_H_GUESS) : 0);
    }
    return out;
    // measureTick: a detail panel changed height
  }, [visible, open, measureTick]);
  const indexOf = useMemo(() => new Map(visible.map((s, i) => [s.spanId, i])), [visible]);

  const stickyH = TOPBAR_H + toolbarH + WF_HEADER_H;

  // Track which slice of the waterfall is on screen (the page scrolls, not the waterfall)
  useLayoutEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = bodyRef.current;
      if (!el || el.offsetParent === null) return; // hidden tab
      const top = el.getBoundingClientRect().top;
      setVp((prev) => {
        const next: [number, number] = [Math.round(-top), Math.round(window.innerHeight - top)];
        return prev[0] === next[0] && prev[1] === next[1] ? prev : next;
      });
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (raf) cancelAnimationFrame(raf);
    };
    // active: measuring is skipped while the tab is hidden, so redo it when it's shown again
  }, [offsets, active]);

  // The toolbar is sticky and may wrap; the waterfall header sticks just below it
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setToolbarH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const first = Math.max(0, upperBound(offsets, vp[0] - OVERSCAN) - 1);
  const last = Math.min(visible.length, upperBound(offsets, vp[1] + OVERSCAN));

  const onDetailHeight = useCallback((id: string, h: number) => {
    if (Math.abs((detailH.current.get(id) ?? -1) - h) < 1) return;
    detailH.current.set(id, h);
    setMeasureTick((t) => t + 1);
  }, []);

  /** Scroll the page so the span's row is visible (rows outside the viewport aren't rendered) */
  const latest = useRef({ offsets, indexOf, stickyH });
  latest.current = { offsets, indexOf, stickyH };
  const scrollToSpan = useCallback((id: string, block: 'center' | 'nearest') => {
    const { offsets, indexOf, stickyH } = latest.current;
    const i = indexOf.get(id);
    const body = bodyRef.current;
    if (i === undefined || !body) return;
    const rowTop = body.getBoundingClientRect().top + window.scrollY + offsets[i];
    const viewTop = window.scrollY + stickyH;
    const viewBottom = window.scrollY + window.innerHeight;
    if (block === 'center') window.scrollTo({ top: rowTop - stickyH - (window.innerHeight - stickyH - ROW_H) / 2 });
    else if (rowTop < viewTop) window.scrollTo({ top: rowTop - stickyH });
    else if (rowTop + ROW_H > viewBottom) window.scrollTo({ top: rowTop + ROW_H - window.innerHeight });
  }, []);

  const matches = useMemo(() => {
    const q = search.trim();
    if (!q) return [];
    return trace.spans.filter((s) => spanMatches(s, q)).map((s) => s.spanId);
  }, [trace, search]);
  const matchSet = useMemo(() => new Set(matches), [matches]);

  const dfsIndex = useMemo(() => new Map(trace.spans.map((s, i) => [s.spanId, i])), [trace]);
  const errorIds = useMemo(() => trace.spans.filter((s) => s.status.code === 'error').map((s) => s.spanId), [trace]);

  /** Expand all ancestors so the span is visible, then focus it */
  const reveal = useCallback(
    (spanId: string, openDetail = false) => {
      const s = trace.byId.get(spanId);
      if (!s) return;
      setCollapsed((prev) => {
        let p = s.parentSpanId ? trace.byId.get(s.parentSpanId) : undefined;
        let next: Set<string> | null = null;
        while (p) {
          if (prev.has(p.spanId)) {
            next ??= new Set(prev);
            next.delete(p.spanId);
          }
          p = p.parentSpanId ? trace.byId.get(p.parentSpanId) : undefined;
        }
        return next ?? prev;
      });
      // Keep the span inside the zoom window
      setView((v) => {
        const d = trace.durationUs || 1;
        return s.startUs / d >= v[0] && s.endUs / d <= v[1] ? v : [0, 1];
      });
      centerNext.current = true;
      setFocused(spanId);
      if (openDetail) setOpen((prev) => new Set(prev).add(spanId));
    },
    [trace],
  );

  useEffect(() => {
    if (!focused) return;
    // wait a frame for expanded rows to be laid out
    const block = centerNext.current ? 'center' : 'nearest';
    centerNext.current = false;
    requestAnimationFrame(() => scrollToSpan(focused, block));
  }, [focused, collapsed, scrollToSpan]);

  useEffect(() => {
    setMatchIdx(0);
    if (matches.length) reveal(matches[0]);
  }, [matches, reveal]);

  // Keep ?span= in the URL so a link points at the open span
  useEffect(() => {
    const [path] = window.location.hash.split('?');
    const last = [...open].pop();
    const url = `${window.location.pathname}${window.location.search}${path}${last ? `?span=${last}` : ''}`;
    window.history.replaceState(window.history.state, '', url);
  }, [open]);

  const stepMatch = (dir: 1 | -1, list = matches) => {
    if (!list.length) return;
    let i: number;
    const cur = focused ? list.indexOf(focused) : -1;
    if (cur !== -1) i = (cur + dir + list.length) % list.length;
    else {
      // Not on a hit: go to the nearest one below (or above) the focused span, in trace order
      const pos = focused ? (dfsIndex.get(focused) ?? -1) : -1;
      const after = list.findIndex((id) => (dfsIndex.get(id) ?? 0) > pos);
      if (dir === 1) i = after === -1 ? 0 : after;
      else i = (after === -1 ? list.length : after) - 1;
      if (i < 0) i = list.length - 1;
    }
    if (list === matches) setMatchIdx(i);
    reveal(list[i]);
  };

  const toggleCollapse = (id: string) =>
    setCollapsed((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const toggleOpen = (id: string) => {
    setFocused(id);
    setOpen((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const collapseToDepth = (d: number) => setCollapsed(new Set(trace.spans.filter((s) => s.depth >= d - 1 && s.children.length).map((s) => s.spanId)));

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    const idx = focused ? visible.findIndex((s) => s.spanId === focused) : -1;
    const cur = idx >= 0 ? visible[idx] : undefined;
    const go = (i: number) => {
      const s = visible[Math.max(0, Math.min(visible.length - 1, i))];
      if (s) setFocused(s.spanId);
    };
    switch (e.key) {
      case 'ArrowDown':
      case 'j':
        e.preventDefault();
        go(idx + 1);
        break;
      case 'ArrowUp':
      case 'k':
        e.preventDefault();
        go(idx - 1);
        break;
      case 'ArrowRight':
      case 'l':
        if (cur && collapsed.has(cur.spanId)) toggleCollapse(cur.spanId);
        else if (cur?.children.length) go(idx + 1);
        break;
      case 'ArrowLeft':
      case 'h':
        if (cur && cur.children.length && !collapsed.has(cur.spanId)) toggleCollapse(cur.spanId);
        else if (cur?.parentSpanId && trace.byId.has(cur.parentSpanId)) setFocused(cur.parentSpanId);
        break;
      case 'Enter':
      case ' ':
        if (cur) {
          e.preventDefault();
          toggleOpen(cur.spanId);
        }
        break;
      case '/':
        e.preventDefault();
        searchRef.current?.focus();
        break;
      case 'e':
        stepMatch(1, errorIds);
        break;
      case 'E':
        stepMatch(-1, errorIds);
        break;
      case 'Escape':
        setView([0, 1]);
        break;
    }
  };

  const errPos = focused ? errorIds.indexOf(focused) : -1;

  const dur = trace.durationUs || 1;
  const v0 = view[0] * dur;
  const v1 = view[1] * dur;
  const vw = v1 - v0 || 1;
  const pct = (us: number) => ((us - v0) / vw) * 100;
  const timeColW = Math.max(100, wfWidth - nameColW - 70);
  const ticks = niceTicks(v0, v1, Math.max(2, Math.min(8, Math.floor(timeColW / 110))));
  const zoomed = view[0] > 0 || view[1] < 1;

  const startResize = (e: React.PointerEvent) => {
    const startX = e.clientX;
    const startW = nameW;
    const move = (ev: PointerEvent) => setNameW(Math.max(180, Math.min(900, startW + ev.clientX - startX)));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try {
        localStorage.setItem(NAME_W_KEY, String(Math.max(180, Math.min(900, startW + ev.clientX - startX))));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="timeline" tabIndex={0} onKeyDown={onKey} ref={containerRef} style={{ '--tb-h': `${toolbarH}px` } as React.CSSProperties}>
      <div className="toolbar tl-toolbar" ref={toolbarRef}>
        <div className="find">
          <input
            ref={searchRef}
            placeholder='Find in trace… ( / )  "exact name"' 
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') stepMatch(e.shiftKey ? -1 : 1);
              if (e.key === 'Escape') {
                setSearch('');
                containerRef.current?.focus();
              }
            }}
          />
          {search && (
            <>
              <span className="muted small">{matches.length ? `${matchIdx + 1} / ${matches.length}` : 'no matches'}</span>
              <button className="icon-btn" onClick={() => stepMatch(-1)} disabled={!matches.length} title="Previous (Shift+Enter)">
                ↑
              </button>
              <button className="icon-btn" onClick={() => stepMatch(1)} disabled={!matches.length} title="Next (Enter)">
                ↓
              </button>
            </>
          )}
        </div>
        {errorIds.length > 0 && (
          <div className="err-nav" role="group" aria-label="Errors">
            {/* Arrows first, so they don't move when the label changes length */}
            <button onClick={() => stepMatch(-1, errorIds)} title="Previous error (Shift+E)" aria-label="Previous error">
              ↑
            </button>
            <button onClick={() => stepMatch(1, errorIds)} title="Next error (e)" aria-label="Next error">
              ↓
            </button>
            <span className="err-count" style={{ minWidth: `${String(errorIds.length).length * 2 + 9}ch` }}>
              ● {errPos >= 0 ? `Error ${errPos + 1} of ${errorIds.length}` : `${errorIds.length} error${errorIds.length > 1 ? 's' : ''}`}
            </span>
          </div>
        )}
        <div className="btn-group" title="Collapse to depth">
          <button onClick={() => setCollapsed(new Set())}>Expand all</button>
          {[1, 2, 3, 4]
            .filter((d) => d <= trace.maxDepth)
            .map((d) => (
              <button key={d} onClick={() => collapseToDepth(d)} title={`Show ${d} level${d > 1 ? 's' : ''}`}>
                {d}
              </button>
            ))}
        </div>
        <label className="check" title="Highlight the chain of spans that determined the trace's total duration">
          <input type="checkbox" checked={showCritical} onChange={(e) => setShowCritical(e.target.checked)} /> Critical path
        </label>
        {open.size > 0 && (
          <button className="link-btn" onClick={() => setOpen(new Set())}>
            Close {open.size} detail{open.size > 1 ? 's' : ''}
          </button>
        )}
        <span className="kbd-hint muted small" title="j/k or ↑/↓ move · ←/→ collapse/expand · Enter details · e / Shift+E next / previous error · / find · Esc reset zoom">
          ⌨ shortcuts
        </span>
      </div>

      <div className="legend">
        {trace.services.map((s) => (
          <button key={s.name} className={`svc-tag ${search === s.name ? 'active' : ''}`} style={{ borderColor: serviceColor(s.name) }} onClick={() => setSearch(search === s.name ? '' : s.name)} title="Highlight this service's spans">
            <span className="svc-dot" style={{ background: serviceColor(s.name) }} />
            {s.name} <span className="muted">{s.count}</span>
            {s.errors > 0 && <span className="err-text"> {s.errors}●</span>}
          </button>
        ))}
      </div>

      <div className="minimap-wrap" style={{ paddingLeft: 0 }}>
        <Minimap trace={trace} view={view} onView={setView} />
        {zoomed && (
          <button className="link-btn reset-zoom" onClick={() => setView([0, 1])}>
            Reset zoom ({fmtDuration(v0)} – {fmtDuration(v1)})
          </button>
        )}
      </div>

      <div className="waterfall" ref={wfRef} style={{ '--name-w': `${nameColW}px` } as React.CSSProperties}>
        <div className="wf-header">
          <div className="name-col">
            Service &amp; operation
            <div className="resizer" onPointerDown={startResize} title="Drag to resize" />
          </div>
          <div className="time-col">
            {ticks.map((t) => (
              <span key={t} className="tick" style={{ left: `${pct(t)}%` }}>
                {fmtDuration(t)}
              </span>
            ))}
          </div>
        </div>
        <div className="wf-body" ref={bodyRef} style={{ height: offsets[visible.length] }}>
          <div className="grid-lines" aria-hidden>
            {ticks.map((t) => (
              <span key={t} style={{ left: `calc(var(--name-w) + (100% - var(--name-w)) * ${pct(t) / 100})` }} />
            ))}
          </div>
          <div style={{ height: offsets[first] }} aria-hidden />
          {visible.slice(first, last).map((s) => (
            <SpanRow
              key={s.spanId}
              span={s}
              trace={trace}
              pct={pct}
              collapsed={collapsed.has(s.spanId)}
              open={open.has(s.spanId)}
              focused={focused === s.spanId}
              match={matchSet.has(s.spanId)}
              dim={matches.length > 0 && !matchSet.has(s.spanId)}
              critical={critical?.get(s.spanId)}
              criticalOn={!!critical}
              onToggleCollapse={() => toggleCollapse(s.spanId)}
              onToggleOpen={() => toggleOpen(s.spanId)}
              onZoom={() => {
                const pad = s.durationUs * 0.05;
                setView([Math.max(0, (s.startUs - pad) / dur), Math.min(1, (s.endUs + pad) / dur)]);
              }}
              onSelect={(id) => reveal(id, true)}
              onDetailHeight={onDetailHeight}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

interface RowProps {
  span: Span;
  trace: Trace;
  pct: (us: number) => number;
  collapsed: boolean;
  open: boolean;
  focused: boolean;
  match: boolean;
  dim: boolean;
  critical?: [number, number][];
  criticalOn: boolean;
  onToggleCollapse: () => void;
  onToggleOpen: () => void;
  onZoom: () => void;
  onSelect: (id: string) => void;
  onDetailHeight: (id: string, h: number) => void;
}

function SpanRow({ span: s, trace, pct, collapsed, open, focused, match, dim, critical, criticalOn, onToggleCollapse, onToggleOpen, onZoom, onSelect, onDetailHeight }: RowProps) {
  const color = serviceColor(s.service);
  const isErr = s.status.code === 'error';
  const barColor = isErr ? 'var(--err)' : color;
  const left = pct(s.startUs);
  const right = pct(s.endUs);
  const cl = Math.max(0, Math.min(100, left));
  const cr = Math.max(0, Math.min(100, right));
  const width = Math.max(cr - cl, 0);
  const offscreen = right < 0 || left > 100;
  const labelLeft = cr > 75;
  const parent = s.parentSpanId ? trace.byId.get(s.parentSpanId) : undefined;
  const serviceChanged = !parent || parent.service !== s.service;
  const target = spanTarget(s);

  return (
    <>
      <div
        className={`wf-row ${focused ? 'focused' : ''} ${open ? 'open' : ''} ${match ? 'match' : ''} ${dim ? 'dim' : ''} ${isErr ? 'err' : ''}`}
        onClick={onToggleOpen}
      >
        <div className="name-col" title={`${s.service} · ${s.name}`}>
          <span className="indent" style={{ width: s.depth * INDENT_PX }}>
            {Array.from({ length: s.depth }, (_, i) => (
              <i key={i} style={{ left: i * INDENT_PX + 6 }} />
            ))}
          </span>
          {s.children.length ? (
            <button
              className={`toggle ${collapsed ? 'closed' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse();
              }}
              title={collapsed ? `Expand ${s.descendants} spans` : 'Collapse'}
            >
              ▾
            </button>
          ) : (
            <span className="toggle-space" />
          )}
          <span className="svc-mark" style={{ background: color }} />
          {isErr && <span className="err-icon" title={s.status.message ?? 'Error'}>!</span>}
          <span className={`svc ${serviceChanged ? '' : 'same'}`}>{s.service}</span>
          <SpanIcon span={s} />
          <span className="op">{s.name}</span>
          {target && (
            <span className="op-target" title={`${target.source}: ${target.text}`}>
              {target.arrow} {target.text}
            </span>
          )}
          {collapsed && <span className="pill subtle">+{s.descendants}</span>}
          {s.orphan && (
            <span className="pill warn" title={`Parent ${s.parentSpanId} is not in this trace`}>
              orphan
            </span>
          )}
        </div>
        <div className="time-col" onDoubleClick={(e) => (e.stopPropagation(), onZoom())} title="Double-click to zoom to this span">
          {!offscreen && (
            <div className="bar" style={{ left: `${cl}%`, width: `max(${width}%, 2px)`, background: criticalOn ? `color-mix(in srgb, ${barColor} 25%, transparent)` : barColor }}>
              {critical?.map(([a, b], i) => {
                const sa = Math.max(0, Math.min(100, pct(a)));
                const sb = Math.max(0, Math.min(100, pct(b)));
                if (sb <= sa) return null;
                return <span key={i} className="crit" style={{ background: barColor, left: `${((sa - cl) / (width || 1)) * 100}%`, width: `${((sb - sa) / (width || 1)) * 100}%` }} />;
              })}
            </div>
          )}
          {s.events.map((e, i) => {
            const p = pct(e.timeUs);
            if (p < 0 || p > 100) return null;
            return <span key={i} className={`event-mark ${e.name === 'exception' ? 'exc' : ''}`} style={{ left: `${p}%` }} title={`${e.name} @ +${fmtDuration(e.timeUs - s.startUs)}`} />;
          })}
          <span className={`bar-label ${labelLeft ? 'left' : ''}`} style={labelLeft ? { right: `${100 - cl}%` } : { left: `${cr}%` }}>
            {offscreen ? (left > 100 ? '→ ' : '← ') : ''}
            {fmtDuration(s.durationUs)}
          </span>
        </div>
      </div>
      {open && (
        <DetailPanel id={s.spanId} depth={s.depth} onHeight={onDetailHeight}>
          <SpanDetail span={s} trace={trace} onSelect={onSelect} />
        </DetailPanel>
      )}
    </>
  );
}

const INDENT_PX = 14;
/** Deep spans stop indenting their detail panel here, so it keeps a usable width */
const MAX_DETAIL_DEPTH = 12;

/**
 * Indented to the span's depth, with the tree's guide lines running through the gap, so the panel
 * hangs under its own span. Reports its height so the virtualized waterfall can place the rows below it.
 */
function DetailPanel({ id, depth, onHeight, children }: { id: string; depth: number; onHeight: (id: string, h: number) => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    onHeight(id, el.offsetHeight);
    const ro = new ResizeObserver(() => onHeight(id, el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [id, onHeight]);
  const d = Math.min(depth, MAX_DETAIL_DEPTH);
  return (
    <div className="wf-detail" ref={ref} onClick={(e) => e.stopPropagation()}>
      {/* Same geometry as the row: name-col padding (6px) + depth × indent + the row's flex gap (4px),
          so the box starts at the span's toggle, and its colored bar lines up with the span's color mark */}
      <span className="indent" style={{ width: 6 + d * INDENT_PX + 4 }} aria-hidden>
        {Array.from({ length: d }, (_, i) => (
          <i key={i} style={{ left: 6 + i * INDENT_PX + 6 }} />
        ))}
      </span>
      <div className="wf-detail-body">{children}</div>
    </div>
  );
}
