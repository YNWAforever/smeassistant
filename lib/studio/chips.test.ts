import { describe, expect, it } from "vitest";

import { resolveStudioStarters } from "./chips";
import { studioText } from "./copy";

describe("Today → editable Studio starters", () => {
  const intents = [
    ["write_ig", "starter_ig"], ["reply_reviews", "starter_draft"], ["plan_week", "starter_week"],
  ] as const;
  for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
    const defaults = studioText(locale).empty.starters;
    for (const [askKey, canonical] of intents) {
      for (const fromBrief of [true, false]) {
        it(`keeps ${askKey} first and unique in ${locale}, briefing ${fromBrief}`, () => {
          const briefing = fromBrief ? [defaults[0], ...defaults.filter(chip => chip.id === canonical)] : undefined;
          const chips = resolveStudioStarters({ defaults, askKey, briefing });
          expect(chips[0].id).toBe(canonical);
          expect(chips.length).toBeLessThanOrEqual(3);
          expect(new Set(chips.map(chip => chip.id)).size).toBe(chips.length);
          expect(new Set(chips.map(chip => chip.label)).size).toBe(chips.length);
          expect(chips.some(chip => chip.id === "starter_ig")).toBe(true);
          if (askKey === "plan_week") {
            expect(chips[0].message).toMatch(/three priorities|三件事/i);
            expect(chips[0].message).toMatch(/seven days|七日|七天/i);
            expect(chips[0].message).toMatch(/date|日期/i);
          }
        });
      }
    }
  }

  it("uses Taiwan wording in the editable Taiwan Instagram request", () => {
    const [ig] = resolveStudioStarters({ defaults: studioText("zh-TW").empty.starters, askKey: "write_ig" });
    expect(ig.message).toContain("貼文");
    expect(ig.label + ig.message).not.toMatch(/今個星期|嘅/);
  });

  it("ranks the action before generic choices and ignores unknown query text", () => {
    const defaults = studioText("en").empty.starters;
    const action = { id: "action:one", label: "Review", message: "Review task" };
    const chips = resolveStudioStarters({ defaults, action, askKey: "unknown" });
    expect(chips.map(chip => chip.id)).toEqual(["action:one", "starter_ig", "starter_priorities"]);
    expect(resolveStudioStarters({ defaults, action, askKey: "plan_week" }).map(c => c.id))
      .toEqual(["starter_week", "action:one", "starter_ig"]);
  });

  it("normalizes old Ask aliases before comparing ids and visible labels", () => {
    const defaults = studioText("en").empty.starters;
    const chips = resolveStudioStarters({
      defaults, askKey: "reply_reviews",
      briefing: [
        { id: "ask:reply_reviews", label: "Reply", message: "Reviews" },
        { id: "ask:write_ig", label: "Instagram", message: "Post" },
        { id: "other", label: "Draft a review reply", message: "Other" },
        defaults[0],
      ],
    });
    expect(chips.map(chip => chip.id)).toEqual(["starter_draft", "starter_ig", "starter_priorities"]);
  });
});

const STARTERS = [
  { id: "starter_priorities", label: "What should I do first?", message: "What should I do first?" },
  { id: "starter_ig", label: "Plan this week's IG post", message: "Plan it without inventing facts." },
];

describe("Instagram in the briefing", () => {
  it("prepends Instagram when the briefing did not provide it", () => {
    const result = resolveStudioStarters({ defaults: STARTERS, briefing: [{ id: "briefing", label: "Briefing chip", message: "Briefing" }] });
    expect(result.map((chip) => chip.id)).toEqual(["starter_ig", "briefing"]);
    expect(result[0]).toEqual(STARTERS[1]);
  });

  it("leaves an existing starter in place and never duplicates it", () => {
    const existing = [{ id: "starter_ig", label: "Already here", message: "Existing" }];
    expect(resolveStudioStarters({ defaults: STARTERS, briefing: existing })).toEqual(existing);
  });

  it("keeps the briefing when the localized Instagram starter is missing", () => {
    const chips = [{ id: "briefing", label: "Briefing chip", message: "Briefing" }];
    const result = resolveStudioStarters({ defaults: [], briefing: chips });
    expect(result).toEqual(chips);
    expect(result).not.toBe(chips);
  });
});
