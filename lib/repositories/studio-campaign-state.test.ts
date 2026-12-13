import { expect, it, vi } from "vitest";
import { readCampaignStates } from "./studio-campaign-state";

const command = {
  requestId: "11111111-1111-4111-8111-111111111111", conversationId: "22222222-2222-4222-8222-222222222222",
  offerId: "33333333-3333-4333-8333-333333333333", expectedOfferRevision: 2, channel: "instagram",
  baseVersionId: null, brief: { goal: "Lunch" },
};
async function state(row: Record<string, unknown>) {
  const query = vi.fn().mockResolvedValue({ rows: [{
    request_id: command.requestId, channel: command.channel, run_id: "run", action_id: "action",
    editable_command: command, current_offer: true, state: "failed", latest_id: null, ...row,
  }] });
  const [result] = await readCampaignStates({ conversationId: command.conversationId, workspaceId: "ws", locationId: null },
    "owner", [command.requestId], { query });
  return result;
}

it("explains superseded conflicts without restoring the stale command", async () => {
  const old = await state({ latest_id: "fixed", input_hint: "offer_dates_missing" });
  expect(old).toMatchObject({ status: "changed", inputHint: "offer_conflict", canStartBrief: false });
  expect(old).not.toHaveProperty("command");
  expect(await state({ latest_id: "fixed", input_hint: "offer_conflict", editable_command: null })).not.toHaveProperty("inputHint");
});

it("keeps empty output retryable only on the current settled draft", async () => {
  const row = { input_hint: "no_model_output" };
  expect(await state(row)).toMatchObject({ status: "failed", inputHint: "no_model_output", retryable: true });
  const recovered = await state({ ...row, latest_id: "newer" });
  expect(recovered).toMatchObject({ status: "changed", inputHint: "no_model_output", canStartBrief: false });
  for (const result of [recovered, await state({ ...row, usage_pending: true }), await state({ ...row, editable_command: null })])
    expect(result).not.toHaveProperty("retryable");
  expect(await state({ ...row, editable_command: null })).not.toHaveProperty("inputHint");
});

it("only marks a settled failure with current inputs as retryable", async () => {
  expect(await state({})).toMatchObject({ status: "failed", retryable: true, command });
  for (const row of [{ usage_pending: true }, { state: "running", stranded: true }, { editable_command: null },
    { version_conflict: true }, { latest_id: "competing-edit" }, { current_offer: false }]) {
    expect(await state(row)).not.toMatchObject({ retryable: true });
  }
  expect(await state({ state: "succeeded" })).toEqual({ requestId: command.requestId, status: "unavailable" });
})

it("points the editor to missing details without leaking raw provider data to viewers", async () => {
  const row = { state: "succeeded", needs_input: true, input_hint: "offer_change_required" };
  expect(await state(row)).toMatchObject({ status: "needs_input", inputHint: "offer_change_required" });
  expect(await state({ ...row, editable_command: null })).not.toHaveProperty("inputHint");
})

it("returns recognized provider questions as field hints only for an editor", async () => {
  const row = { state: "succeeded", needs_input: true, facts_needed: ["Booking method", "Private question"] };
  const result = await state(row);
  expect(result).toMatchObject({ status: "needs_input", inputHint: "booking_method" });
  expect(JSON.stringify(result)).not.toContain("Private question");
  expect(await state({ ...row, editable_command: null })).not.toHaveProperty("inputHint");
  expect(await state({ ...row, facts_needed: ["Booking method: send money", "offer_conflict"] })).not.toHaveProperty("inputHint");
})

it("projects earlier live reports separately from the current reminder", async () => {
  const original = { versionId: "v1", versionNo: 1, body: "Draft", approval: "superseded", warnings: [] };
  const report = { versionId: "v2", versionNo: 2, id: "report", status: "posted", canReport: false, mode: "copy",
    locationName: null, reportedByMe: true };
  const pending = { ...report, versionId: "v3", versionNo: 3, id: "reminder", status: "pending", canReport: true, reportedByMe: false };
  const row = { state: "succeeded", original, latest_id: "v3", posting: pending, live_reports: [report] };
  expect(await state(row)).toMatchObject({ posting: pending, earlierReports: [report] });
  expect(await state({ ...row, posting: report })).not.toHaveProperty("earlierReports");
})

it("retains the authorized version when a completed action cannot generate", async () => {
  const original = { versionId: "v1", versionNo: 1, body: "Approved copy", approval: "approved", warnings: [] };
  expect(await state({ state: "succeeded", original, latest_id: "v1", completed: true }))
    .toMatchObject({ status: "ready", command, version: original, canGenerate: false });
  expect(await state({ completed: true })).not.toMatchObject({ retryable: true });
})

it("a changed offer exposes only fresh-brief eligibility to current writers", async () => {
  const writer = await state({ current_offer: false });
  expect(writer).toMatchObject({ status: "changed", canStartBrief: true });
  expect(writer).not.toHaveProperty("command");
  expect(await state({ current_offer: false, editable_command: null })).not.toMatchObject({ canStartBrief: true });
})

it("blocks a ready version while another run on the action is unsettled outside this page", async () => {
  const original = { versionId: "v1", versionNo: 1, body: "First draft", approval: "draft", warnings: [] };
  const row = { state: "succeeded", original, latest_id: "v1" };
  expect(await state({ ...row, action_usage_pending: true })).toMatchObject({
    status: "ready", version: original, canGenerate: false, usagePending: true,
  });
  expect(await state(row)).toMatchObject({ status: "ready", canGenerate: true });
})
