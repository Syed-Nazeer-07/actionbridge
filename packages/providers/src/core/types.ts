import type { z } from 'zod';
import type { ActionType, AuthMethod, ProviderId } from '@actionbridge/shared';

export interface DecryptedCredentials {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: Date | null;
  authMethod: AuthMethod;
  scopes: string[];
  metadata: Record<string, unknown>;
}

export interface ProviderTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date | null;
  scopes: string[];
  tokenType?: string;
  metadata?: Record<string, unknown>;
}

export interface ConnectionProfile {
  externalAccountId: string;
  externalAccountName: string;
  externalAccountEmail?: string | null;
  scopes?: string[];
  metadata?: Record<string, unknown>;
}

export interface HealthCheckResult {
  healthy: boolean;
  checkedAt: Date;
  latencyMs: number;
  statusCode?: number;
  errorCode?: string;
  message: string;
  accountName?: string;
}

export interface OAuthAuthorizeInput {
  state: string;
  codeChallenge: string;
  redirectUri: string;
  scopes: string[];
}

export interface OAuthCallbackInput {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface ProviderOAuthConfigStatus {
  oauthConfigured: boolean;
  missingEnvVars: string[];
  supportedAuthMethods: Array<{
    method: AuthMethod;
    label: string;
    description: string;
    recommended?: boolean;
  }>;
  defaultScopes: string[];
  optionalWriteScopes: string[];
}

export interface ToolExecutionContext {
  userId: string;
  connectionId: string;
  credentials: DecryptedCredentials;
  fetchImpl: typeof fetch;
  correlationId: string;
  env: NodeJS.ProcessEnv;
  /** Set for an approved HTTP step: the saved key that was approved. */
  approvedKey?: string | null;
}

export interface ToolDefinition<TInput extends z.ZodType = z.ZodType, TOutput = unknown> {
  name: string;
  title: string;
  description: string;
  provider: ProviderId;
  actionType: ActionType;
  requiredScopes: string[];
  /**
   * Optional alternative scope sets (e.g. an api_key public read tool can accept either 'api_key:public' or OAuth 'youtube.readonly')
   */
  acceptedScopeGroups?: string[][];
  requiresApprovalByDefault: boolean;
  idempotent: boolean;
  inputSchema: TInput;
  /** Set when the schema comes from a remote server rather than from `inputSchema`. */
  inputJsonSchema?: Record<string, unknown>;
  summarizeAction: (input: z.infer<TInput>) => string;
  execute: (input: z.infer<TInput>, ctx: ToolExecutionContext) => Promise<TOutput>;
}

export function defineTool<TInput extends z.ZodType, TOutput = unknown>(
  def: ToolDefinition<TInput, TOutput>
): ToolDefinition<any, any> {
  return def;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly description: string;
  readonly docsUrl: string;
  readonly supportsWebhooks: boolean;

  getOAuthConfigStatus(env?: NodeJS.ProcessEnv): ProviderOAuthConfigStatus;

  buildAuthorizeUrl?(input: OAuthAuthorizeInput, env?: NodeJS.ProcessEnv): string;
  exchangeCode?(
    input: OAuthCallbackInput,
    fetchImpl?: typeof fetch,
    env?: NodeJS.ProcessEnv
  ): Promise<ProviderTokenSet>;
  refreshToken?(
    refreshToken: string,
    fetchImpl?: typeof fetch,
    env?: NodeJS.ProcessEnv
  ): Promise<ProviderTokenSet>;
  revokeToken?(
    credentials: DecryptedCredentials,
    fetchImpl?: typeof fetch,
    env?: NodeJS.ProcessEnv
  ): Promise<void>;

  validateCredentials(
    credentials: DecryptedCredentials,
    fetchImpl?: typeof fetch,
    env?: NodeJS.ProcessEnv
  ): Promise<ConnectionProfile>;

  checkHealth(
    credentials: DecryptedCredentials,
    fetchImpl?: typeof fetch,
    env?: NodeJS.ProcessEnv
  ): Promise<HealthCheckResult>;

  verifyWebhookSignature?(params: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
    secret: string;
  }): boolean;

  getTools(): Array<ToolDefinition<any, any>>;
}
