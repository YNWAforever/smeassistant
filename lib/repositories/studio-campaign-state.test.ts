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
