import { describe, expect, it } from "vitest";
import { copy } from "@/lib/copy";
import { TEMPLATES } from "@/lib/workspace/templates";

// QA F-15: the owner workspace speaks Cantonese (確認呢一版, 唔啱，改返), so
// task text in zh-HK must not switch to formal written Chinese.
const FORMAL_ONLY = /的|甚麼|哪裡|如何|沒有|在你|及其|以便|供你|審閱/;

describe("zh-HK task wording", () => {
  it.each(TEMPLATES)("$key reads as Cantonese", (t) => {
    for (const text of [t.title, t.summary, t.workflow, t.outcome]) expect(text["zh-HK"]).not.toMatch(FORMAL_ONLY);
  });

  it("the zh-HK dictionary uses the same titles the actions store", () => {
    for (const t of TEMPLATES) {
      const entry = (copy["zh-HK"].workspace.templates as Record<string, { title: string; summary: string; workflow: string } | undefined>)[t.key];
      if (!entry) continue;
      expect(entry.title).toBe(t.title["zh-HK"]);
      expect(entry.summary).toBe(t.summary["zh-HK"]);
      expect(entry.workflow).toBe(t.workflow["zh-HK"]);
    }
  });
});
