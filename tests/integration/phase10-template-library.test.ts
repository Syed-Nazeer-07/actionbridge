import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { providerConnections, workflowRuns } from '@actionbridge/db';
import { createDefaultProviderRegistry } from '@actionbridge/providers';
import { WORKFLOW_TEMPLATES } from '@actionbridge/workflows';
import { createTestServer, registerTestUser } from './helpers.js';

const FLAGSHIP_KEYS = [
  'developer-assistant',
  'deployment-monitor',
  'assignment-tracker',
  'meeting-assistant',
  'content-creator',
  'daily-productivity',
  'project-tracker',
  'email-organizer',
] as const;

describe('Phase 10: Automation Template Library', () => {
  it('defines 18 enriched templates including all 8 roadmap workflows with zero automatic write consent', () => {
    const registry = createDefaultProviderRegistry();
    expect(WORKFLOW_TEMPLATES).toHaveLength(18);
    expect(new Set(WORKFLOW_TEMPLATES.map((t) => t.key)).size).toBe(18);

    for (const key of FLAGSHIP_KEYS) {
      const tpl = WORKFLOW_TEMPLATES.find((t) => t.key === key);
      expect(tpl, key).toBeDefined();
      expect(tpl!.featured, key).toBe(true);
    }

    for (const tpl of WORKFLOW_TEMPLATES) {
      expect(tpl.category).toBeTruthy();
      expect(tpl.workflowSummary.length).toBeGreaterThan(3);
      expect(tpl.supportedTriggers.length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(tpl.externalSetup)).toBe(true);
      expect(typeof tpl.sampleTriggerPayload).toBe('object');
      expect(typeof tpl.sampleFixtures).toBe('object');

      for (const step of tpl.steps) {
        if (step.type === 'action') {
          const tool = registry.getTool(step.toolName);
          expect(tool, `${tpl.key}:${step.toolName}`).toBeDefined();
          expect(tool!.provider).toBe(step.provider);
          expect(step.allowAutomatedWrite).not.toBe(true);
        }
      }
    }
  });

  it('enriches GET /api/workflows/templates with tenant-isolated readiness and previews all 8 flagship templates with zero provider calls', async () => {
    let externalCalls = 0;
    const bundle = await createTestServer({
      fetchImpl: async (url) => {
        externalCalls += 1;
        throw new Error(`Unexpected provider call during template preview: ${String(url)}`);
      },
    });
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase10-owner@actionbridge.dev',
        name: 'Phase10 Owner',
        password: 'StrongPassword123!',
      });
      const outsider = await registerTestUser(bundle.baseUrl, {
        email: 'phase10-outsider@actionbridge.dev',
        name: 'Phase10 Outsider',
        password: 'StrongPassword123!',
      });

      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: owner.userId,
        provider: 'todoist',
        authMethod: 'pat',
        status: 'connected',
        externalAccountId: 'td-1',
        externalAccountName: 'Owner Todoist',
        scopes: ['todoist:catalog'],
      });

      const ownerRes = await fetch(`${bundle.baseUrl}/api/workflows/templates`, {
        headers: { Cookie: owner.cookie },
      });
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.headers.get('cache-control')).toBe('private, no-store');

      const { templates: ownerTemplates } = (await ownerRes.json()) as {
        templates: Array<{
          key: string;
          requiredConnections: Array<{ provider: string; connected: boolean; missingScopes: string[] }>;
          requiredPermissions: Array<{ provider: string; scope: string; granted: boolean }>;
          writeStepsCount: number;
          readyToActivate: boolean;
          sampleTriggerPayload: Record<string, unknown>;
          sampleFixtures: Record<string, unknown>;
          steps: unknown[];
        }>;
      };
      expect(ownerTemplates).toHaveLength(18);

      const devOwner = ownerTemplates.find((t) => t.key === 'developer-assistant')!;
      expect(devOwner.requiredConnections.map((c) => c.provider).sort()).toEqual(['github', 'slack', 'todoist']);
      expect(devOwner.requiredConnections.find((c) => c.provider === 'todoist')?.connected).toBe(true);
      expect(devOwner.requiredConnections.find((c) => c.provider === 'slack')?.connected).toBe(false);
      expect(devOwner.requiredPermissions.length).toBeGreaterThan(0);
      expect(devOwner.writeStepsCount).toBe(2);
      expect(devOwner.readyToActivate).toBe(false);

      // Tenant isolation: outsider must NOT see owner's Todoist connection
      const outsiderRes = await fetch(`${bundle.baseUrl}/api/workflows/templates`, {
        headers: { Cookie: outsider.cookie },
      });
      const { templates: outsiderTemplates } = (await outsiderRes.json()) as {
        templates: Array<{
          key: string;
          requiredConnections: Array<{ provider: string; connected: boolean }>;
        }>;
      };
      const devOutsider = outsiderTemplates.find((t) => t.key === 'developer-assistant')!;
      expect(devOutsider.requiredConnections.find((c) => c.provider === 'todoist')?.connected).toBe(false);

      // Dry-run preview all 8 flagship templates with sample data -> 0 provider calls, zero invalid_action_input
      for (const key of FLAGSHIP_KEYS) {
        const tpl = ownerTemplates.find((t) => t.key === key)!;
        const previewRes = await fetch(`${bundle.baseUrl}/api/workflows/preview`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: owner.cookie,
            'X-CSRF-Token': owner.csrfToken,
          },
          body: JSON.stringify({
            steps: tpl.steps,
            payload: tpl.sampleTriggerPayload,
            fixtures: tpl.sampleFixtures,
          }),
        });
        expect(previewRes.status, key).toBe(200);
        const body = (await previewRes.json()) as {
          providerCalls: number;
          steps: Array<{ id: string; status: string }>;
        };
        expect(body.providerCalls, key).toBe(0);
        expect(body.steps.some((s) => s.status === 'invalid_action_input'), `${key}: ${JSON.stringify(body.steps)}`).toBe(false);
        expect(body.steps.some((s) => s.status === 'condition_false'), `${key}: ${JSON.stringify(body.steps)}`).toBe(false);
      }

      expect(externalCalls).toBe(0);
      const runs = await bundle.dbHandle.db
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.userId, owner.userId));
      expect(runs).toHaveLength(0);
    } finally {
      await bundle.close();
    }
  });
});
