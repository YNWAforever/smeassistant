import { expect, it } from "vitest";
import { campaignCharacterLimit } from "./campaign-length";

it.each([
  ["連標籤全篇控制在 120 字以內，加兩個 emoji", 120],
  ["上版有174字，請精簡到120字之內，連空格都要計。", 120],
  ["請不要超過１２０個字元。", 120],
  ["不超過 100 字", 100],
  ["最多90字", 90],
  ["Under 120 characters including hashtags", 119],
  ["No more than 120 chars.", 120],
  ["Use 120 characters or fewer", 120],
  ["120-character limit", 120],
  ["at most 1,200 characters", 1200],
  ["HK$88 lunch, 2 emoji, 3 hashtags, 120 words", undefined],
  ["More than 100 characters", undefined],
  ["No fewer than 120 characters", undefined],
  ["No less than 120 characters", undefined],
  ["不少於120字", undefined],
  ["不低於120個字", undefined],
  ["唔好少於120字", undefined],
  ["The last version had 174 characters.", undefined],
  ["原本有174字，請寫短啲", undefined],
  ["至少120字", undefined],
  ["120 字以內，改到 90 字以內", 90],
] as const)("uses only explicit character ceilings in %s", (refinement, expected) => {
  expect(campaignCharacterLimit({ refinement, brief: { goal: "Lunch" } })).toBe(expected);
});

it("uses the goal unless a refinement supplies a new maximum", () => {
  const brief = { goal: "Invite locals in at most 120 characters" };
  expect(campaignCharacterLimit({ brief, refinement: "Friendlier" })).toBe(120);
  expect(campaignCharacterLimit({ brief, refinement: "Max 150 characters" })).toBe(150);
  expect(campaignCharacterLimit({ brief, refinement: "Friendlier", inheritedLimit: 90 })).toBe(90);
  expect(campaignCharacterLimit({ brief, refinement: "改為150字內", inheritedLimit: 90 })).toBe(150);
  expect(campaignCharacterLimit({ brief, refinement: "不限字數", inheritedLimit: 90 })).toBeUndefined();
});
