import type { PrototypeLocale } from "@/lib/copy";

export const unlockConsentCopy = {
  en: { policy: "Privacy policy · version {version}", stale: "The privacy policy has changed. Review the current policy and choose your permissions again before unlocking." },
  "zh-HK": { policy: "私隱政策 · 版本 {version}", stale: "私隱政策已更新。請先閱讀最新政策，再重新選擇授權，然後解鎖報告。" },
  "zh-TW": { policy: "隱私政策 · 版本 {version}", stale: "隱私政策已更新。請先閱讀最新政策，再重新選擇授權，然後解鎖報告。" },
} satisfies Record<PrototypeLocale, { policy: string; stale: string }>;
