import type { Metadata } from "next";

import { InsightsView } from "@/components/workspace/insights-view";
import { inScopeFor, loadOwnerPage, ownerPageMetadata, type OwnerPageProps } from "@/lib/workspace/page-context";
import { RescanButton } from "@/components/workspace/rescan-button";
import { currentScanConsentPolicyVersion } from "@/lib/scan/consent";
import { canRescan, rescanOwnerCopy } from "@/lib/workspace/rescan-eligibility";
import { getInsights } from "@/lib/workspace/queries-pages";
import { loadInstagramInsightsPanel } from "@/lib/publishing/instagram-insights-state";
import { conversationStudioEnabled } from "@/lib/studio/flag";
import { conversationHomeEnabled } from "@/lib/workspace/conversation-flag";
import { withLocation } from "@/lib/workspace/format";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: OwnerPageProps): Promise<Metadata> {
  return ownerPageMetadata(props, { en: "Results", zh: "成效" });
}

export default async function InsightsRoute(props: OwnerPageProps) {
  const page = await loadOwnerPage(props);
  const model = await getInsights(page.ctx, page.locationSlug);
  const instagramInsightsPanel = await loadInstagramInsightsPanel({ workspaceId: page.ctx.workspace.id });
  const instagramInsightsCanPull = page.membership.role !== "viewer";
  const locationId = model.location?.id ?? null;
  const allowed = model.series.length > 0 && canRescan({ tier: page.ctx.workspace.tier, role: page.membership.role, locationId, inScope: inScopeFor(page.membership, locationId) });
  const studioHref = conversationStudioEnabled() && conversationHomeEnabled()
    ? withLocation(`/${page.locale}/owner/${page.workspaceSlug}/conversation`, page.locationSlug)
    : undefined;
  return <InsightsView locale={page.locale} workspaceSlug={page.workspaceSlug} workspaceId={page.ctx.workspace.id} timezone={page.ctx.workspace.timezone} locations={page.locations} model={model} instagramInsightsPanel={instagramInsightsPanel} instagramInsightsCanPull={instagramInsightsCanPull} rescanAllowed={allowed} rescan={allowed && <div className="owner-results-tools"><p>{rescanOwnerCopy[page.locale].prompt}</p><RescanButton locale={page.locale} market={page.ctx.workspace.market} workspaceId={page.ctx.workspace.id} workspaceSlug={page.workspaceSlug} locationId={locationId} tier={page.ctx.workspace.tier} role={page.membership.role} consentPolicyVersion={currentScanConsentPolicyVersion()} /></div>} studioHref={studioHref} />;
}
