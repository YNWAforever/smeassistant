import "server-only";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  isAssistantIntentId,
  nextStepKinds,
  START_TASK_OBJECTIVE_MAX,
  type AssistantCarouselSlide,
  type AssistantIntentId,
  type AssistantNextStep,
  type EvidenceReference,
} from "../pocket-assistant/contracts";
import { getPool } from "../db/client";
import { withTransaction } from "../db/transaction";
import {
  STUDIO_CONVERSATION_PAGE,
  STUDIO_MESSAGE_MAX,
  STUDIO_MAX_PAGE_SIZE,
  STUDIO_MESSAGE_PAGE,
  STUDIO_TITLE_GENERATED_MAX,
  STUDIO_TITLE_MAX,
  type StudioArtifactPart,
  type StudioConversation,
  type StudioConversationAccessRole,
  type StudioConversationStatus,
  type StudioMessage,
  type StudioMessagePart,
  type StudioMessageRole,
  type StudioCitationRef,
} from "../studio/types";

/**
 * Conversation Studio persistence on plain `pg`
 * (neon/migrations/0021_studio_conversations.sql, design §5).
 *
 * Recheck current accepted membership and location scope alongside ownership
 * or explicit sharing. Every read filters `workspace_id` and every actor-owned
 * method also filters `created_by`, so a conversation id from another workspace or
 * another member is indistinguishable from a missing row — never a 403 and
 * never an existence leak. There is deliberately no method that accepts a
 * caller-supplied SQL fragment, column list or sort.
 *
 * Rows are returned DB-shaped (snake_case, timestamps already formatted as
 * ISO-8601 UTC text by `to_char`, so no driver `Date` reaches the wire
 * contract). `toStudioConversation` / `toStudioMessage` map a row to the
 * camelCase types in `lib/studio/types.ts`; `toStudioMessage` also validates
 * the persisted `parts` jsonb and drops anything that is not a known part, so
 * a malformed row can never make the client render an unknown shape.
 */
type Executor = Pick<Pool | PoolClient, "query">;

/** The transaction capability `appendMessage` needs. Injected in unit tests. */
export type StudioTransaction = <T>(run: (client: Executor) => Promise<T>) => Promise<T>;

export const STUDIO_CONVERSATION_NOT_FOUND = "studio_conversation_not_found" as const;
export const STUDIO_CONVERSATION_ARCHIVED = "studio_conversation_archived" as const;
export const STUDIO_LOCATION_NOT_FOUND = "studio_location_not_found" as const;

/** A domain failure callers map to 404/409; no driver text, SQL or connection detail. */
export class StudioRepositoryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "StudioRepositoryError";
    this.code = code;
  }
}

/**
 * The conversation is missing, belongs to another workspace, or belongs to
 * another member. One error for all three: the route answers 404 either way.
 * The name and message are part of `lib/studio/orchestrator.ts`'s failure
 * detection (`isMissingConversation`), do not rename without updating it.
 */
export class StudioConversationNotFoundError extends StudioRepositoryError {
  constructor() {
    super(STUDIO_CONVERSATION_NOT_FOUND);
    this.name = "StudioConversationNotFoundError";
  }
}

/** The conversation exists but is archived: no new turn may be appended. */
export class StudioConversationArchivedError extends StudioRepositoryError {
  constructor() {
    super(STUDIO_CONVERSATION_ARCHIVED);
    this.name = "StudioConversationArchivedError";
  }
}

/** The caller is a read-only member of a shared conversation. */
export class StudioConversationForbiddenError extends StudioRepositoryError {
  constructor() {
    super("studio_conversation_forbidden");
    this.name = "StudioConversationForbiddenError";
  }
}

/** The share target is not an accepted member of this workspace. */
export class StudioShareTargetNotMemberError extends StudioRepositoryError {
  constructor() {
    super("studio_share_target_not_member");
    this.name = "StudioShareTargetNotMemberError";
  }
}

/** A conversation cannot be attached to a location outside its own workspace. */
export class StudioLocationNotFoundError extends StudioRepositoryError {
  constructor() {
    super(STUDIO_LOCATION_NOT_FOUND);
    this.name = "StudioLocationNotFoundError";
  }
}

/**
 * A deterministic import id resolved to a row outside the caller's scoped
 * identity. This cannot happen from a faithful local thread id, so it is a
 * client error rather than a retryable failure.
 */
export class StudioImportConflictError extends StudioRepositoryError {
  constructor() {
    super("studio_import_conflict");
    this.name = "StudioImportConflictError";
  }
}

export function isStudioRepositoryError(error: unknown): error is StudioRepositoryError {
  return error instanceof StudioRepositoryError;
}

export type StudioConversationRow = {
  id: string;
  workspace_id: string;
  location_id: string | null;
  created_by: string;
  title: string;
  status: StudioConversationStatus;
  /** ISO-8601 UTC, formatted by the query. */
  created_at: string;
  updated_at: string;
  last_message_at: string;
  /** Access of the requesting actor; absent on create/import returns (owner). */
  access_role?: StudioConversationAccessRole;
};

export type StudioMessageRow = {
  id: string;
  conversation_id: string;
  workspace_id: string;
  seq: number;
  role: StudioMessageRole;
  author_id: string | null;
  content: string;
  /** Raw persisted jsonb; `toStudioMessage` validates it into `StudioMessagePart[]`. */
  parts: unknown;
  intent: string | null;
  model: string | null;
  prompt_version: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  /** ISO-8601 UTC, formatted by the query. */
  created_at: string;
};

export type StudioListConversationsInput = {
  workspaceId: string;
  actorId: string;
  locationId?: string | null;
  /**
   * A scoped manager's permitted location ids, applied in SQL before LIMIT so a
   * full page of out-of-scope rows can never hide permitted matches. Null or
   * undefined means "all locations" (owner, viewer, unscoped manager).
   */
  locationIds?: string[] | null;
  /** Case-insensitive title substring for a server-backed rail search. */
  query?: string | null;
  /** Default rail includes workspace-wide rows. Resume only the selected scope. */
  exactLocation?: boolean;
  limit?: number;
};

export type StudioConversationRef = {
  workspaceId: string;
  actorId: string;
  conversationId: string;
};

export type StudioCreateConversationInput = {
  workspaceId: string;
  actorId: string;
  locationId?: string | null;
  title?: string;
};

export type StudioRenameConversationInput = StudioConversationRef & {
  title: string;
  /**
   * When supplied, the update only applies if the stored title is still this
   * value. The orchestrator uses it to apply a classifier title without
   * overwriting a manual rename that raced the first turn.
   */
  expectedTitle?: string;
};

/**
 * Convergence slice: promote a browser-local workbench thread into a persistent
 * Studio conversation. The local thread is never deleted; its notes become the
 * conversation's opening user turns so the owner can continue with the model.
 */
export type StudioImportConversationInput = {
  workspaceId: string;
  actorId: string;
  locationId?: string | null;
  title: string;
  notes: string[];
  /** Authorised workbench documents to attach to the opening turn. */
  documents?: StudioCitationRef[];
  /**
   * The browser-local thread id. When supplied, the server derives the
   * conversation id deterministically, so a retry, a second tab or a lost
   * acknowledgement resolves to the same conversation instead of a duplicate.
   * Clients that omit it keep the old random-id behaviour.
   */
  localThreadId?: string;
};

export type StudioImportConversationResult = {
  conversation: StudioConversationRow;
  messageCount: number;
  /** True when the local thread was already imported and no messages were added. */
  deduplicated: boolean;
};

/**
 * Import bounds mirror the browser-local store (`CONVERSATION_LIMITS` in
 * `lib/workspace/conversation-store.ts`) so a thread that is valid locally can
 * be imported in full: a 140-character title, 40 notes and up to 20 cited
 * documents per thread, and up to 50 threads per scope. The title bound is the
 * same `STUDIO_TITLE_MAX` the DB check now allows (migration 0027).
 */
/** A local thread is at most 40 notes; a message is at most 4,000 characters. */
export const STUDIO_IMPORT_MAX_NOTES = 40;
/** A local thread may cite at most 20 document versions. */
export const STUDIO_IMPORT_MAX_DOCUMENTS = 20;

export type StudioImportThreadInput = { title: string; notes: string[]; documents?: StudioCitationRef[]; localThreadId?: string };

/**
 * One-click convergence: import several browser-local threads in one
 * transaction. Bounded so the request cannot become an unbounded write.
 */
export type StudioImportBulkInput = {
  workspaceId: string;
  actorId: string;
  locationId?: string | null;
  threads: StudioImportThreadInput[];
};

export type StudioImportBulkResult = {
  conversations: StudioConversationRow[];
  messageCount: number;
  /** How many conversations this request created (retries/duplicates add zero). */
  createdCount: number;
};

/** A shared conversation member (v1.1 P1.3). */
export type StudioConversationMemberRole = "editor" | "viewer";

export type StudioConversationMemberRow = {
  conversation_id: string;
  workspace_id: string;
  user_id: string;
  role: StudioConversationMemberRole;
  added_by: string | null;
  /** ISO-8601 UTC, formatted by the query. */
  created_at: string;
  /** Display label for the share UI; never used for authorization. */
  user_email: string;
};

export type StudioAddConversationMemberInput = StudioConversationRef & {
  userId: string;
  role: StudioConversationMemberRole;
};

export const STUDIO_IMPORT_MAX_THREADS = 50;
/** 50 threads × 40 notes, the full size of a valid local scope. */
export const STUDIO_IMPORT_MAX_TOTAL_NOTES = STUDIO_IMPORT_MAX_THREADS * STUDIO_IMPORT_MAX_NOTES;
/** Upper bound on unique document versions in one batch (lookups are chunked). */
export const STUDIO_IMPORT_MAX_TOTAL_DOCUMENTS = STUDIO_IMPORT_MAX_THREADS * STUDIO_IMPORT_MAX_DOCUMENTS;
/** One bounded DB page while an export streams through the whole conversation. */
export const STUDIO_TRANSCRIPT_PAGE_SIZE = 500;

export type StudioListMessagesInput = StudioConversationRef & {
  limit?: number;
  /** Exclusive: only messages with `seq` below this value are returned. */
  beforeSeq?: number;
};

export type StudioAppendMessageInput = StudioConversationRef & {
  role: StudioMessageRole;
  content: string;
  parts: StudioMessagePart[];
  intent?: AssistantIntentId | null;
  model?: string | null;
  promptVersion?: string | null;
  /** Nullable columns: an unreported token/cost is null, never a guessed zero. */
  usage?: { inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null } | null;
  /** Honoured only while the stored title is still empty (first user turn). */
  titleSuggestion?: string;
};

export type StudioAppendMessageResult = {
  message: StudioMessageRow;
  conversation: StudioConversationRow;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONVERSATION_LIMIT = 100;

const ISO_UTC = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const conversationColumns = (alias = ""): string =>
  `${alias}id,${alias}workspace_id,${alias}location_id,${alias}created_by,${alias}title,${alias}status,` +
  `${ISO_UTC(`${alias}created_at`)} AS created_at,` +
  `${ISO_UTC(`${alias}updated_at`)} AS updated_at,` +
  `${ISO_UTC(`${alias}last_message_at`)} AS last_message_at`;

const messageColumns = (alias = ""): string =>
  `${alias}id,${alias}conversation_id,${alias}workspace_id,${alias}seq,${alias}role,${alias}author_id,` +
  `${alias}content,${alias}parts,${alias}intent,${alias}model,${alias}prompt_version,` +
  `${alias}input_tokens,${alias}output_tokens,${alias}cost_usd::float8 AS cost_usd,` +
  `${ISO_UTC(`${alias}created_at`)} AS created_at`;

const isUuid = (value: string): boolean => UUID_PATTERN.test(value);

function boundedLimit(value: number | undefined, fallback: number, maximum: number): number {
  const limit = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(Math.max(limit, 1), maximum);
}

function normalizeTitle(value: string | null | undefined): string {
  const oneLine = (value ?? "").replace(/\s+/g, " ").trim();
  // Slice by code point so a CJK/emoji title is never cut mid-character; the
  // database check (char_length <= 140) counts characters the same way.
  return Array.from(oneLine).slice(0, STUDIO_TITLE_MAX).join("");
}

/**
 * A title the server derives itself (first user message or model suggestion)
 * stays at the short generated bound; only owner-typed and imported titles may
 * use the full STUDIO_TITLE_MAX.
 */
function normalizeGeneratedTitle(value: string | null | undefined): string {
  const oneLine = (value ?? "").replace(/\s+/g, " ").trim();
  return Array.from(oneLine).slice(0, STUDIO_TITLE_GENERATED_MAX).join("");
}

/**
 * Imported local titles keep their internal whitespace: the browser store's
 * contract is any non-blank title up to 140 characters, and collapsing a run
 * would silently rewrite what the owner typed. Only the outer edges are
 * trimmed (the route already trims) and the code-point slice is defensive.
 */
function normalizeImportTitle(value: string | null | undefined, fallback: string): string {
  const chosen = (value ?? "").trim() || fallback.trim();
  return Array.from(chosen).slice(0, STUDIO_TITLE_MAX).join("");
}

function nonNegativeInteger(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function nonNegativeNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Preserve domain failures without exposing driver messages, SQL or connection details. */
async function operation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof StudioRepositoryError) throw error;
    throw new Error("studio_operation_failed");
  }
}

/** Trim, drop blanks and bound each local note to the message limit. */
function normalizeImportNotes(notes: string[]): string[] {
  return notes
    .filter((note): note is string => typeof note === "string")
    .map((note) => note.trim())
    .filter((note) => note.length > 0)
    .slice(0, STUDIO_IMPORT_MAX_NOTES)
    .map((note) => Array.from(note).slice(0, STUDIO_MESSAGE_MAX).join(""));
}

/**
 * A local thread id is an opaque browser string, not a security boundary. The
 * store treats "x" and " x " as different IDs, so the exact bytes are preserved
 * (validation only rejects blank/oversized input).
 */
const IMPORT_LOCAL_ID_MAX = 100;
const IMPORT_ID_NAMESPACE = "kinnso.studio.import.v1";

function normalizeLocalThreadId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return value.length <= IMPORT_LOCAL_ID_MAX && value.trim().length >= 1 ? value : null;
}

/**
 * Derive a stable RFC-4122 UUID (version 8, custom namespace) from the import
 * identity. The workspace, actor and location are part of the hash, so the same
 * local thread in another branch or account is a different conversation, while
 * a retry of the same import in the same scope lands on the same primary key.
 * `ON CONFLICT (id) DO NOTHING` then makes a retry idempotent without a
 * deduplication table or a migration.
 */
function importConversationId(input: {
  workspaceId: string;
  actorId: string;
  locationId: string | null;
  localThreadId: string;
}): string {
  const digest = createHash("sha256")
    // PostgreSQL uuid comparisons are case-insensitive, so canonicalise the
    // scoped UUIDs; the local thread id stays exactly as supplied.
    .update(`${IMPORT_ID_NAMESPACE}\u0000${input.workspaceId.toLowerCase()}\u0000${input.actorId.toLowerCase()}\u0000${(input.locationId ?? "all").toLowerCase()}\u0000${input.localThreadId}`)
    .digest("hex");
  const hex = digest.slice(0, 32).split("");
  // Version 8 (custom) and the RFC 4122 variant keep the value a valid uuid.
  hex[12] = "8";
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20, 32).join("")}`;
}

/**
 * Exposed for the race tests and for future diagnostics: the idempotency key
 * for one browser-local thread in one account/workspace/location scope.
 */
export function deriveStudioImportConversationId(input: {
  workspaceId: string;
  actorId: string;
  locationId: string | null;
  localThreadId: string;
}): string {
  return importConversationId(input);
}

// An old creator/share row does not confer current branch access. Apply this
// inside the query (before LIMIT or mutation), including on direct API reads.
// Only fixed SQL identifiers and bind positions may enter this fragment.
function memberScope(actor: "$2" | "$3", table: "c" | "studio_conversations" = "c") {
  return `EXISTS (
    SELECT 1 FROM workspace_members wm
    WHERE wm.workspace_id=${table}.workspace_id AND wm.user_id=${actor} AND wm.accepted_at IS NOT NULL
      AND (wm.role IN ('owner','viewer') OR (wm.role='manager' AND
        (wm.location_scope IS NULL OR ${table}.location_id=ANY(wm.location_scope)))))`;
}

/**
 * Shared import body for the single and bulk convergence routes: create the
 * conversation, insert the notes as ordered user turns and touch
 * `last_message_at`, all on the caller's transaction client.
 */
async function insertImportedThread(
  tx: Executor,
  input: {
    workspaceId: string;
    actorId: string;
    locationId: string | null;
    title: string;
    notes: string[];
    documents?: StudioCitationRef[];
    localThreadId?: string;
  },
): Promise<{ conversation: StudioConversationRow; messageCount: number; deduplicated: boolean }> {
  const notes = normalizeImportNotes(input.notes);
  if (!notes.length) throw new Error("studio_import_empty");
  const title = normalizeImportTitle(input.title, notes[0]);
  const localThreadId = normalizeLocalThreadId(input.localThreadId);
  const deterministicId = localThreadId
    ? importConversationId({ workspaceId: input.workspaceId, actorId: input.actorId, locationId: input.locationId, localThreadId })
    : null;
  const conversation = (
    await tx.query<StudioConversationRow>(
      deterministicId
        ? `INSERT INTO studio_conversations(id,workspace_id,location_id,created_by,title)
           SELECT $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text
           WHERE $3::uuid IS NULL OR EXISTS(
             SELECT 1 FROM locations l WHERE l.id=$3::uuid AND l.workspace_id=$2::uuid)
           ON CONFLICT (id) DO NOTHING
           RETURNING ${conversationColumns()}`
        : `INSERT INTO studio_conversations(workspace_id,location_id,created_by,title)
           SELECT $1::uuid,$2::uuid,$3::uuid,$4::text
           WHERE $2::uuid IS NULL OR EXISTS(
             SELECT 1 FROM locations l WHERE l.id=$2::uuid AND l.workspace_id=$1::uuid)
           RETURNING ${conversationColumns()}`,
      deterministicId
        ? [deterministicId, input.workspaceId, input.locationId, input.actorId, title]
        : [input.workspaceId, input.locationId, input.actorId, title],
    )
  ).rows[0];
  if (!conversation) {
    if (!deterministicId) throw new StudioLocationNotFoundError();
    // No returned row means either the location is invalid or this id already
    // exists. Tell those apart before returning an idempotent success.
    const locationExists = input.locationId === null
      ? true
      : (
          await tx.query<{ present: boolean }>(
            "SELECT true AS present FROM locations WHERE id=$1 AND workspace_id=$2",
            [input.locationId, input.workspaceId],
          )
        ).rows.length > 0;
    if (!locationExists) throw new StudioLocationNotFoundError();
    const existing = (
      await tx.query<StudioConversationRow>(
        `SELECT ${conversationColumns()} FROM studio_conversations
         WHERE id=$1 AND workspace_id=$2 AND created_by=$3
           AND location_id IS NOT DISTINCT FROM $4`,
        [deterministicId, input.workspaceId, input.actorId, input.locationId],
      )
    ).rows[0];
    // The deterministic id is derived from workspace+actor+location, so a
    // collision outside this scope is not a valid idempotent retry.
    if (!existing) throw new StudioImportConflictError();
    return resumeImportedThread(tx, existing, {
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      title,
      notes,
      documents: input.documents,
    });
  }
  // One parameterised INSERT per thread (not one per note): a full local
  // thread is 40 notes and a full scope is 50 threads, so per-row round trips
  // would be ~2,000 statements inside one transaction. `unnest ... ORDER BY
  // seq` keeps the local note order and the single opening citation exactly.
  const sequences = notes.map((_, index) => index + 1);
  const partsByNote = notes.map((note, index): string => {
    const parts: StudioMessagePart[] = [{ kind: "text", text: note }];
    if (index === 0 && input.documents?.length) {
      parts.push({ kind: "citation", refs: input.documents.slice(0, STUDIO_IMPORT_MAX_DOCUMENTS) });
    }
    return JSON.stringify(parts);
  });
  await tx.query(
    `INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,author_id,content,parts,intent,model,prompt_version,input_tokens,output_tokens,cost_usd)
     SELECT $1::uuid,$2::uuid,note.seq,'user',$3::uuid,note.content,note.parts::jsonb,NULL,NULL,NULL,NULL,NULL,NULL
       FROM unnest($4::int[],$5::text[],$6::text[]) AS note(seq,content,parts)
      ORDER BY note.seq`,
    [conversation.id, input.workspaceId, input.actorId, sequences, notes, partsByNote],
  );
  const updated = (
    await tx.query<StudioConversationRow>(
      `UPDATE studio_conversations SET last_message_at=now(),updated_at=now(),imported_note_count=$4
       WHERE id=$1 AND workspace_id=$2 AND created_by=$3
       RETURNING ${conversationColumns()}`,
      [conversation.id, input.workspaceId, input.actorId, notes.length],
    )
  ).rows[0];
  return { conversation: updated, messageCount: notes.length, deduplicated: false };
}

async function resumeImportedThread(
  tx: Executor,
  existing: StudioConversationRow,
  input: { workspaceId: string; actorId: string; title: string; notes: string[]; documents?: StudioCitationRef[] },
): Promise<{ conversation: StudioConversationRow; messageCount: number; deduplicated: boolean }> {
  const locked = (
    await tx.query<StudioConversationRow & { imported_note_count: number }>(
      `SELECT ${conversationColumns()}, imported_note_count FROM studio_conversations
       WHERE id=$1 AND workspace_id=$2 AND created_by=$3 FOR UPDATE`,
      [existing.id, input.workspaceId, input.actorId],
    )
  ).rows[0];
  if (!locked) throw new StudioImportConflictError();
  const messages = (
    await tx.query<{ seq: number; role: string; content: string; parts: unknown }>(
      `SELECT seq, role, content, parts FROM studio_messages
       WHERE conversation_id=$1 AND workspace_id=$2 ORDER BY seq`,
      [existing.id, input.workspaceId],
    )
  ).rows;
  const storedCount = locked.imported_note_count > 0
    ? locked.imported_note_count
    : messages.findIndex((message) => message.role !== "user");
  const importedCount = storedCount < 0 ? messages.length : storedCount;
  const imported = messages.slice(0, importedCount);
  if (imported.length !== importedCount || imported.some((message) => message.role !== "user")) throw new StudioImportConflictError();
  if (locked.title !== input.title && locked.title !== "") throw new StudioImportConflictError();
  const prefixMatches = imported.every((message, index) => message.content === input.notes[index]);
  if (!prefixMatches || input.notes.length < imported.length) throw new StudioImportConflictError();
  const storedDocuments = imported[0] && Array.isArray(imported[0].parts)
    ? (imported[0].parts as Array<{ kind?: string; refs?: unknown }>).find((part) => part.kind === "citation")?.refs ?? []
    : [];
  const incomingDocuments = (input.documents ?? []).slice(0, STUDIO_IMPORT_MAX_DOCUMENTS);
  if (JSON.stringify(storedDocuments) !== JSON.stringify(incomingDocuments) && (storedDocuments as unknown[]).length + incomingDocuments.length > 0) {
    throw new StudioImportConflictError();
  }
  if (input.notes.length === imported.length) {
    if (locked.imported_note_count === 0 && imported.length > 0) {
      await tx.query(
        "UPDATE studio_conversations SET imported_note_count=$2 WHERE id=$1 AND imported_note_count=0",
        [locked.id, imported.length],
      );
    }
    return { conversation: locked, messageCount: 0, deduplicated: true };
  }
  if (messages.length > imported.length) throw new StudioImportConflictError();
  const additions = input.notes.slice(imported.length);
  const start = messages.length;
  const sequences = additions.map((_, index) => start + index + 1);
  const partsByNote = additions.map((note) => JSON.stringify([{ kind: "text", text: note }]));
  await tx.query(
    `INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,author_id,content,parts,intent,model,prompt_version,input_tokens,output_tokens,cost_usd)
     SELECT $1::uuid,$2::uuid,note.seq,'user',$3::uuid,note.content,note.parts::jsonb,NULL,NULL,NULL,NULL,NULL,NULL
       FROM unnest($4::int[],$5::text[],$6::text[]) AS note(seq,content,parts)
      ORDER BY note.seq`,
    [locked.id, input.workspaceId, input.actorId, sequences, additions, partsByNote],
  );
  const updated = (
    await tx.query<StudioConversationRow>(
      `UPDATE studio_conversations SET last_message_at=now(),updated_at=now(),imported_note_count=$4
       WHERE id=$1 AND workspace_id=$2 AND created_by=$3
       RETURNING ${conversationColumns()}`,
      [locked.id, input.workspaceId, input.actorId, input.notes.length],
    )
  ).rows[0];
  return { conversation: updated, messageCount: additions.length, deduplicated: false };
}

const ARTIFACT_TYPES: ReadonlySet<string> = new Set(["review_reply", "social_post", "faq", "menu_translation", "validation_plan"]);
const FACT_TYPES: ReadonlySet<string> = new Set(["Observed", "Inference", "Recommended", "Unknown"]);
const NEXT_STEP_KINDS: ReadonlySet<string> = new Set(nextStepKinds);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) return null;
  return value as string[];
}

function parseCarousel(value: unknown): AssistantCarouselSlide[] {
  if (!Array.isArray(value)) return [];
  const slides: AssistantCarouselSlide[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const heading = typeof record.heading === "string" ? record.heading.trim().slice(0, 120) : "";
    const detail = typeof record.detail === "string" ? record.detail.trim().slice(0, 600) : "";
    if (!heading && !detail) continue;
    slides.push({ heading, detail });
    if (slides.length === 6) break;
  }
  return slides;
}

function parseEvidenceRefs(value: unknown): EvidenceReference[] {
  if (!Array.isArray(value)) return [];
  const refs: EvidenceReference[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    if (
      typeof record.evidenceId !== "string" ||
      typeof record.scanId !== "string" ||
      typeof record.label !== "string" ||
      typeof record.value !== "string" ||
      typeof record.observedAt !== "string" ||
      typeof record.source !== "string" ||
      typeof record.factType !== "string" ||
      !FACT_TYPES.has(record.factType)
    ) {
      continue;
    }
    refs.push({
      evidenceId: record.evidenceId,
      scanId: record.scanId,
      label: record.label,
      value: record.value,
      observedAt: record.observedAt,
      source: record.source,
      factType: record.factType as EvidenceReference["factType"],
    });
  }
  return refs;
}

function parseNextStep(value: unknown): AssistantNextStep | null {
  const record = asRecord(value);
  if (!record || typeof record.kind !== "string" || !NEXT_STEP_KINDS.has(record.kind)) return null;
  const step: AssistantNextStep = { kind: record.kind as AssistantNextStep["kind"] };
  if (typeof record.actionId === "string") step.actionId = record.actionId;
  if (typeof record.versionId === "string") step.versionId = record.versionId;
  if (typeof record.templateKey === "string") step.templateKey = record.templateKey;
  if (typeof record.objective === "string") step.objective = record.objective.slice(0, START_TASK_OBJECTIVE_MAX);
  return step;
}

function parseArtifact(value: Record<string, unknown>): StudioArtifactPart | null {
  if (
    typeof value.actionId !== "string" ||
    typeof value.actionTitle !== "string" ||
    typeof value.artifactType !== "string" ||
    !ARTIFACT_TYPES.has(value.artifactType) ||
    typeof value.title !== "string" ||
    typeof value.body !== "string"
  ) {
    return null;
  }
  const acceptanceCriteria = stringArray(value.acceptanceCriteria);
  if (!acceptanceCriteria) return null;
  const carousel = parseCarousel(value.carousel);
  return {
    kind: "artifact",
    actionId: value.actionId,
    actionTitle: value.actionTitle,
    artifactType: value.artifactType as StudioArtifactPart["artifactType"],
    title: value.title,
    body: value.body,
    acceptanceCriteria,
    ...(carousel.length ? { carousel } : {}),
    draftRunId: typeof value.draftRunId === "string" ? value.draftRunId : null,
    // The Studio never approves, exports or publishes; the wire flag is fixed.
    requiresApproval: true,
    ...(typeof value.revisedFromVersionId === "string" ? { revisedFromVersionId: value.revisedFromVersionId } : {}),
  };
}

/**
 * Validate one persisted message's `parts`. Unknown or malformed entries are
 * dropped rather than re-thrown: the readable `content` is authoritative and a
 * bad auxiliary part must not blank the thread. Nothing here trusts a value the
 * server did not write.
 */
export function parseStudioParts(value: unknown): StudioMessagePart[] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const parts: StudioMessagePart[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record || typeof record.kind !== "string") continue;
    switch (record.kind) {
      case "text":
        if (typeof record.text === "string") parts.push({ kind: "text", text: record.text });
        break;
      case "evidence": {
        const refs = parseEvidenceRefs(record.refs);
        if (refs.length) parts.push({ kind: "evidence", refs });
        break;
      }
      case "artifact": {
        const artifact = parseArtifact(record);
        if (artifact) parts.push(artifact);
        break;
      }
      case "campaign": {
        // This is just a reference. A card must resolve its contents under current access.
        const { requestId, runId, actionId } = record;
        if (typeof requestId === "string" && isUuid(requestId) &&
            typeof runId === "string" && isUuid(runId) &&
            typeof actionId === "string" && isUuid(actionId)) {
          parts.push({ kind: "campaign", requestId, runId, actionId });
        }
        break;
      }
      case "next_step": {
        const step = parseNextStep(record.step);
        if (step) parts.push({ kind: "next_step", step });
        break;
      }
      case "warning":
        if (typeof record.code === "string" && typeof record.text === "string") {
          parts.push({ kind: "warning", code: record.code, text: record.text });
        }
        break;
      case "citation": {
        const refs: StudioCitationRef[] = [];
        for (const raw of Array.isArray(record.refs) ? record.refs : []) {
          const ref = asRecord(raw);
          if (!ref || typeof ref.title !== "string") continue;
          const truncated = ref.truncated === true;
          if (ref.source === "search_brief" && typeof ref.searchBriefId === "string") {
            refs.push({ source: "search_brief", searchBriefId: ref.searchBriefId, title: ref.title, truncated });
          } else if (typeof ref.documentVersionId === "string") {
            // Legacy parts written before v1.1 have no `source`; they are documents.
            refs.push({ source: "document", documentVersionId: ref.documentVersionId, title: ref.title, truncated });
          }
          if (refs.length >= STUDIO_IMPORT_MAX_DOCUMENTS) break;
        }
        if (refs.length) parts.push({ kind: "citation", refs });
        break;
      }
      default:
        break;
    }
  }
  return parts;
}

/** Map a persisted conversation row to the wire contract. */
export function toStudioConversation(row: StudioConversationRow): StudioConversation {
  const accessRole: StudioConversationAccessRole = row.access_role ?? "owner";
  return {
    id: row.id,
    title: row.title,
    status: row.status === "archived" ? "archived" : "active",
    locationId: row.location_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastMessageAt: row.last_message_at,
    accessRole,
    shared: accessRole !== "owner",
  };
}

/** Map a persisted message row to the wire contract, validating its parts. */
export function toStudioMessage(row: StudioMessageRow, readerId?: string): StudioMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: row.seq,
    ...(row.role === "user" && readerId ? { isOwn: row.author_id === readerId } : {}),
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    parts: parseStudioParts(row.parts),
    intent: typeof row.intent === "string" && isAssistantIntentId(row.intent) ? row.intent : null,
    createdAt: row.created_at,
  };
}

export function studioRepository(client?: Executor, transaction: StudioTransaction = withTransaction) {
  const db = (): Executor => client ?? getPool();
  const settleStaleAssistantTurns = async (executor: Executor, input: StudioConversationRef) => {
    const notice = "The answer was interrupted before it could be saved.";
    await executor.query(
      `UPDATE studio_messages m
       SET message_state='complete', content=$4, parts=$5::jsonb, cost_usd=NULL
       FROM studio_conversations c
       WHERE c.id=$1 AND c.workspace_id=$2 AND m.conversation_id=c.id AND m.workspace_id=c.workspace_id
         AND ${memberScope("$3")}
         AND (c.created_by=$3 OR EXISTS(
           SELECT 1 FROM studio_conversation_members sm
           WHERE sm.conversation_id=c.id AND sm.workspace_id=c.workspace_id AND sm.user_id=$3))
         AND m.role='assistant' AND m.message_state='pending'
         AND m.created_at < now() - interval '60 seconds'`,
      [input.conversationId, input.workspaceId, input.actorId, notice, JSON.stringify([{ kind: "text", text: notice }, { kind: "warning", code: "stream_interrupted", text: notice }])],
    );
  };
  const lockWritableConversation = async (tx: Executor, input: StudioConversationRef) => {
    const conversation = (
      await tx.query<StudioConversationRow>(
        `SELECT ${conversationColumns("c.")},
                CASE WHEN c.created_by=$3 THEN 'owner' ELSE sm.role END AS access_role
         FROM studio_conversations c
         LEFT JOIN studio_conversation_members sm
           ON sm.conversation_id=c.id AND sm.workspace_id=$2 AND sm.user_id=$3
         WHERE c.id=$1 AND c.workspace_id=$2
           AND ${memberScope("$3")}
           AND (c.created_by=$3 OR sm.user_id IS NOT NULL)
         FOR UPDATE OF c`,
        [input.conversationId, input.workspaceId, input.actorId],
      )
    ).rows[0];
    if (!conversation) throw new StudioConversationNotFoundError();
    if (conversation.status !== "active") throw new StudioConversationArchivedError();
    if (conversation.access_role === "viewer") throw new StudioConversationForbiddenError();
    return conversation;
  };

  return {
    /** The rail: this member's active conversations in the workspace, newest first. */
    listConversations(input: StudioListConversationsInput): Promise<StudioConversationRow[]> {
      const limit = boundedLimit(input.limit, STUDIO_CONVERSATION_PAGE, MAX_CONVERSATION_LIMIT);
      const query = typeof input.query === "string" ? input.query.trim().slice(0, STUDIO_TITLE_MAX) : "";
      const needle = query.length > 0 ? query : null;
      const locationIds = input.locationIds === undefined || input.locationIds === null ? null : input.locationIds;
      return operation(async () =>
        (
          await db().query<StudioConversationRow>(
            `SELECT ${conversationColumns("c.")},
                    CASE WHEN c.created_by=$2 THEN 'owner' ELSE sm.role END AS access_role
             FROM studio_conversations c
             LEFT JOIN studio_conversation_members sm
               ON sm.conversation_id=c.id AND sm.workspace_id=$1 AND sm.user_id=$2
             WHERE c.workspace_id=$1 AND c.status='active'
               AND (c.created_by=$2 OR sm.user_id IS NOT NULL)
               AND ${memberScope("$2")}
               AND ${input.exactLocation ? "c.location_id IS NOT DISTINCT FROM $3::uuid" :
                 "($3::uuid IS NULL OR c.location_id=$3 OR c.location_id IS NULL)"}
               AND ($5::text IS NULL OR strpos(lower(c.title), lower($5)) > 0)
               AND ($6::uuid[] IS NULL OR c.location_id IS NULL OR c.location_id = ANY($6::uuid[]))
             ORDER BY c.last_message_at DESC,c.id DESC LIMIT $4`,
            [input.workspaceId, input.actorId, input.locationId ?? null, limit, needle, locationIds],
          )
        ).rows,
      );
    },

    /**
     * One conversation, scoped to its workspace and creating member. Archived
     * rows are returned (with `status`): the orchestrator distinguishes
     * "archived" from "not found" itself. A foreign or malformed id is null.
     */
    getConversation(input: StudioConversationRef): Promise<StudioConversationRow | null> {
      if (!isUuid(input.conversationId)) return Promise.resolve(null);
      return operation(async () => {
        const row = (
          await db().query<StudioConversationRow>(
            `SELECT ${conversationColumns("c.")},
                    CASE WHEN c.created_by=$3 THEN 'owner' ELSE sm.role END AS access_role
             FROM studio_conversations c
             LEFT JOIN studio_conversation_members sm
               ON sm.conversation_id=c.id AND sm.workspace_id=$2 AND sm.user_id=$3
             WHERE c.id=$1 AND c.workspace_id=$2
               AND ${memberScope("$3")}
               AND (c.created_by=$3 OR sm.user_id IS NOT NULL)`,
            [input.conversationId, input.workspaceId, input.actorId],
          )
        ).rows[0];
        return row ?? null;
      });
    },

    /** Create an empty conversation (title "" until the first user message). */
    createConversation(input: StudioCreateConversationInput): Promise<StudioConversationRow> {
      const title = normalizeTitle(input.title);
      return operation(async () => {
        const row = (
          await db().query<StudioConversationRow>(
            `INSERT INTO studio_conversations(workspace_id,location_id,created_by,title)
             SELECT $1::uuid,$2::uuid,$3::uuid,$4::text
             WHERE $2::uuid IS NULL OR EXISTS(
               SELECT 1 FROM locations l WHERE l.id=$2::uuid AND l.workspace_id=$1::uuid)
             RETURNING ${conversationColumns()}`,
            [input.workspaceId, input.locationId ?? null, input.actorId, title],
          )
        ).rows[0];
        if (!row) throw new StudioLocationNotFoundError();
        return row;
      });
    },

    /**
     * Create a conversation and its opening turns in one transaction
     * (convergence slice): each local note becomes a user message with the same
     * ordering, so the persistent thread is a faithful continuation of the
     * browser-local one. Validation is duplicated at the route boundary; this
     * method also truncates defensively and never writes a partial import.
     */
    importConversation(input: StudioImportConversationInput): Promise<StudioImportConversationResult> {
      if (!normalizeImportNotes(input.notes).length) return Promise.reject(new Error("studio_import_empty"));
      return operation(() =>
        transaction((tx) => insertImportedThread(tx, {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          locationId: input.locationId ?? null,
          title: input.title,
          notes: input.notes,
          documents: input.documents,
          localThreadId: input.localThreadId,
        })),
      );
    },

    /**
     * Bulk convergence: create several persistent conversations from local
     * threads in one transaction. All-or-nothing, bounded by
     * STUDIO_IMPORT_MAX_THREADS / STUDIO_IMPORT_MAX_TOTAL_NOTES; an empty or
     * oversized batch writes nothing.
     *
     * Threads that carry a local thread id are inserted in deterministic id
     * order (then the others in request order) so two overlapping retries lock
     * the same rows in the same order and cannot deadlock; the response is
     * always in request order.
     */
    importConversations(input: StudioImportBulkInput): Promise<StudioImportBulkResult> {
      const threads = Array.isArray(input.threads) ? input.threads : [];
      if (!threads.length || threads.length > STUDIO_IMPORT_MAX_THREADS) {
        return Promise.reject(new Error("studio_import_invalid"));
      }
      const normalized = threads.map((thread, index) => {
        const localThreadId = normalizeLocalThreadId(thread.localThreadId);
        return {
          index,
          title: typeof thread.title === "string" ? thread.title : "",
          notes: normalizeImportNotes(Array.isArray(thread.notes) ? thread.notes : []),
          documents: Array.isArray(thread.documents) ? thread.documents.slice(0, STUDIO_IMPORT_MAX_DOCUMENTS) : [],
          localThreadId: localThreadId ?? undefined,
          importId: localThreadId
            ? importConversationId({
                workspaceId: input.workspaceId,
                actorId: input.actorId,
                locationId: input.locationId ?? null,
                localThreadId,
              })
            : null,
        };
      });
      if (normalized.some((thread) => thread.notes.length === 0)) {
        return Promise.reject(new Error("studio_import_invalid"));
      }
      if (normalized.reduce((total, thread) => total + thread.notes.length, 0) > STUDIO_IMPORT_MAX_TOTAL_NOTES) {
        return Promise.reject(new Error("studio_import_invalid"));
      }
      const ordered = [
        ...normalized.filter((thread) => thread.importId !== null).sort((left, right) => left.importId!.localeCompare(right.importId!)),
        ...normalized.filter((thread) => thread.importId === null),
      ];
      return operation(() =>
        transaction(async (tx) => {
          const slots: Array<StudioConversationRow | undefined> = new Array(normalized.length);
          let messageCount = 0;
          let createdCount = 0;
          for (const thread of ordered) {
            const imported = await insertImportedThread(tx, {
              workspaceId: input.workspaceId,
              actorId: input.actorId,
              locationId: input.locationId ?? null,
              title: thread.title,
              notes: thread.notes,
              documents: thread.documents,
              localThreadId: thread.localThreadId,
            });
            slots[thread.index] = imported.conversation;
            messageCount += imported.messageCount;
            if (!imported.deduplicated) createdCount += 1;
          }
          return { conversations: slots as StudioConversationRow[], messageCount, createdCount };
        }),
      );
    },

    /** Rename one owned conversation; null when it is missing, foreign or the expected title changed. */
    renameConversation(input: StudioRenameConversationInput): Promise<StudioConversationRow | null> {
      if (!isUuid(input.conversationId)) return Promise.resolve(null);
      const title = normalizeTitle(input.title);
      const expectedTitle = typeof input.expectedTitle === "string" ? normalizeTitle(input.expectedTitle) : null;
      return operation(async () => {
        const row = (
          await db().query<StudioConversationRow>(
            `UPDATE studio_conversations SET title=$4,updated_at=now()
             WHERE id=$1 AND workspace_id=$2 AND created_by=$3
               AND status='active' AND ${memberScope("$3", "studio_conversations")}
               AND ($5::text IS NULL OR title=$5)
             RETURNING ${conversationColumns()}`,
            [input.conversationId, input.workspaceId, input.actorId, title, expectedTitle],
          )
        ).rows[0];
        return row ?? null;
      });
    },

    /** Archive one owned conversation (idempotent); null when missing or foreign. */
    archiveConversation(input: StudioConversationRef): Promise<StudioConversationRow | null> {
      if (!isUuid(input.conversationId)) return Promise.resolve(null);
      return operation(async () => {
        const row = (
          await db().query<StudioConversationRow>(
            `UPDATE studio_conversations SET status='archived',updated_at=now()
             WHERE id=$1 AND workspace_id=$2 AND created_by=$3
               AND ${memberScope("$3", "studio_conversations")}
             RETURNING ${conversationColumns()}`,
            [input.conversationId, input.workspaceId, input.actorId],
          )
        ).rows[0];
        return row ?? null;
      });
    },

    /**
     * Members of a conversation the caller can already see (creator or member).
     * A foreign/unknown conversation returns null so the route answers 404.
     */
    listConversationMembers(input: StudioConversationRef): Promise<StudioConversationMemberRow[] | null> {
      if (!isUuid(input.conversationId)) return Promise.resolve(null);
      return operation(async () => {
        const visible = (
          await db().query<{ id: string }>(
            `SELECT c.id FROM studio_conversations c
             WHERE c.id=$1 AND c.workspace_id=$2
               AND ${memberScope("$3")}
               AND (c.created_by=$3 OR EXISTS(
                 SELECT 1 FROM studio_conversation_members me
                 WHERE me.conversation_id=c.id AND me.workspace_id=$2 AND me.user_id=$3))`,
            [input.conversationId, input.workspaceId, input.actorId],
          )
        ).rows[0];
        if (!visible) return null;
        return (
          await db().query<StudioConversationMemberRow>(
            `SELECT m.conversation_id,m.workspace_id,m.user_id,m.role,m.added_by,
                    ${ISO_UTC("m.created_at")} AS created_at,u.email AS user_email
             FROM studio_conversation_members m
             JOIN app_users u ON u.id=m.user_id
             WHERE m.conversation_id=$1 AND m.workspace_id=$2
             ORDER BY m.created_at,m.user_id`,
            [input.conversationId, input.workspaceId],
          )
        ).rows;
      });
    },

    /**
     * Accepted workspace members who are not the creator or an existing member:
     * the share picker's candidate list. Null when the caller cannot see the
     * conversation.
     */
    listShareCandidates(input: StudioConversationRef): Promise<Array<{ userId: string; email: string; workspaceRole: string }> | null> {
      if (!isUuid(input.conversationId)) return Promise.resolve(null);
      return operation(async () => {
        const visible = (
          await db().query<{ id: string }>(
            `SELECT c.id FROM studio_conversations c
             WHERE c.id=$1 AND c.workspace_id=$2
               AND ${memberScope("$3")}
               AND (c.created_by=$3 OR EXISTS(
                 SELECT 1 FROM studio_conversation_members me
                 WHERE me.conversation_id=c.id AND me.workspace_id=$2 AND me.user_id=$3))`,
            [input.conversationId, input.workspaceId, input.actorId],
          )
        ).rows[0];
        if (!visible) return null;
        return (
          await db().query<{ userId: string; email: string; workspaceRole: string }>(
            `SELECT wm.user_id AS "userId",u.email AS email,wm.role AS "workspaceRole"
             FROM workspace_members wm
             JOIN app_users u ON u.id=wm.user_id
             WHERE wm.workspace_id=$1 AND wm.accepted_at IS NOT NULL
               AND wm.user_id<>$2
               AND NOT EXISTS(
                 SELECT 1 FROM studio_conversation_members m
                 WHERE m.conversation_id=$3 AND m.user_id=wm.user_id)
             ORDER BY u.email`,
            [input.workspaceId, input.actorId, input.conversationId],
          )
        ).rows;
      });
    },

    /**
     * Share an owned conversation with an accepted workspace member. Only the
     * creator may share; a foreign conversation is "not found", never
     * "forbidden". Re-sharing updates the role (owner cannot be demoted here).
     */
    addConversationMember(input: StudioAddConversationMemberInput): Promise<StudioConversationMemberRow> {
      if (!isUuid(input.conversationId) || !isUuid(input.userId)) {
        return Promise.reject(new StudioConversationNotFoundError());
      }
      if (input.userId === input.actorId) return Promise.reject(new Error("studio_share_self"));
      return operation(() =>
        transaction(async (tx) => {
          const owned = (
            await tx.query<{ id: string }>(
              `SELECT id FROM studio_conversations
               WHERE id=$1 AND workspace_id=$2 AND created_by=$3 AND status='active'
                 AND ${memberScope("$3", "studio_conversations")} FOR UPDATE`,
              [input.conversationId, input.workspaceId, input.actorId],
            )
          ).rows[0];
          if (!owned) throw new StudioConversationNotFoundError();
          const member = (
            await tx.query<{ user_id: string }>(
              `SELECT wm.user_id FROM workspace_members wm
               WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.accepted_at IS NOT NULL`,
              [input.workspaceId, input.userId],
            )
          ).rows[0];
          if (!member) throw new StudioShareTargetNotMemberError();
          return (
            await tx.query<StudioConversationMemberRow>(
              `INSERT INTO studio_conversation_members(conversation_id,workspace_id,user_id,role,added_by)
               VALUES($1,$2,$3,$4,$5)
               ON CONFLICT (conversation_id,user_id)
               DO UPDATE SET role=EXCLUDED.role,added_by=EXCLUDED.added_by
               RETURNING conversation_id,workspace_id,user_id,role,added_by,${ISO_UTC("created_at")} AS created_at`,
              [input.conversationId, input.workspaceId, input.userId, input.role, input.actorId],
            )
          ).rows[0];
        }),
      );
    },

    /** Remove a shared member. Owner only; returns true when a row was removed. */
    removeConversationMember(input: StudioConversationRef & { userId: string }): Promise<boolean> {
      if (!isUuid(input.conversationId) || !isUuid(input.userId)) return Promise.resolve(false);
      return operation(async () => {
        // Keep the active-owner check and removal under the same row lock as
        // sharing. A concurrent archive that wins the lock prevents the delete.
        const removed = await db().query(
          `WITH owned AS (
             SELECT c.id FROM studio_conversations c
             WHERE c.id=$1 AND c.workspace_id=$2 AND c.created_by=$3 AND c.status='active'
               AND ${memberScope("$3")} FOR UPDATE
           )
           DELETE FROM studio_conversation_members m USING owned
           WHERE m.conversation_id=owned.id AND m.workspace_id=$2 AND m.user_id=$4`,
          [input.conversationId, input.workspaceId, input.actorId, input.userId],
        );
        return (removed.rowCount ?? 0) > 0;
      });
    },

    /**
     * Ordered transcript page for export (read-only). Callers advance with
     * `afterSeq` until a short page; no message is silently omitted at 1,000.
     */
    listConversationTranscript(input: StudioConversationRef & { afterSeq?: number; limit?: number }): Promise<StudioMessageRow[]> {
      if (!isUuid(input.conversationId)) return Promise.resolve([]);
      const afterSeq = typeof input.afterSeq === "number" && Number.isInteger(input.afterSeq) && input.afterSeq >= 0 ? input.afterSeq : null;
      const limit = typeof input.limit === "number" && Number.isInteger(input.limit)
        ? Math.max(1, Math.min(input.limit, STUDIO_TRANSCRIPT_PAGE_SIZE))
        : STUDIO_TRANSCRIPT_PAGE_SIZE;
      return operation(async () => {
        if (afterSeq === null) await settleStaleAssistantTurns(db(), input);
        return (
          await db().query<StudioMessageRow>(
            `SELECT ${messageColumns("m.")} FROM studio_messages m
             JOIN studio_conversations c ON c.id=m.conversation_id AND c.workspace_id=m.workspace_id
             WHERE m.workspace_id=$1 AND m.conversation_id=$2
               AND ${memberScope("$3")}
               AND (c.created_by=$3 OR EXISTS(
                 SELECT 1 FROM studio_conversation_members sm
                 WHERE sm.conversation_id=c.id AND sm.workspace_id=$1 AND sm.user_id=$3))
               AND m.message_state='complete'
               AND ($4::integer IS NULL OR m.seq > $4::integer)
             ORDER BY m.seq ASC LIMIT $5`,
            [input.workspaceId, input.conversationId, input.actorId, afterSeq, limit],
          )
        ).rows;
      });
    },

    /**
     * One conversation's turns, ascending seq (oldest first), `limit` newest
     * turns below `beforeSeq`. The join is the scope proof: a message is only
     * readable through a conversation this member created in this workspace.
     */
    listMessages(input: StudioListMessagesInput): Promise<StudioMessageRow[]> {
      if (!isUuid(input.conversationId)) return Promise.resolve([]);
      const limit = boundedLimit(input.limit, STUDIO_MESSAGE_PAGE, STUDIO_MAX_PAGE_SIZE + 1);
      const beforeSeq =
        typeof input.beforeSeq === "number" && Number.isInteger(input.beforeSeq) && input.beforeSeq > 0
          ? input.beforeSeq
          : null;
      return operation(async () => {
        await settleStaleAssistantTurns(db(), input);
        const rows = (
          await db().query<StudioMessageRow>(
            `SELECT ${messageColumns("m.")} FROM studio_messages m
             JOIN studio_conversations c ON c.id=m.conversation_id AND c.workspace_id=m.workspace_id
             WHERE m.workspace_id=$1 AND m.conversation_id=$2
               AND ${memberScope("$3")}
               AND (c.created_by=$3 OR EXISTS(
                 SELECT 1 FROM studio_conversation_members sm
                 WHERE sm.conversation_id=c.id AND sm.workspace_id=$1 AND sm.user_id=$3))
               AND m.message_state='complete'
               AND ($4::integer IS NULL OR m.seq < $4)
             ORDER BY m.seq DESC LIMIT $5`,
            [input.workspaceId, input.conversationId, input.actorId, beforeSeq, limit],
          )
        ).rows;
        return rows.reverse();
      });
    },

    /**
     * Append one turn atomically (design §5): lock the conversation, allocate
     * `seq = max(seq)+1`, insert the message, touch the conversation and derive
     * the title only while it is still empty. A missing/foreign conversation or
     * an archived one writes nothing and throws the typed error.
     */
    appendMessage(input: StudioAppendMessageInput): Promise<StudioAppendMessageResult> {
      if (!isUuid(input.conversationId)) return Promise.reject(new StudioConversationNotFoundError());
      const role: StudioMessageRole = input.role === "assistant" ? "assistant" : "user";
      const parts = Array.isArray(input.parts) ? input.parts : [];
      const usage = input.usage ?? null;
      // Only a user's first turn names the conversation; the orchestrator already
      // derives a bounded suggestion, and the fallback keeps the repo honest if
      // a caller forgets it.
      const title = role === "user" ? normalizeGeneratedTitle(input.titleSuggestion ?? input.content) : "";
      const content = typeof input.content === "string" ? input.content : "";
      const intent =
        typeof input.intent === "string" && isAssistantIntentId(input.intent) ? input.intent : null;
      return operation(() =>
        transaction(async (tx) => {
          const conversation = await lockWritableConversation(tx, input);

          const seq = (
            await tx.query<{ seq: number }>(
              "SELECT COALESCE(max(seq),0)+1 AS seq FROM studio_messages WHERE conversation_id=$1 AND workspace_id=$2",
              [input.conversationId, input.workspaceId],
            )
          ).rows[0].seq;
          const message = (
            await tx.query<StudioMessageRow>(
              `INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,author_id,content,parts,intent,model,prompt_version,input_tokens,output_tokens,cost_usd)
               VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13)
               RETURNING ${messageColumns()}`,
              [
                input.conversationId,
                input.workspaceId,
                seq,
                role,
                role === "user" ? input.actorId : null,
                content,
                JSON.stringify(parts),
                intent,
                input.model ?? null,
                input.promptVersion ?? null,
                nonNegativeInteger(usage?.inputTokens),
                nonNegativeInteger(usage?.outputTokens),
                nonNegativeNumber(usage?.costUsd),
              ],
            )
          ).rows[0];
          // The locked row identifies the creator even when an editor authored this turn.
          const updated = (
            await tx.query<StudioConversationRow>(
              `UPDATE studio_conversations
               SET last_message_at=now(),updated_at=now(),
                   title=CASE WHEN title='' AND $4::text<>'' THEN $4::text ELSE title END
               WHERE id=$1 AND workspace_id=$2 AND created_by=$3
               RETURNING ${conversationColumns()}`,
              [input.conversationId, input.workspaceId, conversation.created_by, title],
            )
          ).rows[0];
          return { message, conversation: { ...updated, access_role: conversation.access_role } };
        }),
      );
    },

    reserveAssistantTurn(input: { workspaceId: string; actorId: string; conversationId: string }): Promise<StudioAppendMessageResult> {
      if (!isUuid(input.conversationId)) return Promise.reject(new StudioConversationNotFoundError());
      return operation(() =>
        transaction(async (tx) => {
          const conversation = await lockWritableConversation(tx, input);
          await settleStaleAssistantTurns(tx, input);
          const pending = (
            await tx.query<{ id: string }>(
              "SELECT id FROM studio_messages WHERE conversation_id=$1 AND workspace_id=$2 AND role='assistant' AND message_state='pending' LIMIT 1",
              [input.conversationId, input.workspaceId],
            )
          ).rows[0];
          if (pending) throw new Error("studio_turn_pending");
          const seq = (
            await tx.query<{ seq: number }>(
              "SELECT COALESCE(max(seq),0)+1 AS seq FROM studio_messages WHERE conversation_id=$1 AND workspace_id=$2",
              [input.conversationId, input.workspaceId],
            )
          ).rows[0].seq;
          const message = (
            await tx.query<StudioMessageRow>(
              `INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,author_id,content,parts,message_state)
               VALUES($1,$2,$3,'assistant',NULL,'','[]'::jsonb,'pending')
               RETURNING ${messageColumns()}`,
              [input.conversationId, input.workspaceId, seq],
            )
          ).rows[0];
          return { message, conversation };
        }),
      );
    },

    finalizeAssistantTurn(input: StudioAppendMessageInput & { messageId: string }): Promise<StudioAppendMessageResult> {
      if (!isUuid(input.conversationId) || !isUuid(input.messageId)) return Promise.reject(new StudioConversationNotFoundError());
      const parts = Array.isArray(input.parts) ? input.parts : [];
      const usage = input.usage ?? null;
      const content = typeof input.content === "string" ? input.content : "";
      const intent = typeof input.intent === "string" && isAssistantIntentId(input.intent) ? input.intent : null;
      return operation(() =>
        transaction(async (tx) => {
          const conversation = await lockWritableConversation(tx, input);
          const updatedMessage = (
            await tx.query<StudioMessageRow>(
              `UPDATE studio_messages
               SET message_state='complete', content=$4, parts=$5::jsonb, intent=$6, model=$7, prompt_version=$8,
                   input_tokens=$9, output_tokens=$10, cost_usd=$11
               WHERE id=$1 AND conversation_id=$2 AND workspace_id=$3 AND role='assistant' AND message_state='pending'
               RETURNING ${messageColumns()}`,
              [
                input.messageId,
                input.conversationId,
                input.workspaceId,
                content,
                JSON.stringify(parts),
                intent,
                input.model ?? null,
                input.promptVersion ?? null,
                nonNegativeInteger(usage?.inputTokens),
                nonNegativeInteger(usage?.outputTokens),
                nonNegativeNumber(usage?.costUsd),
              ],
            )
          ).rows[0];
          const message = updatedMessage ?? (
            await tx.query<StudioMessageRow>(
              `SELECT ${messageColumns()} FROM studio_messages
               WHERE id=$1 AND conversation_id=$2 AND workspace_id=$3 AND role='assistant' AND message_state='complete'`,
              [input.messageId, input.conversationId, input.workspaceId],
            )
          ).rows[0];
          if (!message || message.content !== content) throw new Error("studio_turn_finalize_conflict");
          const updated = (
            await tx.query<StudioConversationRow>(
              `UPDATE studio_conversations SET last_message_at=now(),updated_at=now()
               WHERE id=$1 AND workspace_id=$2
               RETURNING ${conversationColumns()}`,
              [input.conversationId, input.workspaceId],
            )
          ).rows[0];
          return { message, conversation: { ...updated, access_role: conversation.access_role } };
        }),
      );
    },
  };
}

export type StudioRepository = ReturnType<typeof studioRepository>;
