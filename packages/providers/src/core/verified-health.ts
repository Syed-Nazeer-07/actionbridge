import { ProviderError } from '@actionbridge/shared';
import type { ConnectionProfile, HealthCheckResult } from './types.js';

export async function verifiedHealth(check: () => Promise<ConnectionProfile>, name: string): Promise<HealthCheckResult> {
  const started = Date.now();
  try {
    const profile = await check();
    return { healthy: true, checkedAt: new Date(), latencyMs: Date.now() - started, statusCode: 200, message: name + ' credential verified.', accountName: profile.externalAccountName };
  } catch (error) {
    return { healthy: false, checkedAt: new Date(), latencyMs: Date.now() - started, errorCode: error instanceof ProviderError ? error.code : 'UPSTREAM_ERROR', message: name + ' credential verification failed.' };
  }
}

export function validatedResponse<T>(result: { success: true; data: T } | { success: false }, provider: string): T {
  if (!result.success) throw new ProviderError({ provider, code: 'UPSTREAM_ERROR', statusCode: 502, safeMessage: provider + ' returned an unexpected response.' });
  return result.data;
}
