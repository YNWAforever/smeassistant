import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ConnectedAis } from "@/components/workspace/connected-ais";
import { mcpCopy } from "@/lib/copy-mcp";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { mcpRepository } from "@/lib/repositories/mcp";
import { loadOwnerPage, ownerPageMetadata, type OwnerPageProps } from "@/lib/workspace/page-context";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: OwnerPageProps): Promise<Metadata> {
  return ownerPageMetadata(props, { en: mcpCopy.en.connected.title, zh: mcpCopy["zh-HK"].connected.title, zhTW: mcpCopy["zh-TW"].connected.title });
}

/** Any member sees their own AI connections; the owner sees every member's. Flag off: 404. */
export default async function ConnectedAisRoute(props: OwnerPageProps) {
  if (!mcpServerEnabled()) notFound();
  const page = await loadOwnerPage(props);
  const { workspace } = page.ctx;
  const isOwner = page.membership.role === "owner";
  const rows = await mcpRepository().listConnections(workspace.id, isOwner ? null : page.membership.userId);
  return (
    <ConnectedAis
      locale={page.locale}
      workspaceId={workspace.id}
      workspaceName={workspace.name}
      timezone={workspace.timezone}
      connections={rows.map((r) => ({
        id: r.id,
        appName: r.clientName,
        createdAt: r.createdAt.toISOString(),
        lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
        memberEmail: r.userId === page.membership.userId ? null : r.userEmail,
      }))}
    />
  );
}
