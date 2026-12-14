import { describe, expect, it } from "vitest";

import { infoZhHK } from "./copy-public-info";

describe("public info copy", () => {
  it("writes the zh-HK Trust line about AI apps in written Chinese, not colloquial Cantonese", () => {
    const line = infoZhHK.trust.retention.aiApps;
    expect(line).not.toMatch(/[佢嘅喺咗嗰唔哋]/);
    expect(line).toBe("如果你連接 AI 應用程式，其讀取的資料受該 AI 公司自己的條款約束。你隨時可以在設定中中斷連接。");
  });
});
