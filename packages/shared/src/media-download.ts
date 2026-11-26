import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIPv4 } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { AppError } from './errors.js';
import { assertSafeExternalUrl, type SafeUrlOptions } from './ssrf.js';

export const MAX_BUFFERED_MEDIA_BYTES = 104_857_600;

function blocked(message: string): AppError {
  return new AppError({ code: 'SSRF_BLOCKED', statusCode: 400, safeMessage: message });
}

function invalid(message: string): AppError {
  return new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: message });
}

// Only IPv4 is supported by this transport. Resolve once, then connect directly
// to the validated address, retaining the original hostname for TLS and Host.
export async function resolveMediaTarget(rawUrl: string, options: Pick<SafeUrlOptions, 'allowedHosts' | 'resolveDns'> = {}): Promise<{ url: URL; address: string }> {
  let addresses: Array<{ address: string }> = [];
  const url = await assertSafeExternalUrl(rawUrl, {
    allowedHosts: options.allowedHosts,
    resolveDns: async (hostname) => {
      const records = await (options.resolveDns ?? ((host: string) => lookup(host, { all: true, family: 4 })))(hostname);
      addresses = records.filter((record) => isIPv4(record.address));
      return addresses;
    },
  });
  if (url.port && url.port !== '443') throw blocked('Media downloads require HTTPS port 443.');
  const hostname = url.hostname;
  const address = isIPv4(hostname) ? hostname : addresses[0]?.address;
  if (!address) throw blocked('Media downloads require a validated public IPv4 address.');
  return { url, address };
}

function validateResponse(status: number, length: string | null, encoding: string | null, maxBytes: number): void {
  if (status !== 200) throw invalid('Media source must return HTTP 200; redirects are not followed.');
  if (encoding && encoding.toLowerCase() !== 'identity') throw invalid('Compressed media responses are not supported.');
  if (length !== null && (!/^\\d+$/.test(length) || Number(length) > maxBytes || Number(length) === 0)) {
    throw invalid('Media source has an invalid or excessive content length.');
  }
}

function finish(chunks: Buffer[], size: number, contentType: string | null, maxBytes: number): { bytes: Uint8Array; contentType: string } {
  if (size === 0 || size > maxBytes) throw invalid('Media payload is empty or exceeds the configured size limit.');
  return { bytes: Buffer.concat(chunks, size), contentType: contentType || 'video/mp4' };
}

export async function downloadSafeMedia(rawUrl: string, options: {
  allowedHosts?: string[];
  maxBytes: number;
  // Trusted dependency injection for deterministic provider tests only.
  testFetch?: typeof fetch;
}): Promise<{ bytes: Uint8Array; contentType: string }> {
  const { maxBytes } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BUFFERED_MEDIA_BYTES) {
    throw new AppError({ code: 'CONFIG_ERROR', statusCode: 503, safeMessage: 'Invalid MAX_MEDIA_UPLOAD_BYTES configuration (maximum 100 MiB).' });
  }
  const { url, address } = await resolveMediaTarget(rawUrl, { allowedHosts: options.allowedHosts });
  const signal = AbortSignal.timeout(30_000);

  if (options.testFetch) {
    const response = await options.testFetch(url.toString(), { method: 'GET', redirect: 'manual', signal });
    try {
      validateResponse(response.status, response.headers.get('content-length'), response.headers.get('content-encoding'), maxBytes);
      const reader = response.body?.getReader();
      if (!reader) throw invalid('Media source has no response body.');
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > maxBytes) throw invalid('Media exceeds the configured size limit.');
          chunks.push(Buffer.from(next.value));
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      return finish(chunks, size, response.headers.get('content-type'), maxBytes);
    } finally {
      if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined);
    }
  }

  return new Promise((resolve, reject) => {
    const hostname = url.hostname;
    const req = get({
      protocol: 'https:',
      hostname: address,
      port: 443,
      path: url.pathname + url.search,
      headers: { Host: url.host, 'Accept-Encoding': 'identity' },
      // No pooled socket or second hostname resolution.
      agent: false,
      ...(isIPv4(hostname) ? {} : { servername: hostname }),
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) => checkServerIdentity(hostname, cert),
      signal,
    }, (res) => {
      void (async () => {
        try {
          validateResponse(res.statusCode ?? 0, res.headers['content-length'] ?? null, res.headers['content-encoding'] ?? null, maxBytes);
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of res) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.byteLength;
            if (size > maxBytes) throw invalid('Media exceeds the configured size limit.');
            chunks.push(bytes);
          }
          resolve(finish(chunks, size, res.headers['content-type'] ?? null, maxBytes));
        } catch (error) {
          res.destroy();
          reject(error instanceof AppError ? error : new AppError({ code: 'UPSTREAM_ERROR', statusCode: 502, safeMessage: 'Media download failed.' }));
        }
      })();
    });
    req.on('error', () => reject(new AppError({ code: 'UPSTREAM_ERROR', statusCode: 502, safeMessage: 'Media download connection failed.' })));
  });
}
