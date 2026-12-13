// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { CopyFollowUpCard } from "./copy-follow-up-card";
const calls = vi.hoisted(() => ({ markApplied: vi.fn(), recordCopyFollowUp: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/workspace/client", async original => ({ ...(await original<Record<string, unknown>>()), markApplied: calls.markApplied, recordCopyFollowUp: calls.recordCopyFollowUp }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const followUp = { id: "41", workspaceId: "workspace", actionId: "action", locationId: "location", versionId: "copied-v2", versionNo: 2, title: { en: "Copied reply", "zh-HK": "回覆", "zh-TW": "回覆" }, canRecord: true };
afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("one copy question", () => {
  it.each(["copy", "export"] as const)("asks neutrally about the precise campaign version after %s", async mode => {
    calls.markApplied.mockResolvedValue({ ok: true, data: { applicationId: "1" } });
    render(<CopyFollowUpCard locale="en" followUp={{ ...followUp, mode, locationName: "Central", campaignChannel: "google" }} />);
    expect(screen.getByRole("heading", { name: "Did you post this version?" })).toBeVisible();
    expect(screen.getByText("Central · Google Business · Version 2")).toBeVisible();
    expect(screen.queryByText(/you copied/i)).toBeNull();
    expect(calls.markApplied).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "I posted it" })));
    expect(calls.markApplied).toHaveBeenCalledExactlyOnceWith("action", { output_version_id: "copied-v2" });
    expect(screen.getByText("Posted · reported by you")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  });
  it("never attributes an existing team report to the second responder and resets for the next reminder", async () => {
    calls.markApplied.mockResolvedValue({ ok: true, data: { applicationId: "1", alreadyRecorded: true } });
    const current = { ...followUp, campaignChannel: "google" as const };
    const view = render(<CopyFollowUpCard locale="en" followUp={current} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "I posted it" })));
    expect(toast.success).not.toHaveBeenCalledWith("Posted · reported by you");
    expect(screen.queryByText("Posted · reported by you")).toBeNull();
    expect(calls.refresh).toHaveBeenCalledOnce();
    view.rerender(<CopyFollowUpCard locale="en" followUp={{ ...current, id: "51", actionId: "next", versionNo: 5 }} />);
    expect(screen.getByText("All locations · Google Business · Version 5")).toBeVisible();
    expect(screen.getByRole("button", { name: "I posted it" })).toBeEnabled();
  });
  it("refreshes a stale answer without replaying a delivery", async () => {
    calls.recordCopyFollowUp.mockResolvedValue({ ok: false, error: "follow_up_changed", status: 409 });
    render(<CopyFollowUpCard locale="en" followUp={{ ...followUp, mode: "export", campaignChannel: "instagram" }} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Later" })));
    expect(calls.recordCopyFollowUp).toHaveBeenCalledExactlyOnceWith("action", {
      versionId: "copied-v2", expectedRecordId: "41", decision: "later", locale: "en",
    });
    expect(calls.refresh).toHaveBeenCalledOnce();
    expect(calls.markApplied).not.toHaveBeenCalled();
  });
  it("rechecks an unreadable success before claiming a posting report", async () => {
    calls.markApplied.mockResolvedValue({ ok: true, data: null });
    const onRefresh = vi.fn();
    const current = { ...followUp, campaignChannel: "instagram" as const };
    const view = render(<CopyFollowUpCard locale="en" onRefresh={onRefresh} followUp={current} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "I posted it" })));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(calls.refresh).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByText("Posted · reported by you")).toBeNull();
    view.rerender(<CopyFollowUpCard locale="en" onRefresh={onRefresh} followUp={{ ...current }} />);
    calls.recordCopyFollowUp.mockResolvedValue({ ok: true, data: { id: "42" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Later" })));
    expect(calls.recordCopyFollowUp).toHaveBeenCalledExactlyOnceWith("action",
      { versionId: "copied-v2", expectedRecordId: "41", decision: "later", locale: "en" });
    expect(calls.markApplied).toHaveBeenCalledOnce();
  });
  it("records Posted against the copied immutable version, independent of any newer draft", async () => {
    calls.markApplied.mockResolvedValue({ ok: true, data: { applicationId: "1" } });
    const view = render(<CopyFollowUpCard followUp={followUp} locale="zh-HK" />);
    expect(view.container.querySelector("article.home-v2-followup")).not.toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "貼咗" })));
    expect(calls.markApplied).toHaveBeenCalledWith("action", { output_version_id: "copied-v2" });
    expect(calls.recordCopyFollowUp).not.toHaveBeenCalled();
    expect(calls.refresh).toHaveBeenCalledOnce();
  });
  it.each([["未貼", "not_yet"], ["遲啲", "later"]])("persists %s without claiming application or a delivery", async (label, decision) => {
    calls.recordCopyFollowUp.mockResolvedValue({ ok: true, data: { id: "42" } });
    render(<CopyFollowUpCard followUp={followUp} locale="zh-HK" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: label })));
    expect(calls.recordCopyFollowUp).toHaveBeenCalledWith("action", { versionId: "copied-v2", expectedRecordId: "41", decision, locale: "zh-HK" });
    expect(calls.markApplied).not.toHaveBeenCalled();
  });
  it("refreshes the current task after a superseded copied version is refused", async () => {
    calls.markApplied.mockResolvedValue({ ok: false, status: 409, error: "version_not_applicable" });
    render(<CopyFollowUpCard followUp={followUp} locale="zh-HK" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "貼咗" })));
    expect(calls.refresh).toHaveBeenCalledOnce();
  });
  it("retains the question when the answer was refused and never writes for viewers", async () => {
    calls.recordCopyFollowUp.mockResolvedValue({ ok: false, status: 503, error: "unavailable" });
    const view = render(<CopyFollowUpCard followUp={followUp} locale="zh-HK" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "遲啲" })));
    expect(calls.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "遲啲" })).not.toBeDisabled();
    view.rerender(<CopyFollowUpCard followUp={followUp} locale="zh-HK" viewer />);
    expect(screen.getByRole("button", { name: "問店主改" })).toBeDisabled();
  });
});
