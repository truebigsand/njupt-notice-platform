import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Prisma 的查询引擎是 .so.node 二进制，默认不会被 traced 进 standalone
  outputFileTracingIncludes: {
    "/**/*": ["./src/generated/**/*.node"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
