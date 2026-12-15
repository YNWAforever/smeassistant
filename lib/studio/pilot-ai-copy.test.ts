import { describe, expect, it } from "vitest";
import { studioCampaignCopy } from "@/lib/copy-studio-campaign";
import { normaliseStudioErrorCode, isRetryableStudioFailure } from "./client";
import { studioText } from "./copy";
import { isRetryableStudioError, STUDIO_ERROR_STATUS } from "./errors";

const expected = {
  en: "AI drafting is paused while we check the last request. You can still open saved work.",
  "zh-HK": "AI 草稿暫時停用，等我哋核對上一次請求。你仍然可以開啟已儲存的內容。",
  "zh-TW": "AI 草稿暫時停用，我們正在核對上一次請求。您仍然可以開啟已儲存的內容。",
} as const;

describe("accounting pending notice", () => {
  it("is localized and non-retryable in Studio and campaign UI", () => {
    expect(normaliseStudioErrorCode("ai_accounting_pending")).toBe("ai_accounting_pending");
    expect(STUDIO_ERROR_STATUS.ai_accounting_pending).toBe(503);
    expect(isRetryableStudioError("ai_accounting_pending")).toBe(false);
    expect(isRetryableStudioFailure("ai_accounting_pending")).toBe(false);
    for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
      expect(studioText(locale).errors.ai_accounting_pending).toBe(expected[locale]);
      expect(studioCampaignCopy[locale].accountingPending).toBe(expected[locale]);
    }
  });
});
