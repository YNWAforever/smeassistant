import { NextResponse } from "next/server";
import { getPool } from "@/lib/db/client";
import { authorizeCronRequest, cronUnauthorizedResponse } from "@/lib/security/cron-auth";
import { notifyDueSchedules } from "@/lib/scan/notify-due-schedules";
import { schedulerRepository } from "@/lib/repositories/scheduler";
import { reconcileWorkspaceScans } from "@/lib/workspace/completion";
import { applicationRepository } from "@/lib/repositories/applications";
import { verificationRepository } from "@/lib/repositories/verification";
import { recordApplication } from "@/lib/workspace/applications";
import { recordNeonEvent } from "@/lib/workspace/audit";
import { runWebsiteVerification } from "@/lib/verify/website-sweep";
import { dispatchScanProcessWithinBudget } from "@/lib/scan/dispatch-process";
import { assertExecutionBudget, createExecutionBudget, withExecutionBudget, type ExecutionBudget } from "@/lib/jobs/execution-budget";
import { deadLetterRepository } from "@/lib/repositories/dead-letter";
import { pauseState, logPauseRefusal } from "@/lib/budgets/pause";
import { mailOutboxRepository } from "@/lib/repositories/mail-outbox";
import { deliverMail, type DeliverMailSummary } from "@/lib/mail/deliver";
import { sendWeeklyTaskMail, type WeeklyRunSummary } from "@/lib/mail/send-weekly-tasks";
import { weeklyTaskRepository } from "@/lib/repositories/weekly-tasks";
import { createMailTransport } from "@/lib/mail/transport";

export const maxDuration = 60;

const RECLAIM_BATCH_LIMIT = 20;
/** Bounds one tick's auto-close work (P3.5b), like the reclaim batch. */
const AUTO_CLOSE_BATCH_LIMIT = 20;
/**
 * Bounds ONE tick rather than rationing throughput: this is the only concern
 * here that fetches customer infrastructure, and the five fetches run in
 * parallel under runWebsiteChecks' 5s timeout, so the cap is about not
 * spending the route's 60s budget, not about how much work gets done per day.
 */
const VERIFY_LOCATION_LIMIT = 5;
/** Keep time for the shared sender even when a weekly lookup or insert runs slowly. */
const MAIL_DELIVERY_RESERVE_MS = 5_000;

function logFailure(step: string, cause: unknown) {
  console.error(`[cron/dispatch] ${step} failed`, {
    category: "cron_dispatch_step_failed",
    step,
    message: cause instanceof Error ? cause.message : "unknown",
  });
}

function summarizeByStatus(results: { status: string }[]): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const result of results) {
    summary[result.status] = (summary[result.status] ?? 0) + 1;
  }
  return summary;
}

/**
 * The one retained scheduler (design doc: docs/superpowers/specs/2026-09-13-scan-scheduler-trigger-design.md).
 * Every 5 minutes: notify due schedules (never auto-dispatch -- the owner
 * still clicks "Rescan now"), kick off reprocessing for abandoned scans,
 * close scans stuck after three attempts past the 24-hour release window, and
 * reconcile workspace-completion effects that never ran. Each concern is
 * isolated so one failing does not block the others.
 */
export async function POST(request: Request): Promise<Response> {
  if (!authorizeCronRequest(request)) return cronUnauthorizedResponse();
  const budget = createExecutionBudget();
  try { return await withExecutionBudget(budget, () => dispatchTick(budget)); }
  finally { budget.dispose(); }
}

async function dispatchTick(budget: ExecutionBudget): Promise<Response> {
  const deferredSteps: string[] = [];
  const failure = (step: string, cause: unknown) => {
    if (budget.remainingMs() <= 0 || budget.signal.aborted) deferredSteps.push(step);
    else logFailure(step, cause);
  };

  let notified = { due: 0, notified: 0 };
  try {
    assertExecutionBudget(budget);
    notified = await notifyDueSchedules(new Date().toISOString());
  } catch (cause) {
    failure("notify_due_schedules", cause);
  }

  let reclaimCandidates = 0;
  if (pauseState().scans) {
    // P3.5d: claims would all be refused while paused; do not spend 20
    // function calls finding that out. Auto-close and reconcile still run.
    logPauseRefusal("retry_claim");
  } else {
    try {
      assertExecutionBudget(budget);
      const jobIds = await schedulerRepository().claimableJobIds(RECLAIM_BATCH_LIMIT);
      reclaimCandidates = jobIds.length;
      const origin = process.env.APP_ORIGIN;
      if (origin) {
        for (const jobId of jobIds) {
          assertExecutionBudget(budget);
          try { await dispatchScanProcessWithinBudget(jobId); }
          catch (cause) { failure("reclaim_dispatch", cause); assertExecutionBudget(budget); }
        }
      } else if (jobIds.length > 0) {
        logFailure("reclaim_abandoned_scans", new Error("APP_ORIGIN not configured -- found eligible jobs but could not dispatch any"));
      }
    } catch (cause) {
      failure("reclaim_abandoned_scans", cause);
    }
  }

  // P3.5b: scans that used all three attempts and sat past the 24-hour
  // release window are closed as failed, so no owner watches a spinner
  // forever. Before reconcile, so a workspace job closed here gets its
  // scan.failed notification in this same tick.
  let autoClosed = 0;
  try {
    assertExecutionBudget(budget);
    autoClosed = (await deadLetterRepository(getPool()).closeExhausted(AUTO_CLOSE_BATCH_LIMIT)).length;
  } catch (cause) {
    failure("close_exhausted_scans", cause);
  }

  let reconciled: Record<string, number> = {};
  try {
    assertExecutionBudget(budget);
    reconciled = summarizeByStatus(await reconcileWorkspaceScans(getPool()));
    if (reconciled.deferred) deferredSteps.push("reconcile_stuck_completions");
  } catch (cause) {
    failure("reconcile_stuck_completions", cause);
  }

  let verified = { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 };
  try {
    assertExecutionBudget(budget);
    verified = await runWebsiteVerification(
      verificationRepository(),
      {
        record: async (row) => {
          await recordApplication(applicationRepository(), row);
          await recordNeonEvent({
            workspaceId: row.workspaceId,
            actorType: "system",
            event: "action.verified",
            entityType: "action",
            entityId: row.actionId,
            // `checks` is the decisive set (the declared checks that were
            // failing before), and the fresh results are what makes the event
            // re-derivable on its own rather than a bare claim.
            payload: {
              checks: row.evidence.checks,
              fresh_results: row.evidence.fresh_results,
              url: row.evidence.final_url ?? row.evidence.url,
            },
          });
        },
      },
      { now: new Date(), limit: VERIFY_LOCATION_LIMIT },
    );
    if ("deferred" in verified && verified.deferred) deferredSteps.push("verify_website_actions");
  } catch (cause) {
    failure("verify_website_actions", cause);
  }

  // Phase 21: one weekly pass that enqueues the owner task email. It runs before
  // the delivery step so a row enqueued during this tick can go out in the same
  // pass. Both gates live inside: the flag is closed by default, and the pass
  // only acts during the Monday 09:00 window in the report timezone.
  let weekly: WeeklyRunSummary | null = null;
  try {
    assertExecutionBudget(budget);
    const enqueueBudget = createExecutionBudget({
      durationMs: Math.max(0, budget.remainingMs() - MAIL_DELIVERY_RESERVE_MS),
      reserveMs: 0,
    });
    try {
      // Create the repositories inside the shorter scope so the database
      // connection, statement and lock timeouts honor the enqueue deadline.
      weekly = await withExecutionBudget(enqueueBudget, () => {
        const pool = getPool();
        return sendWeeklyTaskMail({
          now: () => new Date(),
          env: process.env,
          repo: mailOutboxRepository(pool),
          tasks: weeklyTaskRepository(pool),
          budget: enqueueBudget,
        });
      });
    } finally {
      enqueueBudget.dispose();
    }
    if (weekly.deferred) deferredSteps.push("enqueue_weekly_tasks");
  } catch (cause) {
    failure("enqueue_weekly_tasks", cause);
  }

  // P3.5c: delivers the mail_outbox after the completion reconcile, so a
  // workspace-completion effect written earlier in this same tick (or a
  // stuck one just reconciled) can be mailed in the same pass. Its own
  // failure never fails the other steps.
  let mail: DeliverMailSummary | null = null;
  try {
    assertExecutionBudget(budget);
    mail = await deliverMail({ repo: mailOutboxRepository(getPool()), transport: createMailTransport(), budget });
    if (mail.deferred) deferredSteps.push("deliver_mail");
  } catch (cause) {
    failure("deliver_mail", cause);
  }

  return NextResponse.json({ notified, reclaimCandidates, autoClosed, reconciled, verified, weekly, mail, ...(deferredSteps.length ? { deferredSteps: [...new Set(deferredSteps)] } : {}) }, { status: 200, headers: { "Cache-Control": "no-store" } });
}

/**
 * Vercel Cron invokes the path registered in vercel.json with HTTP GET (and
 * `Authorization: Bearer $CRON_SECRET`), so GET is the identical,
 * bearer-authorized handler. Without it every scheduled tick answers 405 and
 * nothing above runs.
 */
export const GET = POST;
