import type { StudioPromptChip } from "./types";

export const STUDIO_STARTER_LIMIT = 3;

const goals = new Map([
  ["write_ig", "starter_ig"],
  ["reply_reviews", "starter_draft"],
  ["plan_week", "starter_week"],
]);

export function studioGoalId(askKey?: string) {
  return goals.get(askKey ?? "");
}

export type StarterInput = {
  defaults: readonly StudioPromptChip[];
  briefing?: readonly StudioPromptChip[];
  askKey?: string;
  /** Explicitly authorized contextual question, e.g. an action revision. */
  question?: StudioPromptChip | null;
  action?: StudioPromptChip | null;
};

/** The same canonical id represents a goal whether it came from Today or the briefing. */
export function resolveStudioStarters({ defaults, briefing, askKey, question, action }: StarterInput): StudioPromptChip[] {
  const explicit = studioGoalId(askKey);
  const context = briefing?.length ? briefing : defaults;
  const result: StudioPromptChip[] = [];
  for (const chip of [
    defaults.find(item => item.id === explicit) ?? question,
    action,
    context.find(item => item.id === "starter_ig") ?? defaults.find(item => item.id === "starter_ig"),
    ...context,
  ]) {
    if (!chip) continue;
    const id = studioGoalId(chip.id.replace(/^ask:/, "")) ?? chip.id;
    if (result.some(item => item.id === id || item.label === chip.label)) continue;
    result.push(id === chip.id ? chip : { ...chip, id });
    if (result.length === STUDIO_STARTER_LIMIT) break;
  }
  return result;
}
