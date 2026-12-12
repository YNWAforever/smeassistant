// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(), disconnect: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("@/lib/workspace/client", () => ({ disconnectAiConnection: (...a: unknown[]) => mocks.disconnect(...a) }));

import { ConnectedAis, type ConnectedAiRow } from "./connected-ais";

const mine: ConnectedAiRow = { id: "c1", appName: "Claude", createdAt: "2026-12-01T03:00:00Z", lastUsedAt: "2026-12-10T03:00:00Z", memberEmail: null };
const theirs: ConnectedAiRow = { id: "c2", appName: "ChatGPT", createdAt: "2026-12-02T03:00:00Z", lastUsedAt: null, memberEmail: "mei@example.com" };
const props = { locale: "en" as const, workspaceId: "ws", workspaceName: "Kam Man House", timezone: "Asia/Hong_Kong" };

afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("ConnectedAis", () => {
  it("lists own connection with app, shop, dates and Disconnect", () => {
    render(<ConnectedAis {...props} connections={[mine]} />);
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText("Shop: Kam Man House")).toBeTruthy();
    expect(screen.getByText(/Connected 1 Dec 2026/)).toBeTruthy();
    expect(screen.getByText(/Last read 10 Dec 2026/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disconnect: Claude" })).toBeTruthy();
  });

  it("labels other members' connections with their email and shows 'Not read yet'", () => {
    render(<ConnectedAis {...props} connections={[mine, theirs]} />);
    expect(screen.getByText("Connected by mei@example.com")).toBeTruthy();
    expect(screen.getByText("Not read yet")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Disconnect/ })).toHaveLength(2);
  });

  it("shows an empty state with no connections", () => {
    render(<ConnectedAis {...props} connections={[]} />);
    expect(screen.getByText("No AI app is connected")).toBeTruthy();
  });

  it("disconnects, toasts the localized message and refreshes", async () => {
    mocks.disconnect.mockResolvedValue({ ok: true, data: { ok: true } });
    render(<ConnectedAis {...props} locale="zh-TW" connections={[mine]} />);
    fireEvent.click(screen.getByRole("button", { name: "中斷連接: Claude" }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    expect(mocks.disconnect).toHaveBeenCalledWith("ws", "c1");
    expect(mocks.toastSuccess).toHaveBeenCalledWith("已中斷連接。Claude 之後無法再讀取你的店家資料。");
  });

  it("shows an error toast and does not refresh when the route fails", async () => {
    mocks.disconnect.mockResolvedValue({ ok: false, status: 503, error: "unavailable" });
    render(<ConnectedAis {...props} connections={[mine]} />);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect: Claude" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
