import "server-only";
import { createHash } from "node:crypto";
import type { ClaimJob } from "@/lib/repositories/claims";

export interface ClaimMembership {
  id: string;
  workspace_id: string;
  accepted_at: string | null;
  role: string;
  location_scope: string[] | null;
  market: string | null;
  tier: string;
  business_name: string | null;
  is_demo: boolean;
  is_internal: boolean;
  locations: { id: string; name: string; place_id: string | null; is_primary: boolean }[];
  connection: { id: string; account_ref: string | null } | null;
}

export interface ClaimSelection {
  market: "hk" | "tw";
  destination: string;
}

export interface ClaimDestination {
  selection: ClaimSelection;
  workspaceId: string | null;
  locationId: string | null;
  accountRef: string | null;
  name: string | null;
}

export function claimDestination(
  job: ClaimJob,
  userId: string,
  memberships: ClaimMembership[],
): ClaimDestination | null {
  if (!job.place_id?.trim() || job.workspace_id || job.location_id || !userId ||
      (job.region !== "hk" && job.region !== "tw") || !["done", "partial"].includes(job.status)) return null;
  const matches = memberships.filter(member =>
    member.locations.some(location => location.place_id === job.place_id));
  if (memberships.length && matches.length !== 1) return null;
  const member = matches[0];
  const branch = member?.locations[0];
  if (member && (
    member.is_demo || member.is_internal || !member.accepted_at || member.role !== "owner" ||
    member.location_scope !== null || member.market !== job.region || !["lite", "paid"].includes(member.tier) ||
    member.locations.length !== 1 || !branch?.is_primary || (member.connection && !member.connection.account_ref)
  )) return null;

  const revision = createHash("sha256").update(JSON.stringify([
    userId, job.id, job.share_slug, job.place_id, job.region, job.business_name, job.district,
    job.input_snapshot?.address, member?.workspace_id, member?.id, member?.accepted_at, member?.tier,
    member?.business_name, branch?.id, branch?.name, member?.connection?.id, member?.connection?.account_ref,
  ])).digest("base64url");
  return {
    selection: { market: job.region, destination: `${member ? "existing" : "new"}.${revision}` },
    workspaceId: member?.workspace_id ?? null,
    locationId: branch?.id ?? null,
    accountRef: member?.connection?.account_ref ?? null,
    name: member ? [member.business_name, branch.name].filter(Boolean).join(" · ") : null,
  };
}
