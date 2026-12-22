import type { Membership } from "@/lib/auth";
import type { StudioConversationRow } from "@/lib/repositories/studio";

export type ScopeInput = {
  membership: Membership;
  locations: readonly { id: string; slug: string }[];
  requestedLocationSlug: string;
  requestedChatId?: string | null;
  conversation: StudioConversationRow | null;
};

export type ActiveScope = {
  workspaceId: string;
  locationId: string | null;
  locationSlug: string;
  conversationId: string | null;
  /** Campaign changes also require current workspace write permission. */
  writable: boolean;
};

/** Like the Studio task handoff, a restricted manager cannot use all shops. */
export function canAccessStudioLocation(member: Membership, locationId: string | null): boolean {
  if (member.role === "owner" || member.role === "viewer") return true;
  return member.role === "manager" && (member.locationScope === null ||
    (locationId !== null && Array.isArray(member.locationScope) && member.locationScope.includes(locationId)));
}

/** The repository proves sharing. A requested id must resolve to that exact row. */
export function resolveStudioScope(input: ScopeInput): ActiveScope | null {
  const { membership, locations, requestedLocationSlug, requestedChatId, conversation } = input;
  if (!membership?.workspaceId || !membership.userId) return null;
  if (requestedChatId != null) {
    if (!requestedChatId || !conversation || conversation.id !== requestedChatId ||
        conversation.workspace_id !== membership.workspaceId) return null;
    if (conversation.created_by !== membership.userId &&
        conversation.access_role !== "editor" && conversation.access_role !== "viewer") return null;
  } else if (conversation) {
    return null;
  }

  // Null means the conversation really is workspace-wide, never a failed lookup.
  const all = conversation ? conversation.location_id === null : requestedLocationSlug === "all";
  const location = all ? null : locations.find(row => conversation
    ? row.id === conversation.location_id : row.slug === requestedLocationSlug);
  if (!all && (!location || location.slug === "all")) return null;
  const locationId = location?.id ?? null;
  if (!canAccessStudioLocation(membership, locationId)) return null;
  const access = conversation?.access_role ?? (conversation?.created_by === membership.userId ? "owner" : null);
  const chatWritable = !conversation || (conversation.status === "active" && (access === "editor" || access === "owner"));
  return {
    workspaceId: membership.workspaceId,
    locationId,
    locationSlug: location?.slug ?? "all",
    conversationId: conversation?.id ?? null,
    writable: membership.role !== "viewer" && chatWritable,
  };
}
