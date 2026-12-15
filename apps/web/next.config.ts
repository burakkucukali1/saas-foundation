import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  // Workspace packages are TypeScript sources (no build step).
  transpilePackages: ['@workspace/logger'],
};

export default config;
