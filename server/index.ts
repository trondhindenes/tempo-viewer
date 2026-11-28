/**
 * Thin backend for Tempo Viewer.
 *
 * - Exposes only the Tempo endpoints the UI uses, at the same paths Tempo has, so the
 *   frontend talks to this server exactly as it would talk to Tempo.
 * - Every API request goes through `authenticate()`, which requires the identity header set by
 *   the auth proxy in front (AUTH_EMAIL_HEADER), when configured.
 * - In production it also serves the built frontend from dist/.
 *
 * Runs directly with Node ≥ 23 (built-in TypeScript type stripping): `node server/index.ts`.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

const TEMPO_URL = (process.env.TEMPO_URL ?? 'http://localhost:3200').replace(/\/$/, '');
const PORT = Number(process.env.SERVER_PORT ?? process.env.PORT ?? 3300);
const HOST = process.env.HOST ?? '127.0.0.1';
const STATIC_DIR = resolve(import.meta.dirname, '../dist');
const SERVE_STATIC = process.env.SERVE_STATIC !== '0';
const TIMEOUT_MS = Number(process.env.TEMPO_TIMEOUT_MS ?? 120_000);
/**
 * Request header carrying the user's email, set by the auth proxy in front (oauth2-proxy:
 * X-Forwarded-Email). When set, /api/* requests without it are rejected. Empty = no auth (local dev).
 */
const AUTH_EMAIL_HEADER = (process.env.AUTH_EMAIL_HEADER ?? '').trim().toLowerCase();
/** Optional extra check on top of the proxy's own, e.g. "example.com,example.org" */
const ALLOWED_EMAIL_DOMAINS = (process.env.ALLOWED_EMAIL_DOMAINS ?? '')
  .split(',')
  .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
  .filter(Boolean);

/* ---------- auth ---------- */

interface AuthResult {
  ok: boolean;
  status?: number;
  message?: string;
  /** Who is asking; undefined when auth is off */
  email?: string;
  user?: string;
}

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
};

/**
 * Login itself is the auth proxy's job (oauth2-proxy in front, the only way into the pod).
 * Here we only require the identity it forwards, so a missing or misconfigured proxy fails
 * closed instead of open. Authorization (who may see what) belongs here too, when needed.
 */
async function authenticate(req: IncomingMessage): Promise<AuthResult> {
  if (!AUTH_EMAIL_HEADER) return { ok: true };
  const email = header(req, AUTH_EMAIL_HEADER)?.toLowerCase();
  if (!email) return { ok: false, status: 401, message: 'Not signed in' };
  if (ALLOWED_EMAIL_DOMAINS.length && !ALLOWED_EMAIL_DOMAINS.includes(email.split('@').pop() ?? '')) {
    return { ok: false, status: 403, message: `${email} is not allowed to use Tempo Viewer` };
  }
  return { ok: true, email, user: header(req, 'x-forwarded-user') };
}

/* ---------- Tempo API allowlist ---------- */

const TAG_RE = /^[\w.:\-/"]+$/;
const ROUTES: { re: RegExp; params: string[] }[] = [
  { re: /^\/api\/status\/buildinfo$/, params: [] },
  { re: /^\/api\/search$/, params: ['q', 'start', 'end', 'limit', 'spss', 'minDuration', 'maxDuration', 'tags'] },
  { re: /^\/api\/v2\/search\/tags$/, params: ['q', 'start', 'end', 'scope', 'limit'] },
  { re: /^\/api\/v2\/search\/tag\/([^/]+)\/values$/, params: ['q', 'start', 'end', 'limit'] },
  { re: /^\/api\/v2\/traces\/([0-9a-fA-F]{1,32})$/, params: ['start', 'end'] },
  { re: /^\/api\/metrics\/query_range$/, params: ['q', 'start', 'end', 'step', 'exemplars'] },
];

/** Response headers worth passing from Tempo to the browser */
const PASS_HEADERS = ['content-type', 'content-encoding', 'content-length'];

function proxyTempo(req: IncomingMessage, res: ServerResponse, url: URL) {
  const route = ROUTES.find((r) => r.re.test(url.pathname));
  if (!route) return sendJson(res, 404, { error: 'Not found' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });

  const tag = /\/search\/tag\/([^/]+)\/values$/.exec(url.pathname)?.[1];
  if (tag !== undefined && !TAG_RE.test(decodeURIComponent(tag))) return sendJson(res, 400, { error: 'Invalid tag name' });

  // Only forward known query parameters
  const qs = new URLSearchParams();
  for (const k of route.params) for (const v of url.searchParams.getAll(k)) qs.append(k, v);
  const target = `${TEMPO_URL}${url.pathname}${qs.size ? `?${qs}` : ''}`;

  const upstream = (TEMPO_URL.startsWith('https:') ? httpsRequest : httpRequest)(target, {
    method: req.method,
    timeout: TIMEOUT_MS,
    headers: {
      accept: req.headers.accept ?? 'application/json',
      // Compression passes through untouched: a 10k-span trace is ~8 MB of JSON but ~0.5 MB gzipped
      'accept-encoding': req.headers['accept-encoding'] ?? 'identity',
    },
  });
  // Stop the Tempo query if the browser goes away (e.g. the user starts a new search)
  res.on('close', () => upstream.destroy());
  upstream.on('timeout', () => upstream.destroy(new Error('Tempo request timed out')));
  upstream.on('error', (e) => {
    if (!res.destroyed) sendJson(res, 502, { error: `Could not reach Tempo: ${e.message}` });
  });
  upstream.on('response', (up) => {
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    for (const h of PASS_HEADERS) {
      const v = up.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    res.writeHead(up.statusCode ?? 502, headers);
    up.pipe(res);
  });
  upstream.end();
}

/* ---------- static files ---------- */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

async function serveStatic(res: ServerResponse, url: URL) {
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR)) return sendJson(res, 403, { error: 'Forbidden' });
  let st = await stat(file).catch(() => null);
  // Single-page app: unknown paths get index.html (routing is in the hash anyway)
  if (!st?.isFile()) {
    file = join(STATIC_DIR, 'index.html');
    st = await stat(file).catch(() => null);
    if (!st) return sendJson(res, 404, { error: 'Frontend not built. Run `npm run build`, or use `npm run dev`.' });
  }
  const hashed = file.includes(`${STATIC_DIR}/assets/`);
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'content-length': st.size,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

/* ---------- server ---------- */

function sendJson(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const t0 = performance.now();
  res.on('finish', () => {
    if (url.pathname.startsWith('/api/')) console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Math.round(performance.now() - t0)}ms`);
  });
  try {
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, version: process.env.APP_VERSION ?? 'dev' });
    if (url.pathname.startsWith('/api/')) {
      const auth = await authenticate(req);
      if (!auth.ok) return sendJson(res, auth.status ?? 401, { error: auth.message ?? 'Unauthorized' });
      // Ours, not Tempo's: who the UI is signed in as
      if (url.pathname === '/api/me') return sendJson(res, 200, { email: auth.email ?? null, user: auth.user ?? null, authEnabled: !!AUTH_EMAIL_HEADER });
      return proxyTempo(req, res, url);
    }
    if (SERVE_STATIC) return await serveStatic(res, url);
    sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: 'Internal error' });
  }
});

server.listen(PORT, HOST, () =>
  console.log(
    `tempo-viewer backend on http://${HOST}:${PORT} → ${TEMPO_URL}` +
      (AUTH_EMAIL_HEADER ? ` (identity from ${AUTH_EMAIL_HEADER}${ALLOWED_EMAIL_DOMAINS.length ? `, domains ${ALLOWED_EMAIL_DOMAINS.join(', ')}` : ''})` : ' (no auth)'),
  ),
);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));
