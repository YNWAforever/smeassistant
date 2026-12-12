import type { PrototypeLocale } from "@/lib/copy";
import type { SourceFix } from "@/lib/workspace/results-next-step";
import type { ModuleStateKey } from "@/lib/workspace/module-states";

/**
 * Copy for the Results next-step card and Today's scan-age note (owner-journey
 * QA F-06, F-07). en, zh-HK (Hong Kong written Chinese) and zh-TW (Taiwan usage).
 */
export interface ResultsNextCopy {
  eyebrow: string;
  lastScan: string;
  age: { days: string; weeks: string; months: string; today: string };
  staleTitle: string;
  staleBody: string;
  freshTitle: string;
  gapsTitle: string;
  gapsLead: string;
  sources: Record<ModuleStateKey, string>;
  fixes: Record<SourceFix, string>;
  fixLink: string;
  upgrade: string;
  upgradeLink: string;
  askOwner: string;
  todayNote: string;
  todayLink: string;
}

export const resultsNextCopy: Record<PrototypeLocale, ResultsNextCopy> = {
  en: {
    eyebrow: "Next step",
    lastScan: "Last scan: {date} ({age})",
    age: { days: "{n} days ago", weeks: "{n} weeks ago", months: "{n} months ago", today: "today" },
    staleTitle: "This scan may be out of date",
    staleBody: "Things may have changed since then. A new scan shows where the shop stands now and lets you compare.",
    freshTitle: "Scan again to see what changed",
    gapsTitle: "What we couldn't check",
    gapsLead: "Each of these lowers coverage, not the score.",
    sources: { google_business: "Google Business Profile", instagram: "Instagram", website: "Website", search_ai: "Google Search and AI answers" },
    fixes: {
      add_instagram: "Add your Instagram account so the next scan can check it.",
      connect_google: "Connect Google so the next scan can read your profile.",
      google_connected: "Google is connected now, so the next scan can read your profile.",
      add_website: "No website was given for this scan. Ask Fimmick to add it before the next scan.",
      next_scan: "We'll try again on the next scan.",
    },
    fixLink: "Open connections",
    upgrade: "Scanning again is part of the Growth plan.",
    upgradeLink: "See the Growth plan",
    askOwner: "Ask the shop owner to scan again.",
    todayNote: "Based on the scan from {date} ({age}).",
    todayLink: "Check Results",
  },
  "zh-HK": {
    eyebrow: "下一步",
    lastScan: "上次掃描：{date}（{age}）",
    age: { days: "{n} 日前", weeks: "{n} 星期前", months: "{n} 個月前", today: "今日" },
    staleTitle: "呢次掃描可能已經過時",
    staleBody: "由嗰陣到而家可能已經有變。再掃一次就知舖頭而家嘅情況，亦可以同上次比較。",
    freshTitle: "再掃一次，睇吓有咩轉變",
    gapsTitle: "今次未能檢查嘅地方",
    gapsLead: "呢啲只會降低覆蓋率，唔會拉低分數。",
    sources: { google_business: "Google 商家檔案", instagram: "Instagram", website: "網站", search_ai: "Google 搜尋同 AI 答案" },
    fixes: {
      add_instagram: "加入你嘅 Instagram 帳戶，下次掃描就可以檢查。",
      connect_google: "連接 Google，下次掃描就讀到你嘅商家檔案。",
      google_connected: "Google 已經連接好，下次掃描就讀到你嘅商家檔案。",
      add_website: "今次掃描冇提供網站。請 Fimmick 喺下次掃描前加入。",
      next_scan: "下次掃描會再試。",
    },
    fixLink: "打開連接設定",
    upgrade: "再次掃描係增長方案嘅功能。",
    upgradeLink: "睇增長方案",
    askOwner: "請店主再掃一次。",
    todayNote: "根據 {date}（{age}）嘅掃描。",
    todayLink: "睇成效",
  },
  "zh-TW": {
    eyebrow: "下一步",
    lastScan: "上次掃描：{date}（{age}）",
    age: { days: "{n} 天前", weeks: "{n} 週前", months: "{n} 個月前", today: "今天" },
    staleTitle: "這次掃描可能已經過時",
    staleBody: "從那時到現在可能已經有變化。再掃描一次就能知道店裡現在的狀況，也能和上次比較。",
    freshTitle: "再掃描一次，看看有什麼變化",
    gapsTitle: "這次沒能檢查的地方",
    gapsLead: "這些只會降低涵蓋率，不會拉低分數。",
    sources: { google_business: "Google 商家檔案", instagram: "Instagram", website: "網站", search_ai: "Google 搜尋與 AI 答案" },
    fixes: {
      add_instagram: "加入你的 Instagram 帳號，下次掃描就能檢查。",
      connect_google: "連結 Google，下次掃描就能讀取你的商家檔案。",
      google_connected: "Google 已經連結，下次掃描就能讀取你的商家檔案。",
      add_website: "這次掃描沒有提供網站。請 Fimmick 在下次掃描前加入。",
      next_scan: "下次掃描會再試一次。",
    },
    fixLink: "打開連結設定",
    upgrade: "再次掃描是成長方案的功能。",
    upgradeLink: "查看成長方案",
    askOwner: "請店主再掃描一次。",
    todayNote: "根據 {date}（{age}）的掃描。",
    todayLink: "查看成效",
  },
};
