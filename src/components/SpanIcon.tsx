import { getAttr } from '../model';
import type { Span } from '../types';

/** What a span talks to, from OpenTelemetry semantic-convention attributes */
export type SpanType = { key: 'http' | 'mongodb' | 'db' | 'messaging' | 'mcp' | 'genai' | 'rpc' | 'spool'; label: string };

const str = (s: Span, k: string) => {
  const v = getAttr(s, k);
  return v == null ? undefined : String(v);
};

export function spanType(s: Span): SpanType | null {
  const db = str(s, 'db.system.name') ?? str(s, 'db.system');
  if (db) return db === 'mongodb' ? { key: 'mongodb', label: 'MongoDB' } : { key: 'db', label: `Database (${db})` };
  const msg = str(s, 'messaging.system');
  if (msg) return { key: 'messaging', label: `Messaging (${msg})` };
  if (str(s, 'mcp.method.name')) return { key: 'mcp', label: 'MCP' };
  if (str(s, 'gen_ai.operation.name')) return { key: 'genai', label: 'AI' };
  if (str(s, 'spool.kind') || s.name.startsWith('spool.')) return { key: 'spool', label: 'Spool' };
  if (str(s, 'http.request.method') ?? str(s, 'http.method')) return { key: 'http', label: s.kind === 'server' ? 'HTTP (incoming)' : 'HTTP (outgoing)' };
  if (str(s, 'rpc.system')) return { key: 'rpc', label: `RPC (${str(s, 'rpc.system')})` };
  return null;
}

/* 12×12 line icons, drawn in currentColor */
const PATHS: Record<SpanType['key'], React.ReactNode> = {
  // globe
  http: (
    <>
      <circle cx="6" cy="6" r="4.75" />
      <path d="M1.25 6h9.5M6 1.25c-1.6 1.5-1.6 8 0 9.5M6 1.25c1.6 1.5 1.6 8 0 9.5" />
    </>
  ),
  // leaf
  mongodb: <path d="M6 .9c2.3 2.1 3.1 4.3 2.4 6.4-.4 1.3-1.3 2.2-2.4 2.8-1.1-.6-2-1.5-2.4-2.8C2.9 5.2 3.7 3 6 .9zM6 4v7.1" />,
  // database cylinder
  db: (
    <>
      <ellipse cx="6" cy="2.75" rx="4" ry="1.5" />
      <path d="M2 2.75v6.5c0 .8 1.8 1.5 4 1.5s4-.7 4-1.5v-6.5M2 6c0 .8 1.8 1.5 4 1.5S10 6.8 10 6" />
    </>
  ),
  // envelope
  messaging: (
    <>
      <rect x="1.25" y="2.5" width="9.5" height="7" rx="1" />
      <path d="M1.5 3l4.5 3.5L10.5 3" />
    </>
  ),
  // plug
  mcp: <path d="M4 1v2.5M8 1v2.5M2.75 3.5h6.5v2a3.25 3.25 0 0 1-6.5 0zM6 8.75V11" />,
  // sparkle
  genai: <path d="M6 1.25l1.1 3.65L10.75 6 7.1 7.1 6 10.75 4.9 7.1 1.25 6 4.9 4.9z" />,
  // arrows both ways
  rpc: <path d="M1.5 4h8.5M8 2l2 2-2 2M10.5 8H2M4 6l-2 2 2 2" />,
  // tray (inbox)
  spool: <path d="M1.25 6.5l1.5-4.75h6.5l1.5 4.75v3.25H1.25zM1.25 6.5h3l.75 1.25h2l.75-1.25h3" />,
};

export function SpanIcon({ span }: { span: Span }) {
  const t = spanType(span);
  if (!t) return null;
  return (
    <span className={`span-icon t-${t.key}`} title={t.label}>
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" aria-label={t.label}>
        {PATHS[t.key]}
      </svg>
    </span>
  );
}
