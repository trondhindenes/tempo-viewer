# Tempo Viewer

A Jaeger-style trace viewer for Grafana Tempo. You start from a service, narrow down by operation, tags and duration, and then dig into a trace.

![Search results with duration scatter plot](docs/search.png)

![Trace timeline with span details](docs/trace.png)

## Run

Needs Node ≥ 23.6 (the backend is TypeScript run directly by Node, with no build step).

```sh
npm install
npm run dev          # backend on :3300 + Vite on http://localhost:5173
TEMPO_URL=http://tempo:3200 PORT=5174 SERVER_PORT=3301 npm run dev   # other Tempo / ports

npm run build        # frontend → dist/
npm start            # backend serves dist/ and the API on :3300 (PORT or SERVER_PORT to change)
```

## Backend

`server/index.ts` is a thin, dependency-free Node server between the browser and Tempo:

- It exposes only the Tempo endpoints the UI uses, at the same paths Tempo has (`/api/search`, `/api/v2/traces/{id}`, `/api/v2/search/tags`, `/api/v2/search/tag/{tag}/values`, `/api/metrics/query_range`, `/api/status/buildinfo`). Unknown paths and unknown query parameters are dropped.
- Login is done by an auth proxy in front (oauth2-proxy with Google in our deployment). With `AUTH_EMAIL_HEADER` set (the image sets `x-forwarded-email`), every `/api/*` request must carry that header, or it gets a 401. So if the proxy is missing or misconfigured, requests are refused rather than let through. `ALLOWED_EMAIL_DOMAINS` optionally restricts it further. `authenticate()` is where per-user authorization would go.
- `/api/me` returns the signed-in user, shown in the top bar with a "Sign out" link (`/oauth2/sign_out`, oauth2-proxy's own endpoint). When an API call gets a 401 (expired session, proxy started with `--api-route=^/api/`), the UI reloads the page once, which goes through the login.
- `/healthz` is never authenticated.
- Responses are streamed, and gzip from Tempo passes straight through (a 10k-span trace is about 8 MB of JSON, or 0.5 MB gzipped). A Tempo query is cancelled when the browser disconnects.
- In production (`npm start`) it also serves `dist/`. In dev, Vite proxies `/api` to it.

Environment: `TEMPO_URL` (default `http://localhost:3200`), `SERVER_PORT`/`PORT` (3300), `HOST` (127.0.0.1), `TEMPO_TIMEOUT_MS` (120000), `AUTH_EMAIL_HEADER` (off), `ALLOWED_EMAIL_DOMAINS` (any), `SERVE_STATIC=0` to serve only the API.

The Docker image defaults to `HOST=0.0.0.0`, `PORT=8080` and `AUTH_EMAIL_HEADER=x-forwarded-email`. To run it without a proxy in front, set `AUTH_EMAIL_HEADER=`.

To try auth locally, run `AUTH_EMAIL_HEADER=x-forwarded-email` on the backend, and `DEV_AS_EMAIL=you@example.com` for Vite, which then adds the header the way the proxy would.

## Features

**Search**
- Service → operation → tags (autocompleted keys and values from Tempo, with `= != =~ !~ > >= < <=`), min/max duration, errors only, lookback or custom range, limit.
- HTTP operations are grouped by method (`span.http.request.method`), so the list shows "HTTP GET" and similar instead of one entry per path. Picking a method shows an optional **Route** filter (`span.http.route`).
- Database calls are grouped the same way, by system and operation (`span.db.system.name` + `span.db.operation.name`), e.g. "MongoDB.find" instead of one entry per collection. Picking one shows an optional **Collection** filter, which lists the span names in that group. DB spans without `db.operation.name` stay listed as they are.
- "Only traces with errors" works at trace level (`{…} && { status = error }`), matching the red markers in the list. For errors on the matched spans themselves, add a `status = error` tag.
- "Only traces started by this service" adds `rootServiceName = "<service>"`, so traces where the service was only called by another service are skipped.
- Searches use `with (most_recent=true)`. Without it Tempo returns the first N traces it finds rather than the newest.
- Shows the generated TraceQL, and you can switch to editing it by hand (⌘/Ctrl+Enter runs it).
- A scatter plot of duration over time (log scale is picked automatically, dot size = span count, red = errors). Hovering links the plot and the list.
- Results can be sorted (recent, longest, shortest, most spans, most errors) and filtered.
- The full search state lives in the URL, so links can be shared and back/forward works.

**Service overview** (the tab next to Traces once a service is picked; needs TraceQL metrics, i.e. Tempo's `local-blocks` processor)
- Requests, error rate and latency (p50/p95/p99 on a log scale) per span kind (server, client, producer, consumer).
- Exemplar dots on the latency chart open the trace behind a point.
- Drag across any chart to select a window. The operations table recomputes for that window, and you can jump to its traces, its errors, or its slowest traces.
- Operations table with volume and p95 sparklines. Click a row for that operation's traces, or its error % for its error traces.
- Caveats: Tempo stamps metric samples at the end of their bucket (handled in `src/metrics.ts`). Percentiles are the upper edge of power-of-two buckets, so they can overstate by up to 2×. Metrics only exist for spans ingested since metrics were enabled, and ranges are capped at 24h.

**Trace**
- A waterfall with collapse/expand, collapse to depth 1–4, and a resizable name column. Only the rows on screen are rendered, so a 10k-span trace opens in about the time Tempo takes to return it.
- A small icon before each operation shows what kind of call it is (HTTP, MongoDB, other databases, messaging such as RabbitMQ, MCP, AI, RPC), from the span's semantic-convention attributes. Hover for the type.
- Calls show what they talked to after the name when the name doesn't say: the host for outgoing HTTP calls (`GET → auth.example.com`), the exchange for message publishes and the queue for consumes (`rabbitmq.consume ← orders.v1`).
- The toolbar (find, error navigation with ↑/↓ and "Error n of m", collapse, critical path) stays pinned while you scroll.
- A minimap: drag to zoom into a time window, double-click to reset. Double-clicking a span zooms to it.
- Span details: attributes, resource, events (with exception and stack trace rendering), links, self time, and a link to the parent.
- Find in trace (matches name, service, attribute keys and values; `"quoted"` for an exact span or service name), step through errors, and click a service in the legend to highlight its spans.
- Critical path. It also follows async children such as message consumers.
- A Statistics tab grouped by service and operation (count, total, self time, avg/min/max, self share), plus a JSON tab with download.
- Keyboard: `j/k` or `↑/↓` move, `←/→` collapse/expand, `Enter` opens details, `e` / `Shift+E` next / previous error, `/` finds, `Esc` resets zoom.
- `?span=<id>` in the URL opens and scrolls to a span.

## Layout

| File | Purpose |
| --- | --- |
| `server/index.ts` | Backend: Tempo API allowlist proxy, auth hook, static files |
| `src/api.ts` | Tempo HTTP API client (search, tags, trace by ID) |
| `src/model.ts` | OTLP JSON → span tree, self time, critical path |
| `src/traceql.ts` | Search form → TraceQL |
| `src/metrics.ts` | TraceQL metrics → per-kind/per-operation RED series |
| `src/route.ts` | Hash routing and URL ⇄ form state |
| `src/components/` | Search panel, results and scatter, trace view, minimap, span detail, stats |

All Tempo access goes through `src/api.ts`, which is the seam for a later Grafana plugin port (swap it for Grafana's datasource proxy).

## License

MIT, see [LICENSE.md](LICENSE.md).
