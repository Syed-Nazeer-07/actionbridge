import { isCustomProvider, PROVIDER_IDS } from '@actionbridge/shared';

export const PERMISSION_PROFILE_IDS = [
  'research_assistant',
  'coding_assistant',
  'personal_assistant',
  'content_creator',
  'restricted_assistant',
  'custom',
] as const;

export type PermissionProfileId = (typeof PERMISSION_PROFILE_IDS)[number];

export interface ProfileCatalogTool {
  name: string;
  title: string;
  provider: string;
  actionType: 'read' | 'write' | 'destructive';
  requiresApprovalByDefault: boolean;
  requiredScopes: string[];
}

export interface ResolvedPermissionProfile {
  id: PermissionProfileId;
  name: string;
  description: string;
  scopes: Array<'mcp:read' | 'mcp:tools'>;
  allowedProviders: string[];
  allowedTools: string[] | null;
  toolMode: 'inherit' | 'selected';
  maxCallsPerMinute: number;
  matchingToolCount: number;
  destructiveBlocked: boolean;
}

interface ProfileBlueprint {
  id: PermissionProfileId;
  name: string;
  description: string;
  scopes: Array<'mcp:read' | 'mcp:tools'>;
  allowedProviders: readonly string[];
  nonDestructiveOnly: boolean;
  explicitEmpty?: boolean;
  maxCallsPerMinute: number;
}

const PROFILE_BLUEPRINTS: readonly ProfileBlueprint[] = [
  {
    id: 'research_assistant',
    name: 'Research assistant',
    description: 'Read-only access to documents, code, mail, chat, and video research.',
    scopes: ['mcp:read'],
    allowedProviders: ['notion', 'google-drive', 'google-docs', 'dropbox', 'figma', 'github', 'gmail', 'outlook', 'slack', 'youtube'],
    nonDestructiveOnly: false,
    maxCallsPerMinute: 60,
  },
  {
    id: 'coding_assistant',
    name: 'Coding assistant',
    description: 'Read and write access for GitHub, deployments, and issue tracking without destructive actions.',
    scopes: ['mcp:tools'],
    allowedProviders: ['github', 'gitlab', 'supabase', 'render', 'vercel', 'netlify', 'railway', 'linear', 'jira', 'figma'],
    nonDestructiveOnly: true,
    maxCallsPerMinute: 60,
  },
  {
    id: 'personal_assistant',
    name: 'Personal assistant',
    description: 'Calendar, email, tasks, notes, and Telegram messaging with destructive actions blocked.',
    scopes: ['mcp:tools'],
    allowedProviders: ['google-calendar', 'google-docs', 'google-meet', 'google-forms', 'gmail', 'outlook', 'todoist', 'asana', 'notion', 'telegram', 'zoom'],
    nonDestructiveOnly: true,
    maxCallsPerMinute: 45,
  },
  {
    id: 'content_creator',
    name: 'Content creator',
    description: 'YouTube, Drive, Notion, Discord, and Slack publishing without destructive actions.',
    scopes: ['mcp:tools'],
    allowedProviders: ['youtube', 'spotify', 'google-drive', 'dropbox', 'figma', 'notion', 'discord', 'slack'],
    nonDestructiveOnly: true,
    maxCallsPerMinute: 45,
  },
  {
    id: 'restricted_assistant',
    name: 'Restricted assistant',
    description: 'Zero actions selected by default — explicitly opt in to only the tools this client needs.',
    scopes: ['mcp:read'],
    allowedProviders: PROVIDER_IDS,
    nonDestructiveOnly: false,
    explicitEmpty: true,
    maxCallsPerMinute: 20,
  },
  {
    id: 'custom',
    name: 'Custom',
    description: 'Fully configurable read-only starting point across all built-in apps.',
    scopes: ['mcp:read'],
    allowedProviders: PROVIDER_IDS,
    nonDestructiveOnly: false,
    maxCallsPerMinute: 60,
  },
];

const BLUEPRINT_MAP = new Map<PermissionProfileId, ProfileBlueprint>(
  PROFILE_BLUEPRINTS.map((blueprint) => [blueprint.id, blueprint])
);

export function resolvePermissionProfile(
  profileId: PermissionProfileId,
  catalogTools: readonly ProfileCatalogTool[]
): ResolvedPermissionProfile {
  const blueprint = BLUEPRINT_MAP.get(profileId);
  if (!blueprint) {
    throw new Error(`Unknown permission profile: ${profileId}`);
  }

  const allowedProviders = [...blueprint.allowedProviders];
  const providerSet = new Set(allowedProviders);
  const hasWrite = blueprint.scopes.includes('mcp:tools');

  let allowedTools: string[] | null = null;
  let destructiveBlocked = !hasWrite;

  if (blueprint.explicitEmpty) {
    allowedTools = [];
    destructiveBlocked = true;
  } else if (blueprint.nonDestructiveOnly) {
    const toolsInProviders = catalogTools.filter((tool) => providerSet.has(tool.provider));
    const hasDestructive = toolsInProviders.some((tool) => tool.actionType === 'destructive');
    if (hasDestructive) {
      allowedTools = toolsInProviders
        .filter((tool) => tool.actionType !== 'destructive')
        .map((tool) => tool.name)
        .sort();
    }
    destructiveBlocked = true;
  }

  const matchingToolCount = catalogTools.filter((tool) => {
    if (!providerSet.has(tool.provider)) return false;
    if (allowedTools !== null && !allowedTools.includes(tool.name)) return false;
    if (!hasWrite && tool.actionType !== 'read') return false;
    return true;
  }).length;

  return {
    id: blueprint.id,
    name: blueprint.name,
    description: blueprint.description,
    scopes: [...blueprint.scopes],
    allowedProviders,
    allowedTools,
    toolMode: allowedTools === null ? 'inherit' : 'selected',
    maxCallsPerMinute: blueprint.maxCallsPerMinute,
    matchingToolCount,
    destructiveBlocked,
  };
}

export function listPermissionProfiles(
  catalogTools: readonly ProfileCatalogTool[]
): ResolvedPermissionProfile[] {
  return PERMISSION_PROFILE_IDS.map((id) => resolvePermissionProfile(id, catalogTools));
}

export type SimulationDecision = 'allowed' | 'approval_required' | 'blocked';

export type SimulationRuleSource =
  | 'endpoint'
  | 'client_token'
  | 'tool_policy'
  | 'provider_connection'
  | 'approval_gate';

export type SimulationRuleCode =
  | 'ENDPOINT_DISABLED'
  | 'ENDPOINT_PROVIDER_BLOCKED'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'TOKEN_PROVIDER_BLOCKED'
  | 'TOKEN_TOOL_BLOCKED'
  | 'TOKEN_SCOPE_INSUFFICIENT'
  | 'TOOL_POLICY_DISABLED'
  | 'PROVIDER_NOT_CONNECTED'
  | 'PROVIDER_SCOPE_MISSING'
  | 'APPROVAL_GATE_ENDPOINT_WRITES'
  | 'APPROVAL_GATE_TOOL_POLICY'
  | 'APPROVAL_GATE_DEFAULT'
  | 'ALLOWED';

export interface SimulatedPermissionResult {
  toolName: string;
  title: string;
  provider: string;
  providerDisplayName: string;
  actionType: 'read' | 'write' | 'destructive';
  decision: SimulationDecision;
  ruleCode: SimulationRuleCode;
  ruleSource: SimulationRuleSource;
  explanation: string;
  connectionReady: boolean;
  effectiveCallLimit: number;
  remediationHref?: string;
  remediationLabel?: string;
}

export interface SimulateToolPermissionInput {
  tool: ProfileCatalogTool;
  providerDisplayName: string;
  endpoint: {
    enabled: boolean;
    allowedProviders: string[];
    requireApprovalForWrites: boolean;
  } | null;
  policy: {
    enabled: boolean;
    requireApproval: boolean;
    maxCallsPerMinute: number;
  } | null;
  credential: {
    available: boolean;
    unavailableReason?: string;
    wrongEndpoint?: boolean;
    scopes: string[];
    allowedProviders: string[];
    allowedTools: string[] | null;
    maxCallsPerMinute: number | null;
  };
  connection: {
    status: string;
    scopes: string[];
  } | null;
  scopeCheck: {
    ok: boolean;
    missingScopes: string[];
  };
  includeConnectionChecks: boolean;
}

/**
 * Pure read-only mirror of ToolExecutionEngine.executeTool gate evaluation order.
 * Never mutates rate windows, approvals, logs, or external provider state.
 */
export function simulateToolPermission(
  input: SimulateToolPermissionInput
): SimulatedPermissionResult {
  const {
    tool,
    providerDisplayName,
    endpoint,
    policy,
    credential,
    connection,
    scopeCheck,
    includeConnectionChecks,
  } = input;

  const isHttp = tool.provider === 'http';
  const connectionReady = isHttp
    ? true
    : Boolean(connection && connection.status === 'connected' && scopeCheck.ok);

  const policyLimit = policy?.maxCallsPerMinute ?? 30;
  const effectiveCallLimit =
    credential.maxCallsPerMinute !== null
      ? Math.min(credential.maxCallsPerMinute, policyLimit)
      : policyLimit;

  const base = {
    toolName: tool.name,
    title: tool.title,
    provider: tool.provider,
    providerDisplayName,
    actionType: tool.actionType,
    connectionReady,
    effectiveCallLimit,
  };

  // 1. Endpoint enabled & provider allowlist
  if (!endpoint || !endpoint.enabled) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'ENDPOINT_DISABLED',
      ruleSource: 'endpoint',
      explanation: !endpoint
        ? 'No MCP endpoint is configured for this workspace.'
        : 'This MCP endpoint is currently disabled.',
      remediationLabel: 'Enable endpoint in Rules',
    };
  }

  if (
    !isCustomProvider(tool.provider) &&
    endpoint.allowedProviders.length > 0 &&
    !endpoint.allowedProviders.includes(tool.provider)
  ) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'ENDPOINT_PROVIDER_BLOCKED',
      ruleSource: 'endpoint',
      explanation: `${providerDisplayName} is blocked by your endpoint-wide app allowlist.`,
      remediationLabel: 'Allow app in Rules',
    };
  }

  // 2. Credential availability, allowlists & scopes
  if (!credential.available) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'CREDENTIAL_UNAVAILABLE',
      ruleSource: 'client_token',
      explanation:
        credential.unavailableReason ??
        (credential.wrongEndpoint
          ? 'This client token belongs to a different MCP endpoint.'
          : 'This client token is revoked, expired, or unavailable.'),
    };
  }

  if (
    credential.allowedProviders.length > 0 &&
    !credential.allowedProviders.includes(tool.provider)
  ) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'TOKEN_PROVIDER_BLOCKED',
      ruleSource: 'client_token',
      explanation: `${providerDisplayName} is not included in this profile or token's allowed apps.`,
    };
  }

  if (credential.allowedTools !== null && !credential.allowedTools.includes(tool.name)) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'TOKEN_TOOL_BLOCKED',
      ruleSource: 'client_token',
      explanation:
        credential.allowedTools.length === 0
          ? 'Restricted allowlist has zero actions selected, blocking every action.'
          : `"${tool.title}" is not included in this profile or token's selected action allowlist.`,
    };
  }

  const hasWrite =
    credential.scopes.includes('mcp:tools') || credential.scopes.includes('mcp:write');
  const hasRead = hasWrite || credential.scopes.includes('mcp:read');
  if (tool.actionType === 'read' ? !hasRead : !hasWrite) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'TOKEN_SCOPE_INSUFFICIENT',
      ruleSource: 'client_token',
      explanation:
        tool.actionType === 'read'
          ? 'Credential lacks read scope (mcp:read or mcp:tools).'
          : `Read-only scope (mcp:read) blocks ${tool.actionType} actions.`,
    };
  }

  // 3. Endpoint tool policy gate
  if (!policy || !policy.enabled) {
    return {
      ...base,
      decision: 'blocked',
      ruleCode: 'TOOL_POLICY_DISABLED',
      ruleSource: 'tool_policy',
      explanation: `"${tool.title}" is disabled in your endpoint Rules.`,
      remediationLabel: 'Enable action in Rules',
    };
  }

  // 4. Provider connection & OAuth scope gate (optional live check)
  if (includeConnectionChecks && !isHttp) {
    if (!connection || connection.status !== 'connected') {
      return {
        ...base,
        decision: 'blocked',
        ruleCode: 'PROVIDER_NOT_CONNECTED',
        ruleSource: 'provider_connection',
        explanation: connection
          ? `${providerDisplayName} connection status is "${connection.status}". Reconnect in Apps.`
          : `${providerDisplayName} is not connected. Connect it in Apps first.`,
        remediationHref: `/integrations?app=${encodeURIComponent(tool.provider)}`,
        remediationLabel: `Connect ${providerDisplayName}`,
      };
    }

    if (!scopeCheck.ok) {
      return {
        ...base,
        decision: 'blocked',
        ruleCode: 'PROVIDER_SCOPE_MISSING',
        ruleSource: 'provider_connection',
        explanation: `${providerDisplayName} connection lacks required scope(s): ${scopeCheck.missingScopes.join(', ')}.`,
        remediationHref: `/integrations?app=${encodeURIComponent(tool.provider)}`,
        remediationLabel: `Reconnect ${providerDisplayName}`,
      };
    }
  }

  // 5. Server-enforced approval gate
  const endpointWriteApproval =
    Boolean(endpoint.requireApprovalForWrites) && tool.actionType !== 'read';
  if (endpointWriteApproval && !policy.requireApproval) {
    return {
      ...base,
      decision: 'approval_required',
      ruleCode: 'APPROVAL_GATE_ENDPOINT_WRITES',
      ruleSource: 'approval_gate',
      explanation:
        'Endpoint rule "Always ask before any write" requires human approval before execution.',
    };
  }

  if (policy.requireApproval) {
    if (tool.requiresApprovalByDefault) {
      return {
        ...base,
        decision: 'approval_required',
        ruleCode: 'APPROVAL_GATE_DEFAULT',
        ruleSource: 'approval_gate',
        explanation: `${tool.actionType === 'destructive' ? 'Destructive' : 'Consequential'} action requires human approval by default.`,
      };
    }
    return {
      ...base,
      decision: 'approval_required',
      ruleCode: 'APPROVAL_GATE_TOOL_POLICY',
      ruleSource: 'approval_gate',
      explanation: 'Tool policy is set to Ask before running this action.',
    };
  }

  return {
    ...base,
    decision: 'allowed',
    ruleCode: 'ALLOWED',
    ruleSource: 'tool_policy',
    explanation:
      includeConnectionChecks || isHttp
        ? `Allowed directly by endpoint rules, credential policy, and ${providerDisplayName} scopes.`
        : `Allowed by endpoint rules and credential policy (live ${providerDisplayName} connection check skipped).`,
  };
}
