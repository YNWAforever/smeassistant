// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { copy } from "@/lib/copy";

const mocks = vi.hoisted(() => ({ link: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/owner/billing-client", () => ({ createOwnerBillingLink: mocks.link }));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

import { BillingActions } from "./billing-actions";

const pc = copy.en.workspaceBusiness.billing;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.link.mockResolvedValueOnce({ ok: false, error: "subscription_action_required" });
  mocks.link.mockResolvedValueOnce({ ok: false, error: "no_subscription" });
});
afterEach(cleanup);

describe("BillingActions", () => {
  it("explains a subscription that needs action and offers the billing portal", async () => {
    render(<BillingActions locale="en" workspaceId="ws-1" paid={false} />);
    await act(async () => {
      fireEvent.submit(document.querySelector("form")!);
      await Promise.resolve();
    });
    expect(mocks.link).toHaveBeenCalledWith(false, "ws-1", "en");
    expect(mocks.error).toHaveBeenCalledWith(pc.subscriptionActionRequired);

    const portal = screen.getByRole("button", { name: pc.manageBilling });
    await act(async () => {
      fireEvent.click(portal);
      await Promise.resolve();
    });
    expect(mocks.link).toHaveBeenLastCalledWith(true, "ws-1", "en");
    expect(mocks.error).toHaveBeenLastCalledWith(pc.noSubscriptionYetSubscribe);
  });
});
