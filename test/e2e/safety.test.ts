import { afterEach, describe, expect, it, vi } from "vitest";
import { nextCampaignWorkspace } from "./campaign-cohort";
import { studioCampaignEnabled } from "../../lib/studio/flag";
import { assertLocalOrigin, isolatedEnv } from "./safety";
describe("acceptance isolation", () => {
  it("allows only fixture-generated campaign workspaces when Studio is enabled", () => {
    const app = "http://127.0.0.1:3000";
    const input = { app, api: app, llm: app, identitySecret: "local", databaseUrl: "local" };
    const other = "68299c24-2be1-4127-bca0-f0c9102c3598";
    try {
      vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
      vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", other);
      const env = isolatedEnv(input);
      const id = nextCampaignWorkspace();
      expect(studioCampaignEnabled(id, env)).toBe(true);
      expect(studioCampaignEnabled(other, env)).toBe(false);
      expect(nextCampaignWorkspace()).not.toBe(id);
      vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "false");
      expect(studioCampaignEnabled(id, isolatedEnv(input))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each(["https://remote.example.test", "http://localhost.example:3000", "http://127.0.0.1", "http://user:secret@127.0.0.1:3000", "http://127.0.0.1:3000/path", "http://127.0.0.1:3000?key=secret"]) ("rejects unsafe target %s", (url) => expect(() => assertLocalOrigin(url)).toThrow());
  it("accepts only explicit loopback origins", () => expect(assertLocalOrigin("http://127.0.0.1:1234")).toBe("http://127.0.0.1:1234"));
  it("accepts the Next local redirect hostname", () => expect(assertLocalOrigin("http://localhost:1234")).toBe("http://localhost:1234"));
  const original = process.env.SERPAPI_API_KEY;
  afterEach(() => { if (original === undefined) delete process.env.SERPAPI_API_KEY; else process.env.SERPAPI_API_KEY = original; });
  it("does not inherit paid keys or production fixture conversion", () => {
    process.env.SERPAPI_API_KEY = "must-not-escape";
    const env = isolatedEnv({ app: "http://127.0.0.1:1", api: "http://127.0.0.1:2", llm: "http://127.0.0.1:3", databaseUrl: "postgresql://fixture@127.0.0.1:4/sme_neon_it_test", identitySecret: "fixture-secret" });
    expect(env.SERPAPI_API_KEY).toBeUndefined(); expect(env.VERCEL_ENV).toBeUndefined(); expect(env.SCAN_SOURCES).toBe("fixture"); expect(env.SCAN_FIXTURE).toBe("unavailable-ig"); expect(env.OWNER_SELF_SERVICE_CLAIM).toBeUndefined(); expect(env.OFFER_PROMOTIONS_ENABLED).toBe("true"); expect(env.WORK_PACKS_ENABLED).toBe("true"); expect(env.CONTEXTUAL_ASSISTANT_ENABLED).toBe("true"); expect(env.PREVIEW_DRAFT_ENABLED).toBe("true");
  });
});
