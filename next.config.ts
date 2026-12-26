import type { NextConfig } from "next";

const fixtureDist = process.env.SME_TEST_NEXT_DIST;
const ownedDevOutput = process.env.NODE_ENV === "development" && process.env.SME_TEST_IDENTITY === "owned-local" &&
  fixtureDist && /^\.next\/f-[a-f0-9]{8}$/.test(fixtureDist) ? fixtureDist : undefined;

const nextConfig: NextConfig = {
  ...(ownedDevOutput ? { distDir: ownedDevOutput, typescript: { tsconfigPath: `${ownedDevOutput}.tsconfig.json` } } : {}),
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
  // OAuth discovery lives at the origin root by specification (RFC 8414, RFC 9728).
  // The rewrites keep the handlers under app/api/mcp; the routes themselves
  // answer 404 unless MCP_SERVER_ENABLED is "true".
  async rewrites() {
    return [
      { source: "/.well-known/oauth-protected-resource", destination: "/api/mcp/well-known/protected-resource" },
      { source: "/.well-known/oauth-authorization-server", destination: "/api/mcp/well-known/authorization-server" },
    ];
  },
  // The AI-app consent page must never be framed (clickjacking on Allow).
  async headers() {
    return [
      {
        source: "/:locale/connect-ai",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  images: {
    remotePatterns: [{ protocol: "https", hostname: "images.pexels.com" }],
  },
};

export default nextConfig;
