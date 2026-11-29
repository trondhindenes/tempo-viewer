import { useEffect, useState } from 'react';
import type { SearchForm, TagFilter, TagOp } from './types';

export type Route =
  | { page: 'search'; params: URLSearchParams }
  | { page: 'trace'; id: string; params: URLSearchParams };

function parse(): Route {
  const hash = window.location.hash.replace(/^#/, '') || '/search';
  const [path, qs = ''] = hash.split('?');
  const params = new URLSearchParams(qs);
  const m = /^\/trace\/([0-9a-fA-F]+)/.exec(path);
  if (m) return { page: 'trace', id: m[1].toLowerCase(), params };
  return { page: 'search', params };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function navigate(hash: string, replace = false) {
  const url = `${window.location.pathname}${window.location.search}#${hash}`;
  if (replace) {
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else window.location.hash = hash;
}

export const traceHref = (id: string, spanId?: string) => `#/trace/${id}${spanId ? `?span=${spanId}` : ''}`;

const OPS: TagOp[] = ['=', '!=', '=~', '!~', '>=', '<=', '>', '<'];

export const DEFAULT_FORM: SearchForm = {
  service: '',
  operation: '',
  httpMethod: '',
  route: '',
  dbSystem: '',
  dbOperation: '',
  tags: [],
  lookback: '1h',
  minDuration: '',
  maxDuration: '',
  errorsOnly: false,
  rootOnly: false,
  limit: 50,
};

export function formToParams(f: SearchForm): URLSearchParams {
  const p = new URLSearchParams();
  // Builder fields are kept even in raw mode so "Back to builder" restores them
  if (f.rawQuery !== undefined) p.set('q', f.rawQuery);
  {
    if (f.service) p.set('service', f.service);
    if (f.operation) p.set('operation', f.operation);
    if (f.httpMethod) p.set('method', f.httpMethod);
    if (f.route) p.set('route', f.route);
    if (f.dbSystem && f.dbOperation) p.set('db', `${f.dbSystem}|${f.dbOperation}`);
    for (const t of f.tags) if (t.key) p.append('tag', `${t.key}|${t.op}|${t.value}`);
    if (f.minDuration) p.set('minDuration', f.minDuration);
    if (f.maxDuration) p.set('maxDuration', f.maxDuration);
    if (f.errorsOnly) p.set('errors', '1');
    if (f.rootOnly && f.service) p.set('root', '1');
  }
  p.set('lookback', f.lookback);
  if (f.lookback === 'custom' && f.start && f.end) {
    p.set('start', String(f.start));
    p.set('end', String(f.end));
  }
  if (f.limit !== DEFAULT_FORM.limit) p.set('limit', String(f.limit));
  return p;
}

export function paramsToForm(p: URLSearchParams): SearchForm {
  const tags: TagFilter[] = p.getAll('tag').map((raw) => {
    const [key, op, ...rest] = raw.split('|');
    return { key, op: OPS.includes(op as TagOp) ? (op as TagOp) : '=', value: rest.join('|') };
  });
  const [dbSystem = '', dbOperation = ''] = (p.get('db') ?? '').split('|');
  return {
    ...DEFAULT_FORM,
    dbSystem: dbOperation ? dbSystem : '',
    dbOperation: dbSystem ? dbOperation : '',
    service: p.get('service') ?? '',
    operation: p.get('operation') ?? '',
    httpMethod: p.get('method') ?? '',
    route: p.get('route') ?? '',
    tags,
    lookback: p.get('lookback') ?? DEFAULT_FORM.lookback,
    start: p.has('start') ? Number(p.get('start')) : undefined,
    end: p.has('end') ? Number(p.get('end')) : undefined,
    minDuration: p.get('minDuration') ?? '',
    maxDuration: p.get('maxDuration') ?? '',
    errorsOnly: p.get('errors') === '1',
    rootOnly: p.get('root') === '1',
    limit: Number(p.get('limit') ?? DEFAULT_FORM.limit) || DEFAULT_FORM.limit,
    rawQuery: p.has('q') ? p.get('q')! : undefined,
  };
}

/** A search URL is "runnable" once it names a service or a raw query */
export function isRunnable(p: URLSearchParams) {
  return p.has('service') || p.has('q') || p.has('run');
}
