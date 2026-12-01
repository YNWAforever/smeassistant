import type { Metadata } from "next";

import { AssetsView } from "@/components/workspace/assets-view";
import { canEditAssetAtLocation, listAssets } from "@/lib/workspace/assets";
import { loadOwnerPage, ownerPageMetadata, type OwnerPageProps } from "@/lib/workspace/page-context";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: OwnerPageProps): Promise<Metadata> {
  return ownerPageMetadata(props, { en: "Photos and menus", zh: "相片同餐牌", zhTW: "照片與菜單" });
}

/** Assets with 60 s signed thumbnails; rights decisions are scoped per row (§3.9). */
export default async function AssetsRoute(props: OwnerPageProps) {
  const page = await loadOwnerPage(props);
  const rows = await listAssets(page.ctx.workspace.id, page.ctx.locations);
  const assets = rows.map((asset) => ({ ...asset, inScope: canEditAssetAtLocation(page.membership, asset.location_id) }));
  const scopedLocation = page.locationSlug === "all" ? null : page.ctx.locations.find(location => location.slug === page.locationSlug) ?? null;
  const locations = page.ctx.locations.map(({ id, slug, name }) => ({
    id, slug, name, canUpload: canEditAssetAtLocation(page.membership, id),
  }));
  return (
    <AssetsView
      locale={page.locale}
      workspaceId={page.ctx.workspace.id}
      workspaceSlug={page.workspaceSlug}
      timezone={page.ctx.workspace.timezone}
      role={page.membership.role}
      location={page.locationSlug}
      locations={locations}
      assets={assets}
      canUpload={canEditAssetAtLocation(page.membership, scopedLocation?.id ?? null)}
      canUploadWorkspaceWide={canEditAssetAtLocation(page.membership, null)}
    />
  );
}
