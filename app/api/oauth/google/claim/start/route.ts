import { NextResponse } from "next/server";
import { parseReportSlug } from "@/lib/report-access/slug";
import { getUser } from "@/lib/auth";
import { claimsRepository } from "@/lib/repositories/claims";
import { claimDestination } from "@/lib/workspace/claim-destination";
import { DEFAULT_LOCALE, isLocale } from "@/lib/locale";
import { claimViaOAuthEnabled } from "@/lib/oauth/claim-flow-flag";
import { buildConsentUrl, googleOAuthClaimConfigured, signClaimState } from "@/lib/oauth/google-connection";

/**
 * Begins the OAuth-verified self-service claim flow for a specific job.
 *
 * Deliberately NOT the existing /api/oauth/google/start: that route requires
 * the caller to already be a workspace_members row for a workspace that
 * already exists. This route is for the opposite case -- no workspace exists
 * yet, and completing this flow is what creates one, but only once the
 * callback verifies Google's own attestation of ownership.
 *
 * A verified application session is still required (via the existing owner
 * magic-link flow) -- Google OAuth here is an ownership proof and an API
 * credential, never an identity provider.
 *
 * smeassistant addition: `?locale=` rides along in the signed state so the
 * callback can redirect to `/{locale}/…` (every route here is locale-prefixed).
 */

export async function GET(req: Request) {
  const requestUrl = new URL(req.url);
  const accept = req.headers.get("accept")?.toLowerCase() ?? "";
  const wantsJson = requestUrl.searchParams.get("format") === "json" || accept.includes("application/json");
  const wantsHtml = !wantsJson && accept.includes("text/html");
  const requestedLocale = requestUrl.searchParams.get("locale");
  const locale = isLocale(requestedLocale) ? requestedLocale : DEFAULT_LOCALE;
  const slugs = requestUrl.searchParams.getAll("slug");
  const slug = parseReportSlug(slugs.length === 1 ? slugs[0] : null);
  const refuse = (status: number, error: string) => {
    if (wantsHtml && slug) {
      const target = new URL(`/${locale}/owner/onboarding`, requestUrl.origin);
      target.searchParams.set("claim", slug);
      target.searchParams.set("verification", error);
      return NextResponse.redirect(target);
    }
    return NextResponse.json({ error }, { status });
  };
  // claimViaOAuthEnabled() is the very first check, before even the config
  // check below: this route's URL is not secret (it appears in the report
  // page's own markup once ClaimWithGoogleCard renders, and will show up in
  // /owner's network requests once this ships), so without gating the route
  // itself the flag would only ever hide the UI link -- anyone who found the
  // URL directly could still drive the flow while the flag is off, relying
  // solely on GOOGLE_OAUTH_CLAIM_REDIRECT_URI being unset in production. That
  // inverts the intended staged rollout: registering the redirect uri is
  // supposed to *prepare* the flow, flipping this flag is supposed to be what
  // *opens* it.
  if (!claimViaOAuthEnabled()) {
    return refuse(404, "not_found");
  }

  // Not googleOAuthConfigured(): the claim flow needs its own authorized
  // redirect uri (GOOGLE_OAUTH_CLAIM_REDIRECT_URI), separate from the connect
  // flow's GOOGLE_OAUTH_REDIRECT_URI. An unset claim redirect uri would send a
  // real user's consent back to the connect callback, which runs verifyState
  // (not verifyClaimState) on a "claim"-domain signed state and fails with
  // invalid_state -- unreachable in production despite passing every test
  // that stubs the config check.
  if (!googleOAuthClaimConfigured()) {
    console.error("[oauth/google/claim/start] Google OAuth claim flow is not configured");
    return refuse(503, "unavailable");
  }

  if (!slug) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  try {
    const user = await getUser();
    if (!user?.id || !user.verified) {
      if (wantsHtml) {
        const signIn = new URL(`/${locale}/owner/sign-in`, requestUrl.origin);
        signIn.searchParams.set("claim", slug);
        signIn.searchParams.set("returnTo", `/${locale}/owner/onboarding?claim=${slug}`);
        return NextResponse.redirect(signIn);
      }
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }

    const job = await claimsRepository.jobBySlug(slug);
    if (!job) return refuse(404, "not_found");
    if (!job.place_id) return refuse(422, "no_place_id");
    if (job.workspace_id) return refuse(409, "already_claimed");

    const destinations = requestUrl.searchParams.getAll("destination");
    const target = destinations.length === 1 && job.share_slug === slug
      ? claimDestination(job, user.id, await claimsRepository.claimMemberships(user.id))
      : null;
    if (!target || target.selection.destination !== destinations[0]) {
      return refuse(409, "verification_required");
    }
    const state = signClaimState(job.id, job.place_id, slug, user.id, target.selection, undefined, locale);
    const consentUrl = buildConsentUrl(state, process.env.GOOGLE_OAUTH_CLAIM_REDIRECT_URI);
    return wantsJson ? NextResponse.json({ consentUrl }) : NextResponse.redirect(consentUrl);
  } catch {
    console.error("[oauth/google/claim/start] failed");
    return refuse(500, "unavailable");
  }
}
