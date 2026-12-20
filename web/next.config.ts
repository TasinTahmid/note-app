import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Writes .next/standalone: a small server.js plus only the node_modules it
  // needs, so the Docker image does not carry the full dependency tree.
  output: 'standalone',
  poweredByHeader: false,
};

export default nextConfig;
