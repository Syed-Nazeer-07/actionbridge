import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  createMcpHandler,
  fromJsonSchema,
  McpServer,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import {
  mcpEndpoints,
  providerConnections,
  toolPolicies,
  type AppDatabase,
} from '@actionbridge/db';
import { toolAccess, type ProviderRegistry } from '@actionbridge/providers';
import { toSafeErrorPayload } from '@actionbridge/shared';
import { acceptAnySchema, registryFor } from './custom-servers.js';
import type { ToolExecutionEngine } from './execution-engine.js';
import type { McpTokenPrincipal } from './oauth-provider.js';

function extendToolSchemaWithMeta(
  schema: z.ZodType,
  includeApproval: boolean,
  includeIdempotency: boolean
): z.ZodType {
  if (!includeApproval && !includeIdempotency) {
    return schema;
  }

  const extraShape: Record<string, z.ZodTypeAny> = {};
  if (includeApproval) {
    extraShape._approvalId = z
      .string()
      .uuid()
      .optional()
      .describe(
        'Optional approval ID obtained from ActionBridge Approvals dashboard when retrying an action that required explicit user approval.'
      );
  }
  if (includeIdempotency) {
    extraShape._idempotencyKey = z
      .string()
      .max(128)
      .optional()
      .describe('Optional idempotency key to prevent duplicate writes on retry.');
  }

  if (schema instanceof z.ZodObject) {
    return schema.extend(extraShape);
  }

  return schema;
}

// The same two extra fields, for a tool whose schema comes from a remote server.
function extendRemoteSchema(schema: Record<string, unknown>, includeApproval: boolean, includeIdempotency: boolean) {
  const properties = {
    ...(schema.properties as Record<string, unknown> | undefined),
    ...(includeApproval ? { _approvalId: { type: 'string', description: 'Approval ID from the ActionBridge Approvals page, when retrying an approved action.' } } : {}),
    ...(includeIdempotency ? { _idempotencyKey: { type: 'string', maxLength: 128, description: 'Optional key to prevent duplicate writes on retry.' } } : {}),
  };
  return fromJsonSchema({ ...schema, type: 'object', properties }, acceptAnySchema);
}

export function createActionBridgeMcpHandler(options: {
  db: AppDatabase;
  registry: ProviderRegistry;
  engine: ToolExecutionEngine;
  onError?: (err: Error) => void;
}): McpHttpHandler {
  return createMcpHandler(
    async (ctx) => {
      const principal = ctx.authInfo?.extra?.principal as McpTokenPrincipal | undefined;

      const server = new McpServer(
        {
          name: 'actionbridge-mcp',
          version: '1.0.0',
        },
        {
          capabilities: {
            tools: { listChanged: false },
          },
        }
      );

      if (!principal) {
        return server;
      }

      const [endpoint] = await options.db
        .select()
        .from(mcpEndpoints)
        .where(
          and(
            eq(mcpEndpoints.id, principal.endpointId),
            eq(mcpEndpoints.userId, principal.userId)
          )
        )
        .limit(1);

      if (!endpoint || !endpoint.enabled) {
        return server;
      }

      const connections = await options.db
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.userId, principal.userId));

      const connectedMap = new Map(
        connections.filter((c) => c.status === 'connected').map((c) => [c.provider, c])
      );

      const policies = await options.db
        .select()
        .from(toolPolicies)
        .where(eq(toolPolicies.endpointId, endpoint.id));

      const policyMap = new Map(policies.map((p) => [p.toolName, p]));

      const registry = await registryFor(options.db, options.registry, principal.userId);

      for (const tool of registry.listTools()) {
        const access = toolAccess(tool, endpoint, policyMap.get(tool.name), connectedMap.get(tool.provider), principal);
        if (access !== 'Allowed' && access !== 'Approval required') continue;
        const needsApproval = access === 'Approval required';

        const retryable = tool.idempotent || tool.actionType !== 'read';
        const exposedSchema = tool.inputJsonSchema
          ? extendRemoteSchema(tool.inputJsonSchema, needsApproval, retryable)
          : extendToolSchemaWithMeta(tool.inputSchema, needsApproval, retryable);

        server.registerTool(
          tool.name,
          {
            title: tool.title,
            description: needsApproval
              ? `${tool.description} [Approval required before execution]`
              : tool.description,
            inputSchema: exposedSchema as any,
            annotations: {
              readOnlyHint: tool.actionType === 'read',
              destructiveHint: tool.actionType === 'destructive',
              idempotentHint: tool.idempotent,
              openWorldHint: true,
            },
          },
          async (args: unknown) => {
            try {
              const result = await options.engine.executeTool({
                userId: principal.userId,
                toolName: tool.name,
                rawArguments:
                  typeof args === 'object' && args !== null
                    ? (args as Record<string, unknown>)
                    : {},
                source: 'mcp',
                endpointId: endpoint.id,
                mcpTokenId: principal.tokenId,
              });

              return {
                content: [
                  {
                    type: 'text' as const,
                    text: JSON.stringify(result.data, null, 2),
                  },
                ],
                structuredContent:
                  typeof result.data === 'object' &&
                  result.data !== null &&
                  !Array.isArray(result.data)
                    ? (result.data as Record<string, unknown>)
                    : { value: result.data },
              };
            } catch (err) {
              const safe = toSafeErrorPayload(err);
              return {
                isError: true,
                content: [
                  {
                    type: 'text' as const,
                    text: JSON.stringify(safe.body, null, 2),
                  },
                ],
              };
            }
          }
        );
      }

      return server;
    },
    {
      legacy: 'stateless',
      responseMode: 'auto',
      onerror: options.onError,
    }
  );
}
