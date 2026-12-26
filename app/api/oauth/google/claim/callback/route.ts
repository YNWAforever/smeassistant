import { NextResponse } from "next/server";
import { parseReportSlug } from "@/lib/report-access/slug";
import { getUser } from "@/lib/auth";
import { claimsRepository, insertAuditEvent } from "@/lib/repositories/claims";
import { withTransaction } from "@/lib/db/transaction";
import { claimDestination } from "@/lib/workspace/claim-destination";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/locale";
import { claimViaOAuthEnabled } from "@/lib/oauth/claim-flow-flag";
import { GBP_SCOPE_REQUIRED, exchangeCode, verifyClaimState } from "@/lib/oauth/google-connection";
import { listManagedPlaceIds } from "@/lib/oauth/google-business-profile";
import { encryptToken } from "@/lib/security/token-crypto";
import {
  attachJobToWorkspace,
  createWorkspaceWithOwner,
} from "@/lib/workspace/callback-queries";

class ClaimRefusal extends Error {}

/**
 * Verifies Google's own attestation of GBP ownership, then -- and only then --
 * creates the workspace, the owning membership, the oauth_connections row, and
 * attaches the job. Every step before the place_id match is read-only; nothing
 * is written on any failure path.
 *
 * Gated on claimViaOAuthEnabled() as the very first check, before even the
 * signed state is parsed -- see claim/start/route.ts's comment for why: this
 * route's URL is not secret, so the flag has to gate the route itself, not
 * merely the UI link that points at it. The whole feature still ships dark
 * today regardless, because GOOGLE_OAUTH_CLAIM_REDIRECT_URI is unset in
 * production -- but that must be an intentional second gate, not the only one.
 *
 * This is the only path (besides Fimmick staff assignment) that attaches a
 * job to a workspace -- CLAUDE.md guardrail 15. `POST /api/workspaces/claim`
 * then completes the workspace (locations, brand profile, usage) and never
 * attaches anything itself.
 */

function back(
  origin: string,
  locale: Locale,
  slug: string | null,
  params: Record<string, string>,
  outcome: "failure" | "success" = "failure",
): NextResponse {
  // The merchant going through this flow has no workspace *until a claim
  // succeeds*, so an owner page would only ever show an empty state on a
  // failure -- invisible to exactly the user this feature serves. Redirect
  // back to the report instead whenever a slug is available. Callers pass
  // slug: null with no better destination -- the flag-off short-circuit
  // (nothing parsed yet) and `invalid_state` (the state itself didn't parse)
  // -- and land on the workspace picker.
  //
  // smeassistant: every route is locale-prefixed, and success continues the
  // onboarding flow (`/{locale}/owner/onboarding?claim=<slug>`) instead of
  // upstream's unprefixed /owner dashboard.
  const validSlug = parseReportSlug(slug);
  let target: string;
  const recover = validSlug && ["already_claimed", "verification_required", "storage_failed", "exchange_failed", "place_not_managed", "verification_failed", "missing_scope", "no_refresh_token"].includes(params.claim);
  if ((outcome === "success" || recover) && validSlug) target = `/${locale}/owner/onboarding`;
  else if (validSlug) target = `/${locale}/r/${validSlug}`;
  else target = `/${locale}/owner/select-workspace`;
  const url = new URL(target, origin);
  if ((outcome === "success" || recover) && validSlug) url.searchParams.set("claim", validSlug);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(recover ? "verification" : key, value);
  return NextResponse.redirect(url);
}

export async function GET(req: Request) {
  const requestUrl = new URL(req.url);
  const origin = requestUrl.origin;
  const code = requestUrl.searchParams.get("code");
  const state = requestUrl.searchParams.get("state");

  if (!claimViaOAuthEnabled()) return back(origin, DEFAULT_LOCALE, null, { claim: "unavailable" });

  // Parsed before the error/code checks below so a declined or otherwise
  // incomplete return trip still recovers `slug` (and the locale) from the
  // echoed `state` -- Google returns the original `state` parameter on an
  // error redirect too, not only on success.
  const payload = state ? verifyClaimState(state) : null;
  const slug = payload?.slug ?? null;
  const locale: Locale = isLocale(payload?.locale) ? payload.locale : DEFAULT_LOCALE;

  if (requestUrl.searchParams.get("error")) return back(origin, locale, slug, { claim: "declined" });
  if (!code || !state) return back(origin, locale, slug, { claim: "invalid" });
  if (!payload) return back(origin, locale, null, { claim: "invalid_state" });

  try {
    const user = await getUser();
    if (!user?.id || !user.verified) return back(origin, locale, payload.slug, { claim: "unauthenticated" });

    // The state proves Google attested to the place; it does not prove the
    // person redeeming it is the person who started the flow. Without this,
    // a captured code+state opened in a signed-in victim's browser attached
    // the initiator's job to the VICTIM's workspace and replaced their Google
    // connection -- and `attachJob` is write-once with no detach path.
    //
    // Checked BEFORE exchangeCode so a mismatched redemption never burns the
    // authorization code or reaches Google at all.
    if (payload.userId !== user.id) return back(origin, locale, payload.slug, { claim: "session_mismatch" });

    const tokens = await exchangeCode(code, process.env.GOOGLE_OAUTH_CLAIM_REDIRECT_URI);
    if (!tokens) return back(origin, locale, payload.slug, { claim: "exchange_failed" });
    if (!tokens.refreshToken) {
      console.error("[oauth/google/claim/callback] consent returned no refresh token");
      return back(origin, locale, payload.slug, { claim: "no_refresh_token" });
    }
    if (!tokens.scopes.includes(GBP_SCOPE_REQUIRED)) {
      console.error("[oauth/google/claim/callback] consent omitted the business.manage scope");
      return back(origin, locale, payload.slug, { claim: "missing_scope" });
    }

    // Everything above is read-only. Everything from here is gated on the
    // place_id match below -- no row is written before this point.
    let managed;
    try {
      managed = await listManagedPlaceIds(tokens.accessToken);
    } catch {
      console.error("[oauth/google/claim/callback] Business Profile API call failed");
      return back(origin, locale, payload.slug, { claim: "verification_failed" });
    }

    const matches = managed.filter(location => location.placeId === payload.placeId);
    const match = matches[0];
    if (!match || !/^locations\/[^/\s]+$/.test(match.locationName) ||
        matches.some(location => location.locationName !== match.locationName)) {
      return back(origin, locale, payload.slug, { claim: "place_not_managed" });
    }

    const actor = await getUser();
    if (!actor?.verified || actor.id !== user.id) return back(origin, locale, payload.slug, { claim: "session_mismatch" });
    const accessTokenEncrypted = encryptToken(tokens.accessToken);
    const refreshTokenEncrypted = encryptToken(tokens.refreshToken);
    try {
      await withTransaction(async db => {
        const job = await claimsRepository.jobById(payload.jobId, db);
        if (!job) throw new ClaimRefusal("not_found");
        if (job.workspace_id) throw new ClaimRefusal("already_claimed");
        const target = claimDestination(job, actor.id, await claimsRepository.claimMemberships(actor.id, db));
        if (!verifyClaimState(state) || !target || job.id !== payload.jobId || job.share_slug !== payload.slug ||
            job.place_id !== payload.placeId ||
            job.place_id !== match.placeId || target.selection.market !== payload.selection.market ||
            target.selection.destination !== payload.selection.destination ||
            (target.accountRef && target.accountRef !== match.locationName)) {
          throw new ClaimRefusal("verification_required");
        }
        const workspaceId = target.workspaceId ?? (await createWorkspaceWithOwner({
          ownerUserId: actor.id,
          ownerEmail: actor.email ?? "",
          businessName: job.business_name,
          industry: job.industry,
          district: job.district,
          market: job.region,
        }, db)).id;
        if (!await attachJobToWorkspace(job.id, workspaceId, db)) throw new ClaimRefusal("already_claimed");
        if (target.locationId) await claimsRepository.attachLocation(job.id, target.locationId, db);
        await claimsRepository.replaceGoogleConnection({
          workspaceId, accountRef: match.locationName, accessTokenEncrypted, refreshTokenEncrypted,
          scopes: tokens.scopes, expiresAt: tokens.expiresAt,
        }, db);
        await claimsRepository.recordMerchantClaimEvent({
          job_id: job.id, workspace_id: workspaceId, matched_location_id: match.locationName, claimed_by_user_id: actor.id,
        }, db);
        await insertAuditEvent({
          workspace_id: workspaceId, location_id: target.locationId, actor_type: "user", actor_id: actor.id,
          event: "workspace.claimed", entity_type: "audit_job", entity_id: job.id, payload: { locale },
        }, db);
      });
    } catch (error) {
      if (error instanceof ClaimRefusal) return back(origin, locale, payload.slug, { claim: error.message });
      console.error("[oauth/google/claim/callback] claim transaction failed", { category: "claim_storage_failed" });
      return back(origin, locale, payload.slug, { claim: "storage_failed" });
    }

    // The merchant now has a workspace attached to this job. Onboarding derives
    // its own resume step from that persisted ownership, so no `claimed=1`
    // hint is passed: a parameter the owner can lose is not a place to keep
    // flow state.
    return back(origin, locale, payload.slug, {}, "success");
  } catch {
    console.error("[oauth/google/claim/callback] failed");
    return back(origin, locale, payload.slug, { claim: "unavailable" });
  }
}
