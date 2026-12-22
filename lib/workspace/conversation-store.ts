/** Local notes only: this namespace separates UI scopes; it is not a security/ACL boundary. */
export interface ConversationScope { userId: string; workspaceId: string; locationId: string }
export interface LocalThread {
  id: string;
  title: string;
  notes: string[];
  /** References only. Action contents and approved versions remain in their existing store. */
  actionIds: string[];
  /** Immutable server version IDs only; local notes never grant access to documents. */
  documentVersionIds?: string[];
  createdAt: string;
  updatedAt: string;
}
export type ConversationStorage = Pick<Storage, "getItem" | "setItem">;
export type ConversationLoad = { status: "ready" | "unavailable" | "corrupt"; threads: LocalThread[] };
export const CONVERSATION_LIMITS = { threads: 50, notes: 40, noteLength: 4000, titleLength: 140, actionIds: 20, bytes: 500_000 } as const;

export function conversationScopeKey(scope: ConversationScope): string {
  return `kinnso:conversation:v1:${JSON.stringify([scope.userId, scope.workspaceId, scope.locationId])}`;
}
function validScope(scope: ConversationScope): boolean {
  return [scope.userId, scope.workspaceId, scope.locationId].every(value => typeof value === "string" && value.length > 0 && value.length <= 200);
}
function shortText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}
function validThreads(value: unknown): value is LocalThread[] {
  if (!Array.isArray(value) || value.length > CONVERSATION_LIMITS.threads) return false;
  const ids = new Set<string>();
  return value.every((item: unknown) => {
    if (!item || typeof item !== "object") return false;
    const t = item as Record<string, unknown>;
    if (!shortText(t.id, 100) || ids.has(t.id) || !shortText(t.title, CONVERSATION_LIMITS.titleLength)) return false;
    ids.add(t.id);
    return Array.isArray(t.notes) && t.notes.length > 0 && t.notes.length <= CONVERSATION_LIMITS.notes && t.notes.every(note => shortText(note, CONVERSATION_LIMITS.noteLength))
      && Array.isArray(t.actionIds) && t.actionIds.length <= CONVERSATION_LIMITS.actionIds && t.actionIds.every(id => shortText(id, 100)) && new Set(t.actionIds).size === t.actionIds.length
      && (t.documentVersionIds === undefined || (Array.isArray(t.documentVersionIds) && t.documentVersionIds.length <= 20 && t.documentVersionIds.every(id => shortText(id,100)) && new Set(t.documentVersionIds).size === t.documentVersionIds.length))
      && typeof t.createdAt === "string" && Number.isFinite(Date.parse(t.createdAt)) && typeof t.updatedAt === "string" && Number.isFinite(Date.parse(t.updatedAt));
  });
}
export function readConversationThreads(storage: ConversationStorage, scope: ConversationScope): ConversationLoad {
  if (!validScope(scope)) return { status: "unavailable", threads: [] };
  try {
    const raw = storage.getItem(conversationScopeKey(scope));
    if (raw === null) return { status: "ready", threads: [] };
    if (raw.length > CONVERSATION_LIMITS.bytes) return { status: "corrupt", threads: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !("version" in parsed) || parsed.version !== 1 || !("threads" in parsed) || !validThreads(parsed.threads)) return { status: "corrupt", threads: [] };
    return { status: "ready", threads: parsed.threads };
  } catch (error) {
    return { status: error instanceof SyntaxError ? "corrupt" : "unavailable", threads: [] };
  }
}
export function writeConversationThreads(storage: ConversationStorage, scope: ConversationScope, threads: LocalThread[]): "saved" | "unavailable" | "invalid" {
  if (!validScope(scope) || !validThreads(threads)) return "invalid";
  const raw = JSON.stringify({ version: 1, threads });
  if (raw.length > CONVERSATION_LIMITS.bytes) return "invalid";
  try { storage.setItem(conversationScopeKey(scope), raw); return "saved"; }
  catch { return "unavailable"; }
}

export type ConversationSave = { status: "saved"; threads: LocalThread[] } | { status: "unavailable" | "corrupt" | "invalid" };

type WebLocks = { request<T>(name: string, callback: () => Promise<T> | T): Promise<T> };

/**
 * Cross-tab read-modify-write lock. Web Locks are same-origin and shared by
 * every tab, so two tabs appending to the same thread are serialised where the
 * browser supports it (modern browsers in a secure context). Browsers without
 * Web Locks still re-read immediately before writing, which narrows but cannot
 * eliminate the race; an IndexedDB-backed fallback lock could close it there,
 * but is not implemented.
 */
async function withConversationStoreLock<T>(scope: ConversationScope, run: () => Promise<T> | T): Promise<T> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: WebLocks }).locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request(`kinnso:conversation-save:${conversationScopeKey(scope)}`, run);
  }
  return run();
}

/**
 * Append-only note merge shared by saves and imports. `baseline` always belongs
 * to the pending edit: its suffix is new even when another tab's note sits
 * between the baseline and this tab's first note in the persisted copy. With no
 * usable baseline, append only the part that diverges from the persisted store.
 */
export function mergeConversationNotes(
  latest: readonly string[],
  pending: readonly string[],
  baseline?: readonly string[] | null,
): string[] {
  if (
    baseline
    && pending.length >= baseline.length
    && baseline.every((note, index) => pending[index] === note)
  ) {
    return [...latest, ...pending.slice(baseline.length)];
  }
  let common = 0;
  while (common < latest.length && common < pending.length && latest[common] === pending[common]) common += 1;
  return [...latest, ...pending.slice(common)];
}

/** Merge one changed thread over the latest store state. */
export function mergeConversationThread(
  latest: LocalThread,
  changed: LocalThread,
  baseline?: LocalThread | null,
): LocalThread {
  const latestTime = Date.parse(latest.updatedAt) || 0;
  const changedTime = Date.parse(changed.updatedAt) || 0;
  return {
    ...latest,
    title: changed.title !== baseline?.title && latest.title === baseline?.title ? changed.title : latest.title,
    notes: mergeConversationNotes(latest.notes, changed.notes, baseline?.notes),
    actionIds: [...new Set([...latest.actionIds, ...changed.actionIds])],
    ...(latest.documentVersionIds || changed.documentVersionIds
      ? { documentVersionIds: [...new Set([...(latest.documentVersionIds ?? []), ...(changed.documentVersionIds ?? [])])] }
      : {}),
    updatedAt: new Date(Math.max(latestTime, changedTime)).toISOString(),
  };
}

/**
 * Merge only pending/changed records with the latest store, under a cross-tab
 * lock, and never replace unrelated threads from a stale tab. `base` is the
 * thread state this change was built from; it lets the merge append just the
 * new notes so another tab's appends (and duplicate note text) survive.
 */
export async function saveConversationChanges(
  storage: ConversationStorage,
  scope: ConversationScope,
  changed: LocalThread[],
  base: LocalThread[] = [],
): Promise<ConversationSave> {
  if (!validThreads(changed)) return { status: "invalid" };
  return withConversationStoreLock(scope, () => {
    const latest = readConversationThreads(storage, scope);
    if (latest.status !== "ready") return { status: latest.status };
    const changesById = new Map(changed.map(thread => [thread.id, thread]));
    const baseById = new Map(base.map(thread => [thread.id, thread]));
    const latestById = new Map(latest.threads.map(thread => [thread.id, thread]));
    const merged = changed.map(thread => {
      const latestThread = latestById.get(thread.id);
      return latestThread ? mergeConversationThread(latestThread, thread, baseById.get(thread.id)) : thread;
    });
    const threads = [...merged, ...latest.threads.filter(thread => !changesById.has(thread.id))];
    const result = writeConversationThreads(storage, scope, threads);
    return result === "saved" ? { status: "saved" as const, threads } : { status: result };
  });
}

export interface LocalConfirmedPostDraft {
  id: string;
  title: string;
  body: string;
  channel: string | null;
  confirmedAt: string;
}
export const POST_DRAFT_LIMITS = { drafts: 20, titleLength: 140, bodyLength: 4000 } as const;

function postDraftScopeKey(scope: ConversationScope): string {
  return `kinnso:conversation-post-draft:v1:${JSON.stringify([scope.userId, scope.workspaceId, scope.locationId])}`;
}
function validPostDraft(value: unknown): value is LocalConfirmedPostDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Record<string, unknown>;
  return shortText(draft.id, 100)
    && shortText(draft.title, POST_DRAFT_LIMITS.titleLength)
    && shortText(draft.body, POST_DRAFT_LIMITS.bodyLength)
    && (draft.channel === null || shortText(draft.channel, 100))
    && typeof draft.confirmedAt === "string" && Number.isFinite(Date.parse(draft.confirmedAt));
}
export function readConfirmedPostDrafts(storage: ConversationStorage, scope: ConversationScope): LocalConfirmedPostDraft[] {
  if (!validScope(scope)) return [];
  try {
    const raw = storage.getItem(postDraftScopeKey(scope));
    if (raw === null) return [];
    if (raw.length > CONVERSATION_LIMITS.bytes) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !("version" in parsed) || parsed.version !== 1 || !("drafts" in parsed) || !Array.isArray(parsed.drafts) || parsed.drafts.length > POST_DRAFT_LIMITS.drafts || !parsed.drafts.every(validPostDraft)) return [];
    return parsed.drafts;
  } catch {
    return [];
  }
}
export function saveConfirmedPostDraft(storage: ConversationStorage, scope: ConversationScope, draft: LocalConfirmedPostDraft): "saved" | "unavailable" | "invalid" {
  if (!validScope(scope) || !validPostDraft(draft)) return "invalid";
  const latest = readConfirmedPostDrafts(storage, scope);
  const drafts = [draft, ...latest.filter(item => item.id !== draft.id)].slice(0, POST_DRAFT_LIMITS.drafts);
  const raw = JSON.stringify({ version: 1, drafts });
  if (raw.length > CONVERSATION_LIMITS.bytes) return "invalid";
  try { storage.setItem(postDraftScopeKey(scope), raw); return "saved"; }
  catch { return "unavailable"; }
}
