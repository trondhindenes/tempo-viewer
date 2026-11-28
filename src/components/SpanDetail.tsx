import { useState } from 'react';
import { copyText, fmtDuration, serviceColor } from '../format';
import { attrString } from '../model';
import { traceHref } from '../route';
import type { Attr, Span, Trace } from '../types';

export function SpanDetail({ span, trace, onSelect }: { span: Span; trace: Trace; onSelect: (id: string) => void }) {
  const parent = span.parentSpanId ? trace.byId.get(span.parentSpanId) : undefined;
  const httpStatus = span.attributes.find((a) => a.key === 'http.response.status_code' || a.key === 'http.status_code')?.value;
  const exception = span.events.find((e) => e.name === 'exception');

  return (
    <div className="span-detail" style={{ borderLeftColor: serviceColor(span.service) }}>
      <div className="sd-head">
        <div className="sd-title">
          <strong>{span.name}</strong>
          <span className="muted"> · {span.service}</span>
        </div>
        <div className="sd-meta">
          <Meta label="Duration" value={fmtDuration(span.durationUs)} />
          <Meta label="Self time" value={fmtDuration(span.selfUs)} />
          <Meta label="Start" value={`+${fmtDuration(span.startUs)}`} />
          <Meta label="Kind" value={span.kind} />
          <Meta label="Status" value={span.status.code} cls={span.status.code === 'error' ? 'err-text' : span.status.code === 'ok' ? 'ok-text' : ''} />
          {httpStatus !== undefined && <Meta label="HTTP" value={String(httpStatus)} cls={Number(httpStatus) >= 500 ? 'err-text' : Number(httpStatus) >= 400 ? 'warn-text' : ''} />}
          <Meta label="Span ID" value={span.spanId} mono copy />
          {parent ? (
            <span className="meta">
              <span className="meta-label">Parent</span>
              <button className="link-btn mono" onClick={() => onSelect(parent.spanId)}>
                {parent.name}
              </button>
            </span>
          ) : span.parentSpanId ? (
            <Meta label="Parent (missing)" value={span.parentSpanId} mono />
          ) : null}
        </div>
      </div>

      {span.status.message && (
        <div className="banner error small">
          <strong>Status message:</strong> {span.status.message}
        </div>
      )}
      {exception && <ExceptionBlock attrs={exception.attributes} />}

      <AttrSection title="Span attributes" attrs={span.attributes} open />
      <AttrSection title="Resource" attrs={span.resource} subtitle={span.service} />
      {span.events.length > 0 && (
        <Section title={`Events (${span.events.length})`} open={span.events.length <= 5}>
          <ul className="events">
            {span.events.map((e, i) => (
              <li key={i}>
                <div className="event-head">
                  <span className="mono muted">+{fmtDuration(e.timeUs - span.startUs)}</span> <strong>{e.name}</strong>
                </div>
                {e.attributes.length > 0 && <AttrTable attrs={e.attributes.filter((a) => a.key !== 'exception.stacktrace')} />}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {span.links.length > 0 && (
        <Section title={`Links (${span.links.length})`} open>
          <ul className="links">
            {span.links.map((l, i) => (
              <li key={i}>
                {l.traceId === trace.traceId ? (
                  <button className="link-btn mono" onClick={() => onSelect(l.spanId)}>
                    span {l.spanId}
                  </button>
                ) : (
                  <a className="mono" href={traceHref(l.traceId, l.spanId)}>
                    trace {l.traceId.slice(0, 16)}… / span {l.spanId}
                  </a>
                )}
                {l.attributes.length > 0 && <AttrTable attrs={l.attributes} />}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {(span.scope.name || span.scope.version) && (
        <div className="muted small sd-scope">
          Instrumentation: {span.scope.name} {span.scope.version}
        </div>
      )}
    </div>
  );
}

function Meta({ label, value, mono, copy, cls }: { label: string; value: string; mono?: boolean; copy?: boolean; cls?: string }) {
  return (
    <span className="meta">
      <span className="meta-label">{label}</span>
      <span className={`${mono ? 'mono' : ''} ${cls ?? ''}`}>{value}</span>
      {copy && <CopyBtn text={value} />}
    </span>
  );
}

export function CopyBtn({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy-btn"
      title="Copy"
      onClick={(e) => {
        e.stopPropagation();
        copyText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? '✓' : (label ?? '⧉')}
    </button>
  );
}

function Section({ title, subtitle, open, children }: { title: string; subtitle?: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="sd-section" open={open}>
      <summary>
        {title}
        {subtitle && <span className="muted"> · {subtitle}</span>}
      </summary>
      {children}
    </details>
  );
}

function AttrSection({ title, attrs, open, subtitle }: { title: string; attrs: Attr[]; open?: boolean; subtitle?: string }) {
  if (!attrs.length) return null;
  return (
    <Section title={`${title} (${attrs.length})`} open={open} subtitle={subtitle}>
      <AttrTable attrs={attrs} />
    </Section>
  );
}

function AttrTable({ attrs }: { attrs: Attr[] }) {
  const sorted = [...attrs].sort((a, b) => a.key.localeCompare(b.key));
  return (
    <table className="attrs">
      <tbody>
        {sorted.map((a) => {
          const v = attrString(a.value);
          return (
            <tr key={a.key}>
              <td className="k mono">{a.key}</td>
              <td className={`v mono ${typeof a.value === 'number' || typeof a.value === 'boolean' ? 'num' : ''}`}>
                <span className="v-text">{v}</span>
                <CopyBtn text={v} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ExceptionBlock({ attrs }: { attrs: Attr[] }) {
  const get = (k: string) => attrs.find((a) => a.key === k)?.value;
  const type = get('exception.type');
  const msg = get('exception.message');
  const stack = get('exception.stacktrace');
  return (
    <div className="exception">
      <div>
        <strong className="err-text">{type ? String(type) : 'Exception'}</strong>
        {msg !== undefined && <span>: {String(msg)}</span>}
      </div>
      {stack !== undefined && (
        <details>
          <summary>Stack trace</summary>
          <pre>{String(stack)}</pre>
        </details>
      )}
    </div>
  );
}
