import type { LocalizedText } from "@/lib/domain";
import type { AuditEvent } from "./audit";

/** A successful copy or an initiated pilot download. Posting requires a human report. */
export const COPY_FOLLOW_UP_EVENT = "action.copy_follow_up_recorded" satisfies AuditEvent;
export type CopyFollowUpDecision = "pending" | "not_yet" | "later";
export const campaignPostingCopy = {
  en: {
    title: "Did you post this version?", posted: "I posted it", reported: "Posted · reported by you",
    team: "Posted · reported by your team", unknown: "Posting status unknown", all: "All locations",
    version: "Version {n}", google: "Google Business", instagram: "Instagram", dismissed: "Reminder dismissed.",
    stale: "This answer has changed. Checking the latest status…",
    manual: "Report posting", withdraw: "Withdraw reports", cancel: "Cancel",
    undo: "Correct report", confirm: "Withdraw all posting reports for this task, including earlier versions?",
  },
  "zh-HK": {
    title: "呢個版本發佈咗未？", posted: "我發佈咗", reported: "已發佈 · 由你回報",
    team: "已發佈 · 由團隊回報", unknown: "未知道有冇發佈", all: "所有分店",
    version: "第 {n} 版", google: "Google 商家", instagram: "Instagram", dismissed: "已關閉提醒。",
    stale: "回覆已經改咗，正在查看最新狀態…",
    manual: "回報發佈情況", withdraw: "撤回回報", cancel: "取消",
    undo: "更正回報", confirm: "要撤回呢項任務嘅所有發佈回報，包括之前嘅版本？",
  },
  "zh-TW": {
    title: "這個版本已發布了嗎？", posted: "我已發布", reported: "已發布 · 由你回報",
    team: "已發布 · 由團隊回報", unknown: "發布狀態未知", all: "所有分店",
    version: "第 {n} 版", google: "Google 商家", instagram: "Instagram", dismissed: "已關閉提醒。",
    stale: "回覆已變更，正在查詢最新狀態…",
    manual: "回報發布情況", withdraw: "撤回回報", cancel: "取消",
    undo: "更正回報", confirm: "要撤回這項任務的所有發布回報，包含先前的版本嗎？",
  },
} as const;
export interface HomeCopyFollowUp {
  mode?: "copy" | "export";
  campaignChannel?: "instagram" | "google" | null;
  locationName?: string | null;
  id: string;
  workspaceId: string;
  actionId: string;
  locationId: string | null;
  versionId: string;
  versionNo: number;
  title: LocalizedText;
  canRecord: boolean;
}
export const copyFollowUpCopy = {
  en: { title: "Have you posted it?", body: "You copied this text. Tell us when you have put it up.", laterSaved: "Okay, we will ask again tomorrow.", posted: "Posted it", notYet: "Not yet", later: "Later", saved: "Noted. Your other task is ready on Today.", failed: "Could not save that answer. Try again.", unavailable: "Text copied. We could not save the reminder; you can still open this draft from Tasks." },
  "zh-HK": { title: "你貼咗未？", body: "你複製咗呢段文字，貼好就話我知。", laterSaved: "好，聽日再提你。", posted: "貼咗", notYet: "未貼", later: "遲啲", saved: "記低咗，可以睇返今日要做嘅嘢。", failed: "未記低到，再試一次。", unavailable: "文字複製咗，但未記低到提醒；你可以喺待辦開返張稿。" },
  "zh-TW": { title: "你貼上了嗎？", body: "你複製了這段文字，貼好後告訴我們。", laterSaved: "好，明天再提醒你。", posted: "貼好了", notYet: "還沒貼", later: "晚點", saved: "記下了，可以繼續看今天的事。", failed: "還沒存到，請再試一次。", unavailable: "文字已複製，但提醒未儲存；你仍可從待辦開啟草稿。" },
} as const;
