import type { Metadata } from "next";
import { revalidatePath } from "next/cache";

import { InsightsView } from "@/components/workspace/insights-view";
import { requireMembership } from "@/lib/auth";
import { inScopeFor, loadOwnerPage, ownerPageMetadata, type OwnerPageProps } from "@/lib/workspace/page-context";
import { RescanButton } from "@/components/workspace/rescan-button";
import { currentScanConsentPolicyVersion } from "@/lib/scan/consent";
import { canRescan, rescanOwnerCopy } from "@/lib/workspace/rescan-eligibility";
import { getInsights, googleConnectedNow } from "@/lib/workspace/queries-pages";
import { loadInstagramInsightsPanel } from "@/lib/publishing/instagram-insights-state";
import { conversationStudioEnabled } from "@/lib/studio/flag";
import { conversationHomeEnabled } from "@/lib/workspace/conversation-flag";
import { withLocation } from "@/lib/workspace/format";
import { resultsNextStep } from "@/lib/workspace/results-next-step";
import { repairMissingComparison } from "@/lib/workspace/repair-comparison";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: OwnerPageProps): Promise<Metadata> {
  return ownerPageMetadata(props, { en: "Results", zh: "成效" });
}

export default async function InsightsRoute(props: OwnerPageProps) {
  const page = await loadOwnerPage(props);
  const [model, googleConnected] = await Promise.all([getInsights(page.ctx, page.locationSlug), googleConnectedNow(page.ctx)]);
  const instagramInsightsPanel = await loadInstagramInsightsPanel({ workspaceId: page.ctx.workspace.id });
  const instagramInsightsCanPull = page.membership.role !== "viewer";
  const locationId = model.location?.id ?? null;
  const allowed = model.series.length > 0 && canRescan({ tier: page.ctx.workspace.tier, role: page.membership.role, locationId, inScope: inScopeFor(page.membership, locationId) });
  const head = model.series.at(-1) ?? null;
  const nextStep = head && model.headModuleStates
    ? resultsNextStep({ observedAt: head.observedAt, moduleStates: model.headModuleStates, now: new Date(), canRescanHere: allowed, tier: page.ctx.workspace.tier, role: page.membership.role, googleConnected })
    : null;
  const studioHref = conversationStudioEnabled() && conversationHomeEnabled()
    ? withLocation(`/${page.locale}/owner/${page.workspaceSlug}/conversation`, page.locationSlug)
    : undefined;
  const branchName = [...new Set([page.ctx.workspace.name, model.location?.name].filter(Boolean))].join(" · ");
  const { locale, workspaceSlug } = page;
  const comparisonJobId = model.comparisonHeadJobId;
  const canRepair = locationId && comparisonJobId && model.comparisonState?.kind === "pending_diff"
    && page.membership.role !== "viewer" && inScopeFor(page.membership, locationId);
  async function repairAction() {
    "use server";
    if (!locationId || !comparisonJobId) return;
    const member = await requireMembership(workspaceSlug, locale, { minRole: "manager", locationId });
    try {
      await repairMissingComparison(comparisonJobId, {
        scope: { workspaceId: member.workspaceId, locationId, actorId: member.userId },
      });
    } catch {
      console.warn("[workspace] comparison repair failed", { category: "comparison_repair_failed" });
    }
    revalidatePath(`/${locale}/owner/${workspaceSlug}/insights`);
  }
  return <InsightsView locale={page.locale} workspaceSlug={page.workspaceSlug} workspaceId={page.ctx.workspace.id} reminderActorId={page.membership.userId} timezone={page.ctx.workspace.timezone} locations={page.locations} model={model} instagramInsightsPanel={instagramInsightsPanel} instagramInsightsCanPull={instagramInsightsCanPull} rescanAllowed={allowed} nextStep={nextStep} rescan={allowed && <div className="owner-results-tools">{!nextStep && <p>{rescanOwnerCopy[page.locale].prompt}</p>}<RescanButton locale={page.locale} market={page.ctx.workspace.market} workspaceId={page.ctx.workspace.id} workspaceSlug={page.workspaceSlug} locationId={locationId} branchName={branchName} tier={page.ctx.workspace.tier} role={page.membership.role} consentPolicyVersion={currentScanConsentPolicyVersion()} /></div>} studioHref={studioHref} repairAction={canRepair ? repairAction : undefined} />;
}
