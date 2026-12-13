export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly metadata?: Record<string, unknown>;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    metadata?: Record<string, unknown>;
  }) {
    super(params.message);
    this.status = params.status;
    this.code = params.code;
    this.metadata = params.metadata;
  }
}

function getCookieValue(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const parts = document.cookie.split(';').map((s) => s.trim());
  for (const part of parts) {
    if (part.startsWith(`${name}=`)) {
      return decodeURIComponent(part.slice(name.length + 1));
    }
  }
  return null;
}

// One-use, in-memory reads for the initial route only. Never persisted and
// never displayed until the independent session verification has succeeded.
type WorkspaceRead = { csrf: string; expires: number; promise: Promise<unknown>; value?: unknown; ready: boolean };
const startupReads = new Map<string, WorkspaceRead>();
const startupPaths: Record<string, string[]> = {
  '/overview': ['/api/integrations','/api/activity?limit=12','/api/mcp/tokens','/api/workflows','/api/mcp/endpoints','/api/approvals?status=pending'],
  '/integrations': ['/api/integrations'],
  '/mcp': ['/api/mcp/tokens','/api/mcp/tools','/api/mcp/endpoints'],
  '/explorer': ['/api/tools'],
  '/workflows': ['/api/workflows','/api/workflows/templates'],
  '/approvals': ['/api/approvals?status=pending'],
  '/activity': ['/api/activity?provider=all&status=all&source=all&limit=75'],
  '/settings': ['/api/auth/sessions'],
};

export function clearWorkspaceStartupReads() {
  startupReads.clear();
}

export function startWorkspaceReads(route: string, signal: AbortSignal) {
  clearWorkspaceStartupReads();
  prefetchWorkspaceRoute(route, signal);
}

// Start read-only requests on navigation intent, not a periodic keep-alive.
// Entries are short-lived, scoped to this browser session and consumed once.
export function prefetchWorkspaceRoute(route: string, signal?: AbortSignal) {
  const csrf = getCookieValue('ab_csrf');
  if (!csrf || signal?.aborted) return;
  const now = Date.now();
  for (const [key, entry] of startupReads) {
    if (entry.expires <= now || entry.csrf !== csrf) startupReads.delete(key);
  }
  for (const path of startupPaths[route] ?? []) {
    if (startupReads.has(path)) continue;
    const timeout = AbortSignal.timeout(30_000);
    const promise = requestApi(path, { cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout }, false);
    const entry: WorkspaceRead = { csrf, expires: now + 30_000, promise, ready: false };
    startupReads.set(path, entry);
    void promise.then(value => {
      if (startupReads.get(path) === entry && !signal?.aborted && getCookieValue('ab_csrf') === csrf) {
        entry.value = value;
        entry.ready = true;
      }
    }).catch(() => { if (startupReads.get(path) === entry) startupReads.delete(path); });
  }
}

export function peekWorkspaceRead<T>(path: string): T | undefined {
  const entry = startupReads.get(path);
  if (!entry?.ready || entry.expires <= Date.now() || entry.csrf !== getCookieValue('ab_csrf')) return undefined;
  return entry.value as T;
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') clearWorkspaceStartupReads();
  if (method === 'GET' && !options.headers && !options.body) {
    const entry = startupReads.get(path);
    if (entry) {
      startupReads.delete(path);
      if (entry.expires > Date.now() && entry.csrf === getCookieValue('ab_csrf') && !options.signal?.aborted) {
        try {
          const value = await entry.promise;
          if (options.signal?.aborted) throw new DOMException('Aborted','AbortError');
          if (entry.csrf !== getCookieValue('ab_csrf')) throw new DOMException('Session changed','AbortError');
          return value as T;
        } catch {
          if (options.signal?.aborted) throw new DOMException('Aborted','AbortError');
          // Prefetch failure must not suppress a real request or session rejection.
        }
      }
    }
  }
  return requestApi<T>(path, options);
}

async function requestApi<T = unknown>(
  path: string,
  options: RequestInit = {},
  notifySessionRejected = true
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const csrf = getCookieValue('ab_csrf');
    if (csrf && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errObj = json?.error ?? {};
    if (notifySessionRejected && method === 'GET' && path.startsWith('/api/') && path !== '/api/auth/me'
        && res.status === 401 && errObj.code === 'UNAUTHORIZED' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('actionbridge:session-rejected'));
    }
    throw new ApiClientError({
      status: res.status,
      code: errObj.code ?? 'HTTP_ERROR',
      message: errObj.message ?? `Request failed (${res.status})`,
      metadata: errObj.metadata,
    });
  }

  return (json ?? {}) as T;
}
