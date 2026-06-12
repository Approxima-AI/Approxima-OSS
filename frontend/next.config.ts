import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  images: { unoptimized: true },
  turbopack: {
    resolveAlias: {
      next: path.resolve(__dirname, "../node_modules/next"),
    },
  },
  ...(process.env.NODE_ENV === "production" ? { output: "export" as const } : {}),
  async rewrites() {
    return [
      { source: "/api/:path*", destination: "http://localhost:8787/api/:path*" },
      // Route /{tab} to dashboard page
      { source: "/:tab(suites|overview|skills|settings|admin|journeys)", destination: "/dashboard" },
    ];
  },
};

export default nextConfig;
