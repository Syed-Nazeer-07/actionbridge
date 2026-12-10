import { z } from 'zod';
import type { ProviderId, ToolCatalogItem } from '@actionbridge/shared';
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

export class ProviderRegistry {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();
  private readonly toolsByName = new Map<string, ToolDefinition<any, any>>();

  registerAdapter(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
    for (const tool of adapter.getTools()) {
      if (this.toolsByName.has(tool.name)) {
        throw new Error(`Duplicate tool registration "${tool.name}"`);
      }
      this.toolsByName.set(tool.name, tool);
    }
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
    const all = Array.from(this.toolsByName.values());
    return providerId ? all.filter((t) => t.provider === providerId) : all;
  }

  listCatalog(providerId?: ProviderId): ToolCatalogItem[] {
    return this.listTools(providerId).map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      provider: tool.provider,
      actionType: tool.actionType,
      requiredScopes: tool.requiredScopes,
      requiresApprovalByDefault: tool.requiresApprovalByDefault,
      idempotent: tool.idempotent,
      inputJsonSchema: zodToJsonSchemaSafe(tool.inputSchema),
      annotations: {
        readOnlyHint: tool.actionType === 'read',
        destructiveHint: tool.actionType === 'destructive',
        idempotentHint: tool.idempotent,
        openWorldHint: true,
      },
    }));
  }
}
