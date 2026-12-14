import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import type { McpCodeRow, McpConnection, McpTokenKind, McpTokenRow } from "@/lib/repositories/mcp";

import {
  MCP_RESOURCE_PATH,
  endConnectionAudited,
  exchangeCode,
  hashSecret,
  issueCode,
  newSecret,
  refresh,
  validateRedirectUris,
  verifyPkceS256,
  type OAuthRepository,
} from "./oauth";

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const REDIRECT = "https://chat.example/cb";
const RESOURCE = `https://app.example${MCP_RESOURCE_PATH}`;
const T0 = new Date("2026-12-12T00:00:00Z");

type StoredToken = { hash: string; connectionId: string; kind: McpTokenKind; expiresAt: Date; revoked: boolean };

function fakeRepo(clock: { now: Date }) {
  const connections = new Map<string, McpConnection & { ended?: string }>();
  const codes = new Map<string, McpCodeRow>();
  const tokens = new Map<string, StoredToken>();
  const ended: Array<{ id: string; reason: string; by: string }> = [];
  connections.set("conn-1", {
    id: "conn-1", clientId: "client-1", userId: "u1", workspaceId: "w1", scope: "kinnso.read", locale: "en",
    state: "active", endedReason: null, endedBy: null, createdAt: T0, lastUsedAt: null,
  });

  const repo: OAuthRepository = {
    async insertCode(row) { codes.set(row.codeHash, { ...row, usedAt: null }); },
    async consumeCode(hash) {
      const c = codes.get(hash);
      if (!c || c.usedAt || c.expiresAt <= clock.now) return null;
      c.usedAt = clock.now;
      return c;
    },
    async getConnection(id) { return connections.get(id) ?? null; },
    async insertToken(row) { tokens.set(row.tokenHash, { hash: row.tokenHash, connectionId: row.connectionId, kind: row.kind, expiresAt: row.expiresAt, revoked: false }); },
    async findActiveToken(hash, kind): Promise<McpTokenRow | null> {
      const t = tokens.get(hash);
      const c = t && connections.get(t.connectionId);
      if (!t || !c || t.kind !== kind || t.revoked || t.expiresAt <= clock.now || c.state !== "active") return null;
      return {
        tokenHash: t.hash, connectionId: t.connectionId, kind: t.kind, expiresAt: t.expiresAt, revokedAt: null, replacedByHash: null,
        clientId: c.clientId, userId: c.userId, workspaceId: c.workspaceId, locale: c.locale,
      };
    },
    async findRevokedRefresh(hash) {
      const t = tokens.get(hash);
      const c = t && connections.get(t.connectionId);
      if (!t || !c || t.kind !== "refresh" || !t.revoked || c.state !== "active") return null;
      return { connectionId: t.connectionId, clientId: c.clientId };
    },
    // Synchronous check-and-set, like the real single-statement UPDATE.
    async rotateRefresh(oldHash, newHash) {
      const t = tokens.get(oldHash);
      if (!t || t.kind !== "refresh") return "missing";
      if (t.revoked) return "reused";
      if (t.expiresAt <= clock.now) return "missing";
      t.revoked = true;
      void newHash;
      return "rotated";
    },
    async endConnection(id, reason, by) {
      const c = connections.get(id);
      if (!c || c.state !== "active") return false;
      c.state = "ended";
      ended.push({ id, reason, by });
      for (const [h, t] of tokens) if (t.connectionId === id) tokens.delete(h);
      for (const [h, k] of codes) if (k.connectionId === id) codes.delete(h);
      return true;
    },
    async getClient(id) {
      return id === "client-1"
        ? { id, clientName: "Claude", redirectUris: [REDIRECT], registrationIpHash: null, createdAt: T0, lastUsedAt: null }
        : null;
    },
    async deleteExpired() {},
  };
  return { repo, tokens, codes, ended, connections };
}

async function setup() {
  const clock = { now: T0 };
  const fake = { ...fakeRepo(clock), record: vi.fn(async () => undefined) };
  const code = await issueCode(fake.repo, { connectionId: "conn-1", redirectUri: REDIRECT, codeChallenge: CHALLENGE, resource: RESOURCE, now: T0 });
  const base = { code, clientId: "client-1", redirectUri: REDIRECT, codeVerifier: VERIFIER, now: T0 };
  return { clock, fake, code, base };
}

describe("secrets", () => {
  it("hashes to sha256 hex and generates 43-char base64url secrets", () => {
    expect(hashSecret("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
    const s = newSecret();
    expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSecret()).not.toBe(s);
  });
});

describe("validateRedirectUris", () => {
  it("accepts https and loopback http", () => {
    for (const u of ["https://chat.example/cb", "http://localhost:5555/cb", "http://127.0.0.1/cb"]) {
      expect(validateRedirectUris([u])).toEqual({ ok: true, uris: [u] });
    }
  });
  it("rejects other schemes, empty lists, non-arrays and more than five", () => {
    for (const bad of [["http://evil.example/cb"], ["javascript:alert(1)"], [], "https://a.example", null, [42], ["not a url"],
      Array.from({ length: 6 }, (_, i) => `https://a.example/${i}`)]) {
      expect(validateRedirectUris(bad)).toEqual({ ok: false, error: "invalid_redirect_uri" });
    }
  });
  it("rejects fragments and embedded credentials", () => {
    expect(validateRedirectUris(["https://a.example/cb#x"]).ok).toBe(false);
    expect(validateRedirectUris(["https://u:p@a.example/cb"]).ok).toBe(false);
  });
});

describe("verifyPkceS256", () => {
  it("matches the RFC 7636 Appendix B pair", () => {
    expect(verifyPkceS256(VERIFIER, CHALLENGE)).toBe(true);
  });
  it("rejects a changed verifier, a changed challenge and out-of-range verifiers", () => {
    expect(verifyPkceS256(VERIFIER.slice(0, -1) + "A", CHALLENGE)).toBe(false);
    expect(verifyPkceS256(VERIFIER, CHALLENGE.slice(0, -1) + "A")).toBe(false);
    expect(verifyPkceS256("short", CHALLENGE)).toBe(false);
    expect(verifyPkceS256("a".repeat(129), CHALLENGE)).toBe(false);
  });
});

describe("exchangeCode", () => {
  it("succeeds once and stores one access (1 h) and one refresh (30 d) token, hashed", async () => {
    const { fake, base } = await setup();
    const res = await exchangeCode(fake.repo, base);
    expect(res).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "kinnso.read" });
    if (!("access_token" in res)) throw new Error("expected tokens");
    expect(fake.tokens.size).toBe(2);
    const access = fake.tokens.get(hashSecret(res.access_token))!;
    const refreshTok = fake.tokens.get(hashSecret(res.refresh_token))!;
    expect(access.kind).toBe("access");
    expect(access.expiresAt.getTime()).toBe(T0.getTime() + 3600_000);
    expect(refreshTok.kind).toBe("refresh");
    expect(refreshTok.expiresAt.getTime()).toBe(T0.getTime() + 30 * 86400_000);
    expect(fake.tokens.has(res.access_token)).toBe(false);
  });

  it("refuses a second use of the same code", async () => {
    const { fake, base } = await setup();
    await exchangeCode(fake.repo, base);
    expect(await exchangeCode(fake.repo, base)).toMatchObject({ error: "invalid_grant" });
  });

  it.each([
    ["wrong verifier", { codeVerifier: "x".repeat(43) }],
    ["wrong redirect", { redirectUri: "https://other.example/cb" }],
    ["wrong client", { clientId: "client-2" }],
    ["wrong resource", { resource: "https://elsewhere.example/api/mcp" }],
  ])("rejects %s", async (_n, override) => {
    const { fake, base } = await setup();
    expect(await exchangeCode(fake.repo, { ...base, ...override })).toMatchObject({ error: "invalid_grant" });
    expect(fake.tokens.size).toBe(0);
  });

  it("accepts a matching resource", async () => {
    const { fake, base } = await setup();
    expect(await exchangeCode(fake.repo, { ...base, resource: RESOURCE })).toHaveProperty("access_token");
  });

  it("rejects a code older than 60 s", async () => {
    const { clock, fake, base } = await setup();
    clock.now = new Date(T0.getTime() + 61_000);
    expect(await exchangeCode(fake.repo, { ...base, now: clock.now })).toMatchObject({ error: "invalid_grant" });
  });

  it("rejects a code whose connection has ended", async () => {
    const { fake, base } = await setup();
    fake.connections.get("conn-1")!.state = "ended";
    expect(await exchangeCode(fake.repo, base)).toMatchObject({ error: "invalid_grant" });
  });
});

describe("refresh", () => {
  async function tokens() {
    const s = await setup();
    const res = await exchangeCode(s.fake.repo, s.base);
    if (!("access_token" in res)) throw new Error("expected tokens");
    return { ...s, res };
  }

  it("rotates, and the old token is then refused and ends the connection", async () => {
    const { fake, res } = await tokens();
    const next = await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-1", now: T0 }, fake.record);
    expect(next).toHaveProperty("refresh_token");
    if (!("refresh_token" in next)) throw new Error("expected tokens");
    expect(next.refresh_token).not.toBe(res.refresh_token);
    expect(fake.tokens.has(hashSecret(next.access_token))).toBe(true);

    const replay = await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-1", now: T0 }, fake.record);
    expect(replay).toMatchObject({ error: "invalid_grant" });
    expect(fake.ended).toEqual([{ id: "conn-1", reason: "refresh_reuse", by: "system" }]);
    expect(fake.record).toHaveBeenCalledTimes(1);
    expect(fake.record).toHaveBeenCalledWith({
      workspaceId: "w1", actorType: "system", actorId: "u1", event: "ai_connection.revoked", entityType: "mcp_connection",
      entityId: "conn-1", locale: "en", payload: { by: "system", reason: "refresh_reuse", client_name: "Claude" },
    });
    // The connection is already ended: a second replay ends nothing and records nothing.
    await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-1", now: T0 }, fake.record);
    expect(fake.record).toHaveBeenCalledTimes(1);
  });

  it("two concurrent refreshes of one token give one success, one invalid_grant, and end the connection", async () => {
    const { fake, res } = await tokens();
    const input = { refreshToken: res.refresh_token, clientId: "client-1", now: T0 };
    const results = await Promise.all([refresh(fake.repo, input, fake.record), refresh(fake.repo, input, fake.record)]);
    expect(results.filter(r => "access_token" in r)).toHaveLength(1);
    expect(results.filter(r => "error" in r && r.error === "invalid_grant")).toHaveLength(1);
    expect(fake.ended).toEqual([{ id: "conn-1", reason: "refresh_reuse", by: "system" }]);
    expect(fake.record).toHaveBeenCalledTimes(1);
  });

  it("refuses an unknown token, an expired token, an access token and a different client", async () => {
    const { clock, fake, res } = await tokens();
    expect(await refresh(fake.repo, { refreshToken: "nope", clientId: "client-1", now: T0 }, fake.record)).toMatchObject({ error: "invalid_grant" });
    expect(await refresh(fake.repo, { refreshToken: res.access_token, clientId: "client-1", now: T0 }, fake.record)).toMatchObject({ error: "invalid_grant" });
    expect(await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-2", now: T0 }, fake.record)).toMatchObject({ error: "invalid_grant" });
    expect(fake.ended).toHaveLength(0);
    clock.now = new Date(T0.getTime() + 31 * 86400_000);
    expect(await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-1", now: clock.now }, fake.record)).toMatchObject({ error: "invalid_grant" });
    expect(fake.ended).toHaveLength(0);
  });

  it("does not let another client end a connection by replaying its token", async () => {
    const { fake, res } = await tokens();
    await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-1", now: T0 }, fake.record);
    expect(await refresh(fake.repo, { refreshToken: res.refresh_token, clientId: "client-2", now: T0 }, fake.record)).toMatchObject({ error: "invalid_grant" });
    expect(fake.ended).toHaveLength(0);
    expect(fake.record).not.toHaveBeenCalled();
  });
});

describe("endConnectionAudited", () => {
  it("records one revoked event with the member as actor when this call ended the connection", async () => {
    const { fake } = await setup();
    expect(await endConnectionAudited(fake.repo, fake.record, "conn-1", "disconnected", "member")).toBe(true);
    expect(fake.record).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "w1", actorType: "user", actorId: "u1", payload: { by: "member", reason: "disconnected", client_name: "Claude" },
    }));
  });

  it("records nothing when the connection was already ended", async () => {
    const { fake } = await setup();
    await endConnectionAudited(fake.repo, fake.record, "conn-1", "disconnected", "member");
    expect(await endConnectionAudited(fake.repo, fake.record, "conn-1", "disconnected", "member")).toBe(false);
    expect(fake.record).toHaveBeenCalledTimes(1);
  });

  it("still reports the end when the audit lookup fails", async () => {
    const { fake } = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const repo = { ...fake.repo, getClient: async () => { throw new Error("db down"); } };
    expect(await endConnectionAudited(repo, fake.record, "conn-1", "replaced", "member")).toBe(true);
    expect(fake.record).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("[mcp] revoked event not recorded", { category: "mcp_revoked_audit_failed" });
    log.mockRestore();
  });
});
