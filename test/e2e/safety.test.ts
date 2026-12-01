import { afterEach, describe, expect, it } from "vitest";
import { assertLocalOrigin, isolatedEnv } from "./safety";
describe("acceptance isolation", () => {
  it.each(["https://remote.example.test", "http://localhost.example:3000", "http://127.0.0.1", "http://user:secret@127.0.0.1:3000", "http://127.0.0.1:3000/path", "http://127.0.0.1:3000?key=secret"]) ("rejects unsafe target %s", (url) => expect(() => assertLocalOrigin(url)).toThrow());
  it("accepts only explicit loopback origins", () => expect(assertLocalOrigin("http://127.0.0.1:1234")).toBe("http://127.0.0.1:1234"));
  it("accepts the Next local redirect hostname", () => expect(assertLocalOrigin("http://localhost:1234")).toBe("http://localhost:1234"));
  const original = process.env.SERPAPI_API_KEY;
  afterEach(() => { if (original === undefined) delete process.env.SERPAPI_API_KEY; else process.env.SERPAPI_API_KEY = original; });
  it("only enables Blob storage for an explicit local fixture", () => {
    const input = { app: "http://127.0.0.1:1", api: "http://127.0.0.1:2", llm: "http://127.0.0.1:3", databaseUrl: "postgresql://fixture@127.0.0.1:4/sme_neon_it_test", identitySecret: "local-test" };
    const blob = { api: "http://127.0.0.1:5", storeId: "store_fixture", token: "fixture-token" };
    expect(isolatedEnv(input).BLOB_READ_WRITE_TOKEN).toBeUndefined();
    expect(isolatedEnv(input).VERCEL_BLOB_API_URL).toBeUndefined();
    expect(isolatedEnv({ ...input, blob })).toMatchObject({
      BLOB_READ_WRITE_TOKEN: blob.token, BLOB_STORE_ID: blob.storeId, VERCEL_BLOB_API_URL: blob.api,
    });
    expect(() => isolatedEnv({ ...input, blob: { ...blob, api: "https://remote.example.test" } })).toThrow();
  });
  it("does not inherit paid keys or production fixture conversion", () => {
    process.env.SERPAPI_API_KEY = "must-not-escape";
    const env = isolatedEnv({ app: "http://127.0.0.1:1", api: "http://127.0.0.1:2", llm: "http://127.0.0.1:3", databaseUrl: "postgresql://fixture@127.0.0.1:4/sme_neon_it_test", identitySecret: "fixture-secret" });
    expect(env.SERPAPI_API_KEY).toBeUndefined(); expect(env.VERCEL_ENV).toBeUndefined(); expect(env.SCAN_SOURCES).toBe("fixture"); expect(env.SCAN_FIXTURE).toBe("unavailable-ig"); expect(env.OWNER_SELF_SERVICE_CLAIM).toBeUndefined(); expect(env.OFFER_PROMOTIONS_ENABLED).toBe("true"); expect(env.WORK_PACKS_ENABLED).toBe("true"); expect(env.CONTEXTUAL_ASSISTANT_ENABLED).toBe("true"); expect(env.PREVIEW_DRAFT_ENABLED).toBe("true");
  });
});
