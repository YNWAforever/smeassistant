import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { mcpRepository, type McpRepository } from "../../lib/repositories/mcp";
import { endConnectionAudited } from "../../lib/mcp/oauth";
import { recordNeonEvent } from "../../lib/workspace/audit";

describe.runIf(process.env.NEON_INTEGRATION === "1")("MCP repository", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  let repo: McpRepository;
  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href });
    repo = mcpRepository(runtime);
  });
  beforeEach(async () => {
    await runtime.query("DELETE FROM workspaces");
    await runtime.query("DELETE FROM mcp_clients");
    await runtime.query("DELETE FROM app_users");
  });
  afterAll(async () => {
    await Promise.all([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  const workspace = async (slug: string) => (await runtime.query("INSERT INTO workspaces(slug) VALUES($1) RETURNING id", [slug])).rows[0].id as string;
  const user = async (email: string) => (await runtime.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [email])).rows[0].id as string;
  const connect = async (workspaceId: string, userId: string) => {
    const client = await repo.createClient({ clientName: "Test AI", redirectUris: ["https://example.test/cb"], registrationIpHash: null });
    return repo.createConnection({ clientId: client.id, userId, workspaceId, locale: "zh-HK" });
  };
  const code = (connectionId: string, codeHash: string, expiresAt: Date) =>
    repo.insertCode({ codeHash, connectionId, redirectUri: "https://example.test/cb", codeChallenge: "challenge", resource: "https://kinnso.test/api/mcp", expiresAt });
  const inAnHour = () => new Date(Date.now() + 3_600_000);

  it("stores a client and an active connection", async () => {
    const ws = await workspace("mcp-basic");
    const uid = await user("a@example.test");
    const client = await repo.createClient({ clientName: "Test AI", redirectUris: ["https://example.test/cb"], registrationIpHash: "iphash" });
    expect(await repo.getClient(client.id)).toMatchObject({ id: client.id, clientName: "Test AI", redirectUris: ["https://example.test/cb"] });
    expect(await repo.getClient("00000000-0000-0000-0000-000000000000")).toBeNull();
    const connection = await repo.createConnection({ clientId: client.id, userId: uid, workspaceId: ws, locale: "en" });
    expect(connection).toMatchObject({ clientId: client.id, userId: uid, workspaceId: ws, locale: "en", scope: "kinnso.read", state: "active", endedReason: null });
    expect(await repo.getConnection(connection.id)).toMatchObject({ id: connection.id, state: "active" });
  });

  it("consumeCode returns the row once, then null", async () => {
    const connection = await connect(await workspace("mcp-code"), await user("b@example.test"));
    await code(connection.id, "hash-once", inAnHour());
    expect(await repo.consumeCode("hash-once")).toMatchObject({ codeHash: "hash-once", connectionId: connection.id, codeChallenge: "challenge", redirectUri: "https://example.test/cb" });
    expect(await repo.consumeCode("hash-once")).toBeNull();
  });

  it("consumeCode refuses an expired or unknown code", async () => {
    const connection = await connect(await workspace("mcp-expired"), await user("c@example.test"));
    await code(connection.id, "hash-old", new Date(Date.now() - 1000));
    expect(await repo.consumeCode("hash-old")).toBeNull();
    expect(await repo.consumeCode("hash-missing")).toBeNull();
  });

  it("rotateRefresh rotates once, then reports reuse; unknown is missing", async () => {
    const connection = await connect(await workspace("mcp-rotate"), await user("d@example.test"));
    await repo.insertToken({ tokenHash: "r1", connectionId: connection.id, kind: "refresh", expiresAt: inAnHour() });
    expect(await repo.rotateRefresh("r1", "r2")).toBe("rotated");
    expect(await repo.rotateRefresh("r1", "r3")).toBe("reused");
    expect(await repo.rotateRefresh("nope", "r4")).toBe("missing");
    expect(await repo.findActiveToken("r1", "refresh")).toBeNull();
    const saved = await runtime.query("SELECT replaced_by_hash FROM mcp_tokens WHERE token_hash='r1'");
    expect(saved.rows[0].replaced_by_hash).toBe("r2");
  });

  it("findRevokedRefresh identifies a rotated refresh token until its connection ends", async () => {
    const connection = await connect(await workspace("mcp-replay"), await user("replay@example.test"));
    await repo.insertToken({ tokenHash: "old", connectionId: connection.id, kind: "refresh", expiresAt: inAnHour() });
    expect(await repo.findRevokedRefresh("old")).toBeNull();
    expect(await repo.rotateRefresh("old", "new")).toBe("rotated");
    expect(await repo.findRevokedRefresh("old")).toEqual({ connectionId: connection.id, clientId: connection.clientId });
    expect(await repo.endConnection(connection.id, "refresh_reuse", "system")).toBe(true);
    expect(await repo.findRevokedRefresh("old")).toBeNull();
  });

  it("only one of two concurrent rotations wins", async () => {
    const connection = await connect(await workspace("mcp-race"), await user("e@example.test"));
    await repo.insertToken({ tokenHash: "race", connectionId: connection.id, kind: "refresh", expiresAt: inAnHour() });
    const results = await Promise.all([repo.rotateRefresh("race", "n1"), repo.rotateRefresh("race", "n2")]);
    expect(results.sort()).toEqual(["reused", "rotated"]);
  });

  it("findActiveToken matches kind and ignores expired tokens", async () => {
    const connection = await connect(await workspace("mcp-find"), await user("f@example.test"));
    await repo.insertToken({ tokenHash: "a1", connectionId: connection.id, kind: "access", expiresAt: inAnHour() });
    await repo.insertToken({ tokenHash: "a-old", connectionId: connection.id, kind: "access", expiresAt: new Date(Date.now() - 1000) });
    expect(await repo.findActiveToken("a1", "access")).toMatchObject({ tokenHash: "a1", connectionId: connection.id, workspaceId: connection.workspaceId, userId: connection.userId, locale: "zh-HK" });
    expect(await repo.findActiveToken("a1", "refresh")).toBeNull();
    expect(await repo.findActiveToken("a-old", "access")).toBeNull();
    await repo.revokeToken("a1");
    expect(await repo.findActiveToken("a1", "access")).toBeNull();
  });

  it("endConnection deletes the codes and tokens, and a second end returns false", async () => {
    const connection = await connect(await workspace("mcp-end"), await user("g@example.test"));
    await code(connection.id, "end-code", inAnHour());
    await repo.insertToken({ tokenHash: "end-access", connectionId: connection.id, kind: "access", expiresAt: inAnHour() });
    expect(await repo.findActiveToken("end-access", "access")).not.toBeNull();
    expect(await repo.endConnection(connection.id, "disconnected", "member")).toBe(true);
    expect(await repo.findActiveToken("end-access", "access")).toBeNull();
    expect((await runtime.query("SELECT count(*)::int AS n FROM mcp_tokens WHERE connection_id=$1", [connection.id])).rows[0].n).toBe(0);
    expect((await runtime.query("SELECT count(*)::int AS n FROM mcp_auth_codes WHERE connection_id=$1", [connection.id])).rows[0].n).toBe(0);
    expect(await repo.getConnection(connection.id)).toMatchObject({ state: "ended", endedReason: "disconnected", endedBy: "member" });
    expect(await repo.endConnection(connection.id, "refresh_reuse", "system")).toBe(false);
    expect(await repo.getConnection(connection.id)).toMatchObject({ endedReason: "disconnected" });
  });

  it("listConnections returns every member's connections for owners, only one member's otherwise, and skips ended ones", async () => {
    const ws = await workspace("mcp-list");
    const other = await workspace("mcp-list-other");
    const alice = await user("alice@example.test");
    const bob = await user("bob@example.test");
    const a = await connect(ws, alice);
    const b = await connect(ws, bob);
    const elsewhere = await connect(other, alice);
    const ended = await connect(ws, alice);
    for (const c of [a, b, elsewhere, ended]) {
      await repo.insertToken({ tokenHash: `list-${c.id}`, connectionId: c.id, kind: "access", expiresAt: inAnHour() });
    }
    await repo.endConnection(ended.id, "disconnected", "owner");
    const all = await repo.listConnections(ws, null);
    expect(all).toHaveLength(2);
    expect(all.map(row => row.userId).sort()).toEqual([alice, bob].sort());
    expect(all[0]).toMatchObject({ clientName: "Test AI" });
    const mine = await repo.listConnections(ws, alice);
    expect(mine.map(row => row.id)).toEqual([a.id]);
  });

  it("touchConnection sets last_used_at only when it is older than 60 seconds", async () => {
    const connection = await connect(await workspace("mcp-touch"), await user("h@example.test"));
    await repo.touchConnection(connection.id);
    const first = (await repo.getConnection(connection.id))!.lastUsedAt;
    expect(first).toBeInstanceOf(Date);
    await repo.touchConnection(connection.id);
    expect((await repo.getConnection(connection.id))!.lastUsedAt).toEqual(first);
    await runtime.query("UPDATE mcp_connections SET last_used_at = now() - interval '2 minutes' WHERE id=$1", [connection.id]);
    await repo.touchConnection(connection.id);
    expect((await repo.getConnection(connection.id))!.lastUsedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("deleteExpired removes only expired codes and tokens", async () => {
    const connection = await connect(await workspace("mcp-clean"), await user("i@example.test"));
    await code(connection.id, "c-old", new Date(Date.now() - 1000));
    await code(connection.id, "c-new", inAnHour());
    await repo.insertToken({ tokenHash: "t-old", connectionId: connection.id, kind: "access", expiresAt: new Date(Date.now() - 1000) });
    await repo.insertToken({ tokenHash: "t-new", connectionId: connection.id, kind: "access", expiresAt: inAnHour() });
    await repo.deleteExpired();
    expect((await runtime.query("SELECT code_hash FROM mcp_auth_codes")).rows.map(r => r.code_hash)).toEqual(["c-new"]);
    expect((await runtime.query("SELECT token_hash FROM mcp_tokens")).rows.map(r => r.token_hash)).toEqual(["t-new"]);
  });

  it("deleting a workspace cascades its connections, codes and tokens", async () => {
    const ws = await workspace("mcp-cascade");
    const connection = await connect(ws, await user("j@example.test"));
    await code(connection.id, "cascade-code", inAnHour());
    await repo.insertToken({ tokenHash: "cascade-token", connectionId: connection.id, kind: "access", expiresAt: inAnHour() });
    await runtime.query("DELETE FROM workspaces WHERE id=$1", [ws]);
    expect(await repo.getConnection(connection.id)).toBeNull();
    expect((await runtime.query("SELECT count(*)::int AS n FROM mcp_tokens")).rows[0].n).toBe(0);
    expect((await runtime.query("SELECT count(*)::int AS n FROM mcp_auth_codes")).rows[0].n).toBe(0);
  });

  it("upsertHourlyRead keeps one ai_tool.read row per connection per hour, de-duplicating tools and locations", async () => {
    const ws = await workspace("mcp-reads");
    const uid = await user("r@example.test");
    const connection = await connect(ws, uid);
    const other = await connect(ws, uid);
    const read = (tool: string, locationId: string | null, c = connection) =>
      repo.upsertHourlyRead({ connectionId: c.id, workspaceId: ws, userId: uid, clientName: "Test AI", tool, locationId });
    const rows = async (c = connection) =>
      (await runtime.query("SELECT actor_type, entity_type, entity_id, payload FROM audit_events WHERE event='ai_tool.read' AND payload->>'connection_id'=$1", [c.id])).rows;

    await read("open_tasks", null);
    await read("shop_summary", "00000000-0000-0000-0000-0000000000a1");
    await read("open_tasks", "00000000-0000-0000-0000-0000000000a1");
    await read("shop_facts", "00000000-0000-0000-0000-0000000000a2");
    await read("shop_facts", "00000000-0000-0000-0000-0000000000a2", other);

    const mine = await rows();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ actor_type: "agent", entity_type: "mcp_connection", entity_id: connection.id });
    expect(mine[0].payload.client_name).toBe("Test AI");
    expect([...mine[0].payload.tools].sort()).toEqual(["open_tasks", "shop_facts", "shop_summary"]);
    expect([...mine[0].payload.locations].sort()).toEqual(["00000000-0000-0000-0000-0000000000a1", "00000000-0000-0000-0000-0000000000a2"]);
    expect(await rows(other)).toHaveLength(1);

    // A row from an earlier hour is left alone and a new one starts.
    await runtime.query("UPDATE audit_events SET created_at = created_at - interval '2 hours' WHERE event='ai_tool.read' AND payload->>'connection_id'=$1", [connection.id]);
    await read("weekly_brief", null);
    const after = await rows();
    expect(after).toHaveLength(2);
    expect(after.filter(r => r.payload.tools.includes("weekly_brief"))).toHaveLength(1);
  });

  it("rejects an invalid locale at the database", async () => {
    const client = await repo.createClient({ clientName: "x", redirectUris: ["https://example.test/cb"], registrationIpHash: null });
    await expect(
      runtime.query("INSERT INTO mcp_connections(client_id,user_id,workspace_id,locale) VALUES($1,$2,$3,'fr')", [client.id, await user("k@example.test"), await workspace("mcp-locale")]),
    ).rejects.toThrow();
  });

  it("listConnections lists only connections that can still read, or are mid-sign-in", async () => {
    const ws = await workspace("mcp-ghosts");
    const uid = await user("ghost@example.test");
    const past = new Date(Date.now() - 1000);
    const withAccess = await connect(ws, uid);
    await repo.insertToken({ tokenHash: "g-access", connectionId: withAccess.id, kind: "access", expiresAt: inAnHour() });
    const withRefresh = await connect(ws, uid);
    await repo.insertToken({ tokenHash: "g-refresh", connectionId: withRefresh.id, kind: "refresh", expiresAt: inAnHour() });
    const signingIn = await connect(ws, uid);
    await code(signingIn.id, "g-pending", inAnHour());
    const noTokens = await connect(ws, uid);
    const expired = await connect(ws, uid);
    await repo.insertToken({ tokenHash: "g-expired", connectionId: expired.id, kind: "access", expiresAt: past });
    await code(expired.id, "g-code-expired", past);
    const revoked = await connect(ws, uid);
    await repo.insertToken({ tokenHash: "g-revoked", connectionId: revoked.id, kind: "refresh", expiresAt: inAnHour() });
    await repo.revokeToken("g-revoked");
    const usedCode = await connect(ws, uid);
    await code(usedCode.id, "g-used", inAnHour());
    await repo.consumeCode("g-used");

    const listed = (await repo.listConnections(ws, null)).map(row => row.id).sort();
    expect(listed).toEqual([withAccess.id, withRefresh.id, signingIn.id].sort());
    expect(listed).not.toContain(noTokens.id);
    expect(listed).not.toContain(expired.id);
    expect(listed).not.toContain(revoked.id);
    expect(listed).not.toContain(usedCode.id);
  });

  it("a repeated approval replaces the earlier connection with reason replaced and one revoked event", async () => {
    const ws = await workspace("mcp-replace");
    const uid = await user("replace@example.test");
    const client = await repo.createClient({ clientName: "Test AI", redirectUris: ["https://example.test/cb"], registrationIpHash: null });
    const otherClient = await repo.createClient({ clientName: "Other AI", redirectUris: ["https://example.test/cb"], registrationIpHash: null });
    const first = await repo.createConnection({ clientId: client.id, userId: uid, workspaceId: ws, locale: "en" });
    await repo.insertToken({ tokenHash: "rep-old", connectionId: first.id, kind: "refresh", expiresAt: inAnHour() });
    const unrelated = await repo.createConnection({ clientId: otherClient.id, userId: uid, workspaceId: ws, locale: "en" });
    const second = await repo.createConnection({ clientId: client.id, userId: uid, workspaceId: ws, locale: "en" });
    await code(second.id, "rep-new", inAnHour());

    const ids = await repo.activeConnectionIds({ clientId: client.id, userId: uid, workspaceId: ws });
    expect(ids.sort()).toEqual([first.id, second.id].sort());
    const record = (input: Parameters<typeof recordNeonEvent>[0]) => recordNeonEvent(input, runtime);
    for (const id of ids) if (id !== second.id) expect(await endConnectionAudited(repo, record, id, "replaced", "member")).toBe(true);
    expect(await endConnectionAudited(repo, record, first.id, "replaced", "member")).toBe(false);

    expect(await repo.getConnection(first.id)).toMatchObject({ state: "ended", endedReason: "replaced", endedBy: "member" });
    expect(await repo.getConnection(unrelated.id)).toMatchObject({ state: "active" });
    expect((await repo.listConnections(ws, uid)).map(row => row.id)).toEqual([second.id]);
    const events = (await runtime.query(
      "SELECT actor_type, actor_id, entity_id, payload FROM audit_events WHERE event='ai_connection.revoked' AND workspace_id=$1", [ws],
    )).rows;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_type: "user", actor_id: uid, entity_id: first.id });
    expect(events[0].payload).toMatchObject({ by: "member", reason: "replaced", client_name: "Test AI" });
  });

  it("rejects an unknown ended_reason at the database", async () => {
    const connection = await connect(await workspace("mcp-reason"), await user("reason@example.test"));
    await expect(
      runtime.query("UPDATE mcp_connections SET state='ended', ended_reason='bogus', ended_by='member' WHERE id=$1", [connection.id]),
    ).rejects.toThrow();
  });
});
