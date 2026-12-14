import { redirect } from "next/navigation";
import { cache } from "react";
import { membershipRepository } from "@/lib/repositories/membership";
import { authorizeWorkspace, type WorkspaceRole } from "@/lib/workspace/authorize-workspace";

/**
 * Session and workspace authorization for the owner app (CLAUDE.md §3.9).
 *
 * The impure half only: this module reads cookies and the database, then hands
 * the access decision to upstream's pure `authorizeWorkspace`, the same split
 * as upstream's owner-session.ts. Business data is read from Neon
 * after the decision; managed identity is resolved independently.
 *
 * Staff sessions are never accepted here — the staff console is the legacy
 * app — so every workspace check requires `kind === "member"`.
 */

export type SessionUser = { id: string; email: string; verified: boolean };

export type Membership = {
  workspaceId: string;
  workspaceSlug: string;
  userId: string;
  email: string;
  role: WorkspaceRole;
  /** workspace_members.location_scope (uuid[]); null = all locations. */
  locationScope: string[] | null;
};

export type RouteAuth =
  | { ok: true; user: SessionUser; membership: Membership }
  | { ok: false; status: 401 | 403 | 404; code: "unauthenticated" | "forbidden" | "not_found" };

export interface MembershipOptions {
  minRole?: WorkspaceRole;
  locationId?: string;
}

const ROLE_RANK: Record<WorkspaceRole, number> = { owner: 3, manager: 2, viewer: 1 };

/** owner > manager > viewer. */
export function roleAtLeast(role: WorkspaceRole, minRole: WorkspaceRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minRole];
}

/**
 * A manager with a non-null location_scope is in scope only for those
 * locations. Owners and viewers are never location-restricted (§3.9), a null
 * locationId means "workspace-wide", and a null scope means "all locations".
 */
export function inLocationScope(m: Membership, locationId: string | null): boolean {
  if (locationId === null) return true;
  if (m.role !== "manager") return true;
  if (m.locationScope === null) return true;
  return m.locationScope.includes(locationId);
}

/**
 * Verified server identity mapped to an app UUID. Outages remain errors, absence is null.
 * Memoised per server render (React `cache`): the workspace layout and its page
 * both guard, and each uncached call is an upstream session check plus a user
 * lookup. Every request still checks revocation once; nothing outlives it.
 */
export const getUser = cache(async (): Promise<SessionUser | null> => {
  const { identityProvider } = await import("@/lib/identity/composition");
  const identity = await (await identityProvider()).getIdentity();
  if (!identity) return null;
  const { resolveApplicationUser } = await import("@/lib/identity/users");
  return resolveApplicationUser(identity);
});

export function signInPath(locale: string, returnTo: string): string {
  return `/${locale}/owner/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
}

export async function requireUser(locale: string, returnTo: string): Promise<SessionUser> {
  const user = await getUser();
  if (!user) redirect(signInPath(locale, returnTo));
  return user;
}

interface WorkspaceRefRow { id: string; slug: string | null }
const loadWorkspaceRef = membershipRepository.workspace;
const loadAcceptedMembership = membershipRepository.accepted;
// Per-render memo for the page guard (the layout and its page ask the same questions).
const workspaceRefBySlug = cache((slug: string) => loadWorkspaceRef({ slug }));
const acceptedMembershipFor = cache((userId: string, workspaceId: string) => loadAcceptedMembership(userId, workspaceId));

/** Mark database I/O failures at their boundary; pure authorization decisions remain distinct. */
async function membershipDependency<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof TypeError) throw error;
    throw new Error("membership_dependency_unavailable");
  }
}

type AcceptedRow = NonNullable<Awaited<ReturnType<typeof loadAcceptedMembership>>>;

/** Accepted row -> authorizeWorkspace -> member-only Membership. Shared by the page guards and `membershipForUser`. */
function membershipFromRow(
  row: AcceptedRow | null,
  user: { id: string; email: string | null },
  workspace: WorkspaceRefRow,
): Membership | null {
  const access = authorizeWorkspace({
    membership: row ? { workspaceId: row.workspace_id, role: row.role } : null,
    sessionUser: { id: user.id, email: user.email },
  });
  // Member-only on purpose. A staff allowlist hit without a membership must not
  // open a merchant's workspace — the staff console is their surface.
  if (access.kind !== "member" || !row) return null;
  return {
    workspaceId: access.workspaceId,
    workspaceSlug: workspace.slug ?? "",
    userId: access.userId,
    email: row.email ?? user.email ?? "",
    role: access.role,
    locationScope: Array.isArray(row.location_scope) ? row.location_scope : null,
  };
}

/**
 * Fresh (uncached) membership for a user who is not on a session, such as an
 * MCP connection's owner. Member-only: null when the user has no accepted row
 * or the workspace is gone. Database failures throw, so an outage is never
 * mistaken for "membership lost".
 */
export async function membershipForUser(userId: string, workspaceId: string): Promise<Membership | null> {
  const workspace = await membershipDependency(() => loadWorkspaceRef({ id: workspaceId }));
  if (!workspace) return null;
  const row = await membershipDependency(() => loadAcceptedMembership(userId, workspaceId));
  return membershipFromRow(row, { id: userId, email: null }, workspace);
}

type Decision =
  | { kind: "ok"; membership: Membership }
  | { kind: "none" }
  | { kind: "forbidden" };

/**
 * The shared decision behind requireMembership and authorizeWorkspaceRequest:
 * accepted row → authorizeWorkspace → member-only → role floor → location scope.
 */
async function decideMembership(
  user: SessionUser,
  workspace: WorkspaceRefRow,
  opts: MembershipOptions,
): Promise<Decision> {
  const row = await membershipDependency(() => acceptedMembershipFor(user.id, workspace.id));
  const membership = membershipFromRow(row, user, workspace);
  if (!membership) return { kind: "none" };
  if (opts.minRole && !roleAtLeast(membership.role, opts.minRole)) return { kind: "forbidden" };
  if (opts.locationId && !inLocationScope(membership, opts.locationId)) return { kind: "forbidden" };
  return { kind: "ok", membership };
}

/**
 * Server-component guard. Fails closed with a redirect:
 *  - signed out → sign-in with returnTo
 *  - not an accepted member (or unknown slug) → select-workspace?denied=<slug>
 *  - role below minRole, or locationId outside a manager's scope → workspace home ?forbidden=1
 */
export async function requireMembership(
  workspaceSlug: string,
  locale: string,
  opts: MembershipOptions = {},
): Promise<Membership> {
  const user = await requireUser(locale, `/${locale}/owner/${workspaceSlug}`);
  const workspace = await workspaceRefBySlug(workspaceSlug);
  const decision = workspace ? await decideMembership(user, workspace, opts) : { kind: "none" as const };
  if (decision.kind === "none") {
    redirect(`/${locale}/owner/select-workspace?denied=${encodeURIComponent(workspaceSlug)}`);
  }
  if (decision.kind === "forbidden") {
    redirect(`/${locale}/owner/${workspaceSlug}?forbidden=1`);
  }
  return decision.membership;
}

/** Route-handler variant: the same decision as requireMembership, as a status instead of a redirect. */
export async function authorizeWorkspaceRequest(
  workspaceRef: { id?: string; slug?: string },
  opts: MembershipOptions = {},
): Promise<RouteAuth> {
  const user = await getUser();
  if (!user) return { ok: false, status: 401, code: "unauthenticated" };
  const workspace = await membershipDependency(() => loadWorkspaceRef(workspaceRef));
  if (!workspace) return { ok: false, status: 404, code: "not_found" };
  const decision = await decideMembership(user, workspace, opts);
  if (decision.kind !== "ok") return { ok: false, status: 403, code: "forbidden" };
  return { ok: true, user, membership: decision.membership };
}

type AcceptedMembershipRow = { workspace_id: string; role: WorkspaceRole };
type ReportMembership = { workspaceId: string; role: WorkspaceRole };

/**
 * The report page's membership resolver, for loadReport's `getMembership`
 * option (CLAUDE.md §3.2.2: an accepted member sees the full report).
 *
 * Keyed by workspace, never by job: every job of one workspace gets the same
 * answer. The scan comparison's privacy argument depends on that. A per-job
 * answer would let "no accessible pair" versus "no earlier scan" reveal a scan
 * the reader cannot open (docs/superpowers/specs/2026-09-24-comparison-states-design.md).
 *
 * No location-scope check: every member may read evidence (§3.9).
 * authorizeReport still rejects a membership naming a different workspace.
 *
 * The page is public, so any identity or database failure degrades to "no
 * membership" (the public or viewer view), never to an error or more access.
 * One user lookup per render and one query per workspace, however many earlier
 * scans the comparison walks.
 */
export function reportMembershipResolver(deps: {
  getUser?: () => Promise<SessionUser | null>;
  accepted?: (userId: string, workspaceId: string) => Promise<AcceptedMembershipRow | null>;
} = {}): (job: { id: string; workspaceId: string | null }) => Promise<ReportMembership | null> {
  const resolveUser = deps.getUser ?? getUser;
  const accepted = deps.accepted ?? loadAcceptedMembership;
  let user: Promise<SessionUser | null> | undefined;
  const byWorkspace = new Map<string, Promise<ReportMembership | null>>();
  return async (job) => {
    if (!job.workspaceId) return null;
    const workspaceId = job.workspaceId;
    try {
      user ??= resolveUser();
      const current = await user;
      if (!current) return null;
      let lookup = byWorkspace.get(workspaceId);
      if (!lookup) {
        lookup = accepted(current.id, workspaceId).then(row => row ? { workspaceId: row.workspace_id, role: row.role } : null);
        byWorkspace.set(workspaceId, lookup);
      }
      return await lookup;
    } catch {
      console.error("[report] membership_unavailable", { category: "report_membership_unavailable" });
      return null;
    }
  };
}

/** Accepted memberships joined to workspaces.slug, oldest first. */
export async function listMemberships(userId: string): Promise<Membership[]> {
 return (await membershipRepository.listAccepted(userId)).map(row => ({
  workspaceId: row.workspace_id, workspaceSlug: row.workspace_slug ?? "",
  userId: row.user_id, email: row.email ?? "", role: row.role,
  locationScope: Array.isArray(row.location_scope) ? row.location_scope : null,
 }));
}

/** Revoke managed identity; always invalidate local cookies, report remote failure. */
export async function signOut(): Promise<void> {
  let failed = false;
  try {
    const { identityProvider } = await import("@/lib/identity/composition");
    await (await identityProvider()).signOut();
  } catch { failed = true; }
  try {
    const { cookies } = await import("next/headers");
    const { MANAGED_AUTH_COOKIES, expiredAuthCookie } = await import("@/lib/identity/cookies");
    const jar = await cookies();
    for (const name of MANAGED_AUTH_COOKIES) jar.set(name, "", expiredAuthCookie);
  } catch { failed = true; }
  if (failed) throw new Error("identity_signout_failed");
}
