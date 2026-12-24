export const PROVIDER_IDS = [
  'youtube',
  'github',
  'notion',
  'slack',
  'google-calendar',
  'discord',
  'todoist',
  'google-drive',
  'vercel','netlify','railway','linear','trello','jira','gmail','outlook',
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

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
  | 'webhook_slack';

export type WorkflowRunStatus = 'queued' | 'running' | 'retrying' | 'awaiting_approval' | 'succeeded' | 'failed' | 'needs_review' | 'reconciled';

export type WorkflowStepType = 'action' | 'transform' | 'condition';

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
  allowAutomatedWrite?: boolean;
  requireRunApproval?: boolean;
  inputMapping: Record<string, unknown>;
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

export type WorkflowStep = WorkflowActionStep | WorkflowTransformStep | WorkflowConditionStep;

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
