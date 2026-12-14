import type { CampaignCommand } from "./types";

// Match explicit ceilings, not a previous length, a price, a date or a word count.
const minimum = /(?:\b(?:no|not|never)\s+(?:under|fewer than|less than)|(?:不(?:要|可|得)?|唔好?|別|勿)(?:少於|低於))\s*$/i;
const strict = /\b(?:under|fewer than|less than)\s*$|(?:少於|低於)\s*$/i;
const inclusive = /(?:\b(?:at most|max(?:imum)?(?: of)?|up to|within|no more than|limit(?:ed)? to|do not exceed)|最多|不(?:要|可|得)?超過|唔好?超過|上限(?:為|係)?|控制在)\s*:?\s*$/i;
const suffix = /^\s*(?:以內|之內|內|以下|為限|上限|(?:max(?:imum)?|limit|or (?:less|fewer))\b)/i;

function maximum(text: string) {
  const normalized = text.normalize("NFKC").replace(/(\d),(?=\d{3}\b)/g, "$1");
  let limit: number | undefined;
  for (const match of normalized.matchAll(/(?<![\d.])([1-9]\d{0,4})\s*-?\s*(?:個?字(?:元)?|(?:characters?|chars?)\b)/giu)) {
    const before = normalized.slice(0, match.index);
    const after = normalized.slice(match.index + match[0].length);
    const n = Number(match[1]);
    if (minimum.test(before)) continue;
    if (strict.test(before) && n > 1) limit = n - 1;
    else if (inclusive.test(before) || suffix.test(after)) limit = n;
  }
  return limit;
}

export function campaignCharacterLimit(command: Pick<CampaignCommand, "refinement" | "brief" | "inheritedLimit">) {
  const request = command.refinement ?? "";
  const next = maximum(request);
  if (next !== undefined) return next;
  if (/不限字數|字數不限|(?:取消|移除)字數(?:限制|上限)|\b(?:no|remove (?:the )?)\s*(?:character|length) limit\b/i.test(request)) return;
  // A null override keeps a deliberately removed ceiling off during later refinements.
  return command.inheritedLimit === null ? undefined : command.inheritedLimit ?? maximum(command.brief.goal);
}
