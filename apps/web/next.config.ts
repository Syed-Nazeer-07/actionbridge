import type { NextConfig } from 'next';

const apiInternalUrl = (process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        // Keep the existing static Next.js rendering and theme initialization.
        // This is a targeted anti-framing/embedding policy, not a full script CSP.
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    }];
  },
  async rewrites() {
    // Browser navigation and MCP transport share /mcp. Protocol traffic must
    // reach Fastify before Next resolves the dashboard page.
    const beforeFiles = [
      ['authorization', 'Bearer .+'],
      ['accept', '.*text/event-stream.*'],
      ['content-type', 'application/json.*'],
      ['mcp-session-id', '.+'],
    ].map(([key, value]) => ({
      source: '/mcp',
      has: [{ type: 'header' as const, key: key!, value }],
      destination: `${apiInternalUrl}/mcp`,
    }));
    const afterFiles = [
      { source: '/api/:path*', destination: `${apiInternalUrl}/api/:path*` },
      { source: '/mcp/:path*', destination: `${apiInternalUrl}/mcp/:path*` },
      { source: '/oauth/register', destination: `${apiInternalUrl}/oauth/register` },
      { source: '/oauth/authorize', destination: `${apiInternalUrl}/oauth/authorize` },
      { source: '/oauth/token', destination: `${apiInternalUrl}/oauth/token` },
      { source: '/oauth/revoke', destination: `${apiInternalUrl}/oauth/revoke` },
      { source: '/.well-known/:path*', destination: `${apiInternalUrl}/.well-known/:path*` },
      { source: '/health', destination: `${apiInternalUrl}/health` },
      { source: '/ready', destination: `${apiInternalUrl}/ready` },
      { source: '/ready/automation', destination: `${apiInternalUrl}/ready/automation` },
      { source: '/metrics', destination: `${apiInternalUrl}/metrics` },
    ];
    return { beforeFiles, afterFiles, fallback: [] };
  },
};

export default nextConfig;
