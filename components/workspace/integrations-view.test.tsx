// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render as mount, screen, waitFor } from "@testing-library/react";
import { branchInstagramCopy } from "@/lib/copy-branch-instagram";
import { InstagramHandleForm, type InstagramBranch } from "./integrations-client";

const actions = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), confirm: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: actions.push, refresh: actions.refresh }),
  usePathname: () => "/en/owner/shop/business/integrations",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/workspace/client", () => ({ confirmInstagramHandle: actions.confirm }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

import { IntegrationsView } from "@/components/workspace/integrations-view";
import type { IntegrationsModel } from "@/lib/workspace/queries-pages";

type GoogleStatus = IntegrationsModel["google"]["status"];
type InstagramConnection = IntegrationsModel["instagram"]["connection"];
const branch = { businessName: "Fixture", locations: [{ slug: "main", name: "Main" }], selected: null };

describe("QA28 branch-specific handle controls", () => {
  const selected: InstagramBranch = {
    businessName: "Fixture", locations: [...branch.locations, { slug: "east", name: "East" }],
    selected: { id: "loc-2", slug: "east", instagram: { state: "confirmed", handle: "east.branch", revision: 1 } },
  };

  it("requires a specific location and changes the URL without writing", () => {
    mount(<InstagramHandleForm locale="en" workspaceId="ws" branch={{ ...selected, selected: null }} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "east" } });
    expect(actions.push).toHaveBeenCalledWith("/en/owner/shop/business/integrations?location=east", { scroll: false });
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it.each(["en", "zh-HK", "zh-TW"] as const)("saves the scoped edit and clears the new revision in %s", async locale => {
    const text = branchInstagramCopy[locale];
    actions.confirm.mockResolvedValueOnce({ ok: true, data: { handle: "edited", revision: 2 } })
      .mockResolvedValueOnce({ ok: true, data: { handle: null, revision: 3 } });
    mount(<InstagramHandleForm locale={locale} workspaceId="ws" branch={selected} />);
    expect(Object.keys(text).sort()).toEqual(Object.keys(branchInstagramCopy.en).sort());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "@Edited" } });
    fireEvent.click(screen.getByRole("button", { name: text.update }));
    await waitFor(() => expect(actions.refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("edited"));
    expect(actions.confirm).toHaveBeenCalledWith("ws", { locationId: "loc-2", handle: "@Edited", expectedRevision: 1, locale });
    const clear = screen.getByRole("button", { name: text.clear });
    await waitFor(() => expect(clear).toBeEnabled());
    fireEvent.click(clear);
    await waitFor(() => expect(actions.refresh).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: text.clear })).toBeNull());
    expect(actions.confirm).toHaveBeenLastCalledWith("ws", { locationId: "loc-2", handle: null, expectedRevision: 2, locale });
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
  });

  it("does not prefill a conflict and never retries a clear against a newer revision", async () => {
    actions.confirm.mockResolvedValueOnce({ ok: false, status: 409, error: "scan_input_conflict" });
    mount(<InstagramHandleForm locale="en" workspaceId="ws" branch={{ ...selected, selected: {
      id: "loc-2", slug: "east", instagram: { state: "conflict", handle: null, revision: 2 },
    } }} />);
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
    expect(screen.getByRole("alert").textContent).toBe(branchInstagramCopy.en.sync);
    fireEvent.click(screen.getByRole("button", { name: "Clear handle" }));
    await waitFor(() => expect(actions.refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.activeElement?.textContent).toBe(branchInstagramCopy.en.stale));
    expect(actions.confirm).toHaveBeenCalledTimes(1);
  });
});

function model(status: GoogleStatus, instagram: Partial<InstagramConnection> = {}): IntegrationsModel {
  return {
    google: { status, expiresAt: null, updatedAt: "2026-09-01T00:00:00Z" },
    instagram: {
      handle: "kammanhouse",
      state: "measured",
      limitationCode: null,
      connection: { status: "not_connected", accountRef: null, updatedAt: null, ...instagram },
    },
    website: { state: "measured", checksPassed: 12, checksEvaluated: 15, observedAt: "2026-09-01T00:00:00Z" },
  };
}

function render(status: GoogleStatus, extra: { instagram?: Partial<InstagramConnection>; configured?: boolean; outcome?: string | null } = {}) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    <IntegrationsView
      locale="en"
      workspaceSlug="kam-man-house"
      workspaceId="ws-1"
      branch={branch}
      timezone="Asia/Hong_Kong"
      model={model(status, extra.instagram)}
      instagramConfigured={extra.configured ?? true}
      instagramOutcome={extra.outcome ?? null}
    />,
  );
  return root;
}

describe("IntegrationsView Google disconnect", () => {
  it("offers a disconnect control while the connection is active", () => {
    // The promise onboarding makes -- "you can disconnect at any time under
    // Settings > Integrations" -- is only true if the control is on this page.
    expect(render("active").textContent).toContain("Disconnect");
  });

  it("offers token cleanup for expired, errored and legacy revoked connections but not a missing one", () => {
    // There is no granted scope left to withdraw in any of these states, and
    // the route would answer disconnected:false anyway.
    for (const status of ["expired", "revoked", "error"] as const) {
      expect(render(status).textContent).toContain("Disconnect");
    }
    for (const status of ["not_connected"] as const) {
      expect(render(status).textContent).not.toContain("Disconnect");
    }
  });

  it("keeps re-authorisation available alongside it", () => {
    // Disconnect must not replace the reconnect path: an owner who disconnects
    // by mistake needs the way back on the same card.
    expect(render("active").textContent).toContain("Re-authorise");
  });

  it("never claims that scanning depends on this connection", () => {
    // The scan engine does not read oauth_connections at all -- GBP evidence
    // comes from Google Places New and SerpApi. Both the lapsed-connection note
    // and the disconnect dialog used to say evidence reads stop, which would
    // have scared an owner out of a disconnect that costs them nothing.
    for (const status of ["active", "expired", "revoked", "error", "not_connected"] as const) {
      expect(render(status).textContent ?? "").not.toMatch(/evidence reads from Google stop|stops reading Google evidence/i);
    }
    expect(render("expired").textContent).toContain("Scans are unaffected");
  });
});

describe("IntegrationsView when Google OAuth is not configured", () => {
  function renderUnconfigured(status: GoogleStatus) {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <IntegrationsView locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" branch={branch} model={model(status)} googleConfigured={false} instagramConfigured />,
    );
    return root;
  }

  it("does not link to the start route, which would answer 503 JSON", () => {
    const root = renderUnconfigured("not_connected");
    expect(root.querySelector('a[href^="/api/oauth/google/start"]')).toBeNull();
    const button = [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("Connect Google"));
    expect(button?.hasAttribute("disabled")).toBe(true);
    expect(root.textContent).toContain("Connecting Google is not available yet");
  });

  it("keeps the link when configured (the default)", () => {
    expect(render("not_connected").querySelector('a[href^="/api/oauth/google/start"]')).not.toBeNull();
    expect(render("not_connected").textContent).not.toContain("not available yet");
  });
});

describe("IntegrationsView Instagram connection (P20.1)", () => {
  it("QA28 shows only the selected branch's editable handle and clear action", () => {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <IntegrationsView locale="en" workspaceSlug="shop" workspaceId="ws" timezone="Asia/Taipei" model={model("active")}
        branch={{
          businessName: "Fixture", locations: [{ slug: "main", name: "Main" }, { slug: "east", name: "East" }],
          selected: { id: "loc-2", slug: "east", instagram: { state: "confirmed", handle: "east.fixture", revision: 2 } },
        }} />,
    );
    expect(root.querySelector("select")?.value).toBe("east");
    expect(root.querySelector<HTMLInputElement>("#instagram-handle")?.value === "east.fixture").toBe(true);
    expect(root.textContent).toContain("Clear handle");
    expect(root.innerHTML.includes("kammanhouse")).toBe(false);
  });

  it("offers the connect link only when the OAuth client is configured", () => {
    // Configuring the Meta app is an owner/host action; until it is done the
    // start route answers 404/503 JSON, so the card must not link to it.
    expect(render("not_connected", { configured: true }).querySelector('a[href^="/api/oauth/instagram/start"]')).not.toBeNull();
    const unconfigured = render("not_connected", { configured: false });
    expect(unconfigured.querySelector('a[href^="/api/oauth/instagram/start"]')).toBeNull();
    expect(unconfigured.textContent).toContain("Connecting an Instagram account is not available yet");
  });

  it("shows the connected account and a disconnect control while the connection is active", () => {
    // The account id is stored alongside the username so the later publishing
    // and insight phases need no extra lookup; the owner sees the handle.
    const root = render("not_connected", {
      configured: true,
      instagram: { status: "active", accountRef: { id: "17841400000000000", username: "eldage" }, updatedAt: "2026-11-18T00:00:00Z" },
    });
    expect(root.textContent).toContain("Connected as @eldage");
    expect(root.textContent).toContain("Disconnect");
    // The dialog is explicit that connecting is for future explicit features
    // and nothing posts automatically.
    expect(root.textContent).toContain("Nothing is posted automatically");
  });

  it("never shows the connected state for a revoked credential", () => {
    // A revoked row still exists in the table; showing it as connected would
    // claim an authorisation the owner has withdrawn.
    const root = render("not_connected", {
      configured: true,
      instagram: { status: "revoked", accountRef: { id: "17841400000000000", username: "eldage" }, updatedAt: "2026-11-18T00:00:00Z" },
    });
    expect(root.textContent).not.toContain("Connected as @eldage");
    expect(root.textContent).not.toContain("Disconnect");
  });

  it("renders the callback outcome as content-free copy", () => {
    expect(render("not_connected", { configured: true, outcome: "declined" }).textContent).toContain("Instagram connection was cancelled");
    expect(render("not_connected", { configured: true, outcome: "exchange_failed" }).textContent).toContain("could not be completed");
    // Never echo the raw provider/error code into the page.
    expect(render("not_connected", { configured: true, outcome: "exchange_failed" }).textContent).not.toContain("exchange_failed");
  });
});
