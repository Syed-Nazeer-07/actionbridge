import { describe, expect, it, vi } from 'vitest';
import { workflows } from '@actionbridge/db';
import { WORKFLOW_TEMPLATES } from '@actionbridge/workflows';
import { createTestServer, registerTestUser } from './helpers.js';

describe('Scheduled source items', () => {
  it('deduplicates repeated polling across runs and survives approval resume', async () => {
    const bundle = await createTestServer();
    try {
      const { userId, cookie, csrfToken } = await registerTestUser(bundle.baseUrl, {
        name: 'Scheduler', email: 'schedule@example.org', password: 'StrongPassword123!',
      });
      for (const [provider, toolName, field, placeholder] of [
        ['render', 'render_list_deploys', 'serviceId', 'srv-REPLACE_ME'],
        ['telegram', 'telegram_send_message', 'chatId', '@replace_chat_id'],
      ] as const) {
        const response = await bundle.server.app.inject({
          method: 'POST', url: '/api/workflows',
          headers: { cookie, 'x-csrf-token': csrfToken },
          payload: {
            name: 'Incomplete destination', triggerType: 'manual',
            steps: [{ id: 'action', name: 'Test', type: 'action', provider, toolName,
              requireRunApproval: provider === 'telegram', inputMapping: { [field]: placeholder } }],
          },
        });
        expect(response.statusCode).toBe(400);
        expect(response.body).toContain('Replace the template destination ID');
      }
      const { workflowEngine, toolEngine } = bundle.server.ctx;
      const send = vi.spyOn(toolEngine, 'executeTool').mockResolvedValue({
        ok: true, toolName: 'todoist_create_task', provider: 'todoist',
        data: { id: 'task-1' }, durationMs: 1, correlationId: 'sample',
      });
      const create = async (review: boolean) => {
        const [row] = await bundle.dbHandle.db.insert(workflows).values({
          userId, name: 'Email to task', triggerType: 'schedule',
          triggerConfig: { cron: '*/30 * * * *' },
          steps: [
            { id: 'item', name: 'Item', type: 'transform', outputTemplate: { id: '{{trigger.id}}' } },
            { id: 'task', name: 'Task', type: 'action', provider: 'todoist',
              toolName: 'todoist_create_task', deduplicateBy: 'steps.item.data.id',
              allowAutomatedWrite: !review, requireRunApproval: review, inputMapping: { content: 'Same title' } },
          ],
        }).returning();
        return row!;
      };
      const poll = async (workflow: typeof workflows.$inferSelect, id: string) => {
        const { run } = await workflowEngine.enqueueRun({
          workflow, triggerSource: 'schedule', triggerPayload: { id },
        });
        return workflowEngine.executeRun(run.id);
      };
      const workflow = await create(false);
      const pair = await Promise.all([poll(workflow, 'a'), poll(workflow, 'a')]);
      expect(pair.map(r => r.status)).toEqual(['succeeded', 'succeeded']);
      expect(pair.filter(r => (r.stepOutputs.task as { skipped?: boolean }).skipped)).toHaveLength(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect((await poll(workflow, 'a')).stepOutputs.task).toMatchObject({ skipped: true });
      expect((await poll(workflow, 'b')).status).toBe('succeeded');
      expect((await poll(workflow, '')).status).toBe('failed');
      expect(send).toHaveBeenCalledTimes(2);

      const gated = await create(true);
      const waiting = await poll(gated, 'a');
      expect(waiting.status).toBe('awaiting_approval');
      expect((await poll(gated, 'a')).stepOutputs.task).toMatchObject({ skipped: true });
      expect(send).toHaveBeenCalledTimes(2);
      const approved = await workflowEngine.decideRunApproval({
        runId: waiting.runId, workflowId: gated.id, userId, stepId: 'task', decision: 'approve',
      });
      expect((await workflowEngine.executeRun(approved.id, approved.dispatchGeneration)).status).toBe('succeeded');
      expect((await poll(gated, 'a')).stepOutputs.task).toMatchObject({ skipped: true });
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      await bundle.close();
    }
  });

  it('protects the four item-driven polling templates only', () => {
    expect(WORKFLOW_TEMPLATES.filter(t => t.steps.some(s => s.type === 'action' && s.deduplicateBy))
      .map(t => t.key).sort()).toEqual(['assignment-tracker', 'deployment-monitor', 'email-organizer', 'meeting-assistant']);
  });
});
