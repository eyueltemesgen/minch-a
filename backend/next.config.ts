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
  async rewrites() {
    // Developers were promised https://minchai-api.vercel.app/v1/chat/completions,
    // not the /api prefix the App Router gives the route for free.
    return [{ source: "/v1/:path*", destination: "/api/v1/:path*" }];
  },
  async headers() {
    return [
      {
        // Any origin may call the public API with a bearer key; cookies are not
        // used there, so a wildcard origin is safe.
        source: "/v1/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Headers", value: "Authorization, Content-Type" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          { key: "Access-Control-Max-Age", value: "86400" },
        ],
      },
    ];
  },
};

export default nextConfig;
