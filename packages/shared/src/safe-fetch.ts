import { lookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { AppError } from './errors.js';
import { assertSafeExternalUrl, isPrivateOrReservedIp, type SafeUrlOptions } from './ssrf.js';

const upstream = (safeMessage: string) => new AppError({ code: 'UPSTREAM_ERROR', statusCode: 502, safeMessage });

// Checked again at connect time, so a hostname cannot be re-pointed to a private address after validation.
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true }, (error, addresses) => {
    if (error || !addresses.length) return callback(error ?? new Error('No address found'), '', 4);
    if (addresses.some((record) => isPrivateOrReservedIp(record.address))) {
      return callback(new Error('Blocked private address'), '', 4);
    }
    if (options.all) return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/**
 * `fetch` for addresses a user typed in: HTTPS to public hosts only, no redirects,
 * and a cap on both response size and total time.
 */
export async function safeRemoteFetch(
  input: string | URL,
  init: RequestInit = {},
  options: { maxBytes?: number; timeoutMs?: number; resolveDns?: SafeUrlOptions['resolveDns']; request?: typeof httpsRequest } = {}
): Promise<Response> {
  const { maxBytes = 2_000_000, timeoutMs = 30_000 } = options;
  const url = await assertSafeExternalUrl(String(input), { resolveDns: options.resolveDns });
  if (init.body !== undefined && init.body !== null && typeof init.body !== 'string') {
    throw upstream('Unsupported request body.');
  }
  const headers = Object.fromEntries(new Headers(init.headers));
  headers['accept-encoding'] = 'identity';
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(init.signal ? [init.signal] : [])]);

  return new Promise((resolve, reject) => {
    const req = (options.request ?? httpsRequest)(url, { method: init.method ?? 'GET', headers, agent: false, signal, lookup: publicOnlyLookup }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.destroy();
        return reject(upstream('The server redirected the request. Use its final address.'));
      }
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      if (status === 204 || status === 205) {
        res.destroy();
        return resolve(new Response(null, { status, headers: responseHeaders }));
      }
      let size = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.byteLength;
          if (size > maxBytes) done(upstream('The server sent more data than allowed.'));
          else done(null, chunk);
        },
      });
      res.on('error', (error) => limit.destroy(error));
      limit.on('close', () => res.destroy());
      res.pipe(limit);
      resolve(new Response(Readable.toWeb(limit) as ReadableStream, { status, headers: responseHeaders }));
    });
    req.on('error', () => reject(upstream('Could not connect to the server.')));
    req.end(init.body ?? undefined);
  });
}
