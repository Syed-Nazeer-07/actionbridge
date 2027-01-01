import { describe, expect, it } from 'vitest';
import { actionApprovals, buildConnectionAad, providerConnections } from '@actionbridge/db';
import { GITHUB_SCOPE_REPO } from '@actionbridge/providers';
import { encryptSecret, parseKeyringFromEnv } from '@actionbridge/shared';
import { createTestServer, registerTestUser } from './helpers.js';

describe('approval preview', () => {
  it('shows the approver every argument of a large write, with secrets still redacted', async () => {
    const bundle = await createTestServer();
    try {
      const user = await registerTestUser(bundle.baseUrl, {
        email: 'preview@actionbridge.dev', name: 'Preview Owner', password: 'StrongPassword123!',
      });
      const token = encryptSecret(
        'preview-test-token', buildConnectionAad(user.userId, 'github'), parseKeyringFromEnv(bundle.server.ctx.env),
      );
      await bundle.dbHandle.db.insert(providerConnections).values({
        userId: user.userId, provider: 'github', authMethod: 'oauth2', status: 'connected',
        scopes: [GITHUB_SCOPE_REPO], encryptedAccessToken: token.ciphertext, encryptionKeyVersion: token.keyVersion,
      });

      // Far past the 8 KB limit used for execution logs.
      const body = `${'Status report. '.repeat(1500)}END-MARKER ghp_abcdefghij1234567890`;
      const args = { owner: 'acme', repo: 'demo', title: 'Report', body };
      const expected = body.replace('ghp_abcdefghij1234567890', '[REDACTED]');

      const engine = bundle.server.ctx.toolEngine;
      await expect(engine.executeTool({
        userId: user.userId, toolName: 'github_create_issue', rawArguments: args, source: 'explorer',
      })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
      const [approval] = await bundle.dbHandle.db.select().from(actionApprovals);
      expect(approval?.argumentsPreview).toEqual({ ...args, body: expected });

      // Automations freeze their own preview before pausing.
      const paused = await engine.prepareWorkflowApproval({
        userId: user.userId, toolName: 'github_create_issue', expectedProvider: 'github', rawArguments: args,
      });
      expect(paused.preview).toEqual({ ...args, body: expected });
    } finally {
      await bundle.close();
    }
  });
});
