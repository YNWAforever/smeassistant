import { describe, expect, it } from "vitest";
import {
  CONVERSATION_IMPORT_LIMIT,
  conversationImportsKey,
  hasSessionOnlyConversationImports,
  persistSessionConversationImports,
  readConversationImports,
  readUnimportedConversationThreads,
  saveConversationImports,
} from "./conversation-imports";
import { writeConversationThreads } from "./conversation-store";

const SCOPE = { userId: "u1", workspaceId: "w1", locationId: "l1" };
const OTHER = { ...SCOPE, locationId: "l2" };

function memory(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
    entries,
  };
}

const createdAt = "2026-11-09T00:00:00.000Z";
function thread(id: string, title = id) {
  return { id, title, notes: [`${id} note`], actionIds: [], createdAt, updatedAt: createdAt };
}

describe("conversation imports map", () => {
  it("namespaces the map per account, workspace and location", () => {
    expect(conversationImportsKey(SCOPE)).not.toBe(conversationImportsKey(OTHER));
    const storage = memory({ [conversationImportsKey(SCOPE)]: JSON.stringify({ "thread-1": "conv-1" }) });
    expect(readConversationImports(storage, SCOPE)).toEqual({ "thread-1": "conv-1" });
    expect(readConversationImports(storage, OTHER)).toEqual({});
  });

  it("merges new imports without losing earlier ones", () => {
    const storage = memory({ [conversationImportsKey(SCOPE)]: JSON.stringify({ "thread-1": "conv-1" }) });
    expect(saveConversationImports(storage, SCOPE, { "thread-2": "conv-2" })).toEqual({
      imports: {
        "thread-1": "conv-1",
        "thread-2": "conv-2",
      },
      persistence: "local",
    });
    expect(readConversationImports(storage, SCOPE)).toEqual({ "thread-1": "conv-1", "thread-2": "conv-2" });
  });

  it("treats corrupt or blocked storage as nothing imported yet", () => {
    expect(readConversationImports(memory({ [conversationImportsKey(SCOPE)]: "{not json" }), SCOPE)).toEqual({});
    expect(readConversationImports(memory({ [conversationImportsKey(SCOPE)]: "[]" }), SCOPE)).toEqual({});
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readConversationImports(blocked, SCOPE)).toEqual({});
    expect(saveConversationImports(blocked, SCOPE, { "thread-1": "conv-1" })).toBeNull();
  });

  it("caps the map so local storage cannot grow without bound", () => {
    const storage = memory();
    const entries: Record<string, string> = {};
    for (let index = 0; index < CONVERSATION_IMPORT_LIMIT + 10; index += 1) entries[`thread-${index}`] = `conv-${index}`;
    const saved = saveConversationImports(storage, SCOPE, entries);
    expect(Object.keys(saved?.imports ?? {})).toHaveLength(CONVERSATION_IMPORT_LIMIT);
  });

  it("keeps the mapping being saved when the map is already full", () => {
    const existing: Record<string, string> = {};
    for (let index = 0; index < CONVERSATION_IMPORT_LIMIT; index += 1) existing[`old-${index}`] = `old-conv-${index}`;
    const storage = memory({ [conversationImportsKey(SCOPE)]: JSON.stringify(existing) });
    const saved = saveConversationImports(storage, SCOPE, { fresh: "fresh-conv" });
    expect(Object.keys(saved?.imports ?? {})).toHaveLength(CONVERSATION_IMPORT_LIMIT);
    expect(saved?.imports.fresh).toBe("fresh-conv");
    expect(saved?.imports["old-0"]).toBeUndefined();
    expect(readConversationImports(storage, SCOPE).fresh).toBe("fresh-conv");
  });

  it("prioritizes mappings for threads that still exist locally at the bound", () => {
    const storage = memory();
    writeConversationThreads(storage, SCOPE, [thread("active")]);
    const existing: Record<string, string> = {};
    for (let index = 0; index < CONVERSATION_IMPORT_LIMIT - 1; index += 1) existing[`old-${index}`] = `old-conv-${index}`;
    existing.active = "active-conv";
    storage.entries.set(conversationImportsKey(SCOPE), JSON.stringify(existing));
    const saved = saveConversationImports(storage, SCOPE, { fresh: "fresh-conv" });
    expect(saved?.imports.fresh).toBe("fresh-conv");
    expect(saved?.imports.active).toBe("active-conv");
    expect(Object.keys(saved?.imports ?? {})).not.toContain("old-0");
    expect(Object.keys(saved?.imports ?? {})).toHaveLength(CONVERSATION_IMPORT_LIMIT);
  });

  it("applies the same active-thread priority when reading an oversized legacy map", () => {
    const storage = memory();
    writeConversationThreads(storage, SCOPE, [thread("active")]);
    const stored: Record<string, string> = {};
    for (let index = 0; index < CONVERSATION_IMPORT_LIMIT + 5; index += 1) stored[`old-${index}`] = `old-conv-${index}`;
    stored.active = "active-conv";
    storage.entries.set(conversationImportsKey(SCOPE), JSON.stringify(stored));
    const imports = readConversationImports(storage, SCOPE);
    expect(Object.keys(imports)).toHaveLength(CONVERSATION_IMPORT_LIMIT);
    expect(imports.active).toBe("active-conv");
  });

  it("keeps the mapping in this tab's sessionStorage when localStorage refuses the write", () => {
    const storage = memory();
    const session = memory();
    storage.setItem = () => { throw new Error("quota"); };
    writeConversationThreads(storage, SCOPE, [thread("t1")]);
    const saved = saveConversationImports(storage, SCOPE, { t1: "c1" }, session);
    expect(saved).toEqual({ imports: { t1: "c1" }, persistence: "session" });
    // A remount of the Studio/Notes surface re-reads the session copy instead
    // of offering the successfully imported note again.
    expect(readConversationImports(storage, SCOPE, session)).toEqual({ t1: "c1" });
    expect(readUnimportedConversationThreads(storage, SCOPE, session).threads).toEqual([]);
    expect(hasSessionOnlyConversationImports(storage, SCOPE, session)).toBe(true);
  });

  it("retries a permanent save from the session-only mapping", () => {
    const storage = memory();
    const session = memory();
    storage.setItem = () => { throw new Error("quota"); };
    saveConversationImports(storage, SCOPE, { t1: "c1" }, session);
    // The quota clears, then the owner asks to save the link permanently.
    storage.setItem = (key: string, value: string) => { storage.entries.set(key, value); };
    const retried = persistSessionConversationImports(storage, SCOPE, session);
    expect(retried).toEqual({ imports: { t1: "c1" }, persistence: "local" });
    expect(readConversationImports(storage, SCOPE, session)).toEqual({ t1: "c1" });
    expect(hasSessionOnlyConversationImports(storage, SCOPE, session)).toBe(false);
  });
});

describe("branch-safe pending notes", () => {
  it("reads only the current scope's unimported threads", () => {
    const storage = memory();
    writeConversationThreads(storage, SCOPE, [thread("t1"), thread("t2")]);
    writeConversationThreads(storage, OTHER, [thread("t3")]);
    saveConversationImports(storage, SCOPE, { t1: "c1" });

    expect(readUnimportedConversationThreads(storage, SCOPE).threads.map((entry) => entry.id)).toEqual(["t2"]);
    expect(readUnimportedConversationThreads(storage, OTHER).threads.map((entry) => entry.id)).toEqual(["t3"]);
    expect(readUnimportedConversationThreads(storage, SCOPE).imports).toEqual({ t1: "c1" });
  });

  it("treats corrupt or unavailable notes as nothing pending", () => {
    const storage = memory({ [conversationImportsKey(SCOPE)]: "{broken" });
    storage.entries.set(conversationImportsKey(SCOPE), "{broken");
    expect(readUnimportedConversationThreads(storage, SCOPE)).toEqual({ threads: [], imports: {} });
    const blocked = memory();
    blocked.getItem = () => { throw new Error("blocked"); };
    expect(readUnimportedConversationThreads(blocked, SCOPE)).toEqual({ threads: [], imports: {} });
  });
});
