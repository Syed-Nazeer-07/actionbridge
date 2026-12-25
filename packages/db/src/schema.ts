import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  ActionType,
  ApprovalStatus,
  AuthMethod,
  ConnectionStatus,
  ExecutionLogStatus,
  ExecutionSource,
  ProviderId,
  WorkflowRetryPolicy,
  WorkflowRunStatus,
  WorkflowStep,
  WorkflowStepType,
  WorkflowTriggerType,
} from '@actionbridge/shared';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  googleSubject: text('google_subject').unique(),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const googleSigninStates = pgTable('google_signin_states', {
  stateHash: text('state_hash').primaryKey(),
  browserHash: text('browser_hash').notNull(),
  envelope: text('envelope').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfToken: text('csrf_token').notNull(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)]
);

export const providerConnections = pgTable(
  'provider_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<ProviderId>().notNull(),
    authMethod: text('auth_method').$type<AuthMethod>().notNull(),
    status: text('status').$type<ConnectionStatus>().notNull(),
    externalAccountId: text('external_account_id'),
    externalAccountName: text('external_account_name'),
    externalAccountEmail: text('external_account_email'),
    scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
    encryptedAccessToken: text('encrypted_access_token'),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    encryptionKeyVersion: integer('encryption_key_version').default(1).notNull(),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    lastHealthCheckAt: timestamp('last_health_check_at', { withTimezone: true }),
    lastErrorCode: text('last_error_code'),
    lastErrorMessage: text('last_error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('provider_connections_user_provider_idx').on(table.userId, table.provider),
    index('provider_connections_user_idx').on(table.userId),
  ]
);

export const oauthStates = pgTable(
  'oauth_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<ProviderId>().notNull(),
    stateHash: text('state_hash').notNull().unique(),
    codeVerifierEncrypted: text('code_verifier_encrypted').notNull(),
    requestedScopes: jsonb('requested_scopes').$type<string[]>().default([]).notNull(),
    redirectPath: text('redirect_path'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('oauth_states_user_idx').on(table.userId)]
);

export const mcpEndpoints = pgTable(
  'mcp_endpoints',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    allowedProviders: jsonb('allowed_providers').$type<ProviderId[]>().default([]).notNull(),
    requireApprovalForWrites: boolean('require_approval_for_writes').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('mcp_endpoints_user_idx').on(table.userId)]
);

export const mcpOauthClients = pgTable('mcp_oauth_clients', {
  id: uuid('id').defaultRandom().primaryKey(),
  clientId: text('client_id').notNull().unique(),
  clientSecretHash: text('client_secret_hash'),
  clientName: text('client_name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().default([]).notNull(),
  grantTypes: jsonb('grant_types').$type<string[]>().default(['authorization_code']).notNull(),
  scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const mcpOauthCodes = pgTable(
  'mcp_oauth_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    codeHash: text('code_hash').notNull().unique(),
    clientId: text('client_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => mcpEndpoints.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull(),
    resource: text('resource').notNull(),
    scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('mcp_oauth_codes_user_idx').on(table.userId)]
);

export const mcpAccessTokens = pgTable(
  'mcp_access_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => mcpEndpoints.id, { onDelete: 'cascade' }),
    clientId: text('client_id'),
    name: text('name').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    issuer: text('issuer').notNull(),
    audience: text('audience').notNull(),
    scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
    allowedProviders: jsonb('allowed_providers').$type<ProviderId[]>().default([]).notNull(),
    // null inherits endpoint policies; [] explicitly allows no tools.
    allowedTools: jsonb('allowed_tools').$type<string[]>(),
    maxCallsPerMinute: integer('max_calls_per_minute'),
    rateWindowStartedAt: timestamp('rate_window_started_at', { withTimezone: true }),
    rateWindowCount: integer('rate_window_count').default(0).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('mcp_access_tokens_user_idx').on(table.userId),
    index('mcp_access_tokens_endpoint_idx').on(table.endpointId),
  ]
);

export const toolPolicies = pgTable(
  'tool_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => mcpEndpoints.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<ProviderId>().notNull(),
    toolName: text('tool_name').notNull(),
    enabled: boolean('enabled').default(false).notNull(),
    requireApproval: boolean('require_approval').default(false).notNull(),
    maxCallsPerMinute: integer('max_calls_per_minute').default(30).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('tool_policies_endpoint_tool_idx').on(table.endpointId, table.toolName),
    index('tool_policies_user_idx').on(table.userId),
  ]
);

export const actionApprovals = pgTable(
  'action_approvals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id').references(() => mcpEndpoints.id, { onDelete: 'set null' }),
    provider: text('provider').$type<ProviderId>().notNull(),
    toolName: text('tool_name').notNull(),
    riskLevel: text('risk_level').$type<ActionType>().notNull(),
    argumentsHash: text('arguments_hash').notNull(),
    argumentsPreview: jsonb('arguments_preview').$type<Record<string, unknown>>().default({}).notNull(),
    summary: text('summary').notNull(),
    status: text('status').$type<ApprovalStatus>().default('pending').notNull(),
    requestedBySource: text('requested_by_source').$type<ExecutionSource>().notNull(),
    mcpTokenId: uuid('mcp_token_id').references(() => mcpAccessTokens.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('action_approvals_user_status_idx').on(table.userId, table.status),
    index('action_approvals_created_idx').on(table.createdAt),
  ]
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    keyHash: text('key_hash').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status').notNull(),
    responsePayload: jsonb('response_payload').$type<Record<string, unknown>>().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idempotency_keys_user_tool_key_idx').on(table.userId, table.toolName, table.keyHash),
  ]
);

export const executionLogs = pgTable(
  'execution_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: text('source').$type<ExecutionSource>().notNull(),
    endpointId: uuid('endpoint_id').references(() => mcpEndpoints.id, { onDelete: 'set null' }),
    mcpTokenId: uuid('mcp_token_id').references(() => mcpAccessTokens.id, { onDelete: 'set null' }),
    workflowRunId: uuid('workflow_run_id'),
    provider: text('provider').$type<ProviderId>().notNull(),
    toolName: text('tool_name').notNull(),
    actionType: text('action_type').$type<ActionType>().notNull(),
    status: text('status').$type<ExecutionLogStatus>().notNull(),
    durationMs: integer('duration_ms').notNull(),
    requestSummary: jsonb('request_summary').$type<Record<string, unknown>>().default({}).notNull(),
    responseSummary: jsonb('response_summary').$type<Record<string, unknown>>(),
    errorCode: text('error_code'),
    safeErrorMessage: text('safe_error_message'),
    internalErrorDetails: jsonb('internal_error_details').$type<Record<string, unknown>>(),
    approvalId: uuid('approval_id'),
    correlationId: text('correlation_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('execution_logs_user_created_idx').on(table.userId, table.createdAt),
    index('execution_logs_provider_status_idx').on(table.provider, table.status),
  ]
);

export const workflows = pgTable(
  'workflows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    paused: boolean('paused').default(false).notNull(),
    triggerType: text('trigger_type').$type<WorkflowTriggerType>().notNull(),
    triggerConfig: jsonb('trigger_config').$type<Record<string, unknown>>().default({}).notNull(),
    steps: jsonb('steps').$type<WorkflowStep[]>().default([]).notNull(),
    retryPolicy: jsonb('retry_policy')
      .$type<WorkflowRetryPolicy>()
      .default({ maxAttempts: 3, backoffMs: 1000, backoffType: 'exponential' })
      .notNull(),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('workflows_user_idx').on(table.userId)]
);

// Separate ingress credential; not included in workflow JSON or provider tokens.
export const githubWebhookSubscriptions = pgTable('github_webhook_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workflowId: uuid('workflow_id').notNull().unique().references(()=>workflows.id,{onDelete:'cascade'}),
  userId: uuid('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),
  repositoryId: text('repository_id').notNull(),
  repositoryName: text('repository_name').notNull(),
  encryptedSecret: text('encrypted_secret').notNull(),
  encryptionKeyVersion: integer('encryption_key_version').notNull(),
  createdAt: timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
  lastVerifiedAt: timestamp('last_verified_at',{withTimezone:true}),
}, table=>[index('github_webhook_subscriptions_user_idx').on(table.userId)]);

export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    triggerSource: text('trigger_source').notNull(),
    triggerEventId: text('trigger_event_id'),
    definitionHash: text('definition_hash'),
    dispatchGeneration: integer('dispatch_generation').default(0).notNull(),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    reconciliationNote: text('reconciliation_note'),
    triggerPayload: jsonb('trigger_payload').$type<Record<string, unknown>>().default({}).notNull(),
    status: text('status').$type<WorkflowRunStatus>().notNull(),
    attempt: integer('attempt').default(1).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('workflow_runs_workflow_idx').on(table.workflowId, table.createdAt),
    index('workflow_runs_user_idx').on(table.userId),
    index('workflow_runs_dispatch_idx').on(table.status, table.id),
    uniqueIndex('workflow_runs_event_unique_idx').on(table.workflowId, table.triggerEventId),
  ]
);

export const workflowStepRuns = pgTable(
  'workflow_step_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workflowRunId: uuid('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    stepId: text('step_id').notNull(),
    stepIndex: integer('step_index').notNull(),
    stepType: text('step_type').$type<WorkflowStepType>().notNull(),
    status: text('status').notNull(),
    attempt: integer('attempt').default(1).notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    approvalHash: text('approval_hash'),
    approvalSummary: text('approval_summary'),
    approvalExpiresAt: timestamp('approval_expires_at', { withTimezone: true }),
    approvalDecidedAt: timestamp('approval_decided_at', { withTimezone: true }),
    approvalConsumedAt: timestamp('approval_consumed_at', { withTimezone: true }),
    inputSnapshot: jsonb('input_snapshot').$type<Record<string, unknown>>().default({}).notNull(),
    outputSnapshot: jsonb('output_snapshot').$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    durationMs: integer('duration_ms'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('workflow_step_runs_run_step_idx').on(table.workflowRunId, table.stepId),
  ]
);
