import os from 'node:os';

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

/** LAN / tunnel hosts that may open the Next.js *dev* server (blocked by default). */
function allowedDevOrigins(): string[] {
  const fromEnv =
    process.env.NEXT_DEV_ALLOWED_ORIGINS?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  const local = Object.values(os.networkInterfaces())
    .flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n!.address);
  return [...new Set([...fromEnv, ...local])];
}

const config: NextConfig = {
  // Compact runtime image for Docker (`apps/web/.next/standalone`).
  output: 'standalone',
  // Workspace packages ship TypeScript source.
  transpilePackages: ['@repo/ui', '@repo/chart-core', '@repo/types'],
  reactStrictMode: true,
  // Phones/tablets hit http://192.168.x.x:3000 — without this, Next blocks /_next flight
  // and client hydration never finishes (blank chart, "API checking").
  allowedDevOrigins: allowedDevOrigins(),
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
};

export default config;
