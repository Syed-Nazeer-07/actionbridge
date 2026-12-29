import { redactSecrets, redactString } from './redaction.js';

export type ErrorCode =
  | 'CONFIG_ERROR'
  | 'CRYPTO_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'FORBIDDEN_SCOPE'
  | 'CSRF_INVALID'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'SSRF_BLOCKED'
  | 'RATE_LIMITED'
  | 'QUOTA_EXHAUSTED'
  | 'CONNECTION_NOT_READY'
  | 'TOKEN_REFRESH_FAILED'
  | 'TOKEN_REVOKED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_INVALID'
  | 'IDEMPOTENCY_CONFLICT'
  | 'UPSTREAM_ERROR'
  | 'TIMEOUT'
  | 'INTERNAL_ERROR';

export interface AppErrorOptions {
  code: ErrorCode;
  statusCode: number;
  safeMessage: string;
  internalDetails?: unknown;
  retryable?: boolean;
  retryAfterSeconds?: number;
  metadata?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly safeMessage: string;
  readonly internalDetails?: unknown;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly metadata?: Record<string, unknown>;

  constructor(options: AppErrorOptions) {
    super(redactString(options.safeMessage));
    this.name = 'AppError';
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.safeMessage = redactString(options.safeMessage);
    this.internalDetails = options.internalDetails ? redactSecrets(options.internalDetails) : undefined;
    this.retryable = options.retryable ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.metadata = options.metadata ? redactSecrets(options.metadata) : undefined;
  }
}

export class ProviderError extends AppError {
  readonly provider: string;
  readonly upstreamStatus?: number;
  readonly upstreamCode?: string;

  constructor(
    options: AppErrorOptions & {
      provider: string;
      upstreamStatus?: number;
      upstreamCode?: string;
    }
  ) {
    super(options);
    this.name = 'ProviderError';
    this.provider = options.provider;
    this.upstreamStatus = options.upstreamStatus;
    this.upstreamCode = options.upstreamCode;
  }
}

export function toSafeErrorPayload(err: unknown): {
  statusCode: number;
  body: {
    error: {
      code: string;
      message: string;
      retryable?: boolean;
      retryAfterSeconds?: number;
      metadata?: Record<string, unknown>;
    };
  };
} {
  if (err instanceof AppError) {
    return {
      statusCode: err.statusCode,
      body: {
        error: {
          code: err.code,
          message: err.safeMessage,
          ...(err.retryable ? { retryable: true } : {}),
          ...(err.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: err.retryAfterSeconds }
            : {}),
          ...(err.metadata ? { metadata: err.metadata } : {}),
        },
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred.',
      },
    },
  };
}
