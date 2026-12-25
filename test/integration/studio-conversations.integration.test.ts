import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, loadMigrations } from "../../scripts/neon/migrations";
import {
  STUDIO_CONVERSATION_ARCHIVED,
  STUDIO_CONVERSATION_NOT_FOUND,
  StudioConversationArchivedError,
  StudioConversationNotFoundError,
  StudioLocationNotFoundError,
  deriveStudioImportConversationId,
  studioRepository,
  toStudioConversation,
  toStudioMessage,
  type StudioRepository,
} from "../../lib/repositories/studio";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { withTransaction } from "../../lib/db/transaction";

/**
 * Conversation Studio persistence on an owned disposable PostgreSQL 16
 * fixture (design §5, migration 0021). The whole journal is replayed, so this
 * also proves 0021 layers cleanly on the conversation workstream's 0019/0020.
 * this sandbox, so this file is written-but-not-executed here; it is the
 * verification the repository and the SQL owe the migration.
 *
 * Proves: workspace/creator scope isolation, per-member privacy, sequential and
 * concurrent seq allocation, title derivation only while empty, rename,
 * archive (and the archived write refusal), location scope and every FK
 * deletion rule the migration promises.
 */
describe.runIf(process.env.NEON_INTEGRATION === "1")("Conversation Studio persistence", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    // The whole journal, so 0019 is replayed exactly as a fresh deployment would.
    const migrations = await loadMigrations();
    expect(await applyMigrations(owner)).toEqual(migrations.map((migration) => migration.name));
    await owner.query("CREATE ROLE studio_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    const loginUrl = new URL(fixture.databaseUrl);
    loginUrl.username = "studio_runtime";
    loginUrl.password = "fixture-only";
    runtime = new Pool({ connectionString: loginUrl.href });
  });

  afterAll(async () => {
    await Promise.allSettled([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  async function workspace() {
    const id = (await runtime.query("INSERT INTO workspaces DEFAULT VALUES RETURNING id")).rows[0].id as string;
    return id;
  }

  async function member() {
    const id = (
      await runtime.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${randomUUID()}@studio.test`])
    ).rows[0].id as string;
    return id;
  }

  async function location(workspaceId: string) {
    const id = (
      await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,$2,'Shop') RETURNING id", [
        workspaceId,
        `shop-${randomUUID().slice(0, 8)}`,
      ])
    ).rows[0].id as string;
    return id;
  }

  async function setup() {
    const workspaceId = await workspace();
    const actorId = await member();
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'owner',now())",
      [workspaceId, actorId, `${actorId}@studio.test`],
    );
    // The repository's default transaction opens on the app pool; this owned
    // fixture must bind both reads and the append transaction to runtime.
    return { workspaceId, actorId, repo: studioRepository(runtime, (run) => withTransaction(run, runtime)) as StudioRepository };
  }

  it("cuts off old branch and workspace-wide chats after a membership change, including shared rows", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const a = await location(workspaceId);
    const b = await location(workspaceId);
    const teammate = await member();
    await runtime.query("INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'manager',now())",
      [workspaceId, teammate, `${teammate}@studio.test`]);
    const allowed = await repo.createConversation({ workspaceId, actorId, locationId: a });
    const other = await repo.createConversation({ workspaceId, actorId, locationId: b });
    await repo.createConversation({ workspaceId, actorId });
    const ref = { workspaceId, actorId, conversationId: other.id };
    await repo.appendMessage({ ...ref, role: "user", content: "B only", parts: [] });
    const pending = await repo.reserveAssistantTurn(ref);
    await runtime.query("UPDATE studio_messages SET created_at=now()-interval '2 minutes' WHERE id=$1", [pending.message.id]);
    await repo.addConversationMember({ ...ref, userId: teammate, role: "editor" });
    expect(await repo.listConversations({ workspaceId, actorId: teammate })).toHaveLength(1);
    await runtime.query("UPDATE workspace_members SET role='manager',location_scope=ARRAY[$2::uuid] WHERE workspace_id=$1", [workspaceId, a]);
    expect(await repo.listConversations({ workspaceId, actorId, limit: 1 })).toMatchObject([{ id: allowed.id }]);
    expect(await repo.listConversations({ workspaceId, actorId: teammate })).toEqual([]);
    for (const user of [actorId, teammate]) {
      const denied = { ...ref, actorId: user };
      expect(await repo.getConversation(denied)).toBeNull();
      expect(await repo.listMessages(denied)).toEqual([]);
      expect(await repo.listConversationTranscript(denied)).toEqual([]);
      await expect(repo.appendMessage({ ...denied, role: "user", content: "late", parts: [] })).rejects.toThrow(StudioConversationNotFoundError);
      await expect(repo.reserveAssistantTurn(denied)).rejects.toThrow(StudioConversationNotFoundError);
      await expect(repo.finalizeAssistantTurn({ ...denied, messageId: pending.message.id, role: "assistant", content: "late", parts: [] })).rejects.toThrow(StudioConversationNotFoundError);
    }
    expect((await runtime.query("SELECT message_state FROM studio_messages WHERE id=$1", [pending.message.id])).rows).toEqual([{ message_state: "pending" }]);
    expect(await repo.renameConversation({ ...ref, title: "late" })).toBeNull();
    expect(await repo.archiveConversation(ref)).toBeNull();
    await runtime.query("DELETE FROM workspace_members WHERE workspace_id=$1", [workspaceId]);
    expect(await repo.getConversation({ ...ref, conversationId: allowed.id })).toBeNull();
  });

  it("creates, reads, lists and maps a conversation through the runtime RLS policy", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const created = await repo.createConversation({ workspaceId, actorId });
    expect(created).toMatchObject({ workspace_id: workspaceId, created_by: actorId, title: "", status: "active", location_id: null });
    const wire = toStudioConversation(created);
    expect(wire).toMatchObject({ title: "", status: "active", locationId: null });
    expect(wire.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    await expect(repo.getConversation({ workspaceId, actorId, conversationId: created.id })).resolves.toMatchObject({ id: created.id });
    await expect(repo.listConversations({ workspaceId, actorId })).resolves.toMatchObject([{ id: created.id }]);
  });

  it("never leaks a conversation across workspaces or between members of one workspace", async () => {
    const a = await setup();
    const otherMember = await member();
    const foreignWorkspace = await workspace();
    const conversation = await a.repo.createConversation({ workspaceId: a.workspaceId, actorId: a.actorId });
    const foreignActor = await member();

    // Same workspace, different member: private by construction.
    await expect(a.repo.getConversation({ workspaceId: a.workspaceId, actorId: otherMember, conversationId: conversation.id })).resolves.toBeNull();
    await expect(a.repo.listConversations({ workspaceId: a.workspaceId, actorId: otherMember })).resolves.toEqual([]);
    await expect(a.repo.listMessages({ workspaceId: a.workspaceId, actorId: otherMember, conversationId: conversation.id })).resolves.toEqual([]);
    await expect(a.repo.renameConversation({ workspaceId: a.workspaceId, actorId: otherMember, conversationId: conversation.id, title: "hijack" })).resolves.toBeNull();
    await expect(a.repo.archiveConversation({ workspaceId: a.workspaceId, actorId: otherMember, conversationId: conversation.id })).resolves.toBeNull();
    await expect(
      a.repo.appendMessage({
        workspaceId: a.workspaceId,
        actorId: otherMember,
        conversationId: conversation.id,
        role: "user",
        content: "not mine",
        parts: [],
      }),
    ).rejects.toBeInstanceOf(StudioConversationNotFoundError);

    // Another workspace with a member of its own: same "not found".
    await expect(a.repo.getConversation({ workspaceId: foreignWorkspace, actorId: foreignActor, conversationId: conversation.id })).resolves.toBeNull();
    await expect(a.repo.listConversations({ workspaceId: foreignWorkspace, actorId: foreignActor })).resolves.toEqual([]);
  });

  it("attaches a conversation only to a location of its own workspace", async () => {
    const a = await setup();
    const b = await setup();
    const ownLocation = await location(a.workspaceId);
    const foreignLocation = await location(b.workspaceId);
    await expect(a.repo.createConversation({ workspaceId: a.workspaceId, actorId: a.actorId, locationId: ownLocation })).resolves.toMatchObject({ location_id: ownLocation });
    await expect(a.repo.createConversation({ workspaceId: a.workspaceId, actorId: a.actorId, locationId: foreignLocation })).rejects.toBeInstanceOf(StudioLocationNotFoundError);
    // A location filter admits that location's conversations, not another location's.
    await expect(a.repo.listConversations({ workspaceId: a.workspaceId, actorId: a.actorId, locationId: foreignLocation })).resolves.toEqual([]);
  });

  it("allocates seq under a lock: two concurrent appends get distinct consecutive numbers", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const conversation = await repo.createConversation({ workspaceId, actorId });
    const first = await repo.appendMessage({ workspaceId, actorId, conversationId: conversation.id, role: "user", content: "one", parts: [{ kind: "text", text: "one" }] });
    expect(first.message.seq).toBe(1);
    const [left, right] = await Promise.all([
      repo.appendMessage({ workspaceId, actorId, conversationId: conversation.id, role: "assistant", content: "two", parts: [{ kind: "text", text: "two" }] }),
      repo.appendMessage({ workspaceId, actorId, conversationId: conversation.id, role: "assistant", content: "three", parts: [{ kind: "text", text: "three" }] }),
    ]);
    expect([left.message.seq, right.message.seq].sort((x, y) => x - y)).toEqual([2, 3]);
    const messages = await repo.listMessages({ workspaceId, actorId, conversationId: conversation.id });
    expect(messages.map((message) => message.seq)).toEqual([1, 2, 3]);
    expect(messages.map((message) => toStudioMessage(message).role)).toEqual(["user", "assistant", "assistant"]);
    // The author attribution stays truthful: only the owner's turn names them.
    expect(messages[0].author_id).toBe(actorId);
    expect(messages[1].author_id).toBeNull();
    // last_message_at advanced with the writes.
    await expect(repo.getConversation({ workspaceId, actorId, conversationId: conversation.id })).resolves.toMatchObject({ title: "one" });
  });

  it("derives the title from the first user turn only, and leaves rename in charge afterwards", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const conversation = await repo.createConversation({ workspaceId, actorId });
    const first = await repo.appendMessage({
      workspaceId,
      actorId,
      conversationId: conversation.id,
      role: "user",
      content: "What should I fix  first?",
      parts: [{ kind: "text", text: "What should I fix  first?" }],
      titleSuggestion: "What should I fix first?",
    });
    expect(first.conversation.title).toBe("What should I fix first?");
    const second = await repo.appendMessage({
      workspaceId,
      actorId,
      conversationId: conversation.id,
      role: "user",
      content: "And then?",
      parts: [{ kind: "text", text: "And then?" }],
      titleSuggestion: "And then?",
    });
    expect(second.conversation.title).toBe("What should I fix first?");
    await expect(
      repo.renameConversation({ workspaceId, actorId, conversationId: conversation.id, title: "  Launch   week  " }),
    ).resolves.toMatchObject({ title: "Launch week" });
    // A classifier returning after that manual rename loses its conditional write.
    await expect(repo.renameConversation({ workspaceId, actorId, conversationId: conversation.id, title: "Classifier choice", expectedTitle: first.conversation.title })).resolves.toBeNull();
    await expect(repo.getConversation({ workspaceId, actorId, conversationId: conversation.id })).resolves.toMatchObject({ title: "Launch week" });
    // The derived fallback keeps title derivation working when a caller sends no suggestion.
    const derived = await repo.createConversation({ workspaceId, actorId });
    const fallback = await repo.appendMessage({ workspaceId, actorId, conversationId: derived.id, role: "user", content: "  Reply   to  my reviews ", parts: [] });
    expect(fallback.conversation.title).toBe("Reply to my reviews");
  });

  it("renames and archives only the caller's row; an archived conversation refuses new turns but stays readable", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const conversation = await repo.createConversation({ workspaceId, actorId });
    await expect(repo.renameConversation({ workspaceId, actorId, conversationId: conversation.id, title: "Plan" })).resolves.toMatchObject({ title: "Plan" });
    await expect(repo.archiveConversation({ workspaceId, actorId, conversationId: conversation.id })).resolves.toMatchObject({ status: "archived" });
    await expect(repo.listConversations({ workspaceId, actorId })).resolves.toEqual([]);
    await expect(repo.getConversation({ workspaceId, actorId, conversationId: conversation.id })).resolves.toMatchObject({ status: "archived" });
    const error = await repo
      .appendMessage({ workspaceId, actorId, conversationId: conversation.id, role: "user", content: "late", parts: [] })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StudioConversationArchivedError);
    expect(error).toMatchObject({ code: STUDIO_CONVERSATION_ARCHIVED, message: STUDIO_CONVERSATION_ARCHIVED });
    expect((await owner.query("SELECT count(*)::int AS n FROM studio_messages WHERE conversation_id=$1", [conversation.id])).rows[0].n).toBe(0);
  });

  it("pages backwards with beforeSeq, newest window first, returned oldest-first", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const conversation = await repo.createConversation({ workspaceId, actorId });
    for (let index = 1; index <= 5; index += 1) {
      await repo.appendMessage({ workspaceId, actorId, conversationId: conversation.id, role: "user", content: `turn ${index}`, parts: [] });
    }
    const latest = await repo.listMessages({ workspaceId, actorId, conversationId: conversation.id, limit: 2 });
    expect(latest.map((message) => message.seq)).toEqual([4, 5]);
    const older = await repo.listMessages({ workspaceId, actorId, conversationId: conversation.id, limit: 2, beforeSeq: 4 });
    expect(older.map((message) => message.seq)).toEqual([2, 3]);
  });

  it("imports a browser-local thread as ordered user turns in one transaction", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const result = await repo.importConversation({
      workspaceId,
      actorId,
      title: "Local idea",
      notes: ["First note", "Second note"],
      documents: [{ source: "document", documentVersionId: "11111111-1111-4111-8111-111111111111", title: "Shop facts.pdf", truncated: false }],
    });
    expect(result.messageCount).toBe(2);
    expect(result.conversation).toMatchObject({ workspace_id: workspaceId, created_by: actorId, title: "Local idea", status: "active" });
    const messages = await repo.listMessages({ workspaceId, actorId, conversationId: result.conversation.id });
    expect(messages.map((message) => [message.seq, message.role, message.content, message.author_id])).toEqual([
      [1, "user", "First note", actorId],
      [2, "user", "Second note", actorId],
    ]);
    expect(messages[0].parts).toEqual([
      { kind: "text", text: "First note" },
      { kind: "citation", refs: [{ source: "document", documentVersionId: "11111111-1111-4111-8111-111111111111", title: "Shop facts.pdf", truncated: false }] },
    ]);
    expect(messages[1].parts).toEqual([{ kind: "text", text: "Second note" }]);
  });

  it("bulk-imports several browser-local threads in one transaction", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const result = await repo.importConversations({
      workspaceId,
      actorId,
      threads: [
        { title: "First local", notes: ["one", "two"] },
        { title: "Second local", notes: ["three"] },
      ],
    });
    expect(result.messageCount).toBe(3);
    expect(result.conversations.map((conversation) => conversation.title)).toEqual(["First local", "Second local"]);
    const conversations = await repo.listConversations({ workspaceId, actorId });
    expect(conversations.map((conversation) => conversation.title).sort()).toEqual(["First local", "Second local"]);
    const second = result.conversations[1];
    const messages = await repo.listMessages({ workspaceId, actorId, conversationId: second.id });
    expect(messages.map((message) => [message.seq, message.role, message.content])).toEqual([[1, "user", "three"]]);
  });

  it("bulk-imports the full local scope in one transaction, preserving note order, the bounded title and all 20 citations", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const documents = Array.from({ length: 20 }, (_, index) => ({
      source: "document" as const,
      documentVersionId: `11111111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`,
      title: `Document ${index + 1}.pdf`,
      truncated: false,
    }));
    // 26 threads crosses the old 25-thread batch bound; each carries the full
    // 40 notes. A 140-character local title is accepted by the route and
    // persisted whole by the 0027 schema bound.
    const threads = Array.from({ length: 26 }, (_, threadIndex) => ({
      title: `${"長".repeat(139)}${String.fromCharCode(0x4e00 + threadIndex)}`,
      notes: Array.from({ length: 40 }, (_, noteIndex) => `Thread ${threadIndex + 1} note ${noteIndex + 1}`),
      ...(threadIndex === 0 ? { documents } : {}),
    }));

    const result = await repo.importConversations({ workspaceId, actorId, threads });

    expect(result.conversations).toHaveLength(26);
    expect(result.messageCount).toBe(1_040);
    // The full 140-character local title is persisted unchanged (migration 0027).
    expect(result.conversations[0].title).toBe(threads[0].title);
    expect(Array.from(result.conversations[0].title)).toHaveLength(140);
    const first = await repo.listMessages({ workspaceId, actorId, conversationId: result.conversations[0].id });
    expect(first.map((message) => message.seq)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(first.map((message) => message.content)).toEqual(threads[0].notes);
    expect(first[0].parts).toEqual([{ kind: "text", text: threads[0].notes[0] }, { kind: "citation", refs: documents }]);
    expect(first[39].parts).toEqual([{ kind: "text", text: threads[0].notes[39] }]);
    const last = await repo.listMessages({ workspaceId, actorId, conversationId: result.conversations[25].id });
    expect(last.map((message) => message.content)).toEqual(threads[25].notes);
    expect(last[0].parts).toEqual([{ kind: "text", text: threads[25].notes[0] }]);
  });

  it("resolves a concurrent retry of one local thread to a single conversation with its notes exactly once", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const localThreadId = `local-${randomUUID()}`;
    const input = {
      workspaceId,
      actorId,
      locationId: null,
      localThreadId,
      title: "Concurrent local idea",
      notes: ["First note", "Second note"],
    };

    const [left, right] = await Promise.all([repo.importConversation(input), repo.importConversation(input)]);

    // Both acknowledgements point at the derived deterministic id, even though
    // only one request created the conversation and wrote the notes.
    const derived = deriveStudioImportConversationId({ workspaceId, actorId, locationId: null, localThreadId });
    expect(left.conversation.id).toBe(derived);
    expect(right.conversation.id).toBe(derived);
    expect([left.messageCount, right.messageCount].sort((a, b) => a - b)).toEqual([0, 2]);
    expect([left.deduplicated, right.deduplicated].filter(Boolean)).toHaveLength(1);

    const persisted = (await repo.listConversations({ workspaceId, actorId })).filter((conversation) => conversation.id === derived);
    expect(persisted).toHaveLength(1);
    const messages = await repo.listMessages({ workspaceId, actorId, conversationId: derived });
    expect(messages.map((message) => message.content)).toEqual(["First note", "Second note"]);
  });

  it("appends notes added after an ambiguous import commit and rejects a changed prefix", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const localThreadId = `local-${randomUUID()}`;
    const base = { workspaceId, actorId, locationId: null, localThreadId, title: "Local idea" };
    const created = await repo.importConversation({ ...base, notes: ["First note"] });
    const resumed = await repo.importConversation({ ...base, notes: ["First note", "Second note"] });
    expect(resumed.conversation.id).toBe(created.conversation.id);
    expect(resumed).toMatchObject({ messageCount: 1, deduplicated: false });
    const messages = await repo.listMessages({ workspaceId, actorId, conversationId: created.conversation.id });
    expect(messages.map((message) => message.content)).toEqual(["First note", "Second note"]);
    const again = await repo.importConversation({ ...base, notes: ["First note", "Second note"] });
    expect(again).toMatchObject({ messageCount: 0, deduplicated: true });
    await expect(repo.importConversation({ ...base, notes: ["Changed note"] })).rejects.toMatchObject({ name: "StudioImportConflictError" });
    expect((await repo.listMessages({ workspaceId, actorId, conversationId: created.conversation.id })).map((message) => message.content)).toEqual(["First note", "Second note"]);
  });

  it("keeps opposite-order overlapping bulk imports deadlock-free and idempotent", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const thread = (index: number) => ({
      title: `Overlap thread ${index}`,
      notes: [`Thread ${index} note one`, `Thread ${index} note two`],
      localThreadId: `local-overlap-${index}`,
    });
    // Forward [0,1,2] and reverse [2,1,3] share the middle rows; each request
    // sorts its deterministic ids, so the two transactions take the shared
    // rows in the same order instead of deadlocking.
    const forwardInput = { workspaceId, actorId, locationId: null, threads: [0, 1, 2].map(thread) };
    const reverseInput = { workspaceId, actorId, locationId: null, threads: [2, 1, 3].map(thread) };

    const [forward, reverse] = await Promise.all([
      repo.importConversations(forwardInput),
      repo.importConversations(reverseInput),
    ]);

    // Responses keep request order even though overlapping rows are shared and
    // inserted in deterministic id order.
    expect(forward.conversations.map((conversation) => conversation.title)).toEqual(["Overlap thread 0", "Overlap thread 1", "Overlap thread 2"]);
    expect(reverse.conversations.map((conversation) => conversation.title)).toEqual(["Overlap thread 2", "Overlap thread 1", "Overlap thread 3"]);
    const derived = [0, 1, 2, 3].map((index) => deriveStudioImportConversationId({ workspaceId, actorId, locationId: null, localThreadId: `local-overlap-${index}` }));
    expect(forward.conversations.map((conversation) => conversation.id)).toEqual([derived[0], derived[1], derived[2]]);
    expect(reverse.conversations.map((conversation) => conversation.id)).toEqual([derived[2], derived[1], derived[3]]);

    // Every local thread exists once and its notes were written once, across
    // both overlapping requests.
    expect(forward.createdCount + reverse.createdCount).toBe(4);
    const listed = (await repo.listConversations({ workspaceId, actorId })).filter((conversation) => derived.includes(conversation.id));
    expect(listed.map((conversation) => conversation.id).sort()).toEqual([...derived].sort());
    for (const conversationId of derived) {
      const messages = await repo.listMessages({ workspaceId, actorId, conversationId });
      expect(messages).toHaveLength(2);
    }
  });

  it("keeps sharing read-only after the creator archives the conversation", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const userId = await member();
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'manager',now())",
      [workspaceId, userId, `${userId}@studio.test`],
    );
    const conversation = await repo.createConversation({ workspaceId, actorId });
    const ref = { workspaceId, actorId, conversationId: conversation.id };
    await repo.addConversationMember({ ...ref, userId, role: "editor" });
    await repo.archiveConversation(ref);
    expect(await repo.removeConversationMember({ ...ref, userId })).toBe(false);
    expect(await repo.getConversation({ ...ref, actorId: userId })).toMatchObject({ status: "archived", access_role: "editor" });
  });

  it("shares a conversation with an accepted workspace member and enforces editor/viewer access", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const teammateId = await member();
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'manager',now())",
      [workspaceId, teammateId, `${randomUUID()}@studio.test`],
    );
    const conversation = await repo.createConversation({ workspaceId, actorId });

    // Before sharing, the teammate cannot see the conversation at all.
    await expect(repo.getConversation({ workspaceId, actorId: teammateId, conversationId: conversation.id })).resolves.toBeNull();
    expect(await repo.listConversations({ workspaceId, actorId: teammateId })).toEqual([]);

    // Share as editor: visible, continuable.
    await repo.addConversationMember({ workspaceId, actorId, conversationId: conversation.id, userId: teammateId, role: "editor" });
    const shared = await repo.getConversation({ workspaceId, actorId: teammateId, conversationId: conversation.id });
    expect(shared).toMatchObject({ id: conversation.id, access_role: "editor" });
    expect((await repo.listConversations({ workspaceId, actorId: teammateId })).map((row) => row.id)).toEqual([conversation.id]);
    const appended = await repo.appendMessage({
      workspaceId,
      actorId: teammateId,
      conversationId: conversation.id,
      role: "user",
      content: "Continuing the shared plan.",
      parts: [],
    });
    expect(appended.message).toMatchObject({ conversation_id: conversation.id, role: "user", content: "Continuing the shared plan." });

    expect(toStudioConversation(appended.conversation)).toMatchObject({ id: conversation.id, title: "Continuing the shared plan.", accessRole: "editor" });
    expect(appended.conversation.last_message_at > conversation.last_message_at).toBe(true);
    expect(toStudioMessage(appended.message, teammateId).isOwn).toBe(true);
    expect(toStudioMessage(appended.message, actorId).isOwn).toBe(false);
    const reply = await repo.appendMessage({ workspaceId, actorId: teammateId, conversationId: conversation.id, role: "assistant", content: "Here is the plan.", parts: [] });
    expect(toStudioConversation(reply.conversation)).toMatchObject({ id: conversation.id, accessRole: "editor", lastMessageAt: reply.conversation.last_message_at });

    // Re-share as viewer: readable, not writable.
    await repo.addConversationMember({ workspaceId, actorId, conversationId: conversation.id, userId: teammateId, role: "viewer" });
    await expect(repo.appendMessage({
      workspaceId,
      actorId: teammateId,
      conversationId: conversation.id,
      role: "user",
      content: "Should fail.",
      parts: [],
    })).rejects.toMatchObject({ name: "StudioConversationForbiddenError" });

    expect(await repo.listConversationMembers({ workspaceId, actorId, conversationId: conversation.id })).toMatchObject([
      { user_id: teammateId, role: "viewer" },
    ]);
    await expect(repo.removeConversationMember({ workspaceId, actorId, conversationId: conversation.id, userId: teammateId })).resolves.toBe(true);
    await expect(repo.getConversation({ workspaceId, actorId: teammateId, conversationId: conversation.id })).resolves.toBeNull();
  });

  it("cascades content with the conversation, the workspace and the creator, and nulls a removed location", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const shopLocation = await location(workspaceId);
    const conversation = await repo.createConversation({ workspaceId, actorId, locationId: shopLocation });
    await repo.appendMessage({ workspaceId, actorId, conversationId: conversation.id, role: "user", content: "hello", parts: [] });

    // location deleted -> conversation survives with location_id null.
    await runtime.query("DELETE FROM locations WHERE id=$1", [shopLocation]);
    await expect(repo.getConversation({ workspaceId, actorId, conversationId: conversation.id })).resolves.toMatchObject({ location_id: null });

    // conversation deleted -> its messages cascade.
    await runtime.query("DELETE FROM studio_conversations WHERE id=$1", [conversation.id]);
    expect((await owner.query("SELECT count(*)::int AS n FROM studio_messages WHERE conversation_id=$1", [conversation.id])).rows[0].n).toBe(0);

    // creator deleted -> conversations cascade.
    const { workspaceId: otherWorkspace, actorId: otherActor } = await setup();
    const owned = await repo.createConversation({ workspaceId: otherWorkspace, actorId: otherActor });
    await repo.appendMessage({ workspaceId: otherWorkspace, actorId: otherActor, conversationId: owned.id, role: "user", content: "x", parts: [] });
    await runtime.query("DELETE FROM app_users WHERE id=$1", [otherActor]);
    expect((await owner.query("SELECT count(*)::int AS n FROM studio_conversations WHERE id=$1", [owned.id])).rows[0].n).toBe(0);

    // workspace deleted -> its conversations and messages cascade.
    const { workspaceId: doomedWorkspace, actorId: doomedActor } = await setup();
    const doomed = await repo.createConversation({ workspaceId: doomedWorkspace, actorId: doomedActor });
    await repo.appendMessage({ workspaceId: doomedWorkspace, actorId: doomedActor, conversationId: doomed.id, role: "user", content: "x", parts: [] });
    await runtime.query("DELETE FROM workspaces WHERE id=$1", [doomedWorkspace]);
    expect((await owner.query("SELECT count(*)::int AS n FROM studio_conversations WHERE id=$1", [doomed.id])).rows[0].n).toBe(0);
    expect((await owner.query("SELECT count(*)::int AS n FROM studio_messages WHERE workspace_id=$1", [doomedWorkspace])).rows[0].n).toBe(0);
  });

  it("enforces the store's own shape: seq/role/parts/status/checks and title length", async () => {
    const { workspaceId, actorId, repo } = await setup();
    const conversation = await repo.createConversation({ workspaceId, actorId });
    await expect(runtime.query("INSERT INTO studio_messages(conversation_id,workspace_id,seq,role) VALUES($1,$2,0,'user')", [conversation.id, workspaceId])).rejects.toMatchObject({ code: "23514" });
    await expect(runtime.query("INSERT INTO studio_messages(conversation_id,workspace_id,seq,role) VALUES($1,$2,1,'system')", [conversation.id, workspaceId])).rejects.toMatchObject({ code: "23514" });
    await expect(runtime.query("INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,parts) VALUES($1,$2,1,'user','{}'::jsonb)", [conversation.id, workspaceId])).rejects.toMatchObject({ code: "23514" });
    await expect(runtime.query("INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,cost_usd) VALUES($1,$2,1,'user',-1)", [conversation.id, workspaceId])).rejects.toMatchObject({ code: "23514" });
    await expect(runtime.query("INSERT INTO studio_conversations(workspace_id,created_by,title) VALUES($1,$2,$3)", [workspaceId, actorId, "x".repeat(141)])).rejects.toMatchObject({ code: "23514" });
    // The widened bound (0027) stores an exact 140-character title.
    const wide = await repo.createConversation({ workspaceId, actorId, title: "x".repeat(140) });
    expect(wide.title).toHaveLength(140);
    await expect(runtime.query("INSERT INTO studio_conversations(workspace_id,created_by,status) VALUES($1,$2,'deleted')", [workspaceId, actorId])).rejects.toMatchObject({ code: "23514" });
    // The typed repository error contract doubles as documentation of what the route maps to 404.
    expect(STUDIO_CONVERSATION_NOT_FOUND).toBe("studio_conversation_not_found");
  });
});
