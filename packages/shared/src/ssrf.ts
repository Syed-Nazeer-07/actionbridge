import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { AppError } from './errors.js';

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();

  // Handle IPv4-mapped IPv6 like ::ffff:127.0.0.1
  if (trimmed.startsWith('::ffff:')) {
    const mapped = trimmed.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }

  if (net.isIPv4(trimmed)) {
    const ipInt = ipv4ToInt(trimmed);
    if (ipInt === null) return true;
    return (
      inCidr4(ipInt, '0.0.0.0', 8) || // "this" network
      inCidr4(ipInt, '10.0.0.0', 8) || // RFC1918
      inCidr4(ipInt, '100.64.0.0', 10) || // CGNAT
      inCidr4(ipInt, '127.0.0.0', 8) || // Loopback
      inCidr4(ipInt, '169.254.0.0', 16) || // Link-local / Cloud metadata
      inCidr4(ipInt, '172.16.0.0', 12) || // RFC1918
      inCidr4(ipInt, '192.0.0.0', 24) || // IETF protocol assignments
      inCidr4(ipInt, '192.0.2.0', 24) || // TEST-NET-1
      inCidr4(ipInt, '192.168.0.0', 16) || // RFC1918
      inCidr4(ipInt, '198.18.0.0', 15) || // Benchmarking
      inCidr4(ipInt, '198.51.100.0', 24) || // TEST-NET-2
      inCidr4(ipInt, '203.0.113.0', 24) || // TEST-NET-3
      inCidr4(ipInt, '224.0.0.0', 4) || // Multicast
      inCidr4(ipInt, '240.0.0.0', 4) // Reserved / broadcast
    );
  }

  if (net.isIPv6(trimmed)) {
    const normalized = trimmed.split('%')[0]!;
    if (normalized === '::' || normalized === '::1') return true;
    // fc00::/7 (Unique Local Addresses: fc00..fdff)
    if (/^f[cd][0-9a-f]{2}:/i.test(normalized)) return true;
    // fe80::/10 (Link-local)
    if (/^fe[89ab][0-9a-f]:/i.test(normalized)) return true;
    // ff00::/8 (Multicast)
    if (/^ff[0-9a-f]{2}:/i.test(normalized)) return true;
    return false;
  }

  return true;
}

export interface SafeUrlOptions {
  allowedHosts?: string[];
  allowHttpForTests?: boolean;
  resolveDns?: (hostname: string) => Promise<Array<{ address: string }>>;
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  options: SafeUrlOptions = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      safeMessage: 'Invalid external URL format.',
    });
  }

  const allowedProtocols = options.allowHttpForTests ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new AppError({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
      safeMessage: `External URL protocol "${parsed.protocol}" is not allowed; HTTPS is required.`,
    });
  }

  if (parsed.username || parsed.password) {
    throw new AppError({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
      safeMessage: 'Embedded credentials in external URLs are not permitted.',
    });
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new AppError({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
      safeMessage: `Target host "${hostname}" is blocked by SSRF policy.`,
    });
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const normalizedAllowed = options.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
    const matches = normalizedAllowed.some(
      (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`)
    );
    if (!matches) {
      throw new AppError({
        code: 'SSRF_BLOCKED',
        statusCode: 400,
        safeMessage: `Host "${hostname}" is not in ALLOWED_MEDIA_HOSTS.`,
      });
    }
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new AppError({
        code: 'SSRF_BLOCKED',
        statusCode: 400,
        safeMessage: `Direct IP address "${hostname}" is private or reserved and blocked.`,
      });
    }
    return parsed;
  }

  const resolver =
    options.resolveDns ??
    (async (host: string) => {
      const results = await lookup(host, { all: true });
      return results;
    });

  let addresses: Array<{ address: string }>;
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new AppError({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
      safeMessage: `Could not resolve hostname "${hostname}".`,
    });
  }

  if (addresses.length === 0) {
    throw new AppError({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
      safeMessage: `Hostname "${hostname}" resolved to no addresses.`,
    });
  }

  for (const record of addresses) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new AppError({
        code: 'SSRF_BLOCKED',
        statusCode: 400,
        safeMessage: `Hostname "${hostname}" resolved to a private or reserved IP address and was blocked.`,
      });
    }
  }

  return parsed;
}
