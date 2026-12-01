import type { NextConfig } from "next";

const localFixture = process.env.NODE_ENV === "development" && process.env.SME_TEST_IDENTITY === "owned-local";

const nextConfig: NextConfig = {
  ...(localFixture ? {
    experimental: {
      // Fixture processes can be force-stopped on Windows. Start each with fresh compilation state.
      turbopackFileSystemCacheForDev: false,
      // Next persists its development log for MCP independently of stdout.
      ...(process.env.SME_TEST_QUIET === "1" ? { mcpServer: false } : {}),
    },
  } : {}),
  // Next's development type filter can miss Windows paths during a build.
  ...(process.env.NODE_ENV === "production" ? { typescript: { tsconfigPath: "tsconfig.build.json" } } : {}),
  // A stray lockfile in the home directory makes Next infer the wrong workspace root.
  turbopack: {
    root: import.meta.dirname,
    // The browser bundle gets no locale strings; each page layout provides its
    // one locale (lib/locale-data/registry.ts). Server, SSR and tests keep the
    // real module with every locale.
    resolveAlias: { "@/lib/locale-data/all": { browser: "./lib/locale-data/browser.ts" } },
  },
  // The vendored backend packages ship TypeScript sources (main: ./src/index.ts),
  // so Next has to compile them as part of the app bundle.
  transpilePackages: [
    "@sme-scanner/scoring",
    "@sme-scanner/region",
    "@sme-scanner/scan-engine",
    "@sme-scanner/contracts",
  ],
  images: {
    remotePatterns: [{ protocol: "https", hostname: "images.pexels.com" }],
  },
};

export default nextConfig;
