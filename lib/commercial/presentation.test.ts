import { afterEach, describe, expect, it, vi } from "vitest";

import { allowanceText, contactHrefFor, publicBilling, validatedContactHref } from "./presentation";

describe("allowanceText", () => {
  it("names the free workspace allowance for lite", () => {
    expect(allowanceText("en", "lite")).toBe("Free workspace: 3 approved deliveries a month");
  });

  it("says unlimited for paid, in the requested locale", () => {
    expect(allowanceText("zh-HK", "paid")).toBe("每月次數不限");
  });
});

describe("contactHrefFor", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is null when the market has no configured contact channel", () => {
    expect(contactHrefFor("hk")).toBeNull();
  });

  it("is the market's first configured contact channel", () => {
    vi.stubEnv("NEXT_PUBLIC_HK_WHATSAPP_NUMBER", "+85291234567");
    expect(contactHrefFor("hk")).toBe("https://wa.me/85291234567");
  });

  it("QA18 validates market contact destinations and marks a missing gate blocked", () => {
    expect(validatedContactHref("hk", "https://wa.me/85291234567")).toBe("https://wa.me/85291234567");
    expect(validatedContactHref("tw", "https://line.me/R/ti/p/@fixture")).toBe("https://line.me/R/ti/p/@fixture");
    expect(validatedContactHref("hk", "https://line.me/R/ti/p/@fixture")).toBeNull();
    expect(validatedContactHref("tw", "https://wa.me/85291234567")).toBeNull();
    expect(validatedContactHref("hk", "tel:+85291234567")).toBe("tel:+85291234567");
    expect(validatedContactHref("tw", "mailto:hello@tw.example")).toBe("mailto:hello@tw.example");
    expect(validatedContactHref("hk", "javascript:alert(1)")).toBeNull();
    expect(publicBilling().contactGate).toEqual({ hk: "blocked", tw: "blocked" });
    vi.stubEnv("NEXT_PUBLIC_HK_WHATSAPP_NUMBER", "+85291234567");
    expect(publicBilling().contactHref).toEqual({ hk: "https://wa.me/85291234567", tw: null });
    expect(publicBilling().contactGate).toEqual({ hk: "ready", tw: "blocked" });
  });
});
