import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ApiContext } from './context.js';

/**
 * Email goes through whichever free sender the operator set up. Without one,
 * password reset and verification are simply not offered.
 */
export function emailSender(env: NodeJS.ProcessEnv) {
  const from = env.EMAIL_FROM?.trim();
  const resend = env.RESEND_API_KEY?.trim();
  const brevo = env.BREVO_API_KEY?.trim();
  if (!from || !(resend || brevo)) return null;
  return resend ? { provider: 'resend' as const, key: resend, from } : { provider: 'brevo' as const, key: brevo!, from };
}

/** Brevo documents an HTML body as required, so the same text is wrapped with its links kept clickable. */
function asHtml(text: string) {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return '<div style="white-space:pre-wrap">' + escaped.replace(/https?:\/\/\S+/g, (url) => `<a href="${url}">${url}</a>`) + '</div>';
}

export async function sendAccountEmail(ctx: ApiContext, to: string, subject: string, text: string): Promise<void> {
  const sender = emailSender(ctx.env);
  if (!sender) throw new Error('Email is not configured.');
  const request = sender.provider === 'resend'
    ? { url: 'https://api.resend.com/emails', headers: <Record<string, string>>{ Authorization: 'Bearer ' + sender.key },
        body: { from: `ActionBridge <${sender.from}>`, to: [to], subject, text } }
    : { url: 'https://api.brevo.com/v3/smtp/email', headers: <Record<string, string>>{ 'api-key': sender.key },
        body: { sender: { name: 'ActionBridge', email: sender.from }, to: [{ email: to }], subject, htmlContent: asHtml(text) } };
  const response = await ctx.fetchImpl(request.url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { ...request.headers, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(request.body),
  });
  if (!response.ok) throw new Error('Email sender returned ' + response.status);
}

export type LinkPurpose = 'reset' | 'verify';

/**
 * Signed links need no table. `binding` is something that changes when the link
 * has done its job: the password hash for a reset, so a used link stops working.
 */
function signature(ctx: ApiContext, purpose: LinkPurpose, userId: string, expires: string, binding: string) {
  const master = ctx.keyring.keys.get(ctx.keyring.activeVersion)!;
  const key = createHmac('sha256', master).update('actionbridge:account-link').digest();
  return createHmac('sha256', key).update([purpose, userId, expires, binding].join('\n')).digest();
}

export function signLink(ctx: ApiContext, purpose: LinkPurpose, userId: string, binding: string, ttlMinutes: number): string {
  const expires = String(Date.now() + ttlMinutes * 60_000);
  return [userId, expires, signature(ctx, purpose, userId, expires, binding).toString('base64url')].join('.');
}

export function readLink(token: string) {
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(token);
  return match ? { userId: match[1]!, expires: match[2]!, mac: match[3]! } : null;
}

export function linkMatches(ctx: ApiContext, purpose: LinkPurpose, link: NonNullable<ReturnType<typeof readLink>>, binding: string) {
  if (Number(link.expires) < Date.now()) return false;
  const given = Buffer.from(link.mac, 'base64url');
  const expected = signature(ctx, purpose, link.userId, link.expires, binding);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The link sits after `#`, which browsers never send to a server or a log. */
export function accountUrl(ctx: ApiContext, path: '/reset-password' | '/verify-email', token: string) {
  return ctx.getAppBaseUrl().replace(/\/$/, '') + path + '#token=' + token;
}

export function verificationEmail(ctx: ApiContext, user: { id: string; email: string }) {
  const link = accountUrl(ctx, '/verify-email', signLink(ctx, 'verify', user.id, user.email, 24 * 60));
  return sendAccountEmail(ctx, user.email, 'Confirm your ActionBridge email',
    `Open this link within 24 hours to confirm this address:\n\n${link}\n\nIf you did not create an ActionBridge account, ignore this message.`);
}
