export function fmtDuration(us: number): string {
  if (!isFinite(us)) return '–';
  if (us < 1) return `${Math.round(us * 1000)}ns`;
  if (us < 1000) return `${us < 10 ? us.toFixed(1).replace(/\.0$/, '') : Math.round(us)}µs`;
  const ms = us / 1000;
  if (ms < 1000) return `${ms < 10 ? ms.toFixed(2) : ms < 100 ? ms.toFixed(1) : Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function fmtClock(ms: number, withMs = true): string {
  const d = new Date(ms);
  const base = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withMs ? `${base}.${pad(d.getMilliseconds(), 3)}` : base;
}

export function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const date = sameDay ? 'Today' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${date} ${fmtClock(ms, false)}`;
}

export function fmtRelative(ms: number): string {
  const diff = (Date.now() - ms) / 1000;
  if (diff < 5) return 'just now';
  if (diff < 60) return `${Math.round(diff)}s ago`;
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  return `${Math.round(diff / 86400)}d ago`;
}

/** "Nice" tick positions for an axis covering [0, max] */
export function niceTicks(min: number, max: number, target = 6): number[] {
  const span = max - min;
  if (span <= 0) return [min];
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(v);
  return ticks;
}

export const LOOKBACKS: { value: string; label: string; ms: number }[] = [
  { value: '5m', label: 'Last 5 minutes', ms: 5 * 60e3 },
  { value: '15m', label: 'Last 15 minutes', ms: 15 * 60e3 },
  { value: '30m', label: 'Last 30 minutes', ms: 30 * 60e3 },
  { value: '1h', label: 'Last hour', ms: 3600e3 },
  { value: '3h', label: 'Last 3 hours', ms: 3 * 3600e3 },
  { value: '6h', label: 'Last 6 hours', ms: 6 * 3600e3 },
  { value: '12h', label: 'Last 12 hours', ms: 12 * 3600e3 },
  { value: '24h', label: 'Last 24 hours', ms: 24 * 3600e3 },
  { value: '2d', label: 'Last 2 days', ms: 2 * 86400e3 },
  { value: '7d', label: 'Last 7 days', ms: 7 * 86400e3 },
];

export function lookbackRange(lookback: string, start?: number, end?: number) {
  if (lookback === 'custom' && start && end) return { start, end };
  const lb = LOOKBACKS.find((l) => l.value === lookback) ?? LOOKBACKS[3];
  const now = Date.now();
  return { start: now - lb.ms, end: now };
}

/* ---------- service colours ---------- */

// Tuned to stay readable on both light and dark backgrounds
const PALETTE = [
  '#4f7cff', '#00a99d', '#f2994a', '#a663cc', '#e05a87', '#3fa34d',
  '#d4a017', '#2d9cdb', '#c0504d', '#7b8cde', '#16a085', '#e67e22',
  '#8e6c8a', '#5b8c5a', '#b5651d', '#4a90a4',
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const assigned = new Map<string, string>();
const used = new Map<string, number>();

/** Hash to a palette slot, probing for an unused colour so services rarely share one */
export function serviceColor(service: string): string {
  let c = assigned.get(service);
  if (c) return c;
  const start = hash(service) % PALETTE.length;
  const minUse = Math.min(...PALETTE.map((p) => used.get(p) ?? 0));
  for (let i = 0; i < PALETTE.length; i++) {
    const cand = PALETTE[(start + i) % PALETTE.length];
    if ((used.get(cand) ?? 0) === minUse) {
      c = cand;
      break;
    }
  }
  c ??= PALETTE[start];
  assigned.set(service, c);
  used.set(c, (used.get(c) ?? 0) + 1);
  return c;
}

/** Assign colours in a stable (sorted) order so they don't depend on what was rendered first */
export function seedServiceColors(services: string[]) {
  for (const s of [...services].sort()) serviceColor(s);
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* clipboard unavailable (insecure context) */
  }
}
