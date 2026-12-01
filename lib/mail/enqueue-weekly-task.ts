import "server-only";

import type { MailOutboxRepository, OutboxInsert } from "@/lib/repositories/mail-outbox";
import { completionId } from "@/lib/workspace/completion-id";

import { mailAvailability, parseRecipientAllowlist } from "./availability";
import { decideRecipient, type MailKind } from "./decide";

/**
 * Phase 21: enqueue one owner's weekly task email.
 *
 * Unlike scan mail there is no scan job and no workspace-wide "allow this kind"
 * toggle. The one thing this function must get right is that an owner with
 * several shops still gets a single email per week: the row is keyed on the
 * (userId, week) pair both by its deterministic id and by the partial unique
 * index, and the chosen task's workspace owns the row.
 *
 * Enqueue-time eligibility is decided from the same facts the sender re-reads
 * at send time (`memberFacts`), so an obviously ineligible member is stored
 * `held` with its reason instead of sitting in the queue.
 */
export type Locale = "en" | "zh-HK" | "zh-TW";

export interface WeeklyTaskChoice {
  workspaceId: string;
  businessName: string;
  actionId: string;
  /** The action's title already resolved into the member's language. */
  taskTitle: string;
  /** Locale-less action path; the sender prefixes the row's locale. */
  taskPath: string;
}

export interface EnqueueWeeklyTaskInput {
  userId: string;
  /** ISO week label from weekly-schedule.ts, e.g. "2026-W47". */
  week: string;
  /** The row dies at the end of its own week (weekly-schedule.ts::weeklyExpiresAt). */
  expiresAt: Date;
  locale: Locale;
  /** Null when this owner has no qualifying task this week: then nothing is enqueued. */
  choice: WeeklyTaskChoice | null;
}

export interface EnqueueWeeklyTaskDeps {
  repo: Pick<MailOutboxRepository, "memberFacts" | "insert">;
  env?: Record<string, string | undefined>;
  /** The scheduled pass rechecks its deadline after the member lookup. */
  beforeInsert?: () => void;
}

const KIND: MailKind = "weekly_task";

export interface EnqueueWeeklyTaskResult {
  /** True when a row was written; false when there was no task or the week already had one. */
  inserted: boolean;
  /** True when that row was stored `held` (a reason to explain, never a send). */
  held: boolean;
}

export async function enqueueWeeklyTask(
  deps: EnqueueWeeklyTaskDeps,
  input: EnqueueWeeklyTaskInput,
): Promise<EnqueueWeeklyTaskResult> {
  // No open task means no email at all. An empty "nothing to do this week"
  // message would train owners to ignore the one that matters.
  if (!input.choice) return { inserted: false, held: false };
  const env = deps.env ?? process.env;
  const facts = await deps.repo.memberFacts(input.userId, input.choice.workspaceId, KIND);
  const decision = decideRecipient(facts, {
    availability: mailAvailability(env),
    allowlist: parseRecipientAllowlist(env.MAIL_RECIPIENT_ALLOWLIST),
  });

  const row: OutboxInsert = {
    id: completionId("mail", input.choice.workspaceId, input.week, KIND, input.userId),
    workspace_id: input.choice.workspaceId,
    user_id: input.userId,
    job_id: null,
    kind: KIND,
    // A held row never sends, so it must not keep a copy of the address.
    to_address: decision.state === "queued" ? facts.address : null,
    locale: input.locale,
    state: decision.state,
    hold_reason: decision.state === "held" ? decision.reason : null,
    payload: {
      businessName: input.choice.businessName,
      taskTitle: input.choice.taskTitle,
      taskPath: input.choice.taskPath,
      weekLabel: input.week,
    },
    dedupe_key: input.week,
    expires_at: input.expiresAt,
  };
  deps.beforeInsert?.();
  const inserted = (await deps.repo.insert([row])) > 0;
  return { inserted, held: inserted && decision.state === "held" };
}
