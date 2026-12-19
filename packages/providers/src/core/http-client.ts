import { ProviderError } from '@actionbridge/shared';

export type FetchBody = NonNullable<RequestInit['body']>;

export interface HttpRequestOptions {
  provider: string;
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: FetchBody | Record<string, unknown>;
  timeoutMs?: number;
  redirect?: RequestInit['redirect'];
  maxRetries?: number;
  idempotentRequest?: boolean;
  fetchImpl?: typeof fetch;
}

export interface HttpJsonResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T;
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const numeric = Number(headerValue);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(1, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function requestProviderJson<T = unknown>(
  options: HttpRequestOptions
): Promise<HttpJsonResponse<T>> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const method = options.method ?? 'GET';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const isRetryableMethod = method === 'GET' || options.idempotentRequest === true;
  const maxRetries = options.maxRetries ?? (isRetryableMethod ? 2 : 0);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers ?? {}),
  };

  let requestBody: FetchBody | undefined;
  if (
    options.body !== undefined &&
    typeof options.body === 'object' &&
    !(options.body instanceof ArrayBuffer) &&
    !(options.body instanceof Uint8Array) &&
    !(options.body instanceof URLSearchParams) &&
    !(options.body instanceof Blob)
  ) {
    if (!headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    requestBody = JSON.stringify(options.body);
  } else {
    requestBody = options.body as FetchBody | undefined;
  }

  let attempt = 0;

  while (true) {
    attempt += 1;
    let response: Response;
    try {
      response = await fetchFn(options.url, {
        method,
        headers,
        body: requestBody,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: options.redirect,
      });
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      if (attempt <= maxRetries && isRetryableMethod) {
        await sleep(Math.min(2000, 250 * 2 ** (attempt - 1)));
        continue;
      }
      throw new ProviderError({
        provider: options.provider,
        code: isTimeout ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        statusCode: isTimeout ? 504 : 502,
        safeMessage: isTimeout
          ? `${options.provider} API request timed out after ${timeoutMs}ms.`
          : `Failed to reach ${options.provider} API.`,
        internalDetails: err instanceof Error ? err.message : String(err),
        retryable: true,
      });
    }

    const rawText = await response.text();
    let parsed: unknown = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    if (response.ok) {
      return {
        status: response.status,
        headers: response.headers,
        data: parsed as T,
      };
    }

    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'));
    const isTransient =
      response.status === 429 ||
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504;

    if (isTransient && attempt <= maxRetries && isRetryableMethod) {
      const waitMs = retryAfterSeconds
        ? Math.min(retryAfterSeconds * 1000, 5_000)
        : Math.min(2_500, 300 * 2 ** (attempt - 1));
      await sleep(waitMs);
      continue;
    }

    throw normalizeHttpFailure(options.provider, response.status, parsed, retryAfterSeconds);
  }
}

export function normalizeHttpFailure(
  provider: string,
  status: number,
  body: unknown,
  retryAfterSeconds?: number
): ProviderError {
  const upstreamMessage = extractErrorMessage(body);
  const upstreamCode = extractErrorCode(body);

  if (status === 401) {
    return new ProviderError({
      provider,
      upstreamStatus: status,
      upstreamCode,
      code: 'UNAUTHORIZED',
      statusCode: 401,
      safeMessage: `${provider} credentials were rejected or expired. Please reconnect ${provider}.`,
      internalDetails: body,
    });
  }

  if (status === 403) {
    const lower = `${upstreamCode ?? ''} ${upstreamMessage ?? ''}`.toLowerCase();
    if (lower.includes('quota') || lower.includes('ratelimit')) {
      return new ProviderError({
        provider,
        upstreamStatus: status,
        upstreamCode,
        code: 'QUOTA_EXHAUSTED',
        statusCode: 429,
        safeMessage: `${provider} API quota exceeded. ${upstreamMessage ?? 'Try again later.'}`,
        internalDetails: body,
        retryable: true,
        retryAfterSeconds,
      });
    }
    return new ProviderError({
      provider,
      upstreamStatus: status,
      upstreamCode,
      code: 'FORBIDDEN_SCOPE',
      statusCode: 403,
      safeMessage: `${provider} denied access: ${upstreamMessage ?? 'missing permissions or resource not shared.'}`,
      internalDetails: body,
    });
  }

  if (status === 404) {
    return new ProviderError({
      provider,
      upstreamStatus: status,
      upstreamCode,
      code: 'NOT_FOUND',
      statusCode: 404,
      safeMessage: `${provider} resource not found: ${upstreamMessage ?? 'verify the ID or path.'}`,
      internalDetails: body,
    });
  }

  if (status === 429) {
    return new ProviderError({
      provider,
      upstreamStatus: status,
      upstreamCode,
      code: 'RATE_LIMITED',
      statusCode: 429,
      safeMessage: `${provider} rate limit reached. Please retry after ${retryAfterSeconds ?? 60} seconds.`,
      internalDetails: body,
      retryable: true,
      retryAfterSeconds: retryAfterSeconds ?? 60,
    });
  }

  if (status >= 400 && status < 500) {
    return new ProviderError({
      provider,
      upstreamStatus: status,
      upstreamCode,
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      safeMessage: `${provider} rejected the request: ${upstreamMessage ?? `HTTP ${status}`}`,
      internalDetails: body,
    });
  }

  return new ProviderError({
    provider,
    upstreamStatus: status,
    upstreamCode,
    code: 'UPSTREAM_ERROR',
    statusCode: 502,
    safeMessage: `${provider} returned an upstream error (HTTP ${status}).`,
    internalDetails: body,
    retryable: status >= 500,
  });
}

function extractErrorMessage(body: unknown): string | undefined {
  if (!body) return undefined;
  if (typeof body === 'string') return body.slice(0, 220);
  if (typeof body !== 'object') return undefined;
  const obj = body as Record<string, unknown>;
  if (typeof obj.message === 'string') return obj.message;
  if (typeof obj.error === 'string') return obj.error;
  if (obj.error && typeof obj.error === 'object') {
    const nested = obj.error as Record<string, unknown>;
    if (typeof nested.message === 'string') return nested.message;
  }
  return undefined;
}

function extractErrorCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const obj = body as Record<string, unknown>;
  if (typeof obj.code === 'string') return obj.code;
  if (typeof obj.error === 'string') return obj.error;
  if (obj.error && typeof obj.error === 'object') {
    const nested = obj.error as Record<string, unknown>;
    if (typeof nested.status === 'string') return nested.status;
    if (Array.isArray(nested.errors) && nested.errors[0] && typeof nested.errors[0] === 'object') {
      const reason = (nested.errors[0] as Record<string, unknown>).reason;
      if (typeof reason === 'string') return reason;
    }
  }
  return undefined;
}
