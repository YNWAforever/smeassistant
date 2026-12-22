// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { CampaignState } from "@/lib/studio/campaign-state"
import { StudioDraftProvider } from "./draft-session"
import { StudioCampaignCard } from "./campaign-card"

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks() })

const command = {
  requestId: "request", conversationId: "chat", channel: "instagram" as const, offerId: "offer",
  expectedOfferRevision: 2, baseVersionId: null, brief: { goal: "Lunch" },
}
const work = { requestId: command.requestId, actionId: "task", runId: "run", command, channel: command.channel }
const version = { versionId: "original", versionNo: 1, approval: "draft", body: "Original wording", warnings: ["Check dates"] }
const ready = { ...work, status: "ready", version, newerWork: false } as const
const props = {
  locale: "en" as const, workspaceSlug: "shop", locationSlug: "central",
  onRefine: vi.fn(), onCheck: vi.fn(), onRetry: vi.fn(), onEditBrief: vi.fn(), onRefresh: vi.fn(),
}
const card = (state: CampaignState) => <StudioCampaignCard {...props} state={state} />

it("does not advertise generation on a completed action but keeps the authorized review link", () => {
  render(card({ ...ready, canGenerate: false }))
  expect(screen.getByRole("link", { name: "Review version 1" })).toBeVisible()
  expect(screen.getByRole("link", { name: "Review version 1" })).toHaveAttribute("data-variant", "default")
  expect(screen.queryByRole("button", { name: "Refine in chat" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Edit brief" })).toBeNull()
})

it.each(["en", "zh-HK", "zh-TW"] as const)("translates stored technical warnings in %s", locale => {
  const warnings = ["No photo_alt_text was supplied, so no alt_text is included.",
    "The Google Business button type is not specified in the evidence; confirm it before publishing.",
    "此稿依 refinement 省略店名，且未加入任何未確認的食材、過敏原、價格、日期、容量、政策或法律聲明。",
    "本稿為純文字貼文，未提供或描述照片。", "Check dates", "too_many_hashtags"]
  render(<StudioCampaignCard {...props} locale={locale} state={{ ...ready, version: { ...version, warnings } }} />)
  expect(screen.getByText(version.body)).toBeVisible()
  expect(screen.getByText("Check dates")).toBeVisible()
  const notes = screen.getByRole("list")
  expect(notes).not.toHaveTextContent(/alt_text|refinement|evidence|too_many_hashtags/i)
  expect(notes).toHaveTextContent(locale === "en" ? /photo/i : /照片|相片/)
  expect(notes).toHaveTextContent(locale === "en" ? /button/i : /按鈕|按鍵/)
  expect(notes).toHaveTextContent(locale === "en" ? /shop name/i : /店名/)
})

it.each([["en", "no text"], ["zh-HK", "冇產生文案"], ["zh-TW", "沒有產生文案"]] as const)(
  "explains an empty completion in %s and waits for explicit retry", (locale, label) => {
    const retry = vi.fn()
    const state = { ...work, status: "failed", usagePending: false, retryable: true, inputHint: "no_model_output" } as const
    const view = render(<StudioCampaignCard {...props} state={state} locale={locale} onRetry={retry} />)
    expect(screen.getByRole("status")).toHaveTextContent(label)
    expect(retry).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(({ en: "Retry", "zh-HK": "再試", "zh-TW": "重試" })[locale]))
    expect(retry).toHaveBeenCalledTimes(1)
    view.rerender(<StudioCampaignCard {...props} state={{ ...state, usagePending: true }} locale={locale} />)
    expect(screen.getByRole("status")).not.toHaveTextContent(label)
    expect(screen.queryByText(/^(Retry|再試|重試)$/)).toBeNull()
  },
)

it("shows the requested character budget on the selected wording only when a limit exists", () => {
  const view = render(card(ready))
  expect(screen.queryByText(/characters/)).toBeNull()
  view.rerender(card({ ...ready, command: { ...command, refinement: "全篇控制在 120 字以內" },
    version: { ...version, body: "😋\nHK$88 #午餐" } }))
  expect(screen.getByRole("status")).toHaveTextContent("11 / 120 characters")
})

it.each(["en", "zh-HK", "zh-TW"] as const)("explains the missed character limit in %s", locale => {
  render(<StudioCampaignCard {...props} locale={locale} state={{ ...work, status: "failed", usagePending: false,
    inputHint: "campaign_too_long", retryable: true }} />)
  expect(screen.getByRole("status")).toHaveTextContent(/character limit|字數上限/)
  expect(screen.getByText(/^(Retry|再試|重試)$/)).toBeEnabled()
})

it("explains older offer conflicts without inviting a blind retry", () => {
  render(<StudioCampaignCard {...props} locale="zh-TW" state={{ ...work, status: "failed", usagePending: false, inputHint: "offer_conflict" }} />)
  expect(screen.getByRole("status")).toHaveTextContent(/幣別.*日期.*編輯簡報/)
  expect(screen.getByRole("button", { name: "編輯簡報" })).toBeEnabled()
  expect(screen.queryByRole("button", { name: "重試" })).toBeNull()
})

it("keeps the exact draft and warnings distinct from its approved edit", () => {
  const latestEdit = { ...version, versionId: "edit", versionNo: 2, body: "Edited wording", approval: "approved", warnings: ["Check location"] }
  render(card({ ...ready, latestEdit }))
  expect(screen.getByText("Edited wording")).toBeVisible()
  expect(screen.getByText("Check location")).toBeVisible()
  expect(screen.getByText("Original wording")).not.toBeVisible()
  fireEvent.click(screen.getByText("Original version 1"))
  expect(screen.getByText("Original wording")).toBeVisible()
  expect(screen.getByText("Check dates")).toBeVisible()
  expect(screen.getByRole("link", { name: "Review version 1" })).toHaveAttribute("href", expect.stringContaining("version=original"))
  expect(screen.getByRole("link", { name: "Review version 2" })).toHaveAttribute("href", expect.stringContaining("version=edit"))
  expect(screen.queryByRole("button", { name: /copy|approve/i })).toBeNull()
})

it("never offers refinement against superseded work or a read-only reference", () => {
  const view = render(card({ ...ready, newerWork: true }))
  expect(screen.getByText(/newer version/i)).toBeVisible()
  expect(screen.getByRole("link", { name: "Review version 1" })).toHaveAttribute("data-variant", "outline")
  expect(screen.queryByRole("button", { name: "Refine in chat" })).toBeNull()
  view.rerender(card({ ...ready, command: undefined }))
  expect(screen.getByText(version.body)).toBeVisible()
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.queryByRole("button")).toBeNull()
})

it.each([
  ["en", /usage and any charges are still unconfirmed/i, /paused until usage is verified/i, "Check status", "Open task"],
  ["zh-HK", /未能確認 AI 用量同有冇收費/, /等用量確認後先可以再起稿/, "查看進度", "開啟任務"],
  ["zh-TW", /無法確認 AI 用量及是否產生費用/, /等用量確認後才能再次起草/, "查看進度", "開啟任務"],
] as const)("explains unresolved usage and links to the saved base version in %s", (locale, charges, blocked, check, task) => {
  render(<StudioCampaignCard {...props} locale={locale} state={{ ...work, status: "failed", usagePending: true,
    command: { ...command, baseVersionId: version.versionId }, retryable: true, inputHint: "campaign_too_long" }} />)
  expect(screen.getByRole("status")).toHaveTextContent(charges)
  expect(screen.getByRole("status")).toHaveTextContent(blocked)
  expect(screen.getAllByRole("button")).toEqual([screen.getByRole("button", { name: check })])
  expect(screen.getByRole("link", { name: task })).toHaveAttribute("href",
    `/${locale}/owner/shop/actions/task?version=original&location=central`)
})

it("opens the task without a version when none is identified and hides the link for a read-only reference", () => {
  const state = { ...work, status: "failed", usagePending: true, canGenerate: false } as const
  const view = render(card(state))
  expect(screen.getByRole("link", { name: "Open task" })).toHaveAttribute("href", "/en/owner/shop/actions/task?location=central")
  view.rerender(card({ ...state, command: undefined }))
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.getByRole("button", { name: "Check status" })).toBeEnabled()
})

it("allows checks while pending and one deliberate retry only after a retryable terminal failure", () => {
  const view = render(card({ ...work, status: "pending", usagePending: false }))
  fireEvent.click(screen.getByRole("button", { name: "Check status" }))
  expect(props.onCheck).toHaveBeenCalledOnce()
  expect(props.onRetry).not.toHaveBeenCalled()
  const failure = { ...work, status: "failed", usagePending: false, retryable: true } as const
  view.rerender(card({ ...failure, usagePending: true }))
  fireEvent.click(screen.getByRole("button", { name: "Check status" }))
  expect(props.onCheck).toHaveBeenCalledTimes(2)
  expect(props.onRefresh).not.toHaveBeenCalled()
  expect(props.onRetry).not.toHaveBeenCalled()
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  for (const state of [{ ...failure, command: undefined }, { ...failure, canGenerate: false },
    { ...failure, retryable: false }, { ...failure, status: "changed" as const }]) {
    view.rerender(card(state))
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  }
  view.rerender(card(failure))
  expect(screen.queryByRole("button", { name: "Check status" })).toBeNull()
  expect(props.onRetry).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(props.onRetry).toHaveBeenCalledOnce()
})

it.each(["zh-HK", "zh-TW"] as const)("uses localized copy for an unavailable reference in %s", locale => {
  render(<StudioCampaignCard {...props} locale={locale} state={{ requestId: "private", status: "unavailable" }} />)
  expect(screen.getByRole("status")).toHaveTextContent(/推廣/)
  expect(screen.queryByText(/private|unavailable/)).toBeNull()
  expect(screen.queryByRole("button")).toBeNull()
})

const target = { versionId: "approved-edit", versionNo: 2, locationName: "Central" }
const posting = { ...target, id: "42", mode: "export", status: "pending", canReport: true, reportedByMe: false } as const
const newer = { ...ready, latestEdit: { ...version, versionNo: 3, versionId: "new-draft", body: "New draft" } }
const onRefresh = vi.fn()
const report = (state: CampaignState, disabled = false) =>
  <StudioCampaignCard {...props} state={state} disabled={disabled} onRefresh={onRefresh} />

it("clears the signed-in surface when another account answers a posting reminder", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ error: "actor_changed" }, { status: 403 }))
  vi.stubGlobal("fetch", fetcher)
  render(<StudioDraftProvider locale="en" workspaceSlug="shop" userId="owner">
    {report({ ...newer, posting })}
  </StudioDraftProvider>)
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "I posted it" })) })
  expect(new Headers(fetcher.mock.calls[0][1].headers).get("x-sme-expected-actor")).toBe("owner")
  expect(screen.queryByText("New draft")).toBeNull()
  expect(screen.getByRole("alert")).toBeVisible()
})

it("answers only the delivered edit in its own turn, then reads status without replaying a delivery", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ applicationId: "report" }, { status: 201 }))
  vi.stubGlobal("fetch", fetcher)
  render(<>{report({ ...newer, posting })}{report({ ...ready, actionId: "other", requestId: "second",
    posting: { ...posting, id: "55", versionId: "other-approved", versionNo: 1 } })}</>)
  const turn = within(document.getElementById("studio-campaign-request")!)
  expect(turn.getByText("New draft")).toBeVisible()
  expect(turn.getByRole("heading", { name: "Did you post this version?" })).toBeVisible()
  expect(turn.getByText("Central · Instagram · Version 2")).toBeVisible()
  const button = turn.getByRole("button", { name: "I posted it" })
  await act(async () => { fireEvent.click(button); fireEvent.click(button) })
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/actions/task/applied",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ output_version_id: "approved-edit" }) }))
  expect(onRefresh).toHaveBeenCalledOnce()
  expect(turn.queryByRole("button", { name: "I posted it" })).toBeNull()
  expect(screen.getByRole("button", { name: "I posted it" })).toBeEnabled()
})

it.each([["Later", "later"], ["Not yet", "not_yet"]] as const)("refreshes a stale %s and sends only the expected reminder ID", async (label, decision) => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ error: "follow_up_changed" }, { status: 409 }))
  vi.stubGlobal("fetch", fetcher)
  render(report({ ...newer, posting }))
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: label })) })
  expect(fetcher).toHaveBeenCalledOnce()
  const [url, init] = fetcher.mock.calls[0]
  expect(url).toBe("/api/actions/task/copy-follow-up")
  expect(JSON.parse(init.body)).toEqual({ versionId: "approved-edit", decision, expectedRecordId: "42", locale: "en" })
  expect(onRefresh).toHaveBeenCalledOnce()
  expect(screen.queryByText(/reported by you/i)).toBeNull()
})

it.each(["later", "not_yet", "unknown", "no reminder"] as const)("keeps an explicit report path without prompting after %s", async status => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ applicationId: "report" }, { status: 201 }))
  vi.stubGlobal("fetch", fetcher)
  render(report(status === "no reminder" ? { ...newer, manualPosting: target } : { ...newer, posting: { ...posting, status } }))
  expect(screen.queryByText("Did you post this version?")).toBeNull()
  expect(screen.queryByText("Not yet")).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
  if (status === "unknown") expect(screen.getByText("Posting status unknown")).toBeVisible()
  fireEvent.click(screen.getByText("Report posting"))
  expect(screen.getByText("Central · Instagram · Version 2")).toBeVisible()
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "I posted it" })) })
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/actions/task/applied",
    expect.objectContaining({ body: JSON.stringify({ output_version_id: "approved-edit" }) }))
  expect(onRefresh).toHaveBeenCalledOnce()
})

it("keeps review secondary while the selected approval has a pending posting question", () => {
  const latestEdit = { ...version, ...target, approval: "approved" }
  const view = render(report({ ...ready, latestEdit, posting }))
  expect(screen.getByRole("link", { name: "Review version 2" })).toHaveAttribute("data-variant", "outline")
  expect(screen.getByRole("button", { name: "I posted it" })).toHaveAttribute("data-variant", "default")
  expect(screen.getByRole("link", { name: "Edit text" })).toBeVisible()
  view.rerender(report({ ...newer, posting }))
  expect(screen.getByRole("link", { name: "Review version 3" })).toHaveAttribute("data-variant", "default")
})

it.each([["en", "Too many hashtags."], ["zh-HK", "主題標籤過多。"], ["zh-TW", "主題標籤過多。"]] as const)(
  "translates guardrail codes in %s while preserving the draft's free-text note", (locale, label) => {
    render(<StudioCampaignCard {...props} locale={locale}
      state={{ ...ready, version: { ...version, warnings: ["too_many_hashtags", "Check dates"] } }} />)
    expect(screen.getByText(label)).toBeVisible()
    expect(screen.getByText("Check dates")).toBeVisible()
    expect(screen.queryByText("too_many_hashtags")).toBeNull()
  })

it.each([["en", /booking method/i], ["zh-HK", /預約方式/], ["zh-TW", /預約方式/]] as const)(
  "points the editor to the missing booking method in %s", (locale, instruction) => {
    render(<StudioCampaignCard {...props} locale={locale}
      state={{ ...work, status: "needs_input", inputHint: "booking_method", usagePending: false }} />)
    expect(screen.getByRole("status")).toHaveTextContent(instruction)
  })

it("keeps a live V2 report correctable alongside a pending V3 reminder", () => {
  render(report({ ...newer, latestEdit: { ...newer.latestEdit, approval: "approved" },
    posting: { ...posting, versionId: "new-draft", versionNo: 3 },
    earlierReports: [{ ...posting, id: "41", status: "posted", reportedByMe: true, canReport: false }] }))
  expect(screen.getByText("Central · Instagram · Version 2")).toBeVisible()
  expect(screen.getByText("Posted · reported by you")).toBeVisible()
  expect(screen.getByText("Central · Instagram · Version 3")).toBeVisible()
  expect(screen.getByRole("button", { name: "I posted it" })).toBeEnabled()
  fireEvent.click(screen.getByRole("button", { name: "Correct report" }))
  expect(screen.getByRole("alert")).toHaveTextContent("Withdraw all posting reports for this task")
  expect(screen.getAllByRole("button", { name: "Check status" })).toHaveLength(1)
})

it("keeps V2 correctable while a V3 receipt permits only manual reporting", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ applicationId: "v3-report" }, { status: 201 }))
  vi.stubGlobal("fetch", fetcher)
  render(report({ ...newer, latestEdit: { ...newer.latestEdit, approval: "approved" },
    posting: { ...posting, status: "posted", reportedByMe: true, canReport: false },
    manualPosting: { ...target, versionNo: 3, versionId: "new-draft" } }))
  expect(screen.getByText("Posted · reported by you")).toBeVisible()
  expect(screen.getByText("Central · Instagram · Version 2")).toBeVisible()
  expect(screen.getByRole("button", { name: "Correct report" })).toBeEnabled()
  expect(screen.queryByText("Did you post this version?")).toBeNull()
  fireEvent.click(screen.getByText("Report posting"))
  expect(screen.getByText("Central · Instagram · Version 3")).toBeVisible()
  expect(screen.getAllByRole("button", { name: "Check status" })).toHaveLength(1)
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "I posted it" })) })
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/actions/task/applied",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ output_version_id: "new-draft" }) }))
})

it("warns and allows cancellation before withdrawing all reports, then refreshes the task", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ retracted: 2 }))
  vi.stubGlobal("fetch", fetcher)
  const view = render(report({ ...newer, posting: { ...posting, status: "posted", reportedByMe: true } }))
  expect(screen.getByText("Posted · reported by you")).toBeVisible()
  expect(screen.queryByText("Did you post this version?")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Correct report" }))
  expect(screen.getByRole("alert")).toHaveTextContent("Withdraw all posting reports for this task, including earlier versions?")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(fetcher).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Correct report" }))
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Withdraw reports" })) })
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/actions/task/applied", expect.objectContaining({ method: "DELETE" }))
  expect(onRefresh).toHaveBeenCalledOnce()
  view.rerender(report({ ...newer, posting: { ...posting, status: "unknown", canReport: false } }))
  expect(screen.getByText("Posting status unknown")).toBeVisible()
  expect(screen.queryByText("Report posting")).toBeNull()
})

it.each([["en", "Posted · reported by your team"], ["zh-HK", "已發佈 · 由團隊回報"], ["zh-TW", "已發布 · 由團隊回報"]] as const)(
  "keeps %s attribution visible without granting a viewer a write", (locale, label) => {
    const view = render(<StudioCampaignCard {...props} locale={locale} state={{ ...ready, command: undefined,
      posting: { ...posting, status: "posted" } }} />)
    expect(screen.getByText(label)).toBeVisible()
    expect(screen.queryByRole("button")).toBeNull()
    view.rerender(card({ ...ready, command: undefined, posting }))
    expect(screen.queryByText("Did you post this version?")).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()
  })

it("blocks disabled and offline writes and checks posting again without starting generation", () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true)
  const state = { ...newer, posting }
  const view = render(report(state, true))
  expect(screen.getByRole("button", { name: "I posted it" })).toBeDisabled()
  view.rerender(report(state))
  online.mockReturnValue(false)
  fireEvent(window, new Event("offline"))
  for (const name of ["I posted it", "Not yet", "Later", "Check status"]) {
    expect(screen.getByRole("button", { name })).toBeDisabled()
  }
  online.mockReturnValue(true)
  fireEvent(window, new Event("online"))
  fireEvent.click(screen.getByRole("button", { name: "Check status" }))
  expect(onRefresh).toHaveBeenCalledOnce()
  expect(props.onRetry).not.toHaveBeenCalled()
})

it("keeps the original usage check as the only Check status for an unsettled action", () => {
  render(report({ ...newer, posting, usagePending: true }))
  fireEvent.click(screen.getByRole("button", { name: "Check status" }))
  expect(props.onCheck).toHaveBeenCalledOnce()
  expect(onRefresh).not.toHaveBeenCalled()
})
