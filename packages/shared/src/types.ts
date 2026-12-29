export const PROVIDER_IDS = [
  'youtube',
  'github',
  'notion',
  'slack',
  'google-calendar',
  'discord',
  'todoist',
  'google-drive',
  'vercel','netlify','railway','linear','trello','jira','gmail','outlook','telegram',
  'supabase','render','google-docs','spotify','microsoft-teams','gitlab','google-meet','dropbox','asana','figma','google-forms','zoom',
] as const;

export type BuiltInProviderId = (typeof PROVIDER_IDS)[number];

/** A remote MCP server the account added itself, such as `mcp-linear-3fa2`. */
export type CustomProviderId = `mcp-${string}`;
/** `http` is the automation HTTP step, not a connectable app. */
export type ProviderId = BuiltInProviderId | CustomProviderId | 'http';
export const CUSTOM_PROVIDER_PATTERN = /^mcp-[a-z0-9-]{1,32}$/;
export const isCustomProvider = (id: string): boolean => id.startsWith('mcp-');

export type AuthMethod = 'oauth2' | 'github_app' | 'pat' | 'api_key' | 'bot_token';

export type ActionType = 'read' | 'write' | 'destructive';

export type ConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'expired'
  | 'revoked'
  | 'needs_reauth'
  | 'error';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'consumed' | 'expired';

export type ExecutionLogStatus =
  | 'success'
  | 'failed'
  | 'denied'
  | 'approval_required'
  | 'rate_limited';

export type ExecutionSource = 'mcp' | 'explorer' | 'workflow';

export type WorkflowTriggerType =
  | 'manual'
  | 'schedule'
  | 'webhook_github'
  | 'webhook_slack'
  | 'webhook_incoming';

export type WorkflowRunStatus = 'queued' | 'running' | 'retrying' | 'awaiting_approval' | 'succeeded' | 'failed' | 'needs_review' | 'reconciled';

export type WorkflowStepType = 'action' | 'transform' | 'condition' | 'http';

export const HTTP_STEP_METHODS = ['GET', 'POST', 'PUT', 'PATCH'] as const;
export type HttpStepMethod = (typeof HTTP_STEP_METHODS)[number];
/** The host of an HTTP step is typed by its author; variables may only follow it. */
export const HTTP_STEP_URL = /^https:\/\/[^/?#{}\\@\s]+(?=[/?#]|$)/;

export interface ConditionRule {
  path: string;
  operator: 'equals' | 'not_equals' | 'contains' | 'gt' | 'lt' | 'exists';
  value?: unknown;
}

export interface WorkflowActionStep {
  id: string;
  name: string;
  type: 'action';
  provider: ProviderId;
  toolName: string;
  /** Path to a stable source item ID for a scheduled write. */
  deduplicateBy?: string;
  allowAutomatedWrite?: boolean;
  requireRunApproval?: boolean;
  inputMapping: Record<string, unknown>;
}

export interface WorkflowHttpStep {
  id: string;
  name: string;
  type: 'http';
  method: HttpStepMethod;
  url: string;
  body?: unknown;
  useKey?: boolean;
  allowAutomatedWrite?: boolean;
  requireRunApproval?: boolean;
}

export interface WorkflowTransformStep {
  id: string;
  name: string;
  type: 'transform';
  outputTemplate: Record<string, unknown>;
}

export interface WorkflowConditionStep {
  id: string;
  name: string;
  type: 'condition';
  rules: ConditionRule[];
  matchMode: 'all' | 'any';
  onFalse: 'halt' | 'skip_next';
}

export type WorkflowStep = WorkflowActionStep | WorkflowTransformStep | WorkflowConditionStep | WorkflowHttpStep;

export interface WorkflowRetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffType: 'exponential' | 'fixed';
}

export interface ToolCatalogItem {
  name: string;
  title: string;
  description: string;
  provider: ProviderId;
  actionType: ActionType;
  requiredScopes: string[];
  requiresApprovalByDefault: boolean;
  idempotent: boolean;
  inputJsonSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}
