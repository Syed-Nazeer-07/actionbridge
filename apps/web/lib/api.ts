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

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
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
    if (method === 'GET' && path.startsWith('/api/') && path !== '/api/auth/me'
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
