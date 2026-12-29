import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  actionApprovals,
  executionLogs,
  mcpEndpoints,
  providerConnections,
  toolPolicies,
} from '@actionbridge/db';
import { createTestServer, registerTestUser } from './helpers.js';

interface ProfileDto {
  id: string;
  name: string;
  scopes: string[];
  allowedProviders: string[];
  allowedTools: string[] | null;
  toolMode: 'inherit' | 'selected';
  maxCallsPerMinute: number;
  matchingToolCount: number;
  destructiveBlocked: boolean;
}

interface SimulationDto {
  subject: {
    kind: string;
    id: string;
    label: string;
    scopes: string[];
    allowedProviders: string[];
    allowedTools: string[] | null;
    maxCallsPerMinute: number | null;
  };
  includeConnectionChecks: boolean;
  summary: {
    total: number;
    allowed: number;
    approvalRequired: number;
    blocked: number;
  };
  results: Array<{
    toolName: string;
    provider: string;
    actionType: 'read' | 'write' | 'destructive';
    decision: 'allowed' | 'approval_required' | 'blocked';
    ruleCode: string;
    ruleSource: string;
    explanation: string;
    connectionReady: boolean;
    effectiveCallLimit: number;
    remediationHref?: string;
  }>;
}

describe('Phase 8: Permission Profiles & Simulator', () => {
  it('lists all 6 reusable profiles, simulates gates accurately with zero side effects, and enforces tenant isolation', async () => {
    const originalFetch = globalThis.fetch;
    let externalCalls = 0;

    const bundle = await createTestServer({
      fetchImpl: async (input) => {
        externalCalls += 1;
        throw new Error(`Unexpected provider fetch during permission simulation: ${String(input)}`);
      },
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.startsWith(bundle.baseUrl)) {
        externalCalls += 1;
        throw new Error(`Unexpected external fetch during permission simulation: ${url}`);
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase8-owner@actionbridge.dev',
        name: 'Phase8 Owner',
        password: 'StrongPassword123!',
      });
      const outsider = await registerTestUser(bundle.baseUrl, {
        email: 'phase8-outsider@actionbridge.dev',
        name: 'Phase8 Outsider',
        password: 'StrongPassword123!',
      });

      const ownerHeaders = {
        'Content-Type': 'application/json',
        Cookie: owner.cookie,
        'X-CSRF-Token': owner.csrfToken,
      };
      const outsiderHeaders = {
        'Content-Type': 'application/json',
        Cookie: outsider.cookie,
        'X-CSRF-Token': outsider.csrfToken,
      };

      // 1. GET /api/mcp/profiles returns all 6 profiles with exact destructive/empty safeguards
      const profilesRes = await fetch(`${bundle.baseUrl}/api/mcp/profiles`, {
        headers: { Cookie: owner.cookie },
      });
      expect(profilesRes.status).toBe(200);
      expect(profilesRes.headers.get('cache-control')).toBe('private, no-store');
      const { profiles } = (await profilesRes.json()) as { profiles: ProfileDto[] };
      expect(profiles.map((p) => p.id)).toEqual([
        'research_assistant',
        'coding_assistant',
        'personal_assistant',
        'content_creator',
        'restricted_assistant',
        'custom',
      ]);

      const personal = profiles.find((p) => p.id === 'personal_assistant')!;
      expect(personal.allowedTools).not.toBeNull();
      expect(personal.allowedTools).not.toContain('gcal_delete_event');
      expect(personal.allowedTools).toContain('gcal_list_upcoming_events');
      expect(personal.toolMode).toBe('selected');

      const restricted = profiles.find((p) => p.id === 'restricted_assistant')!;
      expect(restricted.allowedTools).toEqual([]);
      expect(restricted.matchingToolCount).toBe(0);

      const logsBefore = await bundle.dbHandle.db
        .select()
        .from(executionLogs)
        .where(eq(executionLogs.userId, owner.userId));
      const approvalsBefore = await bundle.dbHandle.db
        .select()
        .from(actionApprovals)
        .where(eq(actionApprovals.userId, owner.userId));

      // Get owner endpoint id
      const [ownerEndpoint] = await bundle.dbHandle.db
        .select()
        .from(mcpEndpoints)
        .where(eq(mcpEndpoints.userId, owner.userId))
        .limit(1);
      expect(ownerEndpoint).toBeTruthy();

      const simulate = async (body: Record<string, unknown>, headers = ownerHeaders) => {
        const res = await fetch(`${bundle.baseUrl}/api/mcp/simulate`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        return res;
      };

      // 2. Research assistant without connection checks
      const researchRes = await simulate({
        profileId: 'research_assistant',
        toolNames: ['github_list_repositories', 'github_create_issue', 'gcal_list_upcoming_events'],
        includeConnectionChecks: false,
      });
      expect(researchRes.status).toBe(200);
      expect(researchRes.headers.get('cache-control')).toBe('no-store');
      const researchSim = (await researchRes.json()) as SimulationDto;
      const byTool = (sim: SimulationDto, name: string) => sim.results.find((r) => r.toolName === name)!;

      expect(byTool(researchSim, 'github_list_repositories').decision).toBe('allowed');
      expect(byTool(researchSim, 'github_list_repositories').ruleCode).toBe('ALLOWED');
      expect(byTool(researchSim, 'github_list_repositories').connectionReady).toBe(false);
      expect(byTool(researchSim, 'github_create_issue').decision).toBe('blocked');
      expect(byTool(researchSim, 'github_create_issue').ruleCode).toBe('TOKEN_SCOPE_INSUFFICIENT');
      expect(byTool(researchSim, 'gcal_list_upcoming_events').decision).toBe('blocked');
      expect(byTool(researchSim, 'gcal_list_upcoming_events').ruleCode).toBe('TOKEN_PROVIDER_BLOCKED');

      // 3. Coding assistant: disabled write tool -> TOOL_POLICY_DISABLED; enabled write tool -> approval_required
      const codingDisabledRes = await simulate({
        profileId: 'coding_assistant',
        toolNames: ['github_list_repositories', 'github_create_issue', 'gcal_delete_event'],
        includeConnectionChecks: false,
      });
      expect(codingDisabledRes.status).toBe(200);
      const codingDisabledSim = (await codingDisabledRes.json()) as SimulationDto;
      expect(byTool(codingDisabledSim, 'github_list_repositories').decision).toBe('allowed');
      expect(byTool(codingDisabledSim, 'github_create_issue').ruleCode).toBe('TOOL_POLICY_DISABLED');
      expect(byTool(codingDisabledSim, 'gcal_delete_event').ruleCode).toBe('TOKEN_PROVIDER_BLOCKED');

      await bundle.dbHandle.db
        .update(toolPolicies)
        .set({ enabled: true })
        .where(eq(toolPolicies.userId, owner.userId));

      const codingEnabledRes = await simulate({
        profileId: 'coding_assistant',
        toolNames: ['github_list_repositories', 'github_create_issue', 'gcal_delete_event'],
        includeConnectionChecks: false,
      });
      expect(codingEnabledRes.status).toBe(200);
      const codingEnabledSim = (await codingEnabledRes.json()) as SimulationDto;
      expect(byTool(codingEnabledSim, 'github_list_repositories').decision).toBe('allowed');
      expect(byTool(codingEnabledSim, 'github_create_issue').decision).toBe('approval_required');
      expect(byTool(codingEnabledSim, 'github_create_issue').ruleSource).toBe('approval_gate');
      expect(byTool(codingEnabledSim, 'gcal_delete_event').decision).toBe('blocked');

      // 4. Personal assistant explicitly blocks gcal_delete_event at token tool allowlist layer
      const personalRes = await simulate({
        profileId: 'personal_assistant',
        toolNames: ['gcal_list_upcoming_events', 'gcal_delete_event'],
        includeConnectionChecks: false,
      });
      expect(personalRes.status).toBe(200);
      const personalSim = (await personalRes.json()) as SimulationDto;
      expect(byTool(personalSim, 'gcal_list_upcoming_events').decision).toBe('allowed');
      expect(byTool(personalSim, 'gcal_delete_event').decision).toBe('blocked');
      expect(byTool(personalSim, 'gcal_delete_event').ruleCode).toBe('TOKEN_TOOL_BLOCKED');

      // 5. Restricted assistant allows zero actions
      const restrictedRes = await simulate({
        profileId: 'restricted_assistant',
        includeConnectionChecks: false,
      });
      expect(restrictedRes.status).toBe(200);
      const restrictedSim = (await restrictedRes.json()) as SimulationDto;
      expect(restrictedSim.summary.allowed).toBe(0);
      expect(restrictedSim.summary.approvalRequired).toBe(0);
      expect(restrictedSim.summary.blocked).toBe(restrictedSim.summary.total);
      expect(restrictedSim.results.every((r) => r.ruleCode === 'TOKEN_TOOL_BLOCKED')).toBe(true);

      // 6. Content creator & custom override
      const creatorRes = await simulate({
        profileId: 'content_creator',
        toolNames: ['youtube_get_my_channel', 'github_list_repositories'],
        includeConnectionChecks: false,
      });
      expect(creatorRes.status).toBe(200);
      const creatorSim = (await creatorRes.json()) as SimulationDto;
      expect(byTool(creatorSim, 'youtube_get_my_channel').decision).toBe('allowed');
      expect(byTool(creatorSim, 'github_list_repositories').ruleCode).toBe('TOKEN_PROVIDER_BLOCKED');

      const customRes = await simulate({
        profileId: 'custom',
        customConfig: {
          scopes: ['mcp:read'],
          allowedProviders: ['github'],
          allowedTools: ['github_list_repositories'],
          maxCallsPerMinute: 12,
        },
        toolNames: ['github_list_repositories', 'github_create_issue'],
        includeConnectionChecks: false,
      });
      expect(customRes.status).toBe(200);
      const customSim = (await customRes.json()) as SimulationDto;
      expect(byTool(customSim, 'github_list_repositories').decision).toBe('allowed');
      expect(byTool(customSim, 'github_list_repositories').effectiveCallLimit).toBe(12);
      expect(byTool(customSim, 'github_create_issue').ruleCode).toBe('TOKEN_TOOL_BLOCKED');

      // 7. Live connection check: not connected vs connected missing scope
      const notConnectedRes = await simulate({
        profileId: 'coding_assistant',
        toolNames: ['github_list_repositories'],
        includeConnectionChecks: true,
      });
      expect(notConnectedRes.status).toBe(200);
      const notConnectedSim = (await notConnectedRes.json()) as SimulationDto;
      expect(byTool(notConnectedSim, 'github_list_repositories').ruleCode).toBe('PROVIDER_NOT_CONNECTED');
      expect(byTool(notConnectedSim, 'github_list_repositories').remediationHref).toBe('/integrations?app=github');

      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: owner.userId,
        provider: 'github',
        authMethod: 'oauth2',
        status: 'connected',
        externalAccountId: 'gh-8',
        externalAccountName: 'phase8-gh',
        scopes: [],
      });
      const missingScopeRes = await simulate({
        profileId: 'coding_assistant',
        toolNames: ['github_list_repositories'],
        includeConnectionChecks: true,
      });
      expect(missingScopeRes.status).toBe(200);
      const missingScopeSim = (await missingScopeRes.json()) as SimulationDto;
      expect(byTool(missingScopeSim, 'github_list_repositories').ruleCode).toBe('PROVIDER_SCOPE_MISSING');

      // 8. Mint token -> simulate -> revoke -> simulate CREDENTIAL_UNAVAILABLE
      const mintRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          name: 'Research Bot',
          scopes: ['mcp:read'],
          allowedProviders: ['github'],
          allowedTools: ['github_list_repositories'],
          maxCallsPerMinute: 15,
        }),
      });
      expect(mintRes.status).toBe(201);
      const { token: minted } = (await mintRes.json()) as { token: { id: string } };

      const activeTokSimRes = await simulate({
        tokenId: minted.id,
        toolNames: ['github_list_repositories', 'github_create_issue'],
        includeConnectionChecks: false,
      });
      expect(activeTokSimRes.status).toBe(200);
      const activeTokSim = (await activeTokSimRes.json()) as SimulationDto;
      expect(activeTokSim.subject.kind).toBe('token');
      expect(byTool(activeTokSim, 'github_list_repositories').decision).toBe('allowed');
      expect(byTool(activeTokSim, 'github_create_issue').ruleCode).toBe('TOKEN_TOOL_BLOCKED');

      const revokeRes = await fetch(`${bundle.baseUrl}/api/mcp/tokens/${minted.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken,
        },
      });
      expect(revokeRes.status).toBe(200);

      const revokedSimRes = await simulate({
        tokenId: minted.id,
        toolNames: ['github_list_repositories'],
        includeConnectionChecks: false,
      });
      expect(revokedSimRes.status).toBe(200);
      const revokedSim = (await revokedSimRes.json()) as SimulationDto;
      expect(byTool(revokedSim, 'github_list_repositories').ruleCode).toBe('CREDENTIAL_UNAVAILABLE');

      // 9. Disabled endpoint -> ENDPOINT_DISABLED
      await bundle.dbHandle.db
        .update(mcpEndpoints)
        .set({ enabled: false })
        .where(eq(mcpEndpoints.id, ownerEndpoint!.id));
      const disabledEpRes = await simulate({
        profileId: 'coding_assistant',
        toolNames: ['github_list_repositories'],
        includeConnectionChecks: false,
      });
      expect(disabledEpRes.status).toBe(200);
      const disabledEpSim = (await disabledEpRes.json()) as SimulationDto;
      expect(byTool(disabledEpSim, 'github_list_repositories').ruleCode).toBe('ENDPOINT_DISABLED');

      // 10. Tenant isolation & unknown tool validation
      const foreignTokenRes = await simulate(
        { tokenId: minted.id, includeConnectionChecks: false },
        outsiderHeaders
      );
      expect(foreignTokenRes.status).toBe(404);

      const foreignEpRes = await simulate(
        { endpointId: ownerEndpoint!.id, profileId: 'custom', includeConnectionChecks: false },
        outsiderHeaders
      );
      expect(foreignEpRes.status).toBe(404);

      const unknownToolRes = await simulate({
        profileId: 'custom',
        toolNames: ['does_not_exist_tool'],
        includeConnectionChecks: false,
      });
      expect(unknownToolRes.status).toBe(400);

      // Zero external calls and zero log/approval mutations
      expect(externalCalls).toBe(0);
      const logsAfter = await bundle.dbHandle.db
        .select()
        .from(executionLogs)
        .where(eq(executionLogs.userId, owner.userId));
      const approvalsAfter = await bundle.dbHandle.db
        .select()
        .from(actionApprovals)
        .where(eq(actionApprovals.userId, owner.userId));
      expect(logsAfter).toHaveLength(logsBefore.length);
      expect(approvalsAfter).toHaveLength(approvalsBefore.length);
    } finally {
      globalThis.fetch = originalFetch;
      await bundle.close();
    }
  });
});
