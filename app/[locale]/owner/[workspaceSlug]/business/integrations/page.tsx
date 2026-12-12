import type { Metadata } from "next";

import { KinnsoSender } from "@/components/workspace/kinnso-sender";
import { senderOptions } from "@/lib/kinnso/source";
import { IntegrationsView } from "@/components/workspace/integrations-view";
import { googleOAuthConfigured } from "@/lib/oauth/google-connection";
import { instagramOAuthConfigured } from "@/lib/oauth/instagram-connection";
import { loadOwnerPage, ownerPageMetadata, type OwnerPageProps } from "@/lib/workspace/page-context";
import { getIntegrations } from "@/lib/workspace/queries-pages";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: OwnerPageProps): Promise<Metadata> {
  return ownerPageMetadata(props, { en: "Business integrations", zh: "商戶連接設定", zhTW: "商家整合設定" });
}

/** Owner-only (§3.9): managers and viewers are redirected by requireMembership. */
export default async function IntegrationsRoute(props: OwnerPageProps) {
  const page = await loadOwnerPage(props, { minRole: "owner" });
  const { workspace, locations } = page.ctx;
  const [model, sender] = await Promise.all([
    getIntegrations(page.ctx),
    workspace.isDemo ? null : senderOptions(page.membership, workspace.market, locations),
  ]);
  // The OAuth callback lands here with a content-free `?instagram=<code>`; the
  // view owns the friendly copy so no provider text is ever rendered.
  const search = props.searchParams ? await props.searchParams : {};
  const rawOutcome = search.instagram;
  const instagramOutcome = Array.isArray(rawOutcome) ? rawOutcome[0] : rawOutcome;
  return (
    <>
      <IntegrationsView locale={page.locale} workspaceSlug={page.workspaceSlug} workspaceId={page.ctx.workspace.id} timezone={page.ctx.workspace.timezone} model={model} googleConfigured={googleOAuthConfigured()} instagramConfigured={instagramOAuthConfigured()} instagramOutcome={instagramOutcome ?? null} />
      {sender && <KinnsoSender key={sender.owner} locale={page.locale} options={sender} />}
    </>
  );
}
