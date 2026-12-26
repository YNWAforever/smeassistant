import type { Metadata } from "next";
import { getMarketCtas, localeToMarket } from "@sme-scanner/region";

import { OnboardingPage, type ClaimEvidence, type SavedSetup } from "@/components/onboarding-page";
import { AccessRequestForm } from "@/components/workspace/access-request-form";
import { AccessRequestStatus } from "@/components/workspace/access-request-status";
import { requireUser } from "@/lib/auth";
import { parseReportSlug } from "@/lib/report-access/slug";
import { claimViaOAuthEnabled } from "@/lib/oauth/claim-flow-flag";
import { googleOAuthClaimConfigured } from "@/lib/oauth/google-connection";
import { claimDestination } from "@/lib/workspace/claim-destination";
import { copy, normaliseLocale } from "@/lib/copy";
import { brandRepository } from "@/lib/repositories/brand";
import { membershipRepository } from "@/lib/repositories/membership";
import { workspaceReadRepository } from "@/lib/repositories/workspace-read";
import { claimsRepository, type ClaimJob } from "@/lib/repositories/claims";
import { accessRequestRepository } from "@/lib/repositories/access-requests";
import { deriveRequestStatus } from "@/lib/workspace/my-access-request";

import { publicMetadata } from "../../_meta";
import { firstParam } from "../../_params";

/** Session-bound and claim-specific. */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = normaliseLocale((await params).locale);
  return {
    ...publicMetadata({
      locale,
      path: "/owner/onboarding",
      title: copy[locale].onboarding.title,
      description: copy[locale].funnel.trust.intro,
    }),
    robots: { index: false, follow: false },
  };
}


function text(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Public claim evidence for the report being claimed: what the free scan
 * already shows on `/r/[slug]`, nothing owner-only. Read with the service role
 * after `requireUser`; a bad or unknown slug simply yields no evidence.
 */
async function loadClaimEvidence(slug: string, userId: string, oauthEnabled: boolean): Promise<ClaimEvidence | null | "failed"> {
  let data:ClaimJob|null;
  try { data = await claimsRepository.jobBySlug(slug); }
  catch {
    console.error("[onboarding] claim evidence lookup failed", {category:"workspace_query_failed"});
    return "failed";
  }
  if (!data) return null;
  const snapshot = data.input_snapshot ?? {};
  let target = null;
  if (oauthEnabled && !data.workspace_id && data.place_id) {
    try {
      target = claimDestination(data, userId, await claimsRepository.claimMemberships(userId));
    } catch {
      console.error("[onboarding] verification destination unavailable");
    }
  }
  return {
    destination: target ? { key: target.selection.destination, name: target.name } : null,
    shareSlug: data.share_slug,
    businessName: data.business_name,
    district: data.district,
    address: text(snapshot.address),
    region: data.region,
    workspaceId: data.workspace_id,
    placeId: data.place_id,
    igHandle: text(data.ig_handle, snapshot.instagramHandle, snapshot.ig_handle),
    websiteUrl: text(data.website_url, snapshot.websiteUrl, snapshot.website_url),
  };
}

/**
 * Accepted owner row for this user on the job's workspace — the only thing that
 * unlocks setup. A failed read is "failed", not "not the owner", so the page
 * can say so instead of asking a verified owner to verify again.
 */
async function ownsWorkspace(userId: string, workspaceId: string): Promise<boolean | "failed"> {
  try {
    const member = await membershipRepository.accepted(userId,workspaceId);
    return member?.role === "owner" && member.location_scope === null;
  }
  catch {
    console.error("[onboarding] ownership lookup failed",{category:"workspace_query_failed"});
    return "failed";
  }
}

async function hasActiveGbpConnection(workspaceId:string):Promise<boolean> {
  try {return await claimsRepository.hasActiveGoogleConnection(workspaceId);}
  catch {return false;}
}

/**
 * What the workspace already holds, so the flow resumes from the database
 * rather than from a query parameter the owner may not still have.
 *
 * `POST /api/workspaces/claim` is what creates the primary location, so a
 * workspace WITH one has completed setup: the fields below then show the values
 * that were actually saved instead of re-proposing the scan's guesses.
 */
async function loadSavedSetup(workspaceId: string): Promise<SavedSetup | null> {
  try {
    const read = workspaceReadRepository();
    const [workspaces, locations, brand] = await Promise.all([
      read.workspaces([workspaceId]),
      read.locations([workspaceId]),
      brandRepository().get(workspaceId),
    ]);
    const primary = locations[0] ?? null;
    if (!workspaces[0]) return null;
    return {
      workspaceName: text(workspaces[0]?.business_name),
      locationName: text(primary?.name),
      locationAddress: text(primary?.address),
      voice: text(brand?.voice),
      approvedClaims: Array.isArray(brand?.approved_claims) ? (brand.approved_claims as string[]).join("\n") : "",
      hasLocation: Boolean(primary),
      brandProfileExists: Boolean(brand),
      workspaceSlug: text(workspaces[0]?.slug),
    };
  } catch {
    // A read failure must not strand the owner at step 1 with no explanation;
    // it just means the flow cannot skip ahead this time.
    console.error("[onboarding] saved setup lookup failed", { category: "workspace_query_failed" });
    return null;
  }
}

export default async function OwnerOnboarding({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = normaliseLocale((await params).locale);
  const query = await searchParams;
  const claim = parseReportSlug(query.claim) ?? undefined;
  const search = new URLSearchParams();
  if (claim) search.set("claim", claim);
  const plan = firstParam(query.plan);
  if (plan) search.set("plan", plan);
  const returnTo = `/${locale}/owner/onboarding${search.size ? `?${search.toString()}` : ""}`;
  const user = await requireUser(locale, returnTo);

  const oauthEnabled = user.verified && claimViaOAuthEnabled() && googleOAuthClaimConfigured();
  const evidenceRead = claim ? await loadClaimEvidence(claim, user.id, oauthEnabled) : null;
  const evidence = evidenceRead === "failed" ? null : evidenceRead;
  const ownedRead = evidence?.workspaceId ? await ownsWorkspace(user.id, evidence.workspaceId) : false;
  const owned = user.verified && ownedRead === true;
  const lookupFailed = evidenceRead === "failed" || ownedRead === "failed";
  const [gbpConnected, saved] = owned && evidence?.workspaceId
    ? await Promise.all([hasActiveGbpConnection(evidence.workspaceId), loadSavedSetup(evidence.workspaceId)])
    : [false, null];

  // Derived from persisted state alone. The OAuth callback used to hand the
  // flow a `?claimed=1` and the step was read from it, so an owner who came
  // back to the same URL later -- or simply reloaded without the parameter --
  // was dropped at step 1 with their ownership already proven.
  const resumeStep = owned ? 2 : 1;

  // The market of the business being claimed, not of the interface language
  // (guardrail 11). Resolved here because `getMarketCtas` reads env through a
  // computed key, which Next cannot inline into the client bundle -- called
  // from the client component it would always yield an empty list.
  const market = evidence?.region?.toLowerCase() === "tw" ? "tw" : evidence?.region ? "hk" : localeToMarket(locale);
  const contacts = getMarketCtas(market).map(({ channel, href }) => ({ channel, href }));

  // The caller's own request, scoped by the verified session id (P2.4 item 22).
  // Shown as status when one exists, and otherwise as the form that files one --
  // which is the only route in for a manual-entry owner, who reaches this page
  // with no claim slug and so has never had a request filed for them at all.
  // Non-fatal, like the ownership lookup above it: this is a status panel, and
  // failing to read it must not stop an owner completing onboarding.
  let requestUnavailable = false;
  const myRequest = evidence ? await accessRequestRepository()
    .latestForUserAndReport(user.id, evidence.shareSlug)
    .catch(() => {
      requestUnavailable = true;
      console.error("[onboarding] access request lookup failed", { category: "workspace_query_failed" });
      return null;
    }) : null;
  const accessRequest = requestUnavailable ? (
    <div role="alert">
      <p>{copy[locale].onboarding.errors.requestStatus}</p>
      <a href={returnTo}>{copy[locale].onboarding.errors.reload}</a>
    </div>
  ) : myRequest ? (
    <AccessRequestStatus
      status={deriveRequestStatus(myRequest.request, myRequest.events)}
      locale={locale}
      businessName={myRequest.request.business_name ?? myRequest.request.share_slug}
    />
  ) : evidence ? (
    <AccessRequestForm slug={evidence.shareSlug} market={market} locale={locale} />
  ) : undefined;

  return (
    <OnboardingPage
      scopeKey={`${user.id}:${owned ? evidence?.workspaceId : "unassigned"}:${claim ?? ""}`}
      accessRequest={accessRequest}
      locale={locale}
      claim={claim}
      plan={plan}
      resumeStep={resumeStep}
      saved={saved}
      savedUnavailable={owned && saved === null}
      oauthEnabled={oauthEnabled}
      verificationFailed={!owned && Boolean(firstParam(query.verification))}
      contacts={contacts}
      evidence={evidence && !owned ? { ...evidence, workspaceId: null } : evidence}
      ownsWorkspace={owned}
      gbpConnected={gbpConnected}
      lookupFailed={lookupFailed}
    />
  );
}
