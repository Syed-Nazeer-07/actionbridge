import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from './errors.js';

const scrypt = promisify(scryptCallback);

export interface KeyringConfig {
  activeVersion: number;
  keys: Map<number, Buffer>;
}

export function parseKeyringFromEnv(env: NodeJS.ProcessEnv = process.env): KeyringConfig {
  const keys = new Map<number, Buffer>();
  const masterSpec = env.ENCRYPTION_MASTER_KEYS?.trim();

  if (masterSpec) {
    for (const entry of masterSpec.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const sep = trimmed.indexOf(':');
      if (sep <= 0) {
        throw new AppError({
          code: 'CONFIG_ERROR',
          statusCode: 500,
          safeMessage: 'Invalid ENCRYPTION_MASTER_KEYS format; expected "<version>:<64hex>".',
        });
      }
      const version = Number(trimmed.slice(0, sep));
      const hex = trimmed.slice(sep + 1).trim();
      if (!Number.isInteger(version) || version < 1 || !/^[0-9a-fA-F]{64}$/.test(hex)) {
        throw new AppError({
          code: 'CONFIG_ERROR',
          statusCode: 500,
          safeMessage: `Invalid encryption key entry for version "${trimmed.slice(0, sep)}".`,
        });
      }
      keys.set(version, Buffer.from(hex, 'hex'));
    }
  } else if (env.ENCRYPTION_KEY?.trim()) {
    const raw = env.ENCRYPTION_KEY.trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      keys.set(1, Buffer.from(raw, 'hex'));
    } else {
      const buf = Buffer.from(raw, 'base64');
      if (buf.length !== 32) {
        throw new AppError({
          code: 'CONFIG_ERROR',
          statusCode: 500,
          safeMessage: 'ENCRYPTION_KEY must be 64 hex chars or 32-byte base64.',
        });
      }
      keys.set(1, buf);
    }
  } else if (env.NODE_ENV === 'test' || env.NODE_ENV === 'development') {
    // Deterministic dev/test fallback only outside production
    const fallback = createHash('sha256')
      .update('actionbridge-local-dev-insecure-fallback-key')
      .digest();
    keys.set(1, fallback);
  } else {
    throw new AppError({
      code: 'CONFIG_ERROR',
      statusCode: 500,
      safeMessage: 'ENCRYPTION_MASTER_KEYS must be configured in production.',
    });
  }

  const activeVersion = Number(env.ENCRYPTION_ACTIVE_KEY_VERSION ?? '1');
  if (!keys.has(activeVersion)) {
    const firstKey = keys.keys().next().value;
    if (firstKey === undefined) {
      throw new AppError({
        code: 'CONFIG_ERROR',
        statusCode: 500,
        safeMessage: 'No encryption keys available in keyring.',
      });
    }
    return { activeVersion: firstKey, keys };
  }

  return { activeVersion, keys };
}

export function encryptSecret(
  plaintext: string,
  aad: string,
  keyring: KeyringConfig = parseKeyringFromEnv()
): { ciphertext: string; keyVersion: number } {
  const key = keyring.keys.get(keyring.activeVersion);
  if (!key) {
    throw new AppError({
      code: 'CONFIG_ERROR',
      statusCode: 500,
      safeMessage: `Active encryption key version ${keyring.activeVersion} not found.`,
    });
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    keyVersion: keyring.activeVersion,
    ciphertext: `v${keyring.activeVersion}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`,
  };
}

export function decryptSecret(
  encoded: string,
  aad: string,
  keyring: KeyringConfig = parseKeyringFromEnv()
): string {
  const parts = encoded.split(':');
  if (parts.length !== 4 || !parts[0]?.startsWith('v')) {
    throw new AppError({
      code: 'CRYPTO_ERROR',
      statusCode: 500,
      safeMessage: 'Malformed encrypted credential envelope.',
    });
  }

  const version = Number(parts[0].slice(1));
  const key = keyring.keys.get(version);
  if (!key) {
    throw new AppError({
      code: 'CRYPTO_ERROR',
      statusCode: 500,
      safeMessage: `Missing decryption key for version v${version}.`,
    });
  }

  const iv = Buffer.from(parts[1]!, 'base64');
  const tag = Buffer.from(parts[2]!, 'base64');
  const ciphertext = Buffer.from(parts[3]!, 'base64');

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new AppError({
      code: 'CRYPTO_ERROR',
      statusCode: 500,
      safeMessage: 'Credential decryption failed integrity verification.',
      internalDetails: err instanceof Error ? err.message : String(err),
    });
  }
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function generateRandomToken(prefix = '', byteLength = 32): string {
  const random = randomBytes(byteLength).toString('base64url');
  return `${prefix}${random}`;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt:16384:8:1:${salt.toString('base64')}:${derived.toString('base64')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  const derived = (await scrypt(password, salt, expected.length)) as Buffer;
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function hashArguments(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args), 'utf8').digest('hex');
}

export function generateCodeVerifier(): string {
  return randomBytes(48).toString('base64url');
}

export function computeCodeChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function verifyCodeChallengeS256(verifier: string, expectedChallenge: string): boolean {
  if (!verifier || !expectedChallenge) return false;
  const actual = computeCodeChallengeS256(verifier);
  const aBuf = Buffer.from(actual, 'utf8');
  const bBuf = Buffer.from(expectedChallenge, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}
