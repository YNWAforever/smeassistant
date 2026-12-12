import { insertAuditEvent, recordClaimAuditEvent } from "@/lib/repositories/claims";
import { requestFingerprint } from "@/lib/security/request-fingerprint";

/**
 * Audit events (CLAUDE.md §3.11). One writer for every route and job so the
 * payload always carries `{ locale, ip_hash? }` and an unknown event name is
 * a type error rather than a typo in the Activity page. The RPCs in
 * neon/migrations/0004_atomic_operations.sql write their own rows (version.*,
 * delivery.*); routes only record what happens outside them.
 */
export const AUDIT_EVENTS = [
  "scan.queued", "scan.completed", "scan.failed", "snapshot.created", "action.derived", "action.updated", "action.dismissed",
  "action.applied", "action.application_retracted", "action.verified",
  "action.owner_review_check_recorded", "action.copy_follow_up_recorded",
  "run.started", "run.succeeded", "run.failed", "run.timed_out", "version.created", "version.approved", "version.changes_requested", "version.rejected",
  "delivery.exported", "delivery.copied", "workspace.claimed", "member.invited", "member.invitation_resent", "member.role_changed", "integration.updated",
  "brand.updated", "asset.uploaded", "asset.rights_confirmed", "assistant.run", "consent.public_evidence",
  "conversation.imported", "conversation.shared", "conversation.member_removed", "conversation.exported",
  "fix_pack.reviewed",
  "access_request.submitted", "access_request.reviewed", "access_request.information_requested",
  "access_request.approved", "access_request.rejected", "workspace.assigned",
  "mail.attempted",
  "scan.auto_closed", "ops.scan.released",
  "offer.created", "offer.updated",
  "pack.started",
  "insights.pulled",
  "report.recovery_requested", "report.recovery_redeemed",
  "ai_connection.created", "ai_connection.revoked", "ai_tool.read",
] as const;

export type AuditEvent = (typeof AUDIT_EVENTS)[number];

/**
 * The reaper in lib/repositories/action-run-reaper.ts writes its audit row from
 * raw SQL rather than through `recordNeonEvent`, so the event name would
 * otherwise be an unchecked string literal inside a template. Exporting it as a
 * constant and interpolating it into that statement is what actually ties the
 * SQL to the `AUDIT_EVENTS` tuple: remove the tuple member and this line stops
 * compiling.
 */
export const RUN_TIMED_OUT_EVENT = "run.timed_out" satisfies AuditEvent;
/** Written from raw SQL in lib/repositories/dead-letter.ts; the constants tie that SQL to the tuple. */
export const SCAN_AUTO_CLOSED_EVENT = "scan.auto_closed" satisfies AuditEvent;
export const SCAN_RELEASED_EVENT = "ops.scan.released" satisfies AuditEvent;
/** Written from raw SQL inside startPack's transaction (lib/repositories/packs.ts). */
export const PACK_STARTED_EVENT = "pack.started" satisfies AuditEvent;
/** Written from raw SQL in lib/repositories/mcp.ts (hourly grouped AI reads). */
export const AI_TOOL_READ_EVENT = "ai_tool.read" satisfies AuditEvent;
export type AuditActorType = "user" | "agent" | "system" | "scanner";

export interface AuditEventInput {
  /**
   * Null before assignment: a workspace_access_request exists before any
   * workspace does. The SQL column has always been nullable; only this type
   * required one. Widening is source-compatible -- every existing caller
   * passes a string.
   */
  workspaceId: string | null;
  locationId?: string | null;
  actorType: AuditActorType;
  actorId?: string | null;
  event: AuditEvent;
  entityType?: string | null;
  entityId?: string | null;
  locale?: string | null;
  ipHash?: string | null;
  payload?: Record<string, unknown>;
}

/** HMAC of the caller's IP (never the raw address); null when the limiter secret is not configured. */
export function ipHashFor(req: Request): string | null {
  try {
    return requestFingerprint(req);
  } catch {
    return null;
  }
}

function auditRow(input: AuditEventInput) {
  const payload: Record<string, unknown> = { locale: input.locale ?? null, ...(input.ipHash ? { ip_hash: input.ipHash } : {}), ...(input.payload ?? {}) };
  return {
    workspace_id: input.workspaceId,
    location_id: input.locationId ?? null,
    actor_type: input.actorType,
    actor_id: input.actorId ?? null,
    event: input.event,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    payload,
  };
}

/** Best-effort: a failed audit insert is logged, never thrown, so it cannot undo the mutation it describes. */
export async function recordNeonEvent(input: AuditEventInput, executor?: Parameters<typeof recordClaimAuditEvent>[1]): Promise<void> {
  try {
    const row = auditRow(input);
    if (executor) await recordClaimAuditEvent(row, executor);
    else await recordClaimAuditEvent(row);
  } catch {
    console.error("[workspace/audit] event not recorded", { category: "audit_insert_failed", event: input.event });
  }
}

/**
 * Strict: throws when the row is not written. For an event that must exist before the step it describes
 * goes ahead (an AI app connection is recorded before its authorisation code is issued).
 */
export async function recordNeonEventOrThrow(input: AuditEventInput): Promise<void> {
  await insertAuditEvent(auditRow(input));
}
