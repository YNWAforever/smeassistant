// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssetRightsControls } from "./assets-client";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const patch = vi.fn<typeof fetch>();
const controls = (description: string) => (
  <AssetRightsControls locale="en" workspaceId="shop" assetId="photo" rightsStatus="approved" altText={description} canDecide />
);
const descriptionField = () => screen.getByRole("textbox");
const reconfirm = () => fireEvent.click(screen.getByRole("button", { name: "Re-confirm rights" }));

beforeEach(() => {
  refresh.mockClear();
  patch.mockReset().mockImplementation(async () => Response.json({ ok: true, rights_status: "approved" }));
  vi.stubGlobal("fetch", patch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows a refreshed description and omits it from a rights-only update", async () => {
  const { rerender } = render(controls("Lunch set"));
  rerender(controls("Noodles and tea"));
  expect(descriptionField()).toHaveValue("Noodles and tea");

  reconfirm();
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(patch).toHaveBeenCalledWith("/api/workspaces/shop/assets/photo", expect.objectContaining({
    method: "PATCH",
  }));
  expect(JSON.parse(String(patch.mock.calls[0]?.[1]?.body))).toEqual({ rights_status: "approved", decision_key: expect.stringMatching(/^[a-f\d-]{36}$/) });
});

it("keeps the failed decision available and skips other decisions while a save is pending", async () => {
  const pending = Promise.withResolvers<Response>();
  patch.mockReturnValueOnce(pending.promise);
  render(controls("Lunch set"));
  const confirm = screen.getByRole("button", { name: "Re-confirm rights" });
  const reject = screen.getByRole("button", { name: "Reject" });
  fireEvent.change(descriptionField(), { target: { value: "Noodles and tea" } });
  confirm.focus();
  fireEvent.click(confirm);
  expect(confirm).toHaveAttribute("aria-disabled", "true");
  expect(confirm).toHaveFocus();
  fireEvent.click(confirm);
  fireEvent.click(reject);
  expect(patch).toHaveBeenCalledOnce();

  pending.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Kinnso couldn’t confirm the usage rights update. Try the same decision again.");
  expect(confirm).toHaveAccessibleDescription("Kinnso couldn’t confirm the usage rights update. Try the same decision again.");
  expect(reject).not.toHaveAttribute("aria-describedby");
  expect(confirm).toHaveFocus();
  expect(descriptionField()).toHaveValue("Noodles and tea");
  expect(refresh).not.toHaveBeenCalled();

  fireEvent.click(confirm);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(patch.mock.calls[0]?.[1]?.body).toBe(patch.mock.calls[1]?.[1]?.body);
  expect(screen.queryByRole("alert")).toBeNull();

  reconfirm();
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  const keyAt = (index: number) => JSON.parse(String(patch.mock.calls[index]?.[1]?.body)).decision_key;
  expect(keyAt(2)).not.toBe(keyAt(1));
});

it("preserves a deliberate edit through refresh and follows saved data after confirmation", async () => {
  const { rerender } = render(controls("Lunch set"));
  fireEvent.change(descriptionField(), { target: { value: "" } });
  rerender(controls("Noodles and tea"));
  expect(descriptionField()).toHaveValue("");

  reconfirm();
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(patch).toHaveBeenCalledWith("/api/workspaces/shop/assets/photo", expect.objectContaining({
    method: "PATCH",
  }));
  expect(JSON.parse(String(patch.mock.calls[0]?.[1]?.body))).toEqual({
    rights_status: "approved", alt_text: "", decision_key: expect.stringMatching(/^[a-f\d-]{36}$/),
  });

  rerender(controls(""));
  expect(descriptionField()).toHaveValue("");
  rerender(controls("New menu photo"));
  expect(descriptionField()).toHaveValue("New menu photo");
});
