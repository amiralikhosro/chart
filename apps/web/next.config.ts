import type { NextConfig } from 'next';

const config: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: ['@repo/ui', '@repo/chart-core', '@repo/types'],
  reactStrictMode: true,
};

export default config;
