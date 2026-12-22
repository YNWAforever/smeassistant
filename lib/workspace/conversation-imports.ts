import type { ConversationScope, LocalThread } from "./conversation-store";
import { readConversationThreads } from "./conversation-store";

/**
 * Local map from a browser-local workbench thread id to the persistent Studio
 * conversation it was promoted into. Keeping the mapping beside the local
 * notes lets the workbench show “Open persistent copy” and prevents the same
 * thread being imported twice; the server never needs to know local ids.
 *
 * Failure semantics mirror the note store: a blocked or corrupt record is
 * treated as "nothing imported yet" and can be rewritten on the next save. If
 * localStorage refuses the write, the map is kept in this tab's sessionStorage
 * so a successful import is not offered again on remount; the caller can then
 * retry a permanent write.
 */
export type ConversationImports = Record<string, string>;

/** Where the mapping is currently held. Session entries are lost on tab close. */
export type ConversationImportPersistence = "local" | "session";

export type ConversationImportSave = {
  imports: ConversationImports;
  persistence: ConversationImportPersistence;
};

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "getItem" | "setItem">;

export const CONVERSATION_IMPORT_LIMIT = 50;
const MAX_ID_LENGTH = 100;

function shortId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

export function conversationImportsKey(scope: ConversationScope): string {
  return `kinnso:conversation:v1:studio-imports:${JSON.stringify([scope.userId, scope.workspaceId, scope.locationId])}`;
}

/** Valid entries in one storage area, without applying the bound yet. */
function storedEntries(storage: ReadableStorage, scope: ConversationScope): Array<[string, string]> {
  try {
    const raw = storage.getItem(conversationImportsKey(scope));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return Object.entries(parsed as Record<string, unknown>)
      .filter((entry): entry is [string, string] => shortId(entry[0]) && shortId(entry[1]));
  } catch {
    return [];
  }
}

/** The ids of the notes that still exist in this scope, or null when unreadable. */
function activeLocalThreadIds(storage: WritableStorage, scope: ConversationScope): Set<string> | null {
  try {
    const stored = readConversationThreads(storage, scope);
    return stored.status === "ready" ? new Set(stored.threads.map((thread) => thread.id)) : null;
  } catch {
    return null;
  }
}

/** Keep active threads, then the newest entries, when a stored map exceeds the bound. */
function bound(
  entries: Array<[string, string]>,
  active: Set<string> | null,
  limit = CONVERSATION_IMPORT_LIMIT,
): ConversationImports {
  if (entries.length <= limit) return Object.fromEntries(entries);
  const ordered = active
    ? [...entries.filter(([threadId]) => active.has(threadId)), ...entries.filter(([threadId]) => !active.has(threadId))]
    : entries;
  const bounded: ConversationImports = {};
  for (const [threadId, conversationId] of ordered) {
    if (Object.keys(bounded).length >= limit) break;
    bounded[threadId] = conversationId;
  }
  return bounded;
}

export function readConversationImports(
  storage: WritableStorage,
  scope: ConversationScope,
  fallback?: ReadableStorage,
): ConversationImports {
  const local = storedEntries(storage, scope);
  const session = fallback ? storedEntries(fallback, scope) : [];
  if (!local.length && !session.length) return {};
  // Session entries are newer: they were written when localStorage refused the
  // write, so they override a stale local mapping for the same thread.
  const merged = new Map<string, string>(local);
  for (const [threadId, conversationId] of session) merged.set(threadId, conversationId);
  return bound([...merged], activeLocalThreadIds(storage, scope));
}

/**
 * True while this tab holds mappings only in sessionStorage (a previous
 * localStorage write was refused and has not been retried successfully).
 */
export function hasSessionOnlyConversationImports(
  storage: ReadableStorage,
  scope: ConversationScope,
  fallback: ReadableStorage,
): boolean {
  return storedEntries(fallback, scope).length > 0;
}

/** Merge new thread→conversation pairs, preferring localStorage, falling back to this tab's session. */
export function saveConversationImports(
  storage: WritableStorage,
  scope: ConversationScope,
  entries: ConversationImports,
  fallback?: WritableStorage,
): ConversationImportSave | null {
  // Validate every pair before writing. The caller's entries are the mappings
  // produced by this import; they must never be silently dropped by the bound.
  for (const [threadId, conversationId] of Object.entries(entries)) {
    if (!shortId(threadId) || !shortId(conversationId)) return null;
  }
  const local = storedEntries(storage, scope);
  const session = fallback ? storedEntries(fallback, scope) : [];
  const merged = new Map<string, string>(local);
  for (const [threadId, conversationId] of session) merged.set(threadId, conversationId);
  for (const [threadId, conversationId] of Object.entries(entries)) merged.set(threadId, conversationId);

  let bounded: ConversationImports;
  if (merged.size <= CONVERSATION_IMPORT_LIMIT) {
    bounded = Object.fromEntries(merged);
  } else {
    // The map is full (or the caller sent a large batch): keep this import's
    // entries first, then mappings for local threads that still exist, then
    // the newest historical mappings while capacity remains.
    const active = activeLocalThreadIds(storage, scope);
    const written: ConversationImports = {};
    const add = ([threadId, conversationId]: [string, string]) => {
      if (Object.keys(written).length >= CONVERSATION_IMPORT_LIMIT || written[threadId] !== undefined) return;
      written[threadId] = conversationId;
    };
    for (const entry of Object.entries(entries)) add(entry);
    for (const entry of local) if (!active || active.has(entry[0])) add(entry);
    for (const entry of session) if (!active || active.has(entry[0])) add(entry);
    // The stored order is oldest-first, so fill the remaining capacity from the
    // newest historical mappings instead of evicting them.
    for (const entry of [...local].reverse()) add(entry);
    for (const entry of [...session].reverse()) add(entry);
    bounded = written;
  }

  try {
    storage.setItem(conversationImportsKey(scope), JSON.stringify(bounded));
    // The permanent copy now contains everything; the tab-only copy is stale.
    if (fallback) {
      try {
        fallback.setItem(conversationImportsKey(scope), "{}");
      } catch {
        // A stale session copy is harmless: read() prefers its entries, but
        // they were just written to localStorage as well.
      }
    }
    return { imports: bounded, persistence: "local" };
  } catch {
    if (!fallback) return null;
    try {
      fallback.setItem(conversationImportsKey(scope), JSON.stringify(bounded));
      return { imports: bounded, persistence: "session" };
    } catch {
      return null;
    }
  }
}

/**
 * Retry writing this tab's session-only mappings to localStorage. Returns null
 * while nothing is pending, otherwise the result of the new save.
 */
export function persistSessionConversationImports(
  storage: WritableStorage,
  scope: ConversationScope,
  fallback: WritableStorage,
): ConversationImportSave | null {
  if (!hasSessionOnlyConversationImports(storage, scope, fallback)) return null;
  const imports = readConversationImports(storage, scope, fallback);
  return saveConversationImports(storage, scope, imports, fallback);
}

/**
 * The local threads of one scope that no tab has imported yet. Reading the
 * notes and the import map together is what makes an import branch-safe:
 * callers always act on the current scope's storage, never on a rendered
 * snapshot that may belong to another branch or another tab.
 */
export function readUnimportedConversationThreads(
  storage: WritableStorage,
  scope: ConversationScope,
  fallback?: ReadableStorage,
): { threads: LocalThread[]; imports: ConversationImports } {
  const imports = readConversationImports(storage, scope, fallback);
  const stored = readConversationThreads(storage, scope);
  return {
    imports,
    threads: stored.status === "ready" ? stored.threads.filter((thread) => !imports[thread.id]) : [],
  };
}
