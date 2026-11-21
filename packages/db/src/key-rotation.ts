import { eq, ne } from 'drizzle-orm';
import {
  decryptSecret,
  encryptSecret,
  parseKeyringFromEnv,
  type KeyringConfig,
} from '@actionbridge/shared';
import type { AppDatabase } from './client.js';
import { providerConnections } from './schema.js';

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
