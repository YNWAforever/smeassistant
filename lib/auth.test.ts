import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  authUser: null as null | { id: string; email?: string | null; email_confirmed_at?: string | null; confirmed_at?: string | null },
  authError: null as null | { message: string },
  authThrows: false,
  mappingThrows: false,
  resolve: vi.fn(),
  workspace: null as null | { id: string; slug: string | null },
  workspaceError: null as null | { message: string },
  membership: null as null | {
    workspace_id: string;
    role: WorkspaceRole;
    location_scope: string[] | null;
    email: string | null;
    accepted_at: string | null;
  },
  membershipError: null as null | { message: string },
  signOut: vi.fn(async () => ({ error: null })),
  workspaceFilters: [] as Array<[string, string]>,
  memberFilters: [] as Array<[string, string]>,
  notFilters: [] as Array<[string, string, unknown]>,
}));

class RedirectSignal extends Error {
  constructor(public readonly target: string) {
    super(`NEXT_REDIRECT ${target}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new RedirectSignal(target);
  },
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn() }) }));

vi.mock("@/lib/identity/neon", () => ({
  neonIdentityProvider: { signOut: async () => { if (state.authThrows) throw new Error("unavailable"); await state.signOut(); }, getIdentity: async () => {
    if (state.authThrows) throw new Error("identity_config_invalid");
    const user = state.authUser;
    if (state.authError || !user?.email || !(user.email_confirmed_at ?? user.confirmed_at)) return null;
    return { provider: "neon", subject: "opaque|subject", email: user.email, verified: true };
  } },
}));
vi.mock("@/lib/identity/users", () => ({
  resolveApplicationUser: async (identity: {email:string}) => {
    state.resolve(identity);
    if (state.mappingThrows) throw new Error("identity_resolution_failed");
    return {id:"a8098c1a-f86e-41da-bd1a-00112444be1e",email:identity.email,verified:true};
  },
}));
vi.mock("@/lib/repositories/membership", () => ({
 membershipRepository: {
  workspace: async (ref: {id?:string;slug?:string}) => {
   if (ref.id) state.workspaceFilters.push(["id",ref.id]);
   else if (ref.slug) state.workspaceFilters.push(["slug",ref.slug]);
   if (state.workspaceError) throw new Error("Unable to load workspace");
   return state.workspace;
  },
  accepted: async (userId:string, workspaceId:string) => {
   state.memberFilters.push(["user_id",userId],["workspace_id",workspaceId]);
   state.notFilters.push(["accepted_at","is",null]);
   if (state.membershipError) throw new Error("Unable to load membership");
   return state.membership?.accepted_at ? state.membership : null;
  },
 },
}));

import {
  authorizeWorkspaceRequest,
  getUser,
  inLocationScope,
  membershipForUser,
  reportMembershipResolver,
  requireMembership,
  requireUser,
  roleAtLeast,
  signOut,
  type Membership,
} from "./auth";

const VERIFIED = { id: "a8098c1a-f86e-41da-bd1a-00112444be1e", email: "owner@example.com", email_confirmed_at: "2026-09-01T00:00:00Z" };
const LOCATION_A = "11111111-1111-4111-8111-111111111111";
const LOCATION_B = "22222222-2222-4222-8222-222222222222";

function accepted(role: WorkspaceRole, locationScope: string[] | null = null) {
  return {
    workspace_id: "ws-1",
    role,
    location_scope: locationScope,
    email: "owner@example.com",
    accepted_at: "2026-09-01T00:00:00Z",
  };
}

async function redirectTarget(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof RedirectSignal) return error.target;
    throw error;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.authUser = VERIFIED;
  state.authError = null;
  state.authThrows = false;
  state.mappingThrows = false;
  state.resolve.mockClear();
  state.workspace = { id: "ws-1", slug: "kam-man-house" };
  state.workspaceError = null;
  state.membership = accepted("owner");
  state.membershipError = null;
  state.workspaceFilters = [];
  state.memberFilters = [];
  state.notFilters = [];
  state.signOut.mockClear();
});

describe("roleAtLeast", () => {
  it("orders owner > manager > viewer", () => {
    expect(roleAtLeast("owner", "viewer")).toBe(true);
    expect(roleAtLeast("owner", "manager")).toBe(true);
    expect(roleAtLeast("owner", "owner")).toBe(true);
    expect(roleAtLeast("manager", "manager")).toBe(true);
    expect(roleAtLeast("manager", "viewer")).toBe(true);
    expect(roleAtLeast("manager", "owner")).toBe(false);
    expect(roleAtLeast("viewer", "viewer")).toBe(true);
    expect(roleAtLeast("viewer", "manager")).toBe(false);
    expect(roleAtLeast("viewer", "owner")).toBe(false);
  });
});

describe("inLocationScope", () => {
  const base: Membership = {
    workspaceId: "ws-1",
    workspaceSlug: "kam-man-house",
    userId: "a8098c1a-f86e-41da-bd1a-00112444be1e",
    email: "owner@example.com",
    role: "manager",
    locationScope: [LOCATION_A],
  };

  it("is true for a null locationId or a null scope", () => {
    expect(inLocationScope(base, null)).toBe(true);
    expect(inLocationScope({ ...base, locationScope: null }, LOCATION_B)).toBe(true);
  });

  it("restricts only managers", () => {
    expect(inLocationScope(base, LOCATION_A)).toBe(true);
    expect(inLocationScope(base, LOCATION_B)).toBe(false);
    expect(inLocationScope({ ...base, role: "owner" }, LOCATION_B)).toBe(true);
    expect(inLocationScope({ ...base, role: "viewer" }, LOCATION_B)).toBe(true);
  });
});

describe("getUser", () => {
  it("returns the verified user", async () => {
    await expect(getUser()).resolves.toEqual({ id: "a8098c1a-f86e-41da-bd1a-00112444be1e", email: "owner@example.com", verified: true });
  });

  it("treats an unverified email as signed out", async () => {
    state.authUser = { id: "a8098c1a-f86e-41da-bd1a-00112444be1e", email: "owner@example.com", email_confirmed_at: null, confirmed_at: null };
    await expect(getUser()).resolves.toBeNull();
  });

  it("keeps absent or expired sessions null while misconfiguration remains an error", async () => {
    state.authUser = { id: "a8098c1a-f86e-41da-bd1a-00112444be1e", email: null };
    await expect(getUser()).resolves.toBeNull();
    state.authUser = VERIFIED;
    state.authError = { message: "jwt expired" };
    await expect(getUser()).resolves.toBeNull();
    state.authError = null;
    state.authThrows = true;
    await expect(getUser()).rejects.toThrow("identity_config_invalid");
  });
});

describe("application identity adapter", () => {
  it("maps a provider subject to the app UUID and propagates mapping failures", async () => {
    expect(await getUser()).toEqual({id:"a8098c1a-f86e-41da-bd1a-00112444be1e",email:VERIFIED.email,verified:true});
    expect(state.resolve).toHaveBeenCalledWith({provider:"neon",subject:"opaque|subject",email:VERIFIED.email,verified:true});
    state.mappingThrows = true;
    await expect(getUser()).rejects.toThrow("identity_resolution_failed");
  });
  it("does not resolve absent identities", async () => {
    state.authUser = null;
    expect(await getUser()).toBeNull();
    expect(state.resolve).not.toHaveBeenCalled();
  });
});

describe("requireUser", () => {
  it("redirects to the locale sign-in with returnTo when signed out", async () => {
    state.authUser = null;
    await expect(redirectTarget(() => requireUser("en", "/en/owner/kam-man-house?tab=1"))).resolves.toBe(
      "/en/owner/sign-in?returnTo=%2Fen%2Fowner%2Fkam-man-house%3Ftab%3D1",
    );
  });
});

describe("requireMembership", () => {
  it("returns the accepted membership for an owner and queries by slug then user+workspace", async () => {
    const membership = await requireMembership("kam-man-house", "zh-HK");
    expect(membership).toEqual({
      workspaceId: "ws-1",
      workspaceSlug: "kam-man-house",
      userId: "a8098c1a-f86e-41da-bd1a-00112444be1e",
      email: "owner@example.com",
      role: "owner",
      locationScope: null,
    });
    expect(state.workspaceFilters).toEqual([["slug", "kam-man-house"]]);
    expect(state.memberFilters).toEqual([
      ["user_id", "a8098c1a-f86e-41da-bd1a-00112444be1e"],
      ["workspace_id", "ws-1"],
    ]);
    expect(state.notFilters).toEqual([["accepted_at", "is", null]]);
  });

  it("redirects a signed-out visitor to sign-in with the workspace as returnTo", async () => {
    state.authUser = null;
    await expect(redirectTarget(() => requireMembership("kam-man-house", "zh-HK"))).resolves.toBe(
      "/zh-HK/owner/sign-in?returnTo=%2Fzh-HK%2Fowner%2Fkam-man-house",
    );
  });

  it("redirects an unverified email to sign-in", async () => {
    state.authUser = { id: "a8098c1a-f86e-41da-bd1a-00112444be1e", email: "owner@example.com" };
    await expect(redirectTarget(() => requireMembership("kam-man-house", "zh-HK"))).resolves.toContain(
      "/zh-HK/owner/sign-in?returnTo=",
    );
  });

  it("denies a viewer when the page needs a manager", async () => {
    state.membership = accepted("viewer");
    await expect(
      redirectTarget(() => requireMembership("kam-man-house", "en", { minRole: "manager" })),
    ).resolves.toBe("/en/owner/kam-man-house?forbidden=1");
  });

  it("allows a manager inside their location scope and denies one outside it", async () => {
    state.membership = accepted("manager", [LOCATION_A]);
    await expect(
      requireMembership("kam-man-house", "en", { minRole: "manager", locationId: LOCATION_A }),
    ).resolves.toMatchObject({ role: "manager", locationScope: [LOCATION_A] });
    await expect(
      redirectTarget(() => requireMembership("kam-man-house", "en", { minRole: "manager", locationId: LOCATION_B })),
    ).resolves.toBe("/en/owner/kam-man-house?forbidden=1");
  });

  it("treats a pending or revoked row (accepted_at null) as no membership", async () => {
    state.membership = { ...accepted("owner"), accepted_at: null };
    await expect(redirectTarget(() => requireMembership("kam-man-house", "zh-TW"))).resolves.toBe(
      "/zh-TW/owner/select-workspace?denied=kam-man-house",
    );
  });

  it("never accepts a staff email without a membership", async () => {
    state.authUser = { ...VERIFIED, email: "staff@fimmick.com" };
    state.membership = null;
    await expect(redirectTarget(() => requireMembership("kam-man-house", "zh-HK"))).resolves.toBe(
      "/zh-HK/owner/select-workspace?denied=kam-man-house",
    );
  });

  it("fails closed on an unknown workspace slug", async () => {
    state.workspace = null;
    await expect(redirectTarget(() => requireMembership("nope", "zh-HK"))).resolves.toBe(
      "/zh-HK/owner/select-workspace?denied=nope",
    );
  });

  it("throws rather than denying on a database error", async () => {
    state.membershipError = { message: "db down" };
    await expect(requireMembership("kam-man-house", "zh-HK")).rejects.toThrow("membership_dependency_unavailable");
  });
});

describe("authorizeWorkspaceRequest", () => {
  it("401s a signed-out caller", async () => {
    state.authUser = null;
    await expect(authorizeWorkspaceRequest({ slug: "kam-man-house" })).resolves.toEqual({
      ok: false,
      status: 401,
      code: "unauthenticated",
    });
  });

  it("404s an unknown workspace, by id or slug", async () => {
    state.workspace = null;
    await expect(authorizeWorkspaceRequest({ id: "ws-x" })).resolves.toMatchObject({ status: 404, code: "not_found" });
    expect(state.workspaceFilters).toEqual([["id", "ws-x"]]);
    await expect(authorizeWorkspaceRequest({})).resolves.toMatchObject({ status: 404 });
  });

  it("403s a non-member, a viewer below minRole, and a manager outside scope", async () => {
    state.membership = null;
    await expect(authorizeWorkspaceRequest({ slug: "kam-man-house" })).resolves.toMatchObject({ status: 403 });
    state.membership = accepted("viewer");
    await expect(authorizeWorkspaceRequest({ slug: "kam-man-house" }, { minRole: "manager" })).resolves.toMatchObject({
      status: 403,
      code: "forbidden",
    });
    state.membership = accepted("manager", [LOCATION_A]);
    await expect(
      authorizeWorkspaceRequest({ slug: "kam-man-house" }, { minRole: "manager", locationId: LOCATION_B }),
    ).resolves.toMatchObject({ status: 403 });
  });

  it("returns the user and membership on success", async () => {
    state.membership = accepted("manager", [LOCATION_A]);
    await expect(
      authorizeWorkspaceRequest({ id: "ws-1" }, { minRole: "manager", locationId: LOCATION_A }),
    ).resolves.toEqual({
      ok: true,
      user: { id: "a8098c1a-f86e-41da-bd1a-00112444be1e", email: "owner@example.com", verified: true },
      membership: {
        workspaceId: "ws-1",
        workspaceSlug: "kam-man-house",
        userId: "a8098c1a-f86e-41da-bd1a-00112444be1e",
        email: "owner@example.com",
        role: "manager",
        locationScope: [LOCATION_A],
      },
    });
  });
});

describe("membershipForUser", () => {
  const USER = "a8098c1a-f86e-41da-bd1a-00112444be1e";

  it("is null when there is no accepted row, and for a pending (unaccepted) row", async () => {
    state.membership = null;
    await expect(membershipForUser(USER, "ws-1")).resolves.toBeNull();
    state.membership = { ...accepted("owner"), accepted_at: null };
    await expect(membershipForUser(USER, "ws-1")).resolves.toBeNull();
  });

  it("is null when the workspace is gone", async () => {
    state.workspace = null;
    await expect(membershipForUser(USER, "ws-1")).resolves.toBeNull();
    expect(state.workspaceFilters).toEqual([["id", "ws-1"]]);
  });

  it("stays member-only: a staff-allowlisted user without a membership gets null", async () => {
    vi.stubEnv("FIMMICK_STAFF_EMAILS", "owner@example.com");
    try {
      state.membership = null;
      await expect(membershipForUser(USER, "ws-1")).resolves.toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("throws membership_dependency_unavailable on a database failure instead of returning null", async () => {
    state.membershipError = { message: "down" };
    await expect(membershipForUser(USER, "ws-1")).rejects.toThrow("membership_dependency_unavailable");
    state.membershipError = null;
    state.workspaceError = { message: "down" };
    await expect(membershipForUser(USER, "ws-1")).rejects.toThrow("membership_dependency_unavailable");
  });

  it("builds the Membership for a viewer and carries a manager's location scope", async () => {
    state.membership = accepted("viewer");
    await expect(membershipForUser(USER, "ws-1")).resolves.toEqual({
      workspaceId: "ws-1", workspaceSlug: "kam-man-house", userId: USER, email: "owner@example.com", role: "viewer", locationScope: null,
    });
    state.membership = accepted("manager", [LOCATION_A]);
    await expect(membershipForUser(USER, "ws-1")).resolves.toMatchObject({ role: "manager", locationScope: [LOCATION_A] });
  });
});

describe("signOut", () => {
  it("revokes managed identity and reports unavailable revocation", async () => {
    await signOut();
    expect(state.signOut).toHaveBeenCalledWith();
    state.authThrows = true;
    await expect(signOut()).rejects.toThrow("identity_signout_failed");
  });
});

describe("reportMembershipResolver", () => {
  const user = { id: "user-1", email: "owner@example.test", verified: true };
  const row = (role: "owner" | "manager" | "viewer") => ({ workspace_id: "ws-1", role });

  it("returns nothing for a job attached to no workspace, without asking who is signed in", async () => {
    const getUser = vi.fn(async () => user);
    const accepted = vi.fn(async () => row("owner"));
    const resolve = reportMembershipResolver({ getUser, accepted });
    expect(await resolve({ id: "job-1", workspaceId: null })).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
  });

  it("returns nothing when nobody is signed in", async () => {
    const accepted = vi.fn(async () => row("owner"));
    const resolve = reportMembershipResolver({ getUser: async () => null, accepted });
    expect(await resolve({ id: "job-1", workspaceId: "ws-1" })).toBeNull();
    expect(accepted).not.toHaveBeenCalled();
  });

  it("returns nothing for a signed-in user without an accepted membership", async () => {
    const resolve = reportMembershipResolver({ getUser: async () => user, accepted: async () => null });
    expect(await resolve({ id: "job-1", workspaceId: "ws-1" })).toBeNull();
  });

  it.each(["owner", "manager", "viewer"] as const)("returns an accepted %s membership for the job's workspace", async (role) => {
    const accepted = vi.fn(async () => row(role));
    const resolve = reportMembershipResolver({ getUser: async () => user, accepted });
    expect(await resolve({ id: "job-1", workspaceId: "ws-1" })).toEqual({ workspaceId: "ws-1", role });
    expect(accepted).toHaveBeenCalledWith("user-1", "ws-1");
  });

  it("answers every job of one workspace identically, with one user lookup and one query", async () => {
    const getUser = vi.fn(async () => user);
    const accepted = vi.fn(async () => row("manager"));
    const resolve = reportMembershipResolver({ getUser, accepted });
    const answers = await Promise.all(["job-1", "job-2", "job-3"].map(id => resolve({ id, workspaceId: "ws-1" })));
    expect(answers).toEqual([1, 2, 3].map(() => ({ workspaceId: "ws-1", role: "manager" })));
    expect(getUser).toHaveBeenCalledTimes(1);
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it("fails closed to no membership, with a fixed log line, when identity or the query fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const identityDown = reportMembershipResolver({ getUser: async () => { throw new Error("identity secret detail"); }, accepted: async () => row("owner") });
      expect(await identityDown({ id: "job-1", workspaceId: "ws-1" })).toBeNull();
      const queryDown = reportMembershipResolver({ getUser: async () => user, accepted: async () => { throw new Error("db secret detail"); } });
      expect(await queryDown({ id: "job-1", workspaceId: "ws-1" })).toBeNull();
      expect(error).toHaveBeenCalledWith("[report] membership_unavailable", { category: "report_membership_unavailable" });
      expect(JSON.stringify(error.mock.calls)).not.toContain("secret detail");
    } finally {
      error.mockRestore();
    }
  });
});
