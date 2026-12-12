import { describe, expect, it } from "vitest";

import nextConfig from "../next.config";

describe("MCP discovery rewrites and consent headers", () => {
  it("maps both .well-known documents to their route handlers", async () => {
    const rewrites = (await nextConfig.rewrites?.()) as Array<{ source: string; destination: string }>;
    expect(rewrites).toEqual(
      expect.arrayContaining([
        { source: "/.well-known/oauth-protected-resource", destination: "/api/mcp/well-known/protected-resource" },
        { source: "/.well-known/oauth-authorization-server", destination: "/api/mcp/well-known/authorization-server" },
      ]),
    );
  });

  it("forbids framing the consent page", async () => {
    const headers = (await nextConfig.headers?.()) ?? [];
    const consent = headers.find((h) => h.source === "/:locale/connect-ai");
    expect(consent?.headers).toEqual(
      expect.arrayContaining([
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
      ]),
    );
  });
});
