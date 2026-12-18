import { and, eq, ne } from 'drizzle-orm';
import {
  decryptSecret,
  encryptSecret,
  parseKeyringFromEnv,
  type KeyringConfig,
} from '@actionbridge/shared';
import type { AppDatabase } from './client.js';
import { githubWebhookSubscriptions, providerConnections } from './schema.js';

export function buildConnectionAad(userId: string, provider: string): string {
  return `provider_connection:${userId}:${provider}`;
}

export function buildOAuthStateAad(userId: string, provider: string): string {
  return `oauth_state:${userId}:${provider}`;
}

export async function rotateEncryptedConnections(
  db: AppDatabase,
  keyring: KeyringConfig = parseKeyringFromEnv()
): Promise<{ rotatedCount: number; targetKeyVersion: number }> {
  const rows = await db
    .select()
    .from(providerConnections)
    .where(ne(providerConnections.encryptionKeyVersion, keyring.activeVersion));

  let rotatedCount = 0;

  for (const row of rows) {
    const aad = buildConnectionAad(row.userId, row.provider);
    let nextAccess = row.encryptedAccessToken;
    let nextRefresh = row.encryptedRefreshToken;

    if (row.encryptedAccessToken) {
      const plain = decryptSecret(row.encryptedAccessToken, aad, keyring);
      nextAccess = encryptSecret(plain, aad, keyring).ciphertext;
    }

    if (row.encryptedRefreshToken) {
      const plain = decryptSecret(row.encryptedRefreshToken, aad, keyring);
      nextRefresh = encryptSecret(plain, aad, keyring).ciphertext;
    }

    await db
      .update(providerConnections)
      .set({
        encryptedAccessToken: nextAccess,
        encryptedRefreshToken: nextRefresh,
        encryptionKeyVersion: keyring.activeVersion,
        updatedAt: new Date(),
      })
      .where(eq(providerConnections.id, row.id));

    rotatedCount += 1;
  }

  return { rotatedCount, targetKeyVersion: keyring.activeVersion };
}

export function buildGitHubWebhookAad(userId:string,workflowId:string,subscriptionId:string):string {
  return `github_webhook:${userId}:${workflowId}:${subscriptionId}`;
}

export async function rotateEncryptedGitHubWebhooks(db:AppDatabase,keyring:KeyringConfig=parseKeyringFromEnv()):Promise<{rotatedCount:number;targetKeyVersion:number}> {
  const rows=await db.select().from(githubWebhookSubscriptions).where(ne(githubWebhookSubscriptions.encryptionKeyVersion,keyring.activeVersion));
  let rotatedCount=0;
  for(const row of rows){
    const aad=buildGitHubWebhookAad(row.userId,row.workflowId,row.id);
    const next=encryptSecret(decryptSecret(row.encryptedSecret,aad,keyring),aad,keyring);
    // Compare the old ciphertext so a concurrent revocation/rotation cannot be overwritten.
    const changed=await db.update(githubWebhookSubscriptions).set({encryptedSecret:next.ciphertext,encryptionKeyVersion:next.keyVersion})
      .where(and(eq(githubWebhookSubscriptions.id,row.id),eq(githubWebhookSubscriptions.encryptedSecret,row.encryptedSecret))).returning({id:githubWebhookSubscriptions.id});
    rotatedCount+=changed.length;
  }
  return {rotatedCount,targetKeyVersion:keyring.activeVersion};
}
