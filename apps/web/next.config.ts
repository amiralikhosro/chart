import type { NextConfig } from 'next';

/**
 * Security headers on every page: no framing (paper orders and alerts are one click away,
 * so clickjacking matters), no MIME sniffing, no referrer leaks to other origins. A full
 * script CSP needs per-request nonces for Next's inline scripts and is left for later.
 */
const SECURITY_HEADERS = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const config: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: ['@repo/ui', '@repo/chart-core', '@repo/types'],
  reactStrictMode: true,
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
};

export default config;
