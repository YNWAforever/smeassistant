// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({ requireOperator: vi.fn(), list: vi.fn(), health: vi.fn() }));
vi.mock("@/lib/auth/operator", () => ({ requireOperator: () => mocks.requireOperator() }));
vi.mock("@/lib/repositories/failures", () => ({ failuresRepository: () => ({ list: mocks.list, health: mocks.health }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

import OpsFailuresPage from "./page";
import type { FailureItem, OperatorHealth } from "@/lib/ops/failure-types";

const HEALTH: OperatorHealth = {
  recent: { scan_failed: { day: 2, week: 5 }, draft_failed: { day: 0, week: 1 } },
  open: { scan_dead_lettered: 1, google_connection: 0, workspace_processing: 0, mail_dead: 4 },
  categories: [{ category: "COLLECTION_FAILED", day: 2, week: 4 }],
  mail: { queued: 7, held: { mail_unapproved: 0, kind_disabled: 0, opted_out: 3, no_address: 1, not_allowlisted: 0, not_member: 0, experiment_control: 0 } },
};
const DEAD: FailureItem = {
  kind: "scan_dead_lettered", id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", reference: "SCAN-3FA85F", correlationId: null,
  occurredAt: "2026-09-25T00:00:00.000Z", workspace: { id: "ws", slug: "kam-man-house", name: "Kam Man House" },
  locationId: null, actionId: null, businessName: "Kam Man House", reason: "ATTEMPTS_EXHAUSTED", attempts: 3, operatorAction: "release",
};

async function render(searchParams: Record<string, string> = {}) {
  const element = await OpsFailuresPage({ params: Promise.resolve({ locale: "en" }), searchParams: Promise.resolve(searchParams) });
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(element);
  return root;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOperator.mockResolvedValue({ userId: "op", email: "ada@fimmick.com" });
  mocks.list.mockResolvedValue([DEAD]);
  mocks.health.mockResolvedValue(HEALTH);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/ops/failures", () => {
  it("is operator-only", async () => {
    mocks.requireOperator.mockRejectedValue(new Error("NEXT_NOT_FOUND"));
    await expect(render()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("shows health, the row, its reason meaning and the release control", async () => {
    const root = await render();
    expect(root.textContent).toContain("COLLECTION_FAILED");
    expect(root.textContent).toContain("SCAN-3FA85F");
    expect(root.textContent).toContain("kam-man-house");
    expect(root.textContent).toContain("The scan got stuck after three tries.");
    expect(root.textContent).toContain("Release for one more attempt");
    expect(root.querySelector('a[href*="/owner/"]')).toBeNull();
  });

  it("shows the mail counts: dead messages open, and queued/held in the last 24 hours", async () => {
    const root = await render();
    expect(root.textContent).toContain("4 dead mail messages");
    expect(root.textContent).toContain("7 queued");
    expect(root.textContent).toContain("opted_out: 3");
    expect(root.textContent).toContain("no_address: 1");
  });

  it("passes the kind filter and a parsed reference search to the reader", async () => {
    await render({ kind: "scan_failed", q: "SCAN-3FA85F" });
    expect(mocks.list).toHaveBeenCalledWith({ kinds: ["scan_failed"], hexPrefix: "3fa85f", uuid: null, workspaceId: null, limit: 200 });
  });

  it("explains an invalid search instead of querying", async () => {
    const root = await render({ q: "hello" });
    expect(mocks.list).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Search by a SCAN-, RUN-, CONN- or MAIL- reference, or a full id.");
  });

  it("shows an explicit error, never an empty queue, when the reader fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.list.mockRejectedValue(new Error("down"));
    const root = await render();
    expect(root.textContent).toContain("The failure queue could not be loaded.");
    expect(root.textContent).not.toContain("No open failures");
  });

  it("shows which kill switches are on", async () => {
    vi.stubEnv("SCANS_PAUSED", "true");
    const root = await render();
    expect(root.textContent).toContain("Scans are paused (SCANS_PAUSED)");
    expect(root.textContent).not.toContain("AI drafting is paused");
    expect(root.textContent).not.toContain("Email is paused");
    vi.unstubAllEnvs();
  });

  it("shows the mail kill switch alongside the others", async () => {
    vi.stubEnv("MAIL_PAUSED", "true");
    const root = await render();
    expect(root.textContent).toContain("Email is paused (MAIL_PAUSED)");
    vi.unstubAllEnvs();
  });

  it("shows no banner when nothing is paused", async () => {
    const root = await render();
    expect(root.textContent).not.toContain("paused (");
  });
});
