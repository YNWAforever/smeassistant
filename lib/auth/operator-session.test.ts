import { afterEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const poolQuery = vi.fn();
vi.mock("@/lib/auth", () => ({ getUser: () => getUser() }));
vi.mock("@/lib/db/client", () => ({ getPool: () => ({ query: poolQuery }) }));

import { resolveOperator } from "./operator";

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

const email = "ada.wong@fimmick.com";
const mappedUserId = "app-user-1";

function signedIn(address = email, verified = true) {
  getUser.mockResolvedValue({ id: mappedUserId, email: address, verified });
}

describe("resolveOperator", () => {
  it("returns the operator with the app_users id the FK needs", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "ada.wong@fimmick.com");
    signedIn("Ada.Wong@Fimmick.com");
    poolQuery.mockResolvedValue({ rows: [{ id: mappedUserId }] });
    expect(await resolveOperator()).toEqual({ userId: mappedUserId, email });
  });

  it("refuses an unverified allowlisted session before looking up the email", async () => {
    vi.stubEnv("OPERATOR_EMAILS", email);
    signedIn(email, false);
    poolQuery.mockResolvedValue({ rows: [{ id: mappedUserId }] });
    expect(await resolveOperator()).toBeNull();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("refuses when the allowlisted email is associated with a different app user", async () => {
    vi.stubEnv("OPERATOR_EMAILS", email);
    signedIn();
    poolQuery.mockResolvedValue({ rows: [{ id: "other-app-user" }] });
    expect(await resolveOperator()).toBeNull();
  });

  it("refuses a duplicate email even when the session user appears first", async () => {
    vi.stubEnv("OPERATOR_EMAILS", email);
    signedIn();
    poolQuery.mockImplementation(async (sql: string) => {
      const rows = [{ id: mappedUserId }, { id: "other-app-user" }];
      return { rows: /\blimit\s+1\b/i.test(sql) ? rows.slice(0, 1) : rows };
    });
    expect(await resolveOperator()).toBeNull();
  });

  it("refuses when there is no session", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "ada.wong@fimmick.com");
    getUser.mockResolvedValue(null);
    expect(await resolveOperator()).toBeNull();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("refuses a signed-in user who is not on the allowlist", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "ada.wong@fimmick.com");
    signedIn("merchant@example.test");
    expect(await resolveOperator()).toBeNull();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("refuses everyone when the allowlist is unset", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "");
    signedIn();
    expect(await resolveOperator()).toBeNull();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  // resolved_by_staff_user_id is an FK to app_users(id): an allowlisted address
  // with no row cannot be recorded as the decider, so it is not an operator.
  it("refuses when the address has no app_users row", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "ada.wong@fimmick.com");
    signedIn();
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    expect(await resolveOperator()).toBeNull();
  });
});
