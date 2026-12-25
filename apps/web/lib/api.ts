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
      try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return null; }
    }
  }
  return null;
}

export interface VerifiedWorkspaceUser {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  signInMethod?: 'google' | 'password';
}

type LoginResult = { user: VerifiedWorkspaceUser; csrfToken: string };
let signedIn: (LoginResult & { expires: number }) | undefined;

export function rememberSignIn(result: LoginResult) {
  if (result.user?.id && result.csrfToken && result.csrfToken === getCookieValue('ab_csrf')) {
    signedIn = { ...result, expires: Date.now() + 10_000 };
  }
}

export function consumeSignIn(): VerifiedWorkspaceUser | undefined {
  const result = signedIn;
  signedIn = undefined;
  if (result && result.expires > Date.now() && result.csrfToken === getCookieValue('ab_csrf')) {
    return result.user;
  }
}

export const slowServerEvent = 'actionbridge:slow-server';
/** Long enough for the free host to wake up. */
export const READ_TIMEOUT_MS = 75_000;
let slowRequests = 0;

/** Reports when a request has gone unanswered for a while, and when it no longer is. */
function watchForSlowServer() {
  if (typeof window === 'undefined') return () => {};
  let counted = false;
  const tell = () => window.dispatchEvent(new CustomEvent(slowServerEvent, { detail: slowRequests > 0 }));
  const timer = setTimeout(() => { counted = true; slowRequests++; tell(); }, 6_000);
  return () => {
    clearTimeout(timer);
    if (counted) { slowRequests--; tell(); }
  };
}

export const sessionIdentityPath = '/api/auth/me?view=identity';
export const workspaceSessionEvent = 'actionbridge:session-transition';
export const workspaceMutationEvent = 'actionbridge:workspace-changed';
export const currentSessionBinding = () => getCookieValue('ab_csrf');

export const workspaceStatusPath = '/api/workspace/status';
export const recentExecutionsPath = '/api/activity?limit=12&view=summary';

const startupPaths: Record<string, string[]> = {
  '/overview': ['/api/workspace/overview', recentExecutionsPath, workspaceStatusPath],
  '/integrations': ['/api/integrations'],
  '/mcp': ['/api/mcp/tokens', '/api/mcp/tools', '/api/mcp/endpoints'],
  '/explorer': ['/api/tools'],
  '/workflows': ['/api/workflows', '/api/workflows/templates'],
  '/approvals': ['/api/approvals?status=pending'],
  '/activity': ['/api/activity?provider=all&status=all&source=all&limit=75'],
  '/settings': ['/api/auth/sessions'],
};

const workspacePaths = new Set(Object.values(startupPaths).flat());
type WorkspaceRead = {
  csrf: string;
  expires: number;
  controller: AbortController;
  promise: Promise<unknown>;
  value?: unknown;
  ready: boolean;
  consumed: boolean;
};

const workspaceReads = new Map<string, WorkspaceRead>();

export function clearWorkspaceStartupReads() {
  signedIn = undefined;
  for (const entry of workspaceReads.values()) entry.controller.abort();
  workspaceReads.clear();
}

function currentRead(path: string, csrf: string) {
  const entry = workspaceReads.get(path);
  if (entry && (entry.expires <= Date.now() || entry.csrf !== csrf)) {
    entry.controller.abort();
    workspaceReads.delete(path);
    return undefined;
  }
  return entry;
}

function startRead(path: string, csrf: string, consumed: boolean): WorkspaceRead {
  const controller = new AbortController();
  const entry: WorkspaceRead = {
    csrf, expires: Date.now() + READ_TIMEOUT_MS, controller, ready: false, consumed,
    promise: requestApi(path, {
      cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
    }, false),
  };
  workspaceReads.set(path, entry);
  void entry.promise.then((value) => {
    if (workspaceReads.get(path) !== entry) return;
    if (entry.consumed) workspaceReads.delete(path);
    else {
      entry.ready = true;
      entry.value = value;
      entry.expires = Date.now() + 10_000;
    }
  }, () => {
    if (workspaceReads.get(path) === entry) workspaceReads.delete(path);
  });
  return entry;
}

export function prefetchWorkspaceRoute(route: string, signal?: AbortSignal) {
  const csrf = getCookieValue('ab_csrf');
  if (!csrf || signal?.aborted) return;
  for (const path of startupPaths[route] ?? []) {
    if (!currentRead(path, csrf)) startRead(path, csrf, false);
  }
}

export function peekWorkspaceRead<T>(path: string): T | undefined {
  const csrf = getCookieValue('ab_csrf');
  const entry = csrf ? workspaceReads.get(path) : undefined;
  if (!entry?.ready || entry.expires <= Date.now() || entry.csrf !== csrf) return undefined;
  return entry.value as T;
}

function readWithSignal(promise: Promise<unknown>, signal?: AbortSignal | null) {
  if (!signal) return promise;
  return new Promise<unknown>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    clearWorkspaceStartupReads();
    try {
      const result = await requestApi<T>(path, options);
      if (typeof window !== 'undefined') {
        if (['/api/auth/register','/api/auth/login','/api/auth/logout','/api/auth/account'].includes(path)) {
          // Notify other tabs without persisting credentials or user information.
          try { localStorage.setItem(workspaceSessionEvent, crypto.randomUUID()); } catch { /* storage may be disabled */ }
        }
      }
      return result;
    } finally {
      clearWorkspaceStartupReads();
      // A lost response may still have changed the server; do not reuse older
      // in-memory page snapshots for a subsequent navigation.
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(workspaceMutationEvent));
    }
  }
  const csrf = method === 'GET' && workspacePaths.has(path) && !options.headers && !options.body
    ? getCookieValue('ab_csrf') : null;
  if (!csrf) return requestApi<T>(path, options);
  options.signal?.throwIfAborted();
  const entry = currentRead(path, csrf) ?? startRead(path, csrf, true);
  entry.consumed = true;
  // Completed prefetches are consumed by the page, while concurrent readers
  // always use the same in-flight request. Mutations cannot reuse either.
  if (entry.ready) workspaceReads.delete(path);
  try {
    const value = await readWithSignal(entry.promise, options.signal);
    if (entry.controller.signal.aborted || csrf !== getCookieValue('ab_csrf')) {
      throw new DOMException('Workspace changed', 'AbortError');
    }
    return value as T;
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 401 && error.code === 'UNAUTHORIZED') {
      window.dispatchEvent(new Event('actionbridge:session-rejected'));
    }
    throw error;
  }
}

async function requestApi<T = unknown>(
  path: string,
  options: RequestInit = {},
  notifySessionRejected = true
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (!path.startsWith('/api/') || path.includes('\\') || path.startsWith('//')) {
    throw new ApiClientError({ status: 400, code: 'INVALID_API_PATH', message: 'Invalid application API request.' });
  }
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

  const read = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const timeout = AbortSignal.timeout(read ? READ_TIMEOUT_MS : 120_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let res: Response;
  let body: string;
  // Actions that call another app can be slow for their own reasons, so only reads and sign-in count.
  const settled = read || path.startsWith('/api/auth/') ? watchForSlowServer() : () => {};
  try {
    res = await fetch(path, {
      ...options, method, headers, signal,
      cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    });
    body = await res.text();
  } catch (error) {
    // Caller cancellation is distinct from network/timeout failure.
    if (options.signal?.aborted) throw error;
    throw new ApiClientError({
      status: timeout.aborted ? 408 : 503,
      code: timeout.aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: read ? 'The server did not respond. Check your connection and try again.'
        : 'The request result could not be confirmed. Verify the result before retrying.',
    });
  } finally {
    settled();
  }
  let json: any = null;
  if (body) {
    try { json = JSON.parse(body); }
    catch { /* Non-JSON upstream errors are handled below without exposing their body. */ }
  }
  if (res.ok && res.status !== 204 && method !== 'HEAD' && (json === null || typeof json !== 'object')) {
    throw new ApiClientError({ status: 502, code: 'INVALID_RESPONSE', message: 'The server returned an unexpected response. Try again shortly.' });
  }

  if (!res.ok) {
    const errObj = json?.error ?? {};
    if (notifySessionRejected && method === 'GET' && path.startsWith('/api/') && path.split('?')[0] !== '/api/auth/me'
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
