import "server-only";

import type { MailOutboxRepository } from "@/lib/repositories/mail-outbox";
import type { WeeklyTaskRepository } from "@/lib/repositories/weekly-tasks";
import type { ExecutionBudget } from "@/lib/jobs/execution-budget";

import { enqueueWeeklyTask } from "./enqueue-weekly-task";
import { weeklyExpiresAt, weeklySendDue, weeklyWeekLabel } from "./weekly-schedule";

/**
 * How many owners one tick may consider. The default covers the pilot many
 * times over; an operator can raise it for a larger cohort, and it is capped so
 * a typo cannot turn one tick into an unbounded scan of every opted-in member.
 */
export const WEEKLY_DEFAULT_BATCH = 200;
export const WEEKLY_MAX_BATCH = 1000;

export function weeklyBatchLimit(value: string | undefined): number {
  const parsed = Number.parseInt((value ?? "").trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return WEEKLY_DEFAULT_BATCH;
  return Math.min(parsed, WEEKLY_MAX_BATCH);
}

/**
 * Phase 21: one weekly pass that decides whom to mail and what to name.
 *
 * The pass is deliberately narrow. It runs only when `WEEKLY_TASK_MAIL_ENABLED`
 * is exactly "1" -- an unset, blank or misspelled value means nobody is mailed
 * -- and only during the Monday 09:00 hour in the report timezone. Everything
 * else (availability, opt-in, membership, the pilot arm, the allowlist) is
 * decided per owner by `enqueueWeeklyTask` from the same facts the sender
 * re-reads before sending.
 *
 * A failure on one owner must not stop the batch: it is counted, not thrown,
 * because the cron tick's other steps still have to run. The outbox's
 * per-owner-per-week uniqueness makes a re-run of the same week a no-op.
 */
export interface SendWeeklyTasksDeps {
  now: () => Date;
  env: Record<string, string | undefined>;
  repo: Pick<MailOutboxRepository, "memberFacts" | "insert">;
  tasks: Pick<WeeklyTaskRepository, "optIns" | "pickFor">;
  /** Bounded so one tick cannot enqueue an unbounded cohort. */
  batchLimit?: number;
  /**
   * The cron tick's shared budget. The pass stops between owners once less than
   * a second remains, so it can never starve the mail-delivery step that has to
   * run in the same request.
   */
  budget?: ExecutionBudget;
}

export interface WeeklyRunSummary {
  state: "disabled" | "not_due" | "ran";
  considered: number;
  enqueued: number;
  /** Rows written as `held` (a reason to explain, never a send). */
  held: number;
  failed: number;
  /** True when the tick's budget ran out before every opted-in owner was considered. */
  deferred: boolean;
}

export async function sendWeeklyTaskMail(deps: SendWeeklyTasksDeps): Promise<WeeklyRunSummary> {
  if (deps.env.WEEKLY_TASK_MAIL_ENABLED?.trim() !== "1") {
    return { state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false };
  }
  const now = deps.now();
  if (!weeklySendDue(now)) return { state: "not_due", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false };

  const week = weeklyWeekLabel(now);
  const expiresAt = weeklyExpiresAt(now);
  const optIns = await deps.tasks.optIns(deps.batchLimit ?? weeklyBatchLimit(deps.env.WEEKLY_TASK_MAIL_BATCH));

  const seen = new Set<string>();
  let enqueued = 0;
  let held = 0;
  let failed = 0;
  let deferred = false;
  for (const optIn of optIns) {
    // One email per owner even if the query returned them through several
    // shops; the outbox index enforces the same rule underneath.
    if (seen.has(optIn.userId)) continue;
    // Stop before starting an owner we cannot finish: the next Monday tick is
    // 5 minutes away and the same week's rows are deduped anyway, while the
    // delivery step later in this request must still get its share.
    if (deps.budget && (deps.budget.remainingMs() < 1000 || deps.budget.signal.aborted)) {
      deferred = true;
      break;
    }
    seen.add(optIn.userId);
    try {
      const candidate = await deps.tasks.pickFor(optIn.userId);
      const result = await enqueueWeeklyTask(
        { repo: deps.repo, env: deps.env },
        {
          userId: optIn.userId,
          week,
          expiresAt,
          // The task's own shop decides the language; the member's switch panel
          // locale is only a fallback for the no-task case (which sends nothing).
          locale: candidate?.locale ?? optIn.locale ?? "zh-HK",
          choice: candidate?.choice ?? null,
        },
      );
      if (result.inserted) enqueued += 1;
      if (result.held) held += 1;
    } catch {
      failed += 1;
    }
  }
  return { state: "ran", considered: seen.size, enqueued, held, failed, deferred };
}
