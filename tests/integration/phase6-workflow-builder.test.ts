import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { providerConnections, workflows } from '@actionbridge/db';
import { getWorkflowDefinitionHash } from '@actionbridge/workflows';
import { createTestServer, registerTestUser } from './helpers.js';
import {
  exportWorkflowBundle,
  mapPreviewToExecutionStates,
  mapRunToExecutionStates,
  parseImportedWorkflow,
  validateWorkflowDraft,
} from '../../apps/web/lib/workflow-builder.js';

describe('Phase 6: Visual Workflow Builder Backend APIs & Helpers', () => {
  it('validates structure, step references, write policies, required inputs, and connection readiness', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'phase6-validate@actionbridge.dev',
        name: 'Phase6 Validator',
        password: 'StrongPassword123!',
      });
      const headers = {
        'Content-Type': 'application/json',
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrfToken,
      };

      const validate = async (body: Record<string, unknown>) => {
        const res = await fetch(`${bundle.baseUrl}/api/workflows/validate`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        return {
          status: res.status,
          data: (await res.json()) as {
            valid: boolean;
            errors: Array<{ code: string; stepId?: string; field?: string }>;
            warnings: Array<{ code: string; stepId?: string }>;
          },
        };
      };

      // Disconnected Slack write without write mode, missing required channelId, and forward reference
      const bad = await validate({
        name: '',
        triggerType: 'schedule',
        triggerConfig: { cron: 'invalid-cron' },
        steps: [
          {
            id: 'send',
            name: 'Post message',
            type: 'action',
            provider: 'slack',
            toolName: 'slack_send_message',
            inputMapping: { text: '{{steps.later.data.msg}}' },
          },
          {
            id: 'later',
            name: 'Format',
            type: 'transform',
            outputTemplate: { msg: 'hello' },
          },
          {
            id: 'danger',
            name: 'Delete event',
            type: 'action',
            provider: 'google-calendar',
            toolName: 'gcal_delete_event',
            inputMapping: { calendarId: 'primary', eventId: 'evt-1' },
          },
        ],
      });
      expect(bad.status).toBe(200);
      expect(bad.data.valid).toBe(false);
      const errorCodes = bad.data.errors.map((e) => e.code);
      expect(errorCodes).toContain('MISSING_NAME');
      expect(errorCodes).toContain('INVALID_SCHEDULE');
      expect(errorCodes).toContain('FORWARD_OR_UNKNOWN_REF');
      expect(errorCodes).toContain('WRITE_MODE_REQUIRED');
      expect(errorCodes).toContain('MISSING_REQUIRED_INPUT');
      expect(errorCodes).toContain('DESTRUCTIVE_FORBIDDEN');
      expect(bad.data.warnings.map((w) => w.code)).toContain('PROVIDER_DISCONNECTED');

      // Connected Slack with read-only scope only -> valid structure, MISSING_SCOPES warning
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId,
        provider: 'slack',
        authMethod: 'oauth2',
        status: 'connected',
        externalAccountId: 'T1',
        externalAccountName: 'Workspace',
        scopes: ['channels:read'],
      });

      const partial = await validate({
        name: 'Slack triage',
        triggerType: 'manual',
        steps: [
          {
            id: 'format',
            name: 'Format',
            type: 'transform',
            outputTemplate: { msg: '{{trigger.note}}' },
          },
          {
            id: 'send',
            name: 'Post message',
            type: 'action',
            provider: 'slack',
            toolName: 'slack_send_message',
            requireRunApproval: true,
            inputMapping: { channelId: 'C12345', text: '{{steps.format.data.msg}}' },
          },
        ],
      });
      expect(partial.status).toBe(200);
      expect(partial.data.valid).toBe(true);
      expect(partial.data.errors).toHaveLength(0);
      expect(partial.data.warnings.map((w) => w.code)).toContain('MISSING_SCOPES');
    } finally {
      await bundle.close();
    }
  });

  it('supports single-step preview with targetStepId, stops safely, and leaves runs empty', async () => {
    let providerCalls = 0;
    const bundle = await createTestServer({
      fetchImpl: async () => {
        providerCalls += 1;
        throw new Error('Preview must never call external providers');
      },
    });
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'phase6-step-preview@actionbridge.dev',
        name: 'Step Previewer',
        password: 'StrongPassword123!',
      });
      const headers = {
        'Content-Type': 'application/json',
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrfToken,
      };

      const steps = [
        {
          id: 'format',
          name: 'Format',
          type: 'transform',
          outputTemplate: { summary: 'Item: {{trigger.note}}' },
        },
        {
          id: 'gate',
          name: 'Check send',
          type: 'condition',
          rules: [{ path: 'trigger.send', operator: 'equals', value: true }],
          matchMode: 'all',
          onFalse: 'halt',
        },
        {
          id: 'post',
          name: 'Slack message',
          type: 'action',
          provider: 'slack',
          toolName: 'slack_send_message',
          requireRunApproval: true,
          inputMapping: { channelId: 'C123', text: '{{steps.format.data.summary}}' },
        },
      ];

      // Target step 1 only
      const s1 = await fetch(`${bundle.baseUrl}/api/workflows/preview`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ steps, payload: { note: 'Alpha', send: true }, targetStepId: 'format' }),
      });
      expect(s1.status).toBe(200);
      const b1 = (await s1.json()) as {
        mode: string;
        targetStepId: string;
        providerCalls: number;
        steps: Array<{ id: string; status: string }>;
        targetResult: { id: string; status: string; detail: { summary: string } };
      };
      expect(b1.mode).toBe('step_preview');
      expect(b1.providerCalls).toBe(0);
      expect(b1.steps).toHaveLength(1);
      expect(b1.targetResult).toMatchObject({
        id: 'format',
        status: 'transformed',
        detail: { summary: 'Item: Alpha' },
      });

      // Target step 3 when condition at step 2 halts -> not_reached
      const halted = await fetch(`${bundle.baseUrl}/api/workflows/preview`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ steps, payload: { note: 'Beta', send: false }, targetStepId: 'post' }),
      });
      expect(halted.status).toBe(200);
      const bHalted = (await halted.json()) as {
        targetResult: { id: string; status: string };
      };
      expect(bHalted.targetResult.status).toBe('not_reached');

      // Unknown targetStepId -> 400
      const unknown = await fetch(`${bundle.baseUrl}/api/workflows/preview`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ steps, payload: {}, targetStepId: 'nonexistent' }),
      });
      expect(unknown.status).toBe(400);
      expect(providerCalls).toBe(0);
    } finally {
      await bundle.close();
    }
  });

  it('tracks version history, restores safely, duplicates workflows, and strips internal metadata', async () => {
    const bundle = await createTestServer();
    try {
      const owner = await registerTestUser(bundle.baseUrl, {
        email: 'phase6-versions-owner@actionbridge.dev',
        name: 'Version Owner',
        password: 'StrongPassword123!',
      });
      const intruder = await registerTestUser(bundle.baseUrl, {
        email: 'phase6-versions-other@actionbridge.dev',
        name: 'Other User',
        password: 'StrongPassword123!',
      });

      const ownerHeaders = {
        'Content-Type': 'application/json',
        Cookie: owner.cookie,
        'X-CSRF-Token': owner.csrfToken,
      };
      const intruderHeaders = {
        'Content-Type': 'application/json',
        Cookie: intruder.cookie,
        'X-CSRF-Token': intruder.csrfToken,
      };

      const v1Step = {
        id: 'fmt',
        name: 'Initial Format',
        type: 'transform',
        outputTemplate: { text: 'v1:{{trigger.note}}' },
      };

      const createRes = await fetch(`${bundle.baseUrl}/api/workflows`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          name: 'Versioned Automation',
          description: 'First draft',
          triggerType: 'manual',
          triggerConfig: { _versions: [{ version: 99, name: 'Spoofed' }] },
          steps: [v1Step],
        }),
      });
      expect(createRes.status).toBe(201);
      const createdBody = (await createRes.json()) as {
        workflow: { id: string; triggerConfig: Record<string, unknown> };
      };
      expect(createdBody.workflow.triggerConfig._versions).toBeUndefined();

      const wfId = createdBody.workflow.id;
      const [dbBefore] = await bundle.dbHandle.db
        .select()
        .from(workflows)
        .where(eq(workflows.id, wfId));
      const hashBeforePatch = getWorkflowDefinitionHash(dbBefore!);

      // Pausing must NOT add a version snapshot or alter definitionHash
      await fetch(`${bundle.baseUrl}/api/workflows/${wfId}`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ paused: true }),
      });
      await fetch(`${bundle.baseUrl}/api/workflows/${wfId}`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ paused: false }),
      });

      const versionsAfterPauseRes = await fetch(`${bundle.baseUrl}/api/workflows/${wfId}/versions`, {
        headers: { Cookie: owner.cookie },
      });
      expect(versionsAfterPauseRes.status).toBe(200);
      const versionsAfterPause = (await versionsAfterPauseRes.json()) as {
        currentVersion: number;
        versions: Array<{ version: number; name: string }>;
      };
      expect(versionsAfterPause.currentVersion).toBe(1);
      expect(versionsAfterPause.versions).toHaveLength(1);

      const [dbAfterPause] = await bundle.dbHandle.db
        .select()
        .from(workflows)
        .where(eq(workflows.id, wfId));
      expect(getWorkflowDefinitionHash(dbAfterPause!)).toBe(hashBeforePatch);

      // Update with automated write step -> v2
      const v2StepWrite = {
        id: 'send',
        name: 'Auto Slack',
        type: 'action',
        provider: 'slack',
        toolName: 'slack_send_message',
        allowAutomatedWrite: true,
        inputMapping: { channelId: 'C123', text: 'v2' },
      };
      const patchRes = await fetch(`${bundle.baseUrl}/api/workflows/${wfId}`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({
          name: 'Versioned Automation v2',
          steps: [v1Step, v2StepWrite],
        }),
      });
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as {
        workflow: { triggerConfig: Record<string, unknown> };
      };
      expect(patchBody.workflow.triggerConfig._versions).toBeUndefined();

      // Update to v3 so v2 becomes historical
      await fetch(`${bundle.baseUrl}/api/workflows/${wfId}`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({
          name: 'Versioned Automation v3',
          steps: [{ ...v1Step, name: 'v3 Format' }],
        }),
      });

      // Tenant isolation checks
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/workflows/${wfId}/versions`, {
            headers: { Cookie: intruder.cookie },
          })
        ).status
      ).toBe(404);
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/workflows/${wfId}/versions/1/restore`, {
            method: 'POST',
            headers: intruderHeaders,
            body: '{}',
          })
        ).status
      ).toBe(404);
      expect(
        (
          await fetch(`${bundle.baseUrl}/api/workflows/${wfId}/duplicate`, {
            method: 'POST',
            headers: intruderHeaders,
            body: '{}',
          })
        ).status
      ).toBe(404);

      // Restore v2 -> converts allowAutomatedWrite to requireRunApproval cleanly and creates v4
      const restoreRes = await fetch(`${bundle.baseUrl}/api/workflows/${wfId}/versions/2/restore`, {
        method: 'POST',
        headers: ownerHeaders,
        body: '{}',
      });
      expect(restoreRes.status).toBe(200);
      const restoreBody = (await restoreRes.json()) as {
        restoredFromVersion: number;
        currentVersion: number;
        workflow: {
          name: string;
          steps: Array<{ id: string; allowAutomatedWrite?: boolean; requireRunApproval?: boolean }>;
          triggerConfig: Record<string, unknown>;
        };
      };
      expect(restoreBody.restoredFromVersion).toBe(2);
      expect(restoreBody.currentVersion).toBe(4);
      expect(restoreBody.workflow.name).toBe('Versioned Automation v2');
      expect(restoreBody.workflow.triggerConfig._versions).toBeUndefined();

      // Update write step back to allowAutomatedWrite so we test duplicate safety downgrade too
      await fetch(`${bundle.baseUrl}/api/workflows/${wfId}`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ steps: [v1Step, v2StepWrite] }),
      });

      const dupRes = await fetch(`${bundle.baseUrl}/api/workflows/${wfId}/duplicate`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({}),
      });
      expect(dupRes.status).toBe(201);
      const dupBody = (await dupRes.json()) as {
        workflow: {
          id: string;
          name: string;
          steps: Array<{ id: string; allowAutomatedWrite?: boolean; requireRunApproval?: boolean }>;
          triggerConfig: Record<string, unknown>;
        };
      };
      expect(dupBody.workflow.id).not.toBe(wfId);
      expect(dupBody.workflow.name).toBe('Copy of Versioned Automation v2');
      expect(dupBody.workflow.triggerConfig._versions).toBeUndefined();
      const clonedSend = dupBody.workflow.steps.find((s) => s.id === 'send');
      expect(clonedSend?.allowAutomatedWrite).toBe(false);
      expect(clonedSend?.requireRunApproval).toBe(true);
    } finally {
      await bundle.close();
    }
  });

  it('safely exports, imports, validates client drafts, and maps live execution overlays', () => {
    const bundle = exportWorkflowBundle({
      name: 'Portable Automation',
      description: 'Test export',
      triggerType: 'webhook_incoming',
      triggerConfig: { hookHash: 'secret-hash', hookCreatedAt: '2026-01-01T00:00:00Z', label: 'Keep' },
      steps: [
        {
          id: 'fmt',
          name: 'Format',
          type: 'transform',
          outputTemplate: { text: '{{trigger.message}}' },
        },
        {
          id: 'send',
          name: 'Slack',
          type: 'action',
          provider: 'slack',
          toolName: 'slack_send_message',
          allowAutomatedWrite: true,
          inputMapping: { channelId: 'C123', text: '{{steps.fmt.data.text}}' },
        },
      ],
      retryPolicy: { maxAttempts: 3, backoffMs: 1000, backoffType: 'exponential' },
    });

    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.workflow.triggerConfig).toEqual({ label: 'Keep' });
    expect(bundle.workflow.steps[1]?.allowAutomatedWrite).toBe(false);
    expect(bundle.workflow.steps[1]?.requireRunApproval).toBe(true);

    // Import containing automated write re-sanitizes cleanly and counts writes downgraded
    const imported = parseImportedWorkflow(
      JSON.stringify({
        schemaVersion: 1,
        workflow: {
          name: 'Imported Flow',
          triggerType: 'manual',
          triggerConfig: { _versions: [{ version: 2 }] },
          steps: [
            {
              id: 'post',
              name: 'Post',
              type: 'http',
              method: 'POST',
              url: 'https://example.com/hook',
              allowAutomatedWrite: true,
            },
          ],
        },
      })
    );
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.sanitizedWriteCount).toBe(1);
      expect(imported.draft.triggerConfig).toEqual({});
      expect(imported.draft.steps[0]?.allowAutomatedWrite).toBe(false);
      expect(imported.draft.steps[0]?.requireRunApproval).toBe(true);
    }

    const rejected = parseImportedWorkflow(
      JSON.stringify({
        triggerType: 'manual',
        steps: [
          {
            id: 'bad',
            type: 'action',
            inputMapping: { _approvalId: 'forged' },
          },
        ],
      })
    );
    expect(rejected.ok).toBe(false);

    const report = validateWorkflowDraft(
      {
        name: 'Client check',
        triggerType: 'manual',
        steps: [
          {
            id: 's1',
            name: 'Post',
            type: 'action',
            provider: 'slack',
            toolName: 'slack_send_message',
            requireRunApproval: true,
            inputMapping: { text: '{{steps.s2.data.msg}}' },
          },
          { id: 's2', name: 'Format', type: 'transform', outputTemplate: { msg: 'hi' } },
        ],
      },
      [
        {
          name: 'slack_send_message',
          title: 'Send Message',
          provider: 'slack',
          actionType: 'write',
          connected: false,
          scopesSatisfied: false,
          inputJsonSchema: { required: ['channelId', 'text'] },
        },
      ]
    );
    expect(report.valid).toBe(false);
    expect(report.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(['FORWARD_OR_UNKNOWN_REF', 'MISSING_REQUIRED_INPUT'])
    );
    expect(report.warnings.map((w) => w.code)).toContain('PROVIDER_DISCONNECTED');

    const previewMap = mapPreviewToExecutionStates([
      { id: 's1', status: 'transformed' },
      { id: 's2', status: 'condition_false' },
      { id: 's3', status: 'not_reached' },
    ]);
    expect(previewMap.s1?.tone).toBe('ok');
    expect(previewMap.s2?.tone).toBe('wait');
    expect(previewMap.s3?.tone).toBe('neutral');

    const runMap = mapRunToExecutionStates([
      { stepId: 's1', status: 'succeeded', durationMs: 12 },
      { stepId: 's2', status: 'awaiting_approval', durationMs: null },
      { stepId: 's3', status: 'failed', errorMessage: 'Boom' },
    ]);
    expect(runMap.s1?.label).toBe('Succeeded');
    expect(runMap.s2?.tone).toBe('wait');
    expect(runMap.s3?.tone).toBe('deny');
  });
});
