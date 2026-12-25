import { z } from 'zod';
import { isCustomProvider, type ProviderId, type ToolCatalogItem } from '@actionbridge/shared';
import type { ProviderAdapter, ToolDefinition } from './types.js';

const SCOPE_IMPLICATIONS: Record<string, string[]> = {
  'https://www.googleapis.com/auth/youtube': [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube.force-ssl',
    'https://www.googleapis.com/auth/youtube.upload',
  ],
  'https://www.googleapis.com/auth/youtube.force-ssl': [
    'https://www.googleapis.com/auth/youtube.readonly',
  ],
  'https://www.googleapis.com/auth/calendar': [
    'https://www.googleapis.com/auth/calendar.readonly',
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.freebusy',
  ],
  'https://www.googleapis.com/auth/calendar.events': [
    'https://www.googleapis.com/auth/calendar.freebusy',
  ],
  repo: ['public_repo'],
};

export function expandGrantedScopes(scopes: string[]): Set<string> {
  const expanded = new Set<string>(scopes);
  for (const scope of scopes) {
    const implied = SCOPE_IMPLICATIONS[scope];
    if (implied) {
      for (const s of implied) {
        expanded.add(s);
      }
    }
  }
  return expanded;
}

export function hasRequiredScopes(
  tool: Pick<ToolDefinition, 'requiredScopes' | 'acceptedScopeGroups'>,
  grantedScopes: string[]
): { ok: boolean; missingScopes: string[] } {
  const expanded = expandGrantedScopes(grantedScopes);

  // Fine-grained PATs or internal integrations often carry a synthetic capability marker
  if (tool.acceptedScopeGroups && tool.acceptedScopeGroups.length > 0) {
    for (const group of tool.acceptedScopeGroups) {
      if (group.every((s) => expanded.has(s))) {
        return { ok: true, missingScopes: [] };
      }
    }
  }

  const missingScopes = tool.requiredScopes.filter((req) => !expanded.has(req));
  return {
    ok: missingScopes.length === 0,
    missingScopes,
  };
}

export function zodToJsonSchemaSafe(schema: z.ZodType): Record<string, unknown> {
  try {
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  } catch {
    return { type: 'object', additionalProperties: true };
  }
}

// Cache only static schema metadata, never user-specific connection or policy state.
function freezeCatalog(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeCatalog(child);
  Object.freeze(value);
}

export class ProviderRegistry {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();
  private readonly toolsByName = new Map<string, ToolDefinition<any, any>>();
  private readonly toolsByProvider = new Map<ProviderId, ToolDefinition<any, any>[]>();
  private readonly catalogByName = new Map<string, ToolCatalogItem>();

  registerAdapter(adapter: ProviderAdapter): void {
    if (this.adapters.has(adapter.id)) throw new Error('Duplicate provider registration: ' + adapter.id);
    const tools = adapter.getTools();
    const names = new Set<string>();
    for (const tool of tools) {
      if (this.toolsByName.has(tool.name) || names.has(tool.name) || tool.provider !== adapter.id) {
        throw new Error('Invalid or duplicate tool registration: ' + tool.name);
      }
      names.add(tool.name);
    }
    this.adapters.set(adapter.id, adapter);
    this.toolsByProvider.set(adapter.id, tools);
    for (const tool of tools) this.toolsByName.set(tool.name, tool);
  }

  /** A copy that also holds one account's own servers. The shared registry is never changed. */
  extend(adapters: ProviderAdapter[]): ProviderRegistry {
    if (!adapters.length) return this;
    this.listCatalog(); // fill the shared cache once, so copies reuse it
    const next = new ProviderRegistry();
    for (const [key, value] of this.adapters) next.adapters.set(key, value);
    for (const [key, value] of this.toolsByName) next.toolsByName.set(key, value);
    for (const [key, value] of this.toolsByProvider) next.toolsByProvider.set(key, value);
    for (const [key, value] of this.catalogByName) next.catalogByName.set(key, value);
    for (const adapter of adapters) next.registerAdapter(adapter);
    return next;
  }

  listProviders(): ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  getProvider(providerId: ProviderId): ProviderAdapter | undefined {
    return this.adapters.get(providerId);
  }

  getTool(toolName: string): ToolDefinition<any, any> | undefined {
    return this.toolsByName.get(toolName);
  }

  listTools(providerId?: ProviderId): ToolDefinition<any, any>[] {
    return providerId ? [...(this.toolsByProvider.get(providerId) ?? [])] : Array.from(this.toolsByName.values());
  }

  listCatalog(providerId?: ProviderId): ToolCatalogItem[] {
    return this.listTools(providerId).map((tool) => {
      const cached = this.catalogByName.get(tool.name);
      if (cached) return cached;
      const item: ToolCatalogItem = {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      provider: tool.provider,
      actionType: tool.actionType,
      requiredScopes: [...tool.requiredScopes],
      requiresApprovalByDefault: tool.requiresApprovalByDefault,
      idempotent: tool.idempotent,
      inputJsonSchema: tool.inputJsonSchema ?? zodToJsonSchemaSafe(tool.inputSchema),
      annotations: {
        readOnlyHint: tool.actionType === 'read',
        destructiveHint: tool.actionType === 'destructive',
        idempotentHint: tool.idempotent,
        openWorldHint: true,
      },
      };
      freezeCatalog(item);
      this.catalogByName.set(tool.name, item);
      return item;
    });
  }
}

// One discovery decision for the MCP server and the dashboard. A null tool
// selection inherits endpoint policy, whereas an empty list grants nothing.
export function toolAccess(
  tool: Pick<ToolDefinition, 'provider' | 'name' | 'actionType' | 'requiredScopes' | 'acceptedScopeGroups'>,
  endpoint: { enabled: boolean; allowedProviders: string[]; requireApprovalForWrites: boolean },
  policy: { enabled: boolean; requireApproval: boolean } | undefined,
  connection: { scopes: string[] } | undefined,
  agent?: { allowedTools: string[] | null; allowedProviders: string[]; scopes: string[] },
) {
  const write = tool.actionType !== 'read';
  if (!endpoint.enabled) return 'Endpoint disabled';
  // The endpoint's app list covers built-in apps. A custom server's actions are each off until turned on.
  if (!isCustomProvider(tool.provider) && endpoint.allowedProviders.length && !endpoint.allowedProviders.includes(tool.provider)) return 'Provider disabled';
  if (agent) {
    if (agent.allowedTools !== null && !agent.allowedTools.includes(tool.name)) return 'Outside tool selection';
    if (agent.allowedProviders.length && !agent.allowedProviders.includes(tool.provider)) return 'Outside provider selection';
    if (!agent.scopes.some(s => s === 'mcp:tools' || s === 'mcp:write' || (!write && s === 'mcp:read'))) return 'Missing agent scope';
  }
  if (!policy?.enabled) return 'Tool disabled';
  if (!connection) return 'Connect provider';
  if (!hasRequiredScopes(tool, connection.scopes).ok) return 'Missing provider scope';
  return policy.requireApproval || (write && endpoint.requireApprovalForWrites) ? 'Approval required' : 'Allowed';
}
