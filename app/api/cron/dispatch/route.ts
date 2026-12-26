import { NextResponse } from "next/server";
import { getPool } from "@/lib/db/client";
import { authorizeCronRequest, cronUnauthorizedResponse } from "@/lib/security/cron-auth";
import { notifyDueSchedules, type NotifyDueSchedulesResult } from "@/lib/scan/notify-due-schedules";
import { schedulerRepository } from "@/lib/repositories/scheduler";
import { reconcileWorkspaceScans } from "@/lib/workspace/completion";
import { applicationRepository } from "@/lib/repositories/applications";
import { verificationRepository } from "@/lib/repositories/verification";
import { recordApplication } from "@/lib/workspace/applications";
import { recordNeonEvent } from "@/lib/workspace/audit";
import { runWebsiteVerification } from "@/lib/verify/website-sweep";
import { dispatchScanProcessWithinBudget } from "@/lib/scan/dispatch-process";
import { assertExecutionBudget, BudgetExhausted, createExecutionBudget, withExecutionBudget, type ExecutionBudget } from "@/lib/jobs/execution-budget";
import {
  emptyReclaimSummary, normalizeMailSummary, normalizeNotifySummary, normalizeReconciled,
  normalizeVerifiedSummary, recordReclaimAttempt, safeCount, safeSteps, type VerifiedSummary,
} from "@/lib/scan/dispatch-summary";
import { deadLetterRepository } from "@/lib/repositories/dead-letter";
import { pauseState, logPauseRefusal } from "@/lib/budgets/pause";
import { mailOutboxRepository } from "@/lib/repositories/mail-outbox";
import { deliverMail, type DeliverMailSummary } from "@/lib/mail/deliver";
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

function errorClassOf(cause: unknown): string {
  if (cause instanceof BudgetExhausted) return "budget_exhausted";
  if (cause instanceof Error) return cause.name.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64) || "Error";
  return "unknown";
}

function logFailure(step: string, errorClass: string) {
  console.error(`[cron/dispatch] ${step} failed`, {
    category: "cron_dispatch_step_failed",
    step,
    errorClass,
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
  const failedSteps: string[] = [];
  const failure = (step: string, cause: unknown) => {
    if (budget.remainingMs() <= 0 || budget.signal.aborted) deferredSteps.push(step);
    else {
      failedSteps.push(step);
      logFailure(step, errorClassOf(cause));
    }
  };

  let notified: NotifyDueSchedulesResult = { due: 0, notified: 0, skipped: 0, failed: 0, duplicate: 0, deferred: false };
  try {
    assertExecutionBudget(budget);
    notified = normalizeNotifySummary(await notifyDueSchedules(new Date().toISOString()));
    if (notified.deferred) deferredSteps.push("notify_due_schedules");
  } catch (cause) {
    failure("notify_due_schedules", cause);
  }

  let reclaimCandidates = 0;
  const reclaim = emptyReclaimSummary();
  if (pauseState().scans) {
    // P3.5d: claims would all be refused while paused; do not spend 20
    // function calls finding that out. Auto-close and reconcile still run.
    logPauseRefusal("retry_claim");
  } else {
    try {
      assertExecutionBudget(budget);
      const jobIds = await schedulerRepository().claimableJobIds(RECLAIM_BATCH_LIMIT);
      reclaimCandidates = jobIds.length;
      let configurationLogged = false;
      for (const jobId of jobIds) {
        assertExecutionBudget(budget);
        const attempt = await dispatchScanProcessWithinBudget(jobId);
        recordReclaimAttempt(reclaim, attempt);
        if (attempt.transport === "configuration") {
          if (!configurationLogged) {
            configurationLogged = true;
            deferredSteps.push("reclaim_configuration");
            failedSteps.push("reclaim_abandoned_scans");
            logFailure("reclaim_abandoned_scans", "configuration");
          }
          continue;
        }
        const persistedDone = attempt.persisted === "completed" || attempt.persisted === "failed" || attempt.persisted === "exhausted";
        if (attempt.transport === "deferred") {
          if (attempt.persisted === "leased") deferredSteps.push("reclaim_unknown");
          else if (!persistedDone) deferredSteps.push("reclaim_dispatch");
        } else if (attempt.transport === "unknown") {
          if (!persistedDone) deferredSteps.push("reclaim_unknown");
        } else if (attempt.transport === "completed") {
          if (!persistedDone && attempt.persisted !== "leased") deferredSteps.push("reclaim_unknown");
        }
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
    autoClosed = safeCount((await deadLetterRepository(getPool()).closeExhausted(AUTO_CLOSE_BATCH_LIMIT)).length);
  } catch (cause) {
    failure("close_exhausted_scans", cause);
  }

  let reconciled: Record<string, number> = {};
  try {
    assertExecutionBudget(budget);
    reconciled = normalizeReconciled(summarizeByStatus(await reconcileWorkspaceScans(getPool())));
    if (reconciled.deferred) deferredSteps.push("reconcile_stuck_completions");
  } catch (cause) {
    failure("reconcile_stuck_completions", cause);
  }

  let verified: VerifiedSummary = { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 };
  try {
    assertExecutionBudget(budget);
    verified = normalizeVerifiedSummary(await runWebsiteVerification(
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
    ));
    if (verified.deferred) deferredSteps.push("verify_website_actions");
  } catch (cause) {
    failure("verify_website_actions", cause);
  }

  // P3.5c: delivers the mail_outbox after the completion reconcile, so a
  // workspace-completion effect written earlier in this same tick (or a
  // stuck one just reconciled) can be mailed in the same pass. Its own
  // failure never fails the other steps.
  let mail: DeliverMailSummary | null = null;
  try {
    assertExecutionBudget(budget);
    mail = normalizeMailSummary(await deliverMail({ repo: mailOutboxRepository(getPool()), transport: createMailTransport(), budget }));
    if (mail?.deferred) deferredSteps.push("deliver_mail");
  } catch (cause) {
    failure("deliver_mail", cause);
  }

  const failed = safeSteps(failedSteps);
  const deferred = safeSteps(deferredSteps);
  return NextResponse.json({
    ok: failed.length === 0,
    notified: normalizeNotifySummary(notified),
    reclaimCandidates,
    reclaim,
    autoClosed,
    reconciled: normalizeReconciled(reconciled),
    verified: normalizeVerifiedSummary(verified),
    mail: normalizeMailSummary(mail),
    ...(failed.length ? { failedSteps: failed } : {}),
    ...(deferred.length ? { deferredSteps: deferred } : {}),
  }, { status: 200, headers: { "Cache-Control": "no-store" } });
}

/**
 * Vercel Cron invokes the path registered in vercel.json with HTTP GET (and
 * `Authorization: Bearer $CRON_SECRET`), so GET is the identical,
 * bearer-authorized handler. Without it every scheduled tick answers 405 and
 * nothing above runs.
 */
export const GET = POST;
