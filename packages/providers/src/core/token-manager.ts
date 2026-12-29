import { eq } from 'drizzle-orm';
import {
  buildConnectionAad,
  providerConnections,
  type AppDatabase,
} from '@actionbridge/db';
import {
  AppError,
  decryptSecret,
  encryptSecret,
  parseKeyringFromEnv,
  redactString,
  type KeyringConfig,
} from '@actionbridge/shared';
import type { DecryptedCredentials, ProviderAdapter } from './types.js';

export type ConnectionRow = typeof providerConnections.$inferSelect;

export class TokenManager {
  private readonly refreshLocks = new Map<string, Promise<DecryptedCredentials>>();
  private readonly keyring: KeyringConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options?: {
    keyring?: KeyringConfig;
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
  }) {
    this.keyring = options?.keyring ?? parseKeyringFromEnv();
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch;
    this.env = options?.env ?? process.env;
  }

  decryptConnection(row: ConnectionRow): DecryptedCredentials {
    if (!row.encryptedAccessToken) {
      throw new AppError({
        code: 'CONNECTION_NOT_READY',
        statusCode: 400,
        safeMessage: `Connection for "${row.provider}" has no active credentials.`,
      });
    }

    const aad = buildConnectionAad(row.userId, row.provider);
    const accessToken = decryptSecret(row.encryptedAccessToken, aad, this.keyring);
    const refreshToken = row.encryptedRefreshToken
      ? decryptSecret(row.encryptedRefreshToken, aad, this.keyring)
      : undefined;

    return {
      accessToken,
      refreshToken,
      tokenExpiresAt: row.tokenExpiresAt,
      authMethod: row.authMethod,
      scopes: row.scopes ?? [],
      metadata: row.metadata ?? {},
    };
  }

  async getValidCredentials(
    db: AppDatabase,
    adapter: ProviderAdapter,
    row: ConnectionRow
  ): Promise<DecryptedCredentials> {
    if (row.status !== 'connected') {
      throw new AppError({
        code: 'CONNECTION_NOT_READY',
        statusCode: 400,
        safeMessage: `${adapter.displayName} connection status is "${row.status}". Please reconnect.`,
      });
    }

    const creds = this.decryptConnection(row);
    const expiresAtMs = creds.tokenExpiresAt ? creds.tokenExpiresAt.getTime() : null;
    const needsRefresh = expiresAtMs !== null && expiresAtMs - Date.now() < 120_000;

    if (!needsRefresh) {
      return creds;
    }

    if (!creds.refreshToken || !adapter.refreshToken) {
      await db
        .update(providerConnections)
        .set({
          status: 'expired',
          lastErrorCode: 'TOKEN_EXPIRED',
          lastErrorMessage: 'Access token expired and no refresh token is available.',
          updatedAt: new Date(),
        })
        .where(eq(providerConnections.id, row.id));

      throw new AppError({
        code: 'TOKEN_REFRESH_FAILED',
        statusCode: 401,
        safeMessage: `${adapter.displayName} token expired. Please reconnect ${adapter.displayName}.`,
      });
    }

    const lockKey = row.id;
    const existing = this.refreshLocks.get(lockKey);
    if (existing) {
      return existing;
    }

    const refreshPromise = this.performRefresh(db, adapter, row, creds.refreshToken).finally(() => {
      this.refreshLocks.delete(lockKey);
    });
    this.refreshLocks.set(lockKey, refreshPromise);
    return refreshPromise;
  }

  private async performRefresh(
    db: AppDatabase,
    adapter: ProviderAdapter,
    row: ConnectionRow,
    refreshToken: string
  ): Promise<DecryptedCredentials> {
    try {
      const refreshed = await adapter.refreshToken!(refreshToken, this.fetchImpl, this.env);
      const aad = buildConnectionAad(row.userId, row.provider);
      const encAccess = encryptSecret(refreshed.accessToken, aad, this.keyring);
      const nextRefresh = refreshed.refreshToken ?? refreshToken;
      const encRefresh = encryptSecret(nextRefresh, aad, this.keyring);
      const mergedScopes = refreshed.scopes.length > 0 ? refreshed.scopes : row.scopes;

      await db
        .update(providerConnections)
        .set({
          status: 'connected',
          encryptedAccessToken: encAccess.ciphertext,
          encryptedRefreshToken: encRefresh.ciphertext,
          encryptionKeyVersion: encAccess.keyVersion,
          tokenExpiresAt: refreshed.expiresAt ?? null,
          scopes: mergedScopes,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(providerConnections.id, row.id));

      return {
        accessToken: refreshed.accessToken,
        refreshToken: nextRefresh,
        tokenExpiresAt: refreshed.expiresAt ?? null,
        authMethod: row.authMethod,
        scopes: mergedScopes,
        metadata: row.metadata ?? {},
      };
    } catch (err) {
      const revoked =
        (err instanceof AppError && (err.statusCode === 401 || err.code === 'UNAUTHORIZED')) ||
        (err instanceof Error && /\b(invalid_grant|revoked|unauthorized_client)\b/i.test(err.message));
      const safeReason =
        err instanceof AppError
          ? redactString(err.safeMessage)
          : revoked
            ? 'Provider access was revoked. Please reconnect.'
            : 'Automatic OAuth token refresh failed. Please reconnect.';

      await db
        .update(providerConnections)
        .set({
          status: 'needs_reauth',
          lastErrorCode: revoked ? 'TOKEN_REVOKED' : 'TOKEN_REFRESH_FAILED',
          lastErrorMessage: safeReason,
          updatedAt: new Date(),
        })
        .where(eq(providerConnections.id, row.id));

      throw new AppError({
        code: 'TOKEN_REFRESH_FAILED',
        statusCode: 401,
        safeMessage: revoked
          ? `${adapter.displayName} token refresh failed because access was revoked. Please reconnect ${adapter.displayName}.`
          : `${adapter.displayName} token refresh failed. Please reconnect ${adapter.displayName}.`,
        internalDetails: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
