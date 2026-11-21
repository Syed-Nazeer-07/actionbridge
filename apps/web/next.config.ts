import type { NextConfig } from 'next';

const apiInternalUrl = (process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${apiInternalUrl}/api/:path*` },
      { source: '/mcp', destination: `${apiInternalUrl}/mcp` },
      { source: '/mcp/:path*', destination: `${apiInternalUrl}/mcp/:path*` },
      { source: '/oauth/register', destination: `${apiInternalUrl}/oauth/register` },
      { source: '/oauth/authorize', destination: `${apiInternalUrl}/oauth/authorize` },
      { source: '/oauth/token', destination: `${apiInternalUrl}/oauth/token` },
      { source: '/oauth/revoke', destination: `${apiInternalUrl}/oauth/revoke` },
      { source: '/.well-known/:path*', destination: `${apiInternalUrl}/.well-known/:path*` },
      { source: '/health', destination: `${apiInternalUrl}/health` },
      { source: '/ready', destination: `${apiInternalUrl}/ready` },
      { source: '/metrics', destination: `${apiInternalUrl}/metrics` },
    ];
  },
};

export default nextConfig;
