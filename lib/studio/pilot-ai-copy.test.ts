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

const providerNotices = {
  ai_allowance_exhausted: {
    en: "The AI service's usage allowance is exhausted. Your conversation is unchanged. Try again later or ask an administrator to review the allowance.",
    "zh-HK": "AI 服務嘅用量額度已用完，對話內容沒有改變。請稍後再試，或者請管理員檢查額度。",
    "zh-TW": "AI 服務的使用額度已用完，對話內容沒有改變。請稍後再試，或請管理員檢查額度。",
  },
  ai_rate_limited: {
    en: "The AI service is handling too many requests right now. Your conversation is unchanged. Wait a moment and try again.",
    "zh-HK": "AI 服務而家收到太多請求，對話內容沒有改變。請稍等片刻再試。",
    "zh-TW": "AI 服務目前收到太多請求，對話內容沒有改變。請稍等片刻再試。",
  },
  ai_configuration: {
    en: "AI drafting is unavailable because the service configuration needs attention. Your conversation is unchanged. Ask an administrator to check it.",
    "zh-HK": "AI 服務設定需要處理，暫時未能起草，對話內容沒有改變。請管理員檢查設定。",
    "zh-TW": "AI 服務設定需要處理，暫時無法起草，對話內容沒有改變。請管理員檢查設定。",
  },
  ai_unavailable: {
    en: "The AI provider is unavailable right now. Your conversation is unchanged. Try again shortly.",
    "zh-HK": "AI 供應商暫時無法使用，對話內容沒有改變。請稍後再試。",
    "zh-TW": "AI 供應商暫時無法使用，對話內容沒有改變。請稍後再試。",
  },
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

  it("localizes each durable provider category and exposes retry only for transient ones", () => {
    for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
      for (const [code, notices] of Object.entries(providerNotices)) {
        expect(normaliseStudioErrorCode(code)).toBe(code);
        expect(studioText(locale).errors[code as keyof typeof providerNotices]).toBe(notices[locale]);
      }
    }
    expect(STUDIO_ERROR_STATUS.ai_allowance_exhausted).toBe(503);
    expect(STUDIO_ERROR_STATUS.ai_rate_limited).toBe(429);
    expect(STUDIO_ERROR_STATUS.ai_configuration).toBe(503);
    expect(STUDIO_ERROR_STATUS.ai_accounting_pending).toBe(503);
    expect(isRetryableStudioError("ai_allowance_exhausted")).toBe(false);
    expect(isRetryableStudioError("ai_rate_limited")).toBe(true);
    expect(isRetryableStudioError("ai_configuration")).toBe(false);
    expect(isRetryableStudioError("ai_unavailable")).toBe(true);
    expect(isRetryableStudioError("ai_accounting_pending")).toBe(false);
    expect(isRetryableStudioFailure("ai_rate_limited")).toBe(true);
    expect(isRetryableStudioFailure("ai_allowance_exhausted")).toBe(false);
    expect(isRetryableStudioFailure("ai_configuration")).toBe(false);
  });
});
