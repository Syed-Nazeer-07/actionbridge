import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { AppError } from './errors.js';

// BlockList also applies the IPv4 rules to IPv4-mapped IPv6 such as ::ffff:7f00:1.
const reserved = new net.BlockList();
for (const [base, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], // includes cloud metadata
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) reserved.addSubnet(base, prefix, 'ipv4');
for (const [base, prefix] of [
  ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) reserved.addSubnet(base, prefix, 'ipv6');

export function isPrivateOrReservedIp(ip: string): boolean {
  const address = ip.trim().toLowerCase().split('%')[0]!;
  const family = net.isIP(address);
  return family === 0 || reserved.check(address, family === 4 ? 'ipv4' : 'ipv6');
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
