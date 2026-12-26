import { describe, expect, it } from "vitest";
import { recordApplication, strongestBasis, type ApplicationRecord } from "./applications";
import type { ApplicationRepository } from "@/lib/repositories/applications";

const scope = { workspace_id: "ws-1", location_id: "loc-1", action_id: "action-1" };
const version = {
  ...scope,
  id: "version-1",
  approval_state: "approved",
  approved_at: "2026-08-19T12:00:00Z",
  first_exported_at: "2026-08-20T12:00:00Z",
  first_published_at: null,
  verified_at: null,
};
const window = {
  ...scope,
  baseObservedAtMs: Date.parse("2026-08-25T00:00:00Z"),
  headStartedAtMs: Date.parse("2026-09-10T00:00:00Z"),
  headObservedAtMs: Date.parse("2026-09-10T01:00:00Z"),
  versions: [version],
};

function application(overrides: Partial<ApplicationRecord> = {}): ApplicationRecord {
  return {
    id: "app-1",
    ...scope,
    output_version_id: version.id,
    source: "owner_asserted",
    asserted_at: "2026-09-01T00:00:00Z",
    retracted_at: null,
    ...overrides,
  };
}

describe("strongestBasis", () => {
  it("returns null when nothing applies", () => {
    expect(strongestBasis([], { ...window, versions: [] })).toBeNull();
  });

  it("does not count a receipt as an application", () => {
    expect(strongestBasis([], window)).toBeNull();
  });

  it("prefers owner_asserted over exported, because export is not publication", () => {
    expect(
      strongestBasis([application()], window),
    ).toBe("owner_asserted");
  });

  it("prefers verified over owner_asserted", () => {
    expect(
      strongestBasis([application(), application({ id: "app-2", source: "verified" })], window),
    ).toBe("verified");
  });

  it("ignores a retracted application", () => {
    expect(
      strongestBasis([application({ retracted_at: "2026-09-05T00:00:00Z" })], window),
    ).toBeNull();
  });

  it("ignores an application asserted after the head scan started", () => {
    expect(
      strongestBasis([application({ asserted_at: "2026-09-11T00:00:00Z" })], window),
    ).toBeNull();
  });

  it("ignores an application with an unparseable timestamp", () => {
    expect(
      strongestBasis([application({ asserted_at: "not-a-date" })], window),
    ).toBeNull();
  });

  it("finds verified even when an earlier retracted verified row and a valid owner_asserted row precede it", () => {
    expect(
      strongestBasis(
        [
          application({ id: "app-1", source: "verified", retracted_at: "2026-09-05T00:00:00Z" }),
          application({ id: "app-2", source: "owner_asserted" }),
          application({ id: "app-3", source: "verified" }),
        ],
        window,
      ),
    ).toBe("verified");
  });

  it("falls through to owner_asserted when the only verified row is retracted", () => {
    expect(
      strongestBasis(
        [
          application({ id: "app-1", source: "verified", retracted_at: "2026-09-05T00:00:00Z" }),
          application({ id: "app-2", source: "owner_asserted" }),
        ],
        window,
      ),
    ).toBe("owner_asserted");
  });

  it.each([
    "2026-08-24T23:59:59Z",
    "2026-08-25T08:00:00+08:00",
    "2026-09-10T00:00:00Z",
    "2026-08-32T12:00:00Z",
    "2026-09-01",
    "",
  ])("QA11: excludes an out-of-window or incomplete instant %s", (asserted_at) => {
    expect(strongestBasis([application({ asserted_at })], window)).toBeNull();
  });

  it.each([
    { baseObservedAtMs: Number.NaN },
    { headStartedAtMs: Number.NaN },
    { headObservedAtMs: Number.NaN },
    { headObservedAtMs: window.headStartedAtMs - 1 },
    { baseObservedAtMs: window.headStartedAtMs },
  ])("QA11: requires an ordered window %o", (overrides) => {
    expect(strongestBasis([application()], { ...window, ...overrides })).toBeNull();
  });

  it.each([
    { output_version_id: null },
    { output_version_id: "unrelated" },
    { action_id: "another-action" },
    { workspace_id: "another-workspace" },
    { location_id: "another-location" },
    { location_id: null },
  ])("QA11: excludes unbound and foreign verification %o", (overrides) => {
    expect(strongestBasis([application({ source: "verified", ...overrides })], window)).toBeNull();
  });

  it.each([
    { approval_state: "draft" },
    { approved_at: null },
    { approved_at: "2026-09-03T00:00:00Z" },
    { workspace_id: "another-workspace" },
    { location_id: "another-location" },
    { action_id: "another-action" },
  ])("QA11: checks approval and the stored version's own scope %o", (overrides) => {
    const versions = [{ ...version, ...overrides }];
    expect(strongestBasis([application()], { ...window, versions })).toBeNull();
  });

  it("uses the exact previously approved version, not a newer draft", () => {
    const versions = [
      { ...version, id: "draft", approval_state: "draft", approved_at: null },
      { ...version, approval_state: "superseded" },
    ];
    expect(strongestBasis([application()], { ...window, versions })).toBe("owner_asserted");
    expect(strongestBasis([application({ output_version_id: "draft" })], { ...window, versions })).toBeNull();
  });

  it("QA11: a live verified publication outranks an assertion despite a pre-base copy", () => {
    const published = "2026-09-02T00:00:00Z";
    const versions = [{ ...version, first_published_at: published, verified_at: published }];
    expect(strongestBasis([application()], { ...window, versions })).toBe("verified");
  });

  it("a retained first-publish stamp alone cannot revive a cancelled publication", () => {
    const versions = [{ ...version, first_published_at: "2026-09-02T00:00:00Z" }];
    expect(strongestBasis([], { ...window, versions })).toBeNull();
  });
});

describe("recordApplication", () => {
  function fakeRepo() {
    let captured: unknown = null;
    const repo: ApplicationRepository = {
      insert: async (row) => {
        captured = row;
        return { id: "inserted-1" };
      },
      forActions: async () => [],
      approvedVersion: async () => false,
      assertApplied: async () => ({ ok: false, reason: "closed" }),
      retract: async () => ({ retracted: 0 }),
    };
    return { repo, getCaptured: () => captured };
  }

  it("maps camelCase input to the snake_case row, defaulting omitted optionals to null (not undefined), and passes a provided evidence object through unchanged", async () => {
    const { repo, getCaptured } = fakeRepo();

    const result = await recordApplication(repo, {
      workspaceId: "ws-1",
      actionId: "action-1",
      source: "owner_asserted",
    });

    expect(result).toEqual({ id: "inserted-1" });
    expect(getCaptured()).toEqual({
      workspace_id: "ws-1",
      action_id: "action-1",
      output_version_id: null,
      source: "owner_asserted",
      asserted_by: null,
      note: null,
      evidence: null,
    });

    const evidence = { provider: "gbp", confirmation_id: "abc-123" };
    await recordApplication(repo, {
      workspaceId: "ws-1",
      actionId: "action-1",
      source: "verified",
      evidence,
    });

    expect((getCaptured() as { evidence: unknown }).evidence).toBe(evidence);
  });
});
