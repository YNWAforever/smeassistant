import type { PrototypeLocale } from "@/lib/copy";

export const scanEntryCopy = {
  en: { wrongBusiness: "Wrong business? Search again" },
  "zh-HK": { wrongBusiness: "不是這間商戶？重新搜尋" },
  "zh-TW": { wrongBusiness: "不是這家店家？重新搜尋" },
} satisfies Record<PrototypeLocale, { wrongBusiness: string }>;
