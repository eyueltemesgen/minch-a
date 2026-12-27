import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["@prisma/client"],
  // The offline knowledge shards are read from disk at request time, which
  // Vercel's tracer cannot see. Without this the API runs on a bundle with no
  // `knowledge/` directory and claims every question is uncovered.
  outputFileTracingIncludes: {
    "/api/**/*": ["./knowledge/**/*"],
  },
};

export default nextConfig;
