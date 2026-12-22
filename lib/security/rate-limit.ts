import { workflowRepository } from "@/lib/repositories/workflow";
import {
  hmacFingerprint,
  RateLimitConfigurationError,
  requestFingerprint,
} from "./request-fingerprint";

export type RateLimitScope =
  | "scan_start"
  | "business_search"
  | "ig_search"
  | "scan_process"
  | "scan_status"
  | "report_unlock"
  | "composite_identifier_outer"
  | "report_recovery"
  | "report_recovery_ip"
  | "report_redeem"
  | "staff_magic_link"
  | "owner_magic_link"
  | "workspace_invite_magic_link"
  | "staff_otp_verify"
  | "owner_otp_verify"
  | "staff_lead_contact"
  | "staff_erasure"
  | "staff_consent_withdrawal"
  | "staff_fix_pack_generate"
  | "workspace_claim"
  | "access_request"
  | "action_run"
  | "action_mutation"
  | "asset_upload"
  | "assistant_run"
  | "assistant_suggestions"
  | "studio_message"
  | "studio_import"
  | "studio_import_bulk"
  | "studio_share"
  | "studio_export"
  | "studio_cancel"
  | "preview_draft"
  | "rescan"
  | "brand_update"
  | "mail_unsubscribe"
  | "gbp_publish"
  | "gbp_publish_global"
  | "gbp_targets"
  | "gbp_reconcile"
  | "instagram_publish"
  | "instagram_publish_global"
  | "instagram_reconcile"
  | "instagram_insights_pull"
  | "invitation_resend"
  | "mcp_register"
  | "mcp_token"
  | "mcp_revoke"
  | "mcp_read";

export const RATE_LIMITS: Record<RateLimitScope, { limit: number; windowSeconds: number }> = {
  scan_start: { limit: 10, windowSeconds: 60 * 60 },
  business_search: { limit: 60, windowSeconds: 60 * 60 },
  // Deliberately tighter than business_search. The merchant picker searches on
  // a debounce as the user types; the Instagram picker fires once per confirmed
  // GBP candidate plus explicit retries, so a legitimate session needs a
  // handful, not sixty. Both are per session x source-IP HMAC.
  ig_search: { limit: 20, windowSeconds: 60 * 60 },
  scan_process: { limit: 20, windowSeconds: 60 * 60 },
  scan_status: { limit: 120, windowSeconds: 60 * 60 },
  report_unlock: { limit: 5, windowSeconds: 60 * 60 },
  composite_identifier_outer: { limit: 1000, windowSeconds: 60 * 60 },
  staff_magic_link: { limit: 5, windowSeconds: 60 * 60 },
  // Same budget as the staff link: this endpoint sends mail to an address the
  // caller supplies, so it is a spam vector before it is anything else.
  owner_magic_link: { limit: 5, windowSeconds: 60 * 60 },
  // Same shape as owner_magic_link: the caller supplies an arbitrary address,
  // and the route only refuses to mail it if no pending workspace_members row
  // exists -- so this is still a spam-vector budget, not an authorization
  // check.
  workspace_invite_magic_link: { limit: 5, windowSeconds: 60 * 60 },
  // The manual-code fallback for staff sign-in (some corporate mail security
  // scanners prefetch and consume the magic link before the staff member
  // clicks it, so they fall back to typing the emailed 6-digit code
  // instead). This bounds guesses against a live code, not requests for one:
  // 10 attempts against 1,000,000 possibilities is a negligible brute-force
  // budget even before the identity provider's per-token attempt limit applies.
  staff_otp_verify: { limit: 10, windowSeconds: 60 * 60 },
  owner_otp_verify: { limit: 10, windowSeconds: 60 * 60 },
  // One recovery mail per email x report per ten minutes, whatever network the
  // requests come from: consumed through enforceRecipientRateLimit, whose
  // inner key carries no request fingerprint, so this bounds mail to any one
  // inbox per report. The per-IP bucket below bounds how many (email, report)
  // pairs one origin can probe.
  report_recovery: { limit: 1, windowSeconds: 10 * 60 },
  report_recovery_ip: { limit: 20, windowSeconds: 60 * 60 },
  // Guesses against 32-byte recovery tokens are hopeless; this only bounds load.
  report_redeem: { limit: 30, windowSeconds: 60 * 60 },
  // Staff are allowlisted and email-verified, so this is not about distrusting
  // them. enforceRateLimit keys the bucket on `identifiers` (staff.email here)
  // plus requestFingerprint(req) — an HMAC of the caller's source IP — so the
  // real budget is per staff email x source IP, not per session; there is no
  // session identifier in the key. It bounds the *rate* of one-lead-at-a-time
  // contact disclosures from a given staff account and network origin, not the
  // total that account can ever pull: a caller who rotates source IPs, or who
  // simply waits out the hourly window, gets a fresh budget each time.
  staff_lead_contact: { limit: 60, windowSeconds: 60 * 60 },
  // Erasure is irreversible and staff-triggered one report at a time, so this is
  // a blast-radius bound rather than an abuse bound: it caps how much a single
  // mistaken script or a compromised staff session can destroy in an hour. Keyed
  // like staff_lead_contact on staff email x source IP, with the same caveat --
  // a caller who waits out the window gets a fresh budget. Deliberately lower
  // than the disclosure limit: reading 60 contacts is recoverable, erasing 60
  // reports is not.
  staff_erasure: { limit: 20, windowSeconds: 60 * 60 },
  // Its own bucket, deliberately not shared with staff_lead_contact. Withdrawal
  // is the protective action: a merchant asking to stop being contacted must not
  // be refused because staff spent the hour's disclosure quota reading other
  // people's numbers. Generous for the same reason -- the failure mode of a tight
  // limit here is continuing to contact someone who asked you to stop.
  staff_consent_withdrawal: { limit: 120, windowSeconds: 60 * 60 },
  // Staff-authenticated, so this is a runaway-cost guard against repeat
  // clicks (each call spends real LLM tokens), not an abuse boundary.
  staff_fix_pack_generate: { limit: 20, windowSeconds: 60 * 60 },
  // POST /api/workspaces/claim (this app). Session-authenticated and
  // idempotent, so this is a runaway-write guard per user (keyed on the
  // session user id plus the source-IP HMAC), not an abuse boundary:
  // completing a claim writes locations/brand_profiles/workspace_usage and
  // a burst of retries from a stuck onboarding step should not hammer them.
  workspace_claim: { limit: 10, windowSeconds: 60 * 60 },
  // Filing an ownership request is rare and operator-visible; the limit is what
  // bounds re-submissions, since each one appends an event to the ledger.
  access_request: { limit: 5, windowSeconds: 60 * 60 },
  // Phase 4 workspace mutations (CLAUDE.md §3.2.3), keyed per session user
  // plus the source-IP HMAC. action_run spends real LLM tokens on every call,
  // so it is a runaway-cost guard like staff_fix_pack_generate; the other two
  // are runaway-write guards for a stuck editor or upload form, not abuse
  // boundaries (authorizeWorkspaceRequest is the boundary).
  action_run: { limit: 30, windowSeconds: 60 * 60 },
  action_mutation: { limit: 120, windowSeconds: 60 * 60 },
  asset_upload: { limit: 30, windowSeconds: 60 * 60 },
  // POST /api/assistant/run in live mode (CLAUDE.md §3.8), keyed per session
  // user plus the source-IP HMAC. Template intents are cheap reads but the
  // draft intents spend LLM tokens, so this is a runaway-cost guard sized for a
  // chatty sheet session (one question a minute), not an abuse boundary.
  assistant_run: { limit: 60, windowSeconds: 60 * 60 },
  // GET /api/assistant/suggestions (P4.3): a cheap read-only fetch per sheet open or surface change, per user.
  assistant_suggestions: { limit: 120, windowSeconds: 60 * 60 },
  // POST /api/studio/conversations/[id]/messages (Conversation Studio, design
  // §9): 60 turns an hour per member, keyed on the session user plus the
  // source-IP HMAC. A turn costs at least one model call, so this is a
  // runaway-cost guard sized for a conversational pace, not an abuse boundary
  // (membership, location scope and the per-conversation turn lock are the
  // boundaries).
  studio_message: { limit: 60, windowSeconds: 60 * 60 },
  // POST /api/studio/conversations/import (convergence bridge): promoting one
  // browser-local thread costs no model call and creates at most 40 messages;
  // 20/hour per user is a runaway guard, not an abuse boundary.
  studio_import: { limit: 20, windowSeconds: 60 * 60 },
  // POST /api/studio/conversations/import-bulk: one call promotes many local
  // threads (up to 25 threads / 400 notes), so it is limited much tighter.
  studio_import_bulk: { limit: 5, windowSeconds: 60 * 60 },
  // Conversation sharing (v1.1 P1.3): owner-only member add/remove.
  studio_share: { limit: 60, windowSeconds: 60 * 60 },
  // Transcript export (P3): read-only, owner or shared member.
  studio_export: { limit: 20, windowSeconds: 60 * 60 },
  // POST /api/studio/conversations/[id]/messages/cancel (Stop): costs no model
  // call, one NOTIFY and a short lock poll. Twice the turn limit, so every turn
  // can be stopped and retried; a runaway guard, not an abuse boundary.
  studio_cancel: { limit: 120, windowSeconds: 60 * 60 },
  // POST /api/start/[slug]/preview (P4.5): unsaved review-reply preview drafts, 5 a day per source IP, fail-closed.
  preview_draft: { limit: 5, windowSeconds: 60 * 60 * 24 },
  // POST /api/workspaces/[id]/rescan (CLAUDE.md §3.2.3, Phase 6): keyed on the
  // *workspace* id (the route passes it as the identifier) plus the source-IP
  // HMAC, so the 3/day budget is shared by every member of the workspace. A
  // rescan spends real provider calls and the monthly schedule already covers
  // the routine cadence; three on-demand runs a day is a "did my fix land
  // yet" allowance, not a monitoring channel.
  rescan: { limit: 3, windowSeconds: 24 * 60 * 60 },
  // PUT /api/workspaces/[id]/brand: owner-only upsert of a single row, keyed
  // per session user. A runaway-write guard for a stuck settings form, not an
  // abuse boundary.
  brand_update: { limit: 30, windowSeconds: 60 * 60 },
  // POST /api/mail/unsubscribe (docs/superpowers/specs/2026-09-27-mail-
  // outbox-design.md §5): unauthenticated, keyed only on the source-IP HMAC
  // (no session, no workspace to key on -- that is the whole point of a
  // one-click link). failClosed: false (global-constraints.md departure 3):
  // the HMAC token already prevents guessing who it belongs to, so a limiter
  // outage must not be the reason someone can't leave a mailing.
  mail_unsubscribe: { limit: 30, windowSeconds: 60 * 60 },
  // GBP review-reply publishing (P4.6, spec §2.6), consumed through
  // lib/publishing/limits.ts with no request fingerprint and fail-closed.
  // gbp_publish: publish and delete, 20 a day per workspace id.
  gbp_publish: { limit: 20, windowSeconds: 24 * 60 * 60 },
  // gbp_publish_global: every publish, 200 a day across all workspaces (key "all").
  gbp_publish_global: { limit: 200, windowSeconds: 24 * 60 * 60 },
  // gbp_targets: listing unreplied reviews from Google, 60 an hour per workspace id.
  gbp_targets: { limit: 60, windowSeconds: 60 * 60 },
  // gbp_reconcile: re-reading one unknown-outcome delivery from Google, 30 a day per delivery id.
  gbp_reconcile: { limit: 30, windowSeconds: 24 * 60 * 60 },
  // Instagram feed publishing (P20.2b), consumed through
  // lib/publishing/instagram-limits.ts with no request fingerprint and
  // fail-closed. Deliberately below Meta's own 25 posts/24 h per account so our
  // guard refuses first, and below gbp_publish because a feed post is public
  // and hard to retract.
  // instagram_publish: publish, 10 a day per workspace id.
  instagram_publish: { limit: 10, windowSeconds: 24 * 60 * 60 },
  // instagram_publish_global: every publish, 100 a day across all workspaces (key "all").
  instagram_publish_global: { limit: 100, windowSeconds: 24 * 60 * 60 },
  // instagram_reconcile: re-reading one unknown-outcome delivery from Instagram, 30 a day per delivery id.
  instagram_reconcile: { limit: 30, windowSeconds: 24 * 60 * 60 },
  // instagram_insights_pull: one on-demand insights pull, 6 a day per workspace (each
  // pull makes at most 1 account read + 1 media list + 5 media reads).
  instagram_insights_pull: { limit: 6, windowSeconds: 24 * 60 * 60 },
  // POST /api/workspaces/[id]/members/[memberId]/resend: 3 a day per invited
  // member id from any network (enforceRecipientRateLimit: no fingerprint in
  // the inner key), fail-closed.
  invitation_resend: { limit: 3, windowSeconds: 24 * 60 * 60 },
  // POST /api/mcp/oauth/register (Kinnso MCP server, spec §4): unauthenticated
  // dynamic client registration, keyed on the source-IP HMAC, fail-closed.
  mcp_register: { limit: 20, windowSeconds: 60 * 60 },
  // POST /api/mcp/oauth/token: unauthenticated code exchange and refresh, keyed on
  // client_id plus the source-IP HMAC, fail-closed.
  mcp_token: { limit: 60, windowSeconds: 60 * 60 },
  // POST /api/mcp/oauth/revoke (RFC 7009): unauthenticated, keyed on the source-IP HMAC, fail-closed.
  mcp_revoke: { limit: 60, windowSeconds: 60 * 60 },
  // MCP tool reads (spec §8): per connection, one unit per tools/call message at the MCP endpoint.
  mcp_read: { limit: 60, windowSeconds: 60 * 60 },
};

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  unavailable?: boolean;
}

export class RateLimitUnavailableError extends Error {
  constructor(message = "Rate limiter is unavailable") {
    super(message);
    this.name = "RateLimitUnavailableError";
  }
}

export type RateLimitClient = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{
    data: unknown;
    error: { message?: string } | null;
  }>;
};

/**
 * The production limiter client: an adapter over the repository's atomic
 * consume_rate_limit call. The repository is only resolved when a token is
 * actually consumed.
 */
export function defaultRateLimitClient(): RateLimitClient {
  return {
    rpc: async (_fn, args) => ({
      data: await workflowRepository().consumeRateLimit(
        String(args.p_bucket_key),
        Number(args.p_limit),
        Number(args.p_window_seconds),
      ),
      error: null,
    }),
  };
}

/** Bucket keys are made entirely from scope names and HMAC digests. */
export function rateLimitBucketKey(scope: RateLimitScope, ...identifiers: string[]): string {
  return [scope, ...identifiers.map((identifier) => hmacFingerprint(identifier))].join(":");
}

/** Consume one token through the atomic Postgres RPC. */
export async function consumeRateLimit({
  client,
  bucketKey,
  limit,
  windowSeconds,
}: {
  client: RateLimitClient;
  bucketKey: string;
  limit: number;
  windowSeconds: number;
}): Promise<RateLimitDecision> {
  if (!bucketKey || !Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowSeconds) || windowSeconds < 1) {
    throw new RateLimitUnavailableError("Invalid rate-limit policy");
  }

  const { data, error } = await client.rpc("consume_rate_limit", {
    p_bucket_key: bucketKey,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new RateLimitUnavailableError("consume_rate_limit failed");
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") throw new RateLimitUnavailableError("Invalid limiter response");
  const result = row as { allowed?: unknown; retry_after_seconds?: unknown };
  if (typeof result.allowed !== "boolean") throw new RateLimitUnavailableError("Invalid limiter decision");
  const retryAfterSeconds = Number.isFinite(Number(result.retry_after_seconds))
    ? Math.max(1, Math.ceil(Number(result.retry_after_seconds)))
    : windowSeconds;
  return { allowed: result.allowed, retryAfterSeconds };
}

/**
 * Apply a policy to one request. For public scan flows the caller can choose
 * fail-open when the limiter is down; unlock and staff auth must pass
 * `failClosed: true` so a missing limiter never exposes a mutation boundary.
 */
export async function enforceRateLimit({
  req,
  scope,
  identifiers = [],
  client,
  failClosed,
}: {
  req: Request;
  scope: RateLimitScope;
  identifiers?: string[];
  client?: RateLimitClient;
  failClosed: boolean;
}): Promise<RateLimitDecision> {
  const policy = RATE_LIMITS[scope];
  try {
    const key = rateLimitBucketKey(scope, ...identifiers, requestFingerprint(req));
    const dbClient: RateLimitClient = client ?? defaultRateLimitClient();
    return await consumeRateLimit({ client: dbClient, bucketKey: key, ...policy });
  } catch (error) {
    if (!(error instanceof RateLimitConfigurationError)) {
      console.error("Rate limiter unavailable", { category: "database_unavailable" });
    }
    return {
      allowed: !failClosed,
      retryAfterSeconds: policy.windowSeconds,
      unavailable: true,
    };
  }
}

type CompositeIdentifierScope =
  | "scan_process"
  | "scan_status"
  | "report_unlock"
  | "staff_magic_link"
  | "owner_magic_link"
  | "workspace_invite_magic_link"
  | "staff_otp_verify"
  | "owner_otp_verify";

/**
 * Bound attacker-controlled identifier cardinality with one per-scope bucket
 * before consuming the route's exact identifier-plus-fingerprint bucket.
 */
export async function enforceCompositeIdentifierRateLimit({
  req,
  scope,
  identifier,
  client,
  failClosed,
}: {
  req: Request;
  scope: CompositeIdentifierScope;
  identifier: string;
  client?: RateLimitClient;
  failClosed: boolean;
}): Promise<RateLimitDecision> {
  const outer = await enforceRateLimit({
    req,
    scope: "composite_identifier_outer",
    // Keyed per inner scope, not once per caller. Sharing one bucket across
    // every composite scope let benign traffic starve the mutation routes: the
    // scanning page polls scan_status on a 1s->8s backoff, so a single scan
    // spends ~25-30 of the 1000/hour budget that also gates report_unlock,
    // owner_magic_link and staff_magic_link. Behind one egress IP -- carrier
    // CGNAT or an office NAT, the normal case for the HK/TW SMEs this serves --
    // roughly 35-40 scans an hour locked every unrelated visitor out of
    // unlocking their own report. The cardinality bound this exists for is
    // unaffected: `identifier` still never reaches this key.
    identifiers: [scope],
    client,
    failClosed,
  });
  if (!outer.allowed || outer.unavailable) return outer;
  return enforceRateLimit({ req, scope, identifiers: [identifier], client, failClosed });
}

type RecipientScope = "report_recovery" | "invitation_resend";

/**
 * A per-recipient budget (one inbox, one invited member) that holds whatever
 * network the requests come from. The outer per-scope bucket is still keyed on
 * the request fingerprint and bounds how many identifiers one origin can mint;
 * the inner bucket is `rateLimitBucketKey(scope, identifier)` with no
 * fingerprint, like lib/publishing/limits.ts. Always fail-closed: these
 * routes send mail.
 */
export async function enforceRecipientRateLimit({
  req,
  scope,
  identifier,
  client,
}: {
  req: Request;
  scope: RecipientScope;
  identifier: string;
  client?: RateLimitClient;
}): Promise<RateLimitDecision> {
  const outer = await enforceRateLimit({
    req,
    scope: "composite_identifier_outer",
    identifiers: [scope],
    client,
    failClosed: true,
  });
  if (!outer.allowed || outer.unavailable) return outer;
  const policy = RATE_LIMITS[scope];
  try {
    return await consumeRateLimit({
      client: client ?? defaultRateLimitClient(),
      bucketKey: rateLimitBucketKey(scope, identifier),
      ...policy,
    });
  } catch (error) {
    if (!(error instanceof RateLimitConfigurationError)) {
      console.error("Rate limiter unavailable", { category: "database_unavailable" });
    }
    return { allowed: false, retryAfterSeconds: policy.windowSeconds, unavailable: true };
  }
}

export function rateLimitedResponse(retryAfterSeconds: number): Response {
  return new Response(JSON.stringify({ error: "rate_limited" }), {
    status: 429,
    headers: {
      "content-type": "application/json",
      "retry-after": String(Math.max(1, Math.ceil(retryAfterSeconds))),
    },
  });
}

export function rateLimitUnavailableResponse(): Response {
  return new Response(JSON.stringify({ error: "rate_limit_unavailable" }), {
    status: 503,
    headers: { "content-type": "application/json", "retry-after": "60" },
  });
}
